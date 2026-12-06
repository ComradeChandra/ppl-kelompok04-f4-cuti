'use strict';
// Penyimpanan permanen F-4 (T-03, BUG-01) dengan SQLite bawaan Node.js (node:sqlite), tanpa paket tambahan.
// Nama tabel mengikuti rancangan basis data drawSQL (B-06) ditambah tabel audit_events (BUG-02).
// Setiap permintaan yang mengubah data disimpan dalam satu transaksi bersama catatan auditnya:
// bila penulisan audit gagal, seluruh perubahan dibatalkan (ROLLBACK, AU-05).
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS leave_balances (
  balance_id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  entitlement_days INTEGER NOT NULL,
  used_days INTEGER NOT NULL,
  remaining_days INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS leave_requests (
  leave_request_id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL,
  leave_type TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  working_days INTEGER NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  idempotency_key TEXT,
  submitted_on TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  cancelled_at TEXT
);
CREATE TABLE IF NOT EXISTS leave_attachments (
  attachment_id TEXT NOT NULL,
  leave_request_id TEXT NOT NULL REFERENCES leave_requests(leave_request_id),
  position INTEGER NOT NULL,
  PRIMARY KEY (leave_request_id, attachment_id)
);
CREATE TABLE IF NOT EXISTS leave_approvals (
  approval_id TEXT PRIMARY KEY,
  leave_request_id TEXT NOT NULL REFERENCES leave_requests(leave_request_id),
  stage TEXT NOT NULL,
  decision TEXT NOT NULL,
  approver_user_id TEXT NOT NULL,
  reason TEXT,
  decided_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS balance_ledgers (
  entry_id TEXT PRIMARY KEY,
  balance_id TEXT REFERENCES leave_balances(balance_id),
  employee_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  leave_request_id TEXT,
  entry_type TEXT NOT NULL,
  change_days INTEGER NOT NULL,
  reason TEXT,
  actor_user_id TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS leave_notifications (
  notification_id TEXT PRIMARY KEY,
  recipient_user_id TEXT NOT NULL,
  leave_request_id TEXT,
  type TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_events (
  event_id TEXT PRIMARY KEY,
  occurred_at TEXT NOT NULL,
  actor_user_id TEXT,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  result TEXT NOT NULL,
  reason TEXT,
  request_id TEXT NOT NULL,
  service_version TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_events_object ON audit_events (object_id, occurred_at);
`;

// Tabel data bisnis yang ditulis ulang setiap kali ada perubahan. Tabel audit_events hanya ditambah (append-only).
const BUSINESS_TABLES = ['leave_attachments', 'leave_approvals', 'balance_ledgers', 'leave_notifications', 'leave_requests', 'leave_balances'];

class AuditWriteError extends Error {}

function openStore(file = ':memory:') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);

  const ins = {
    balance: db.prepare('INSERT INTO leave_balances VALUES (?, ?, ?, ?, ?, ?)'),
    request: db.prepare('INSERT INTO leave_requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    attachment: db.prepare('INSERT INTO leave_attachments VALUES (?, ?, ?)'),
    approval: db.prepare('INSERT INTO leave_approvals VALUES (?, ?, ?, ?, ?, ?, ?)'),
    ledger: db.prepare('INSERT INTO balance_ledgers VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    notification: db.prepare('INSERT INTO leave_notifications VALUES (?, ?, ?, ?, ?, ?)'),
    audit: db.prepare('INSERT INTO audit_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    meta: db.prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)'),
  };

  const isEmpty = () => !db.prepare("SELECT value FROM meta WHERE key = 'seeded_at'").get();

  // Membaca seluruh data bisnis ke bentuk objek yang dipakai src/app.js.
  function load() {
    const balances = db.prepare('SELECT * FROM leave_balances ORDER BY employee_id, year').all().map((b) => ({
      balanceId: b.balance_id, employeeId: b.employee_id, year: b.year,
      entitlementDays: b.entitlement_days, usedDays: b.used_days, remainingDays: b.remaining_days,
    }));
    const attachments = new Map();
    for (const a of db.prepare('SELECT * FROM leave_attachments ORDER BY leave_request_id, position').all()) {
      if (!attachments.has(a.leave_request_id)) attachments.set(a.leave_request_id, []);
      attachments.get(a.leave_request_id).push(a.attachment_id);
    }
    const approvals = new Map();
    for (const d of db.prepare('SELECT * FROM leave_approvals ORDER BY decided_at, rowid').all()) {
      if (!approvals.has(d.leave_request_id)) approvals.set(d.leave_request_id, []);
      approvals.get(d.leave_request_id).push({
        approvalId: d.approval_id, stage: d.stage, decision: d.decision, approverUserId: d.approver_user_id, reason: d.reason, decidedAt: d.decided_at,
      });
    }
    const requests = db.prepare('SELECT * FROM leave_requests ORDER BY rowid').all().map((r) => {
      const out = {
        leaveRequestId: r.leave_request_id, employeeId: r.employee_id, leaveType: r.leave_type, startDate: r.start_date, endDate: r.end_date,
        workingDays: r.working_days, reason: r.reason, attachmentIds: attachments.get(r.leave_request_id) || [], status: r.status,
        idempotencyKey: r.idempotency_key, createdAt: r.created_at, updatedAt: r.updated_at, cancelledAt: r.cancelled_at,
        decisions: approvals.get(r.leave_request_id) || [],
      };
      if (r.submitted_on) out.submittedOn = r.submitted_on;
      return out;
    });
    const ledger = db.prepare('SELECT * FROM balance_ledgers ORDER BY rowid').all().map((e) => ({
      entryId: e.entry_id, employeeId: e.employee_id, year: e.year, leaveRequestId: e.leave_request_id, entryType: e.entry_type,
      changeDays: e.change_days, reason: e.reason, actorUserId: e.actor_user_id, createdAt: e.created_at,
    }));
    const notifications = db.prepare('SELECT * FROM leave_notifications ORDER BY rowid').all().map((n) => ({
      notificationId: n.notification_id, recipientUserId: n.recipient_user_id, leaveRequestId: n.leave_request_id,
      type: n.type, readAt: n.read_at, createdAt: n.created_at,
    }));
    return { requests, balances, ledger, notifications };
  }

  function writeBusiness(state) {
    for (const t of BUSINESS_TABLES) db.exec(`DELETE FROM ${t}`);
    const balanceIdOf = new Map(state.balances.map((b) => [`${b.employeeId}|${b.year}`, b.balanceId]));
    for (const b of state.balances) ins.balance.run(b.balanceId, b.employeeId, b.year, b.entitlementDays, b.usedDays, b.remainingDays);
    for (const r of state.requests) {
      ins.request.run(r.leaveRequestId, r.employeeId, r.leaveType, r.startDate, r.endDate, r.workingDays, r.reason, r.status,
        r.idempotencyKey ?? null, r.submittedOn ?? null, r.createdAt, r.updatedAt, r.cancelledAt ?? null);
      r.attachmentIds.forEach((id, i) => ins.attachment.run(id, r.leaveRequestId, i));
      for (const d of r.decisions) ins.approval.run(d.approvalId, r.leaveRequestId, d.stage, d.decision, d.approverUserId, d.reason ?? null, d.decidedAt);
    }
    for (const e of state.ledger) {
      ins.ledger.run(e.entryId, balanceIdOf.get(`${e.employeeId}|${e.year}`) ?? null, e.employeeId, e.year, e.leaveRequestId ?? null,
        e.entryType, e.changeDays, e.reason ?? null, e.actorUserId ?? null, e.createdAt);
    }
    for (const n of state.notifications) ins.notification.run(n.notificationId, n.recipientUserId, n.leaveRequestId ?? null, n.type, n.readAt ?? null, n.createdAt);
  }

  // Menyimpan data bisnis dan catatan audit dalam SATU transaksi.
  // failAudit (simulasi AU-05) membuat penulisan audit gagal setelah data bisnis ditulis, sehingga ROLLBACK benar-benar diuji.
  function save(state, events = [], { failAudit = false } = {}) {
    db.exec('BEGIN IMMEDIATE');
    try {
      writeBusiness(state);
      for (const ev of events) {
        if (failAudit) throw new AuditWriteError('Simulasi kegagalan penulisan audit (AU-05).');
        ins.audit.run(ev.eventId, ev.occurredAt, ev.actorUserId ?? null, ev.actorRole, ev.action, ev.objectType, ev.objectId,
          ev.before === null || ev.before === undefined ? null : JSON.stringify(ev.before),
          ev.after === null || ev.after === undefined ? null : JSON.stringify(ev.after),
          ev.result, ev.reason ?? null, ev.requestId, ev.serviceVersion);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function seedWith(state, seededAt) {
    db.exec('BEGIN IMMEDIATE');
    try {
      writeBusiness(state);
      ins.meta.run('seeded_at', seededAt);
      ins.meta.run('schema_version', '1');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function listAudit({ objectId, action, actorUserId, requestId, from, to, limit = 50 } = {}) {
    const where = [];
    const args = [];
    if (objectId) { where.push('object_id = ?'); args.push(objectId); }
    if (action) { where.push('action = ?'); args.push(action); }
    if (actorUserId) { where.push('actor_user_id = ?'); args.push(actorUserId); }
    if (requestId) { where.push('request_id = ?'); args.push(requestId); }
    if (from) { where.push('occurred_at >= ?'); args.push(from); }
    if (to) { where.push('occurred_at < ?'); args.push(to); }
    const sql = `SELECT * FROM audit_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY occurred_at DESC, rowid DESC LIMIT ?`;
    return db.prepare(sql).all(...args, limit).map((e) => ({
      eventId: e.event_id, occurredAt: e.occurred_at, actorUserId: e.actor_user_id, actorRole: e.actor_role, action: e.action,
      objectType: e.object_type, objectId: e.object_id, before: e.before_json ? JSON.parse(e.before_json) : null,
      after: e.after_json ? JSON.parse(e.after_json) : null, result: e.result, reason: e.reason, requestId: e.request_id,
      serviceVersion: e.service_version,
    }));
  }

  // Aman dipanggil lebih dari sekali.
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    db.close();
  };

  const latestAuditTime = () => db.prepare('SELECT MAX(occurred_at) AS t FROM audit_events').get().t || null;

  return { file, isEmpty, load, save, seedWith, listAudit, latestAuditTime, close };
}

module.exports = { openStore, AuditWriteError };
