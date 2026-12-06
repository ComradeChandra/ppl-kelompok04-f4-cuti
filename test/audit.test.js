'use strict';
// Uji minggu 9: jejak audit (BUG-02), penyimpanan permanen (BUG-01, AU-04), rollback saat audit gagal (AU-05), dan T-08.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, IDS } = require('./helpers');

const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COO_USER = '0192f1a3-2b4c-7d50-9e6f-0a1b2c3d4e5f';
const CEO_USER = '0192f1a3-3c5d-7e61-8f7a-1b2c3d4e5f6a';
const NADIA_USER = '0192f1a8-9f0a-7b1c-8d2e-3f4a5b6c7d8e';
const ATTACHMENT = '0192f1e0-1111-7222-8333-444455556666';

const tempDb = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'f4-audit-')), 'f4-cuti.db');
// Server yang memakai berkas sementara ditutup lebih dulu (basis data ikut tertutup), baru folder dihapus.
// Urutan ini wajib di Windows: berkas SQLite yang masih terbuka tidak dapat dihapus (EPERM).
const cleanupAfter = (t, dataFile, servers) => t.after(async () => {
  for (const s of servers) await s.close();
  fs.rmSync(path.dirname(dataFile), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const auditOf = (s, id, token = 'token-uji-hr') => s.call('GET', `/api/v1/audit-events?objectId=${id}`, token);

test('AU-01: keputusan COO dan CEO tercatat lengkap (eventId, pelaku, peran, sebelum/sesudah, X-Request-Id)', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const id = IDS.nadiaPending;
  const coo = await s.call('POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-coo', { decision: 'APPROVE' }, { 'X-Request-Id': 'uji-au01-coo' });
  assert.equal(coo.status, 200);
  assert.equal(coo.headers.get('x-request-id'), 'uji-au01-coo');
  const ceo = await s.call('POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-ceo', { decision: 'APPROVE' });
  assert.equal(ceo.body.status, 'APPROVED');
  const generated = ceo.headers.get('x-request-id');
  assert.match(generated, UUID7, 'tanpa header, layanan membuat X-Request-Id sendiri');

  const { status, body } = await auditOf(s, id);
  assert.equal(status, 200);
  assert.equal(body.items.length, 2);
  const [ceoEv, cooEv] = body.items; // terbaru lebih dulu
  assert.match(cooEv.eventId, UUID7);
  assert.equal(cooEv.action, 'LEAVE_APPROVED_COO');
  assert.equal(cooEv.actorUserId, COO_USER);
  assert.equal(cooEv.actorRole, 'COO');
  assert.equal(cooEv.objectType, 'LEAVE_REQUEST');
  assert.equal(cooEv.objectId, id);
  assert.equal(cooEv.before.status, 'PENDING_COO');
  assert.equal(cooEv.after.status, 'PENDING_CEO');
  assert.equal(cooEv.requestId, 'uji-au01-coo');
  assert.equal(cooEv.result, 'SUCCESS');
  assert.equal(cooEv.serviceVersion, require('../package.json').version);
  assert.match(cooEv.occurredAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.equal(ceoEv.action, 'LEAVE_APPROVED_CEO');
  assert.equal(ceoEv.actorUserId, CEO_USER);
  assert.deepEqual([ceoEv.before.status, ceoEv.after.status], ['PENDING_CEO', 'APPROVED']);
  assert.deepEqual([ceoEv.before.remainingDays, ceoEv.after.remainingDays], [9, 6]);
  assert.equal(ceoEv.requestId, generated);

  // Riwayat saldo menampilkan pelaku (BUG-02) dan terhubung ke catatan audit lewat ledgerEntryId.
  const ledger = await s.call('GET', `/api/v1/leave-balances/${IDS.nadia}/ledger`, 'token-uji-karyawan');
  const usage = ledger.body.items[0];
  assert.equal(usage.entryType, 'USAGE');
  assert.equal(usage.changeDays, -3);
  assert.equal(usage.actorUserId, CEO_USER);
  assert.equal(ceoEv.after.ledgerEntryId, usage.entryId);
});

test('AU-02: pembatalan cuti yang sudah disetujui tercatat dan saldo dikembalikan oleh pemilik', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const id = IDS.nadiaPending;
  await s.call('POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-coo', { decision: 'APPROVE' });
  await s.call('POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-ceo', { decision: 'APPROVE' });
  const other = await s.call('POST', `/api/v1/leave-requests/${id}/cancel`, 'token-uji-karyawan-2');
  assert.equal(other.status, 403);
  const cancel = await s.call('POST', `/api/v1/leave-requests/${id}/cancel`, 'token-uji-karyawan', undefined, { 'X-Request-Id': 'uji-au02-batal' });
  assert.equal(cancel.status, 200);

  const ev = (await auditOf(s, id)).body.items[0];
  assert.equal(ev.action, 'LEAVE_CANCELLED');
  assert.equal(ev.actorUserId, NADIA_USER);
  assert.equal(ev.actorRole, 'EMPLOYEE');
  assert.deepEqual([ev.before.status, ev.after.status], ['APPROVED', 'CANCELLED']);
  assert.deepEqual([ev.before.remainingDays, ev.after.remainingDays], [6, 9]);
  assert.equal(ev.requestId, 'uji-au02-batal');
  const refund = (await s.call('GET', `/api/v1/leave-balances/${IDS.nadia}/ledger`, 'token-uji-karyawan')).body.items[0];
  assert.deepEqual([refund.entryType, refund.changeDays, refund.actorUserId], ['REFUND', 3, NADIA_USER]);
  assert.equal(ev.after.ledgerEntryId, refund.entryId);
});

test('AU-03: tindakan yang ditolak tidak mengubah data dan tidak membuat audit sukses', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const id = IDS.nadiaPending;
  assert.equal((await s.call('POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-karyawan-2', { decision: 'APPROVE' })).status, 403);
  assert.equal((await s.call('POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-coo', { decision: 'REJECT' })).status, 422);
  assert.equal((await s.call('POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-ceo', { decision: 'APPROVE' })).status, 409);
  assert.equal((await auditOf(s, id)).body.items.length, 0);
  const r = await s.call('GET', `/api/v1/leave-requests/${id}`, 'token-uji-karyawan');
  assert.equal(r.body.status, 'PENDING_COO');
  assert.equal(r.body.decisions.length, 0);
});

test('akses audit: hanya HR, COO, dan CEO; tidak ada endpoint ubah atau hapus audit', async (t) => {
  const s = await startServer();
  t.after(s.close);
  for (const token of ['token-uji-hr', 'token-uji-coo', 'token-uji-ceo']) {
    assert.equal((await s.call('GET', '/api/v1/audit-events', token)).status, 200, token);
  }
  for (const token of ['token-uji-karyawan', 'token-uji-f5']) {
    const r = await s.call('GET', '/api/v1/audit-events', token);
    assert.equal(r.status, 403, token);
    assert.equal(r.body.code, 'FORBIDDEN');
  }
  assert.equal((await s.call('GET', '/api/v1/audit-events')).status, 401);
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    assert.equal((await s.call(method, '/api/v1/audit-events', 'token-uji-hr')).status, 404, method);
  }
  assert.equal((await s.call('GET', '/api/v1/audit-events?limit=0', 'token-uji-hr')).status, 400);
  assert.equal((await s.call('GET', '/api/v1/audit-events?objectId=bukan-uuid', 'token-uji-hr')).status, 400);
});

