'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createClock } = require('./clock');
const D = require('./dates');
const { UUID_V7, UUID_ANY, EXTERNAL_ID, uuidv7 } = require('./ids');
const { createEmployeeDirectory } = require('./employees');
const { openStore, AuditWriteError } = require('./store');
const { createAuthenticator, AuthError } = require('./auth');
const SERVICE_VERSION = require('../package.json').version;

const OPENAPI_FILE = path.join(__dirname, '..', 'openapi', 'openapi.yaml');
const LEAVE_TYPES = ['ANNUAL', 'SICK', 'MENSTRUAL', 'MATERNITY'];
const STATUSES = ['DRAFT', 'PENDING_COO', 'PENDING_CEO', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED'];
const ACTIVE = ['PENDING_COO', 'PENDING_CEO', 'APPROVED'];
const BLOCKING = ['DRAFT', ...ACTIVE]; // status yang dihitung untuk bentrok tanggal
const EDITABLE = ['leaveType', 'startDate', 'endDate', 'reason', 'attachmentIds'];
const PENDING = ['PENDING_COO', 'PENDING_CEO'];
const AUDIT_READERS = ['HR', 'COO', 'CEO'];
const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const fail = (status, code, message) => {
  throw new ApiError(status, code, message);
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) reject(new ApiError(400, 'VALIDATION_ERROR', 'Body terlalu besar.'));
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new ApiError(400, 'VALIDATION_ERROR', 'Body harus berupa JSON yang valid.'));
      }
    });
    req.on('error', reject);
  });
}

function createApp(seedFile, options = {}) {
  const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
  const clock = options.clock || createClock(options.demoToday || null);
  const policy = seed.policy;
  const holidays = new Set(seed.holidays.map((h) => h.date)); // mock kalender F-3
  // Referensi karyawan Kelompok 2: mock dari seed atau API nyata F-2 (EMPLOYEE_SOURCE=f2).
  const directory = options.employeeDirectory || createEmployeeDirectory({ seed, ...(options.employees || {}) });
  // Referensi karyawan dibaca dengan JWT pengguna F-1 yang sedang mengakses (bila ada), agar F-2 menerima identitas asli (BUG-INT-02).
  const lookup = (employeeId) => directory.get(employeeId, { userJwt: ctx ? ctx.userJwt : null });
  // ALUR-DATA Penyimpanan permanen (T-03, BUG-01): SQLite di src/store.js, tabel mengikuti rancangan drawSQL + audit_events.
  // Saat pertama dijalankan, basis data diisi dari seed/seed.json; setelah itu data dibaca dari basis data sehingga tetap ada
  // setelah layanan dijalankan ulang (AU-04). Lokasi berkas: DATA_FILE (bawaan data/f4-cuti.db); npm run reset-data mengosongkannya.
  // Tanpa options.dataFile (uji otomatis dan skrip demo) basis data dibuat di memori agar setiap uji mulai dari seed yang sama.
  const store = openStore(options.dataFile || ':memory:');
  if (store.isEmpty()) {
    store.seedWith({ requests: seed.leaveRequests, balances: seed.balances, ledger: seed.ledger, notifications: [] }, new Date().toISOString());
  }
  const loaded = store.load();
  const requests = loaded.requests;
  const balances = loaded.balances;
  const ledger = loaded.ledger;
  const notifications = loaded.notifications;
  const stamps = [store.latestAuditTime(), ...requests.flatMap((r) => [r.createdAt, r.updatedAt, r.cancelledAt, ...r.decisions.map((d) => d.decidedAt)]),
    ...ledger.map((e) => e.createdAt), ...notifications.map((n) => n.createdAt)].filter(Boolean).sort();
  clock.advancePast?.(stamps[stamps.length - 1]);
  // AU-05: saklar simulasi kegagalan penulisan audit (opsi simulateAuditFailure atau npm run start:audit-gagal).
  const auditFails = typeof options.simulateAuditFailure === 'function' ? options.simulateAuditFailure : () => Boolean(options.simulateAuditFailure);

  const newId = () => uuidv7(new Date(clock.nowIso()).getTime());

  // ---------- jejak audit (BUG-02) ----------
  // ALUR-AUDIT Setiap perubahan penting membuat satu catatan audit: eventId, waktu, pelaku dan perannya, aksi, objek,
  // nilai sebelum/sesudah, hasil, alasan, X-Request-Id, dan versi layanan. Catatan ditulis bersama perubahan datanya
  // dalam satu transaksi (lihat handler di bawah); tidak ada endpoint untuk mengubah atau menghapus audit.
  let ctx = null; // konteks permintaan yang sedang diproses (diproses satu per satu, lihat antrean di handler)
  function audit(action, r, before, after, reason = null) {
    ctx.events.push({
      eventId: newId(), occurredAt: clock.nowIso(), actorUserId: ctx.actor ? ctx.actor.userId : null,
      actorRole: ctx.actor ? ctx.actor.role : 'SYSTEM', action, objectType: 'LEAVE_REQUEST', objectId: r.leaveRequestId,
      before, after, result: 'SUCCESS', reason, requestId: ctx.requestId, serviceVersion: SERVICE_VERSION,
    });
  }
  // Nilai yang dibandingkan sebelum/sesudah: status pengajuan dan, untuk cuti tahunan, saldo pemohon pada tahun tersebut.
  function stateOf(r) {
    const out = { status: r.status, leaveType: r.leaveType, startDate: r.startDate, endDate: r.endDate, workingDays: r.workingDays };
    if (r.leaveType === 'ANNUAL') {
      const b = getBalance(r.employeeId, yearOf(r.startDate));
      if (b) Object.assign(out, { remainingDays: b.remainingDays, usedDays: b.usedDays });
    }
    return out;
  }

  // ---------- autentikasi (src/auth.js) ----------
  // ALUR-1 Autentikasi: mode seed memakai token uji di seed (pengganti login Kelompok 1); mode f1 (AUTH_SOURCE=f1)
  // memverifikasi JWT dari login Kelompok 1 lalu mengambil employeeId dari GET /identity/accounts/{accountId} (INT-03).
  // Token tidak ada atau tidak sah → 401 UNAUTHORIZED. Peran akun (EMPLOYEE, COO, CEO, HR) menentukan hak akses.
  const authenticator = options.authenticator || createAuthenticator({ seed, ...(options.auth || {}) });
  const forbid = (msg = 'Anda tidak memiliki akses ke data ini.') => fail(403, 'FORBIDDEN', msg);

  // ---------- aturan bantu ----------
  const workingDays = (a, b) => D.countWorkingDays(a, b, holidays);
  const eligibleFrom = (emp) => (emp.hireDate ? D.addMonths(emp.hireDate, policy.ANNUAL_MIN_SERVICE_MONTHS) : null);
  const yearOf = (date) => Number(date.slice(0, 4));

  function parseYear(url) {
    const p = url.searchParams.get('year');
    const year = p === null ? yearOf(clock.today()) : Number(p);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) fail(400, 'VALIDATION_ERROR', 'Parameter year tidak valid.');
    return year;
  }
  const getBalance = (employeeId, year) => balances.find((b) => b.employeeId === employeeId && b.year === year) || null;
  function pendingAnnualDays(employeeId, year) {
    return requests
      .filter((r) => r.employeeId === employeeId && r.leaveType === 'ANNUAL' && PENDING.includes(r.status) && yearOf(r.startDate) === year)
      .reduce((s, r) => s + r.workingDays, 0);
  }
  // ALUR-9 Saldo: mengubah saldo terpakai/sisa dan mencatat mutasinya ke riwayat (ledger).
  // Dipanggil saat cuti tahunan disetujui (USAGE, saldo berkurang) dan saat cuti yang sudah disetujui dibatalkan (REFUND).
  function changeBalance(employeeId, year, delta, entryType, leaveRequestId, actorUserId) {
    const b = getBalance(employeeId, year);
    if (!b) fail(422, 'INSUFFICIENT_BALANCE', 'Saldo cuti tahunan belum tersedia.');
    b.usedDays -= delta;
    b.remainingDays += delta;
    const entryId = newId();
    ledger.push({ entryId, employeeId, year, leaveRequestId, entryType, changeDays: delta, reason: null, actorUserId, createdAt: clock.nowIso() });
    return entryId;
  }
  function notify(recipientUserId, leaveRequestId, type) {
    if (!recipientUserId) return;
    notifications.push({ notificationId: newId(), recipientUserId, leaveRequestId, type, readAt: null, createdAt: clock.nowIso() });
  }
  const tokens = Object.values(seed.testTokens);
  const userIdOf = (employeeId) => tokens.find((t) => t.employeeId === employeeId)?.userId || null;
  const userOfRole = (role) => tokens.find((t) => t.role === role)?.userId || null;

  // Gugur otomatis (Q-11): pengajuan yang belum diputus saat tanggal mulai tiba menjadi EXPIRED,
  // kecuali pengajuan yang dikirim pada atau setelah tanggal mulai (cuti sakit susulan, asumsi Q-17).
  function expireDue() {
    const today = clock.today();
    for (const r of requests) {
      const submittedOn = r.submittedOn || r.createdAt.slice(0, 10);
      if (PENDING.includes(r.status) && r.startDate <= today && submittedOn < r.startDate) {
        const before = stateOf(r);
        r.status = 'EXPIRED';
        audit('LEAVE_EXPIRED', r, before, stateOf(r), 'Belum diputus sampai tanggal mulai (Q-11).');
        r.updatedAt = clock.nowIso();
        notify(userIdOf(r.employeeId), r.leaveRequestId, 'EXPIRED');
      }
    }
  }

  const summary = (r) => ({
    leaveRequestId: r.leaveRequestId,
    employeeId: r.employeeId,
    employeeName: directory.name(r.employeeId),
    leaveType: r.leaveType,
    startDate: r.startDate,
    endDate: r.endDate,
    workingDays: r.workingDays,
    status: r.status,
    createdAt: r.createdAt,
  });
  const detail = (r) => ({
    ...summary(r),
    reason: r.reason,
    attachments: r.attachmentIds.map((id) => ({ attachmentId: id, fileName: 'lampiran.pdf' })),
    decisions: r.decisions.map(({ stage, decision, reason, decidedAt }) => ({ stage, decision, reason, decidedAt })),
    cancelledAt: r.cancelledAt,
    updatedAt: r.updatedAt,
  });
  const createdView = (r) => ({
    leaveRequestId: r.leaveRequestId, employeeId: r.employeeId, leaveType: r.leaveType, startDate: r.startDate,
    endDate: r.endDate, workingDays: r.workingDays, status: r.status, createdAt: r.createdAt,
  });
  function findRequest(id) {
    if (!UUID_V7.test(id)) fail(400, 'VALIDATION_ERROR', 'leaveRequestId harus berformat UUID v7.');
    const r = requests.find((x) => x.leaveRequestId === id);
    if (!r) fail(404, 'LEAVE_REQUEST_NOT_FOUND', 'Pengajuan cuti tidak ditemukan.');
    return r;
  }
  // ALUR-HAK Hak melihat pengajuan: pemilik dan HR selalu boleh; COO/CEO hanya pengajuan pada tahapnya atau yang pernah diputusnya.
  function canRead(account, r) {
    if (account.role === 'HR' || account.employeeId === r.employeeId) return true;
    if (r.status === 'DRAFT') return false;
    if (account.role === 'COO' && r.status === 'PENDING_COO') return true;
    if (account.role === 'CEO' && r.status === 'PENDING_CEO') return true;
    return ['COO', 'CEO'].includes(account.role) && r.decisions.some((d) => d.approverUserId === account.userId);
  }

  // ---------- API-K04-01 ----------
  async function getLeaveBalance(account, employeeId, url) {
    if (!EXTERNAL_ID.test(employeeId)) fail(400, 'INVALID_EMPLOYEE_ID', 'employeeId tidak valid. Gunakan ID dari referensi karyawan Kelompok 2, contoh EMP-001.');
    const emp = await lookup(employeeId);
    if (!emp) fail(404, 'EMPLOYEE_NOT_FOUND', 'Karyawan tidak ditemukan di referensi karyawan.');
    const wanted = account.role === 'COO' ? 'PENDING_COO' : 'PENDING_CEO';
    const isApprover = ['COO', 'CEO'].includes(account.role) && requests.some((r) => r.employeeId === employeeId && r.status === wanted);
    if (account.employeeId !== employeeId && !isApprover && account.role !== 'HR') forbid();
    const year = parseYear(url);
    const from = eligibleFrom(emp);
    const b = getBalance(employeeId, year);
    const eligible = Boolean(b) && from !== null && from <= clock.today();
    const pendingDays = eligible ? pendingAnnualDays(employeeId, year) : 0;
    return [200, {
      employeeId,
      year,
      eligible,
      eligibleFrom: from,
      entitlementDays: eligible ? b.entitlementDays : 0,
      usedDays: eligible ? b.usedDays : 0,
      remainingDays: eligible ? b.remainingDays : 0,
      pendingDays,
      availableDays: eligible ? Math.max(0, b.remainingDays - pendingDays) : 0,
      expiresOn: `${year}-12-31`,
    }];
  }

  // ---------- API-K04-02 ----------
  function listLeaveRequests(account, url) {
    const scope = url.searchParams.get('scope') || 'mine';
    const status = url.searchParams.get('status');
    if (!['mine', 'approval'].includes(scope)) fail(400, 'VALIDATION_ERROR', 'scope harus mine atau approval.');
    if (status !== null && !STATUSES.includes(status)) fail(400, 'VALIDATION_ERROR', 'status tidak valid.');
    const year = parseYear(url);
    let items;
    if (scope === 'approval') {
      if (!['COO', 'CEO'].includes(account.role)) forbid();
      const wanted = account.role === 'COO' ? 'PENDING_COO' : 'PENDING_CEO';
      items = requests.filter((r) => r.status === wanted && r.employeeId !== account.employeeId)
        .sort((a, b) => a.startDate.localeCompare(b.startDate));
    } else {
      if (!account.employeeId) forbid();
      items = requests.filter((r) => r.employeeId === account.employeeId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
    items = items.filter((r) => yearOf(r.startDate) === year && (status === null || r.status === status));
    return [200, { items: items.map(summary) }];
  }

  function getLeaveRequest(account, id) {
    const r = findRequest(id);
    if (!canRead(account, r)) forbid();
    return [200, detail(r)];
  }

  // ---------- validasi bersama untuk buat, ubah draf, dan kirim draf ----------
  // ALUR-2 Data pemohon diambil dari referensi karyawan (seed atau API Kelompok 2, lihat src/employees.js).
  // Karyawan tidak ditemukan → 404; tenaga ahli → 403 (Q-02); status kerja lain seperti kontrak → 403 (INT-07).
  async function requesterOf(account) {
    if (!account.employeeId) forbid();
    const emp = await lookup(account.employeeId);
    if (!emp) fail(404, 'EMPLOYEE_NOT_FOUND', 'Karyawan tidak ditemukan di referensi karyawan.');
    if (!emp.active) forbid('Akun tidak terhubung ke karyawan aktif.');
    if (emp.employmentType === 'EXPERT') forbid('Tenaga ahli tidak dapat mengajukan cuti melalui sistem.');
    if (emp.employmentType !== 'EMPLOYEE') forbid(`Status kerja "${emp.statusKerja}" dari referensi karyawan belum diatur untuk pengajuan cuti.`);
    return emp;
  }

  // ALUR-3 Validasi isian: jenis cuti, format tanggal, urutan tanggal, alasan 1-500 karakter, lampiran → 400 VALIDATION_ERROR.
  function checkFields(f) {
    const attachmentIds = f.attachmentIds ?? [];
    if (!LEAVE_TYPES.includes(f.leaveType)) fail(400, 'VALIDATION_ERROR', 'leaveType wajib salah satu dari ANNUAL, SICK, MENSTRUAL, MATERNITY.');
    if (!D.isValidDate(f.startDate) || !D.isValidDate(f.endDate)) fail(400, 'VALIDATION_ERROR', 'Format tanggal harus YYYY-MM-DD.');
    if (f.endDate < f.startDate) fail(400, 'VALIDATION_ERROR', 'Tanggal akhir tidak boleh sebelum tanggal mulai. Perbaiki tanggal akhir.');
    // Batas wajar tanggal: mencegah tahun di luar 2000-2100 (misalnya 9999) dan rentang yang sangat panjang membebani hitungan hari kerja.
    if (f.startDate < '2000-01-01' || f.endDate > '2100-12-31') fail(400, 'VALIDATION_ERROR', 'Tanggal harus berada di antara tahun 2000 dan 2100.');
    if (D.daysInclusive(f.startDate, f.endDate) > 366) fail(400, 'VALIDATION_ERROR', 'Rentang tanggal cuti maksimal 366 hari.');
    if (typeof f.reason !== 'string' || f.reason.trim().length === 0 || f.reason.length > 500) {
      fail(400, 'VALIDATION_ERROR', 'Alasan cuti wajib diisi (1-500 karakter).');
    }
    if (!Array.isArray(attachmentIds) || attachmentIds.some((a) => typeof a !== 'string' || !UUID_V7.test(a))) {
      fail(400, 'VALIDATION_ERROR', 'attachmentIds harus berupa daftar UUID v7.');
    }
  }

  // ALUR-4 Aturan cuti (inti backend). Cuti tahunan: masa kerja 12 bulan (Q-01) → 422 NOT_ELIGIBLE;
  // paling lambat 7 hari kerja sebelum mulai (Q-05) → 422 DEADLINE_H7; saldo tersedia = sisa - pending → 422 INSUFFICIENT_BALANCE.
  // Semua jenis: tanggal bertumpuk dengan pengajuan lain → 409 DATE_OVERLAP. Hari kerja tidak menghitung Sabtu, Minggu, dan hari libur.
  // Aturan bisnis cuti. excludeId dipakai saat mengubah atau mengirim draf agar draf itu sendiri tidak dihitung bentrok.
  function checkRules(emp, f, excludeId = null) {
    const { leaveType, startDate, endDate } = f;
    const attachmentIds = f.attachmentIds ?? [];
    const today = clock.today();
    const wd = workingDays(startDate, endDate);
    if (wd < 1) fail(400, 'VALIDATION_ERROR', 'Rentang tanggal tidak memuat hari kerja.');
    if (leaveType === 'ANNUAL') {
      const from = eligibleFrom(emp);
      if (!from) fail(422, 'NOT_ELIGIBLE', 'Tanggal masuk kerja belum tersedia di referensi karyawan, sehingga kelayakan cuti tahunan belum dapat dihitung.');
      if (from > today) fail(422, 'NOT_ELIGIBLE', `Anda berhak cuti tahunan mulai ${from} (12 bulan masa kerja).`);
      if (yearOf(startDate) !== yearOf(endDate)) {
        fail(422, 'CROSS_YEAR_NOT_ALLOWED', 'Cuti tahunan tidak boleh melewati 31 Desember. Ajukan dalam dua pengajuan terpisah.');
      }
      if (startDate < D.addWorkingDays(today, policy.ANNUAL_MIN_NOTICE_WORKDAYS, holidays)) {
        fail(422, 'DEADLINE_H7', 'Cuti tahunan diajukan paling lambat 7 hari kerja sebelum tanggal mulai.');
      }
      const b = getBalance(emp.employeeId, yearOf(startDate));
      const available = b ? b.remainingDays - pendingAnnualDays(emp.employeeId, yearOf(startDate)) : 0;
      if (wd > available) fail(422, 'INSUFFICIENT_BALANCE', `Saldo dapat diajukan ${Math.max(0, available)} hari, pengajuan ${wd} hari kerja.`);
    }
    if (['SICK', 'MATERNITY'].includes(leaveType) && attachmentIds.length === 0) {
      fail(422, 'ATTACHMENT_REQUIRED', leaveType === 'SICK' ? 'Surat dokter wajib dilampirkan.' : 'Surat keterangan dokter/bidan wajib dilampirkan.');
    }
    // T-08: cuti hamil/melahirkan paling lama MATERNITY_MAX_MONTHS bulan kalender (bawaan 3 bulan, Q-09), dihitung dari tanggal mulai.
    if (leaveType === 'MATERNITY') {
      const months = policy.MATERNITY_MAX_MONTHS ?? 3;
      const lastDay = D.addDays(D.addMonthsClamped(startDate, months), -1);
      if (endDate > lastDay) fail(422, 'MATERNITY_LIMIT', `Cuti hamil/melahirkan maksimal ${months} bulan, sehingga tanggal akhir paling lambat ${lastDay}.`);
    }
    if (leaveType === 'SICK' && today > D.addWorkingDays(endDate, policy.SICK_BACKDATE_MAX_WORKDAYS, holidays)) {
      fail(422, 'SICK_BACKDATE_LIMIT', 'Cuti sakit susulan diajukan paling lambat 3 hari kerja setelah kembali bekerja.');
    }
    if (leaveType === 'MENSTRUAL') {
      const month = startDate.slice(0, 7);
      const used = requests
        .filter((r) => r.leaveRequestId !== excludeId && r.employeeId === emp.employeeId && r.leaveType === 'MENSTRUAL' && ACTIVE.includes(r.status) && r.startDate.slice(0, 7) === month)
        .reduce((s, r) => s + r.workingDays, 0);
      if (endDate.slice(0, 7) !== month || used + wd > policy.MENSTRUAL_MAX_DAYS_PER_MONTH) {
        fail(422, 'MENSTRUAL_LIMIT', 'Cuti haid maksimal 2 hari per bulan.');
      }
    }
    const overlap = requests.some((r) => r.leaveRequestId !== excludeId && r.employeeId === emp.employeeId
      && BLOCKING.includes(r.status) && r.startDate <= endDate && r.endDate >= startDate);
    if (overlap) fail(409, 'DATE_OVERLAP', 'Tanggal cuti bertumpuk dengan pengajuan lain milik Anda (termasuk draf). Pilih tanggal lain atau ubah pengajuan yang sudah ada.');
    return wd;
  }

  // ALUR-5 Pengajuan dikirim ke persetujuan: status awal ditentukan peran pengaju dan jenis cuti (Q-08, Q-10).
  // Status awal saat dikirim: PENDING_COO; pengaju COO → PENDING_CEO; cuti CEO dan cuti haid → APPROVED.
  function sendForApproval(account, r) {
    let status = 'PENDING_COO';
    if (account.role === 'COO') status = 'PENDING_CEO';
    if (account.role === 'CEO' || r.leaveType === 'MENSTRUAL') status = 'APPROVED';
    r.status = status;
    r.submittedOn = clock.today();
    let ledgerEntryId = null;
    if (status === 'APPROVED' && r.leaveType === 'ANNUAL') ledgerEntryId = changeBalance(r.employeeId, yearOf(r.startDate), -r.workingDays, 'USAGE', r.leaveRequestId, account.userId);
    if (r.leaveType === 'MENSTRUAL') notify(userOfRole('COO'), r.leaveRequestId, 'MENSTRUAL_NOTICE');
    else if (status === 'PENDING_COO') notify(userOfRole('COO'), r.leaveRequestId, 'SUBMITTED');
    else if (status === 'PENDING_CEO') notify(userOfRole('CEO'), r.leaveRequestId, 'SUBMITTED');
    return ledgerEntryId;
  }

  // ---------- API-K04-03 ----------
  // ALUR-6 POST /api/v1/leave-requests: urutan ALUR-2 → ALUR-3 → ALUR-4 → simpan.
  // submit=false disimpan sebagai DRAFT; selain itu langsung dikirim (ALUR-5). Idempotency-Key mencegah pengajuan ganda.
  async function createLeaveRequest(account, body, idemKey) {
    const emp = await requesterOf(account);
    if (idemKey !== undefined) {
      if (!UUID_ANY.test(idemKey)) fail(400, 'VALIDATION_ERROR', 'Idempotency-Key harus berformat UUID.');
      const prev = requests.find((r) => r.employeeId === emp.employeeId && r.idempotencyKey === idemKey);
      if (prev) return [201, createdView(prev)];
    }
    const f = body || {};
    if (f.submit !== undefined && typeof f.submit !== 'boolean') fail(400, 'VALIDATION_ERROR', 'submit harus bernilai true atau false.');
    checkFields(f);
    const wd = checkRules(emp, f);
    const now = clock.nowIso();
    const r = {
      leaveRequestId: newId(), employeeId: emp.employeeId, leaveType: f.leaveType, startDate: f.startDate, endDate: f.endDate, workingDays: wd,
      reason: f.reason.trim(), attachmentIds: f.attachmentIds ?? [], status: 'DRAFT', idempotencyKey: idemKey ?? null,
      createdAt: now, updatedAt: now, cancelledAt: null, decisions: [],
    };
    requests.push(r);
    if (f.submit === false) {
      audit('LEAVE_DRAFT_CREATED', r, null, stateOf(r));
    } else {
      const ledgerEntryId = sendForApproval(account, r);
      audit(r.status === 'APPROVED' ? 'LEAVE_AUTO_APPROVED' : 'LEAVE_SUBMITTED', r, null, { ...stateOf(r), ledgerEntryId });
    }
    return [201, createdView(r)];
  }

  // ---------- API-K04-11: ubah draf ----------
  // ALUR-7 PATCH draf: hanya pemilik dan hanya selama DRAFT (selain itu 409); aturan ALUR-4 diperiksa ulang.
  async function updateDraft(account, id, body) {
    const r = findRequest(id);
    if (r.employeeId !== account.employeeId) forbid();
    if (r.status !== 'DRAFT') fail(409, 'INVALID_STATE', 'Pengajuan yang sudah dikirim tidak dapat diubah.');
    const patch = body || {};
    const unknown = Object.keys(patch).filter((k) => !EDITABLE.includes(k));
    if (unknown.length) fail(400, 'VALIDATION_ERROR', `Field berikut tidak dapat diubah: ${unknown.join(', ')}.`);
    if (Object.keys(patch).length === 0) fail(400, 'VALIDATION_ERROR', 'Tidak ada field yang diubah.');
    const merged = { leaveType: r.leaveType, startDate: r.startDate, endDate: r.endDate, reason: r.reason, attachmentIds: r.attachmentIds, ...patch };
    const emp = await requesterOf(account);
    checkFields(merged);
    const wd = checkRules(emp, merged, r.leaveRequestId);
    // Semua pemeriksaan lolos; baru sekarang data ditulis sehingga penolakan tidak meninggalkan perubahan sebagian.
    const before = stateOf(r);
    Object.assign(r, { leaveType: merged.leaveType, startDate: merged.startDate, endDate: merged.endDate, reason: merged.reason.trim(), attachmentIds: merged.attachmentIds, workingDays: wd, updatedAt: clock.nowIso() });
    audit('LEAVE_DRAFT_UPDATED', r, before, stateOf(r));
    return [200, detail(r)];
  }

  // ---------- API-K04-12: kirim draf ----------
  // ALUR-7b Kirim draf: aturan diperiksa ulang terhadap tanggal hari ini, sehingga draf lama tidak lolos aturan H-7.
  async function submitDraft(account, id) {
    const r = findRequest(id);
    if (r.employeeId !== account.employeeId) forbid();
    if (r.status !== 'DRAFT') fail(409, 'INVALID_STATE', 'Pengajuan ini sudah dikirim.');
    const emp = await requesterOf(account);
    const wd = checkRules(emp, r, r.leaveRequestId);
    const before = stateOf(r);
    r.workingDays = wd;
    r.updatedAt = clock.nowIso();
    const ledgerEntryId = sendForApproval(account, r);
    audit(r.status === 'APPROVED' ? 'LEAVE_AUTO_APPROVED' : 'LEAVE_SUBMITTED', r, before, { ...stateOf(r), ledgerEntryId });
    return [200, createdView(r)];
  }

  // ---------- API-K04-04 ----------
  // ALUR-8 Persetujuan dua tahap: hanya COO/CEO, tidak boleh memutus pengajuan sendiri (403),
  // harus sesuai tahapnya (409 INVALID_STATE). COO setuju → PENDING_CEO; CEO setuju → APPROVED dan saldo dipotong (ALUR-9).
  // Penolakan wajib beralasan (422 REASON_REQUIRED) dan status menjadi REJECTED.
  function decideLeaveRequest(account, id, body) {
    if (!['COO', 'CEO'].includes(account.role)) forbid();
    const { decision, reason } = body || {};
    if (!['APPROVE', 'REJECT'].includes(decision)) fail(400, 'VALIDATION_ERROR', 'decision harus APPROVE atau REJECT.');
    if (reason !== undefined && reason !== null && (typeof reason !== 'string' || reason.length > 500)) {
      fail(400, 'VALIDATION_ERROR', 'reason maksimal 500 karakter.');
    }
    const r = findRequest(id);
    if (r.employeeId === account.employeeId) forbid('Penyetuju tidak dapat memutus pengajuan miliknya sendiri.');
    const stage = account.role;
    if (r.status !== `PENDING_${stage}`) fail(409, 'INVALID_STATE', 'Pengajuan ini sudah diproses. Muat ulang halaman.');
    if (decision === 'REJECT' && (typeof reason !== 'string' || reason.trim() === '')) {
      fail(422, 'REASON_REQUIRED', 'Alasan penolakan wajib diisi.');
    }
    const year = yearOf(r.startDate);
    if (decision === 'APPROVE' && stage === 'CEO' && r.leaveType === 'ANNUAL') {
      const b = getBalance(r.employeeId, year);
      if (!b || b.remainingDays < r.workingDays) fail(422, 'INSUFFICIENT_BALANCE', 'Saldo pemohon tidak mencukupi. Pengajuan tidak dapat disetujui.');
    }
    const decidedAt = clock.nowIso();
    const cleanReason = decision === 'REJECT' ? reason.trim() : null;
    const before = stateOf(r);
    const approvalId = newId();
    r.decisions.push({ approvalId, stage, decision, approverUserId: account.userId, reason: cleanReason, decidedAt });
    if (decision === 'REJECT') r.status = 'REJECTED';
    else r.status = stage === 'COO' ? 'PENDING_CEO' : 'APPROVED';
    r.updatedAt = decidedAt;
    let ledgerEntryId = null;
    if (r.status === 'APPROVED' && r.leaveType === 'ANNUAL') ledgerEntryId = changeBalance(r.employeeId, year, -r.workingDays, 'USAGE', r.leaveRequestId, account.userId);
    audit(`LEAVE_${decision === 'REJECT' ? 'REJECTED' : 'APPROVED'}_${stage}`, r, before, { ...stateOf(r), approvalId, ledgerEntryId }, cleanReason);
    if (r.status === 'PENDING_CEO') notify(userOfRole('CEO'), r.leaveRequestId, 'SUBMITTED');
    else notify(userIdOf(r.employeeId), r.leaveRequestId, r.status);
    return [200, { leaveRequestId: r.leaveRequestId, status: r.status, stage, decidedBy: account.userId, decidedAt, reason: cleanReason }];
  }

  // ---------- API-K04-05 ----------
  // ALUR-10 Pembatalan oleh pemilik sebelum tanggal mulai; jika sudah APPROVED, saldo dikembalikan (REFUND).
  function cancelLeaveRequest(account, id) {
    const r = findRequest(id);
    if (r.employeeId !== account.employeeId) forbid();
    if (!BLOCKING.includes(r.status) || r.startDate <= clock.today()) {
      fail(409, 'INVALID_STATE', 'Pengajuan tidak dapat dibatalkan karena status sudah final atau tanggal mulai sudah lewat.');
    }
    const wasApproved = r.status === 'APPROVED';
    const before = stateOf(r);
    r.status = 'CANCELLED';
    r.cancelledAt = clock.nowIso();
    r.updatedAt = r.cancelledAt;
    let ledgerEntryId = null;
    if (wasApproved && r.leaveType === 'ANNUAL') ledgerEntryId = changeBalance(r.employeeId, yearOf(r.startDate), r.workingDays, 'REFUND', r.leaveRequestId, account.userId);
    audit('LEAVE_CANCELLED', r, before, { ...stateOf(r), ledgerEntryId });
    return [200, { leaveRequestId: r.leaveRequestId, status: r.status, cancelledAt: r.cancelledAt }];
  }

  // ---------- API-K04-07 ----------
  // ALUR-11 API untuk kelompok lain (Kelompok 3 kehadiran, Kelompok 5 payroll): daftar cuti APPROVED pada rentang tanggal.
  // workingDaysInRange ditambahkan atas masukan Kelompok 5 dan diuji bersama Kelompok 5 pada 9 November.
  async function getLeaveStatus(account, url) {
    if (!['SERVICE_F3', 'SERVICE_F5'].includes(account.role)) forbid();
    const employeeId = url.searchParams.get('employeeId');
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    if (!employeeId || !from || !to) fail(400, 'VALIDATION_ERROR', 'Parameter employeeId, from, dan to wajib diisi.');
    if (!EXTERNAL_ID.test(employeeId)) fail(400, 'INVALID_EMPLOYEE_ID', 'employeeId tidak valid. Gunakan ID dari referensi karyawan Kelompok 2, contoh EMP-001.');
    if (!D.isValidDate(from) || !D.isValidDate(to)) fail(400, 'VALIDATION_ERROR', 'Format tanggal harus YYYY-MM-DD.');
    if (to < from) fail(400, 'INVALID_DATE_RANGE', 'Tanggal to tidak boleh sebelum from.');
    if (D.daysInclusive(from, to) > policy.MAX_STATUS_RANGE_DAYS) {
      fail(400, 'RANGE_TOO_LONG', `Rentang tanggal maksimal ${policy.MAX_STATUS_RANGE_DAYS} hari, termasuk tanggal awal dan akhir.`);
    }
    if (!(await lookup(employeeId))) fail(404, 'EMPLOYEE_NOT_FOUND', 'Karyawan tidak ditemukan di referensi karyawan.');
    const items = requests
      .filter((r) => r.employeeId === employeeId && r.status === 'APPROVED' && r.startDate <= to && r.endDate >= from)
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .map((r) => ({
        leaveRequestId: r.leaveRequestId,
        leaveType: r.leaveType,
        startDate: r.startDate,
        endDate: r.endDate,
        workingDays: r.workingDays,
        workingDaysInRange: workingDays(r.startDate > from ? r.startDate : from, r.endDate < to ? r.endDate : to),
        status: r.status,
        paid: true,
        approvedAt: r.decisions.length ? r.decisions[r.decisions.length - 1].decidedAt : r.createdAt,
      }));
    return [200, { employeeId, items }];
  }

  // ---------- API-K04-09 ----------
  async function listBalanceLedger(account, employeeId, url) {
    if (!EXTERNAL_ID.test(employeeId)) fail(400, 'INVALID_EMPLOYEE_ID', 'employeeId tidak valid. Gunakan ID dari referensi karyawan Kelompok 2, contoh EMP-001.');
    if (account.employeeId !== employeeId && account.role !== 'HR') forbid();
    if (!(await lookup(employeeId))) fail(404, 'EMPLOYEE_NOT_FOUND', 'Karyawan tidak ditemukan di referensi karyawan.');
    const year = parseYear(url);
    const items = ledger.filter((e) => e.employeeId === employeeId && e.year === year)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ entryId, entryType, changeDays, leaveRequestId, reason, actorUserId, createdAt }) => ({ entryId, entryType, changeDays, leaveRequestId, reason, actorUserId: actorUserId ?? null, createdAt }));
    return [200, { employeeId, year, items }];
  }

  // ---------- API-K04-13: baca jejak audit ----------
  // ALUR-AUDIT-BACA Hanya HR, COO, dan CEO (selain itu 403). Filter: objectId, action, actorUserId, requestId, from, to (YYYY-MM-DD), limit.
  function listAuditEvents(account, url) {
    if (!AUDIT_READERS.includes(account.role)) forbid('Jejak audit hanya dapat dibuka oleh HR, COO, dan CEO.');
    const q = (k) => url.searchParams.get(k) || undefined;
    const objectId = q('objectId');
    if (objectId && !UUID_V7.test(objectId)) fail(400, 'VALIDATION_ERROR', 'objectId harus berformat UUID v7.');
    const from = q('from');
    const to = q('to');
    if ((from && !D.isValidDate(from)) || (to && !D.isValidDate(to))) fail(400, 'VALIDATION_ERROR', 'Format tanggal harus YYYY-MM-DD.');
    if (from && to && to < from) fail(400, 'INVALID_DATE_RANGE', 'Tanggal to tidak boleh sebelum from.');
    const limitRaw = q('limit');
    const limit = limitRaw === undefined ? 50 : Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail(400, 'VALIDATION_ERROR', 'limit harus bilangan 1-200.');
    const items = store.listAudit({
      objectId, action: q('action'), actorUserId: q('actorUserId'), requestId: q('requestId'),
      from: from ? `${from}T00:00:00Z` : undefined, to: to ? `${D.addDays(to, 1)}T00:00:00Z` : undefined, limit,
    });
    return [200, { items }];
  }

  // ---------- API-K04-10 ----------
  function listNotifications(account, url) {
    const unreadOnly = url.searchParams.get('unreadOnly') === 'true';
    const items = notifications.filter((n) => n.recipientUserId === account.userId && (!unreadOnly || n.readAt === null))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ notificationId, leaveRequestId, type, readAt, createdAt }) => ({ notificationId, leaveRequestId, type, readAt, createdAt }));
    return [200, { items }];
  }
  function markNotificationRead(account, id) {
    const n = notifications.find((x) => x.notificationId === id);
    if (!n) fail(404, 'NOTIFICATION_NOT_FOUND', 'Notifikasi tidak ditemukan.');
    if (n.recipientUserId !== account.userId) forbid();
    if (!n.readAt) n.readAt = clock.nowIso();
    return [200, { notificationId: n.notificationId, readAt: n.readAt }];
  }

  // ---------- router ----------
  // ALUR-0 Daftar seluruh endpoint API F-4: metode HTTP, pola alamat, dan fungsi yang menangani.
  // Kontrak lengkapnya ada di openapi/openapi.yaml (versi 1.3.0).
  const routes = [
    ['GET', /^\/api\/v1\/leave-balances\/([^/]+)$/, (a, m, url) => getLeaveBalance(a, m[1], url)],
    ['GET', /^\/api\/v1\/leave-balances\/([^/]+)\/ledger$/, (a, m, url) => listBalanceLedger(a, m[1], url)],
    ['GET', /^\/api\/v1\/leave-requests$/, (a, m, url) => listLeaveRequests(a, url)],
    ['POST', /^\/api\/v1\/leave-requests$/, (a, m, url, body, req) => createLeaveRequest(a, body, req.headers['idempotency-key'])],
    ['GET', /^\/api\/v1\/leave-requests\/([^/]+)$/, (a, m) => getLeaveRequest(a, m[1])],
    ['PATCH', /^\/api\/v1\/leave-requests\/([^/]+)$/, (a, m, url, body) => updateDraft(a, m[1], body)],
    ['POST', /^\/api\/v1\/leave-requests\/([^/]+)\/submit$/, (a, m) => submitDraft(a, m[1])],
    ['POST', /^\/api\/v1\/leave-requests\/([^/]+)\/decisions$/, (a, m, url, body) => decideLeaveRequest(a, m[1], body)],
    ['POST', /^\/api\/v1\/leave-requests\/([^/]+)\/cancel$/, (a, m) => cancelLeaveRequest(a, m[1])],
    ['GET', /^\/api\/v1\/leave-status$/, (a, m, url) => getLeaveStatus(a, url)],
    ['GET', /^\/api\/v1\/leave-notifications$/, (a, m, url) => listNotifications(a, url)],
    ['POST', /^\/api\/v1\/leave-notifications\/([^/]+)\/read$/, (a, m) => markNotificationRead(a, m[1])],
    ['GET', /^\/api\/v1\/audit-events$/, (a, m, url) => listAuditEvents(a, url)],
  ];

  function send(res, status, body, requestId) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'X-Request-Id': requestId });
    res.end(JSON.stringify(body));
  }

  // Data bisnis di memori yang disalin sebelum permintaan diproses, untuk dipulihkan bila penyimpanan gagal.
  const snapshot = () => structuredClone({ requests, balances, ledger, notifications });
  function restore(snap) {
    requests.splice(0, requests.length, ...snap.requests);
    balances.splice(0, balances.length, ...snap.balances);
    ledger.splice(0, ledger.length, ...snap.ledger);
    notifications.splice(0, notifications.length, ...snap.notifications);
  }

  // Permintaan API diproses satu per satu agar salinan sebelum/sesudah dan transaksi tidak saling bertumpuk.
  let queue = Promise.resolve();
  const serial = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  async function handleApi(req, url, requestId) {
    const route = routes.find(([method, re]) => method === req.method && re.test(url.pathname));
    if (!route) fail(404, 'NOT_FOUND', 'Endpoint tidak ditemukan.');
    const account = await authenticator.authenticate(req);
    // JWT dari login Kelompok 1 diteruskan ke F-2; token uji seed dan token layanan tidak diteruskan.
    const userJwt = authenticator.mode === 'f1' && !String(account.role).startsWith('SERVICE_')
      ? (req.headers.authorization || '').replace(/^Bearer /, '') : null;
    const body = ['POST', 'PATCH'].includes(req.method) ? await readBody(req) : undefined;
    return serial(async () => {
      const before = snapshot();
      const beforeJson = JSON.stringify(before);
      ctx = { requestId, actor: null, events: [], userJwt };
      try {
        expireDue();
        ctx.actor = account;
        const result = await route[2](account, url.pathname.match(route[1]), url, body, req);
        // ALUR-TRANSAKSI Perubahan data dan auditnya disimpan bersama; bila gagal, memori dan basis data kembali ke kondisi awal.
        if (ctx.events.length || JSON.stringify({ requests, balances, ledger, notifications }) !== beforeJson) {
          try {
            store.save({ requests, balances, ledger, notifications }, ctx.events, { failAudit: auditFails() });
          } catch (err) {
            restore(before);
            if (err instanceof AuditWriteError) fail(500, 'AUDIT_WRITE_FAILED', 'Perubahan dibatalkan karena jejak audit gagal disimpan. Tidak ada data yang berubah, silakan coba lagi.');
            throw err;
          }
        }
        return result;
      } catch (err) {
        // Penolakan (4xx) terjadi sebelum data ditulis, tetapi expireDue mungkin sudah mengubah memori: pulihkan juga.
        if (JSON.stringify({ requests, balances, ledger, notifications }) !== beforeJson) restore(before);
        throw err;
      } finally {
        ctx = null;
      }
    });
  }

  async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const incoming = req.headers['x-request-id'];
    const requestId = typeof incoming === 'string' && REQUEST_ID.test(incoming) ? incoming : uuidv7(Date.now()); // jam nyata, tidak memajukan jam demo
    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        return send(res, 200, {
          status: 'ok', service: 'f4-cuti', version: SERVICE_VERSION, today: clock.today(), employeeSource: directory.mode, employeeAuth: directory.authMode || null, authSource: authenticator.mode,
          storage: store.file === ':memory:' ? 'memory' : 'sqlite', auditFailureSimulation: auditFails(),
        }, requestId);
      }
      if (req.method === 'GET' && url.pathname === '/openapi.yaml') {
        res.writeHead(200, { 'Content-Type': 'application/yaml; charset=utf-8', 'X-Request-Id': requestId });
        return res.end(fs.readFileSync(OPENAPI_FILE));
      }
      const [status, payload] = await handleApi(req, url, requestId);
      return send(res, status, payload, requestId);
    } catch (err) {
      // ALUR-GALAT Semua galat dikirim dengan bentuk yang sama { code, message } sesuai kontrak, beserta header X-Request-Id.
      // 503 REFERENCE_UNAVAILABLE berasal dari adapter Kelompok 2; 500 AUDIT_WRITE_FAILED dari kegagalan audit; galat lain → 500 INTERNAL_ERROR.
      if (err instanceof ApiError || err instanceof AuthError || err.code === 'REFERENCE_UNAVAILABLE') return send(res, err.status, { code: err.code, message: err.message }, requestId);
      console.error(err);
      return send(res, 500, { code: 'INTERNAL_ERROR', message: 'Terjadi kesalahan pada server.' }, requestId);
    }
  }
  // Menutup basis data SQLite. Di Windows berkas basis data yang masih terbuka tidak dapat dihapus (EPERM),
  // sehingga uji yang memakai berkas sementara (AU-04, AU-05) harus menutupnya sebelum membersihkan folder.
  handler.close = () => store.close();
  return handler;
}

module.exports = { createApp };