test('pengajuan baru dan draf juga tercatat di audit', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const draft = await s.call('POST', '/api/v1/leave-requests', 'token-uji-karyawan-2', { leaveType: 'ANNUAL', startDate: '2026-11-02', endDate: '2026-11-03', reason: 'Urusan keluarga', submit: false });
  assert.equal(draft.status, 201);
  const id = draft.body.leaveRequestId;
  await s.call('PATCH', `/api/v1/leave-requests/${id}`, 'token-uji-karyawan-2', { endDate: '2026-11-04' });
  await s.call('POST', `/api/v1/leave-requests/${id}/submit`, 'token-uji-karyawan-2');
  const actions = (await auditOf(s, id)).body.items.map((e) => e.action).reverse();
  assert.deepEqual(actions, ['LEAVE_DRAFT_CREATED', 'LEAVE_DRAFT_UPDATED', 'LEAVE_SUBMITTED']);
  const updated = (await auditOf(s, id)).body.items[1];
  assert.deepEqual([updated.before.endDate, updated.after.endDate], ['2026-11-03', '2026-11-04']);
});

test('AU-04: data dan audit tetap ada setelah layanan dijalankan ulang (penyimpanan permanen)', async (t) => {
  const dataFile = tempDb();
  const servers = [];
  cleanupAfter(t, dataFile, servers);
  const id = IDS.nadiaPending;

  const first = await startServer('2026-10-19', { dataFile });
  servers.push(first);
  await first.call('POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-coo', { decision: 'APPROVE' });
  await first.call('POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-ceo', { decision: 'APPROVE' });
  await first.close();

  const second = await startServer('2026-10-19', { dataFile });
  servers.push(second);
  const r = await second.call('GET', `/api/v1/leave-requests/${id}`, 'token-uji-karyawan');
  assert.equal(r.body.status, 'APPROVED');
  assert.equal(r.body.decisions.length, 2);
  const bal = await second.call('GET', `/api/v1/leave-balances/${IDS.nadia}`, 'token-uji-karyawan');
  assert.equal(bal.body.remainingDays, 6);
  const ledger = await second.call('GET', `/api/v1/leave-balances/${IDS.nadia}/ledger`, 'token-uji-karyawan');
  assert.equal(ledger.body.items.length, 3); // GRANT, USAGE seed, USAGE baru
  const events = (await auditOf(second, id)).body.items;
  assert.deepEqual(events.map((e) => e.action), ['LEAVE_APPROVED_CEO', 'LEAVE_APPROVED_COO']);
  // Pengguna biasa tetap tidak dapat membaca audit setelah restart.
  assert.equal((await auditOf(second, id, 'token-uji-karyawan')).status, 403);
});

test('AU-05: penulisan audit gagal → perubahan dibatalkan (rollback), data dan audit tetap seperti semula', async (t) => {
  const dataFile = tempDb();
  const servers = [];
  cleanupAfter(t, dataFile, servers);
  let failing = true;
  const s = await startServer('2026-10-19', { dataFile, simulateAuditFailure: () => failing });
  servers.push(s);
  const id = IDS.nadiaPending;

  const health = await s.call('GET', '/health');
  assert.equal(health.body.auditFailureSimulation, true);
  const res = await s.call('POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-coo', { decision: 'APPROVE' }, { 'X-Request-Id': 'uji-au05-gagal' });
  assert.equal(res.status, 500);
  assert.equal(res.body.code, 'AUDIT_WRITE_FAILED');
  assert.equal(res.headers.get('x-request-id'), 'uji-au05-gagal');
  const created = await s.call('POST', '/api/v1/leave-requests', 'token-uji-karyawan-2', { leaveType: 'ANNUAL', startDate: '2026-11-02', endDate: '2026-11-02', reason: 'Uji AU-05' });
  assert.equal(created.status, 500);

  // State akhir di memori: tidak berubah.
  let r = await s.call('GET', `/api/v1/leave-requests/${id}`, 'token-uji-karyawan');
  assert.deepEqual([r.body.status, r.body.decisions.length], ['PENDING_COO', 0]);
  assert.equal((await s.call('GET', '/api/v1/leave-requests?scope=mine', 'token-uji-karyawan-2')).body.items.length, 2);
  assert.equal((await auditOf(s, id)).body.items.length, 0);
  await s.close();

  // State akhir di basis data: tidak berubah juga (dibuktikan setelah restart tanpa simulasi).
  failing = false;
  const again = await startServer('2026-10-19', { dataFile });
  servers.push(again);
  r = await again.call('GET', `/api/v1/leave-requests/${id}`, 'token-uji-karyawan');
  assert.deepEqual([r.body.status, r.body.decisions.length], ['PENDING_COO', 0]);
  assert.equal((await again.call('GET', `/api/v1/leave-balances/${IDS.nadia}`, 'token-uji-karyawan')).body.remainingDays, 9);
  assert.equal((await again.call('GET', '/api/v1/audit-events', 'token-uji-hr')).body.items.length, 0);
  // Setelah simulasi dimatikan, tindakan yang sama berhasil dan tercatat.
  const ok = await again.call('POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-coo', { decision: 'APPROVE' });
  assert.equal(ok.status, 200);
  assert.equal((await auditOf(again, id)).body.items.length, 1);
});

test('T-08: cuti hamil/melahirkan paling lama 3 bulan (batas tepat diterima, lebih satu hari ditolak)', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const maternity = (endDate) => ({ leaveType: 'MATERNITY', startDate: '2027-01-04', endDate, reason: 'Cuti melahirkan', attachmentIds: [ATTACHMENT] });
  const over = await s.call('POST', '/api/v1/leave-requests', 'token-uji-karyawan-2', maternity('2027-04-04'));
  assert.equal(over.status, 422);
  assert.equal(over.body.code, 'MATERNITY_LIMIT');
  assert.match(over.body.message, /2027-04-03/);
  const longAgo = await s.call('POST', '/api/v1/leave-requests', 'token-uji-karyawan-2', maternity('2027-12-31'));
  assert.equal(longAgo.status, 422);
  const exact = await s.call('POST', '/api/v1/leave-requests', 'token-uji-karyawan-2', maternity('2027-04-03'));
  assert.equal(exact.status, 201);
});

test('tanggal di luar tahun 2000-2100 ditolak 400 tanpa membuat layanan macet', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const r = await s.call('POST', '/api/v1/leave-requests', 'token-uji-karyawan', { leaveType: 'SICK', startDate: '9999-12-30', endDate: '9999-12-31', reason: 'Uji batas', attachmentIds: [ATTACHMENT] });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'VALIDATION_ERROR');
});
