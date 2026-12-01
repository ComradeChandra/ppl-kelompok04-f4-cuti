'use strict';
// Uji minggu 9 bagian audit (Chandra): AU-01 s.d. AU-06 dan T-08 pada layanan yang benar-benar dijalankan sebagai proses
// (npm start), termasuk menghentikan lalu menjalankan ulang proses untuk AU-04 dan menyalakan saklar kegagalan audit untuk AU-05.
// Mode mock: referensi karyawan dari seed, token uji seed, tanggal demo 2026-11-09, basis data SQLite sementara.
// Hasil: bukti/p9-audit-log.txt dan bukti/p9-audit-responses.json. Pemakaian: npm run uji:p9
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const DATA_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'f4-p9-')), 'f4-cuti.db');
const T = { nadia: 'token-uji-karyawan', sinta: 'token-uji-karyawan-2', coo: 'token-uji-coo', ceo: 'token-uji-ceo', hr: 'token-uji-hr', f5: 'token-uji-f5' };
const NADIA_PENDING = '0192f1b2-3c4d-7e5f-9a6b-7c8d9e0f1a2b';
const ATT = ['0192f1e0-1111-7222-8333-444455556666'];
const lines = [];
const responses = [];
const sum = { sesuai: 0, tidak: 0 };
const log = (s = '') => { lines.push(s); console.log(s); };
const bar = (t) => { log('='.repeat(78)); log(t); log('='.repeat(78)); log(); };
const mask = (t) => (t ? `${t.slice(0, 12)}***` : '-');
const sha = () => { try { return cp.execSync('git rev-parse HEAD', { cwd: ROOT }).toString().trim(); } catch { return '(bukan repositori git)'; } };

let proc = null;
let base = null;
async function start(label, extraArgs = []) {
  const env = { ...process.env, PORT: '0', DATA_FILE, DEMO_TODAY: '2026-11-09', EMPLOYEE_SOURCE: 'seed', SIMULATE_AUDIT_FAILURE: 'false' };
  proc = cp.spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js', ...extraArgs], { cwd: ROOT, env });
  base = await new Promise((resolve, reject) => {
    let out = '';
    proc.stdout.on('data', (d) => {
      out += d;
      const m = out.match(/http:\/\/localhost:(\d+)/);
      if (m) resolve(`http://127.0.0.1:${m[1]}`);
    });
    proc.on('exit', (c) => reject(new Error(`layanan berhenti (kode ${c}): ${out}`)));
  });
  log(`>>> ${label}: proses layanan dijalankan (pid ${proc.pid}${extraArgs.length ? `, argumen ${extraArgs.join(' ')}` : ''})`);
  log();
}
async function stop(label) {
  const p = proc;
  await new Promise((r) => { p.once('exit', r); p.kill(); });
  log(`>>> ${label}: proses layanan dihentikan (pid ${p.pid})`);
  log();
}

async function call(no, title, method, url, token, body, expect, requestId) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(requestId ? { 'X-Request-Id': requestId } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  const rid = res.headers.get('x-request-id');
  responses.push({ no, method, url, status: res.status, requestId: rid, body: json });
  log(`[${no}] ${title}`);
  log(`    ${method} ${url}  (token: ${mask(token)}${requestId ? `, X-Request-Id: ${requestId}` : ''})`);
  if (body) log(`    body: ${JSON.stringify(body)}`);
  if (expect !== undefined) {
    const ok = res.status === expect;
    sum[ok ? 'sesuai' : 'tidak'] += 1;
    if (!ok) process.exitCode = 1;
    log(`    → HTTP ${res.status} ${ok ? '(sesuai harapan)' : `(TIDAK SESUAI: diharapkan ${expect})`}; X-Request-Id respons: ${rid}`);
  } else {
    log(`    → HTTP ${res.status}; X-Request-Id respons: ${rid}`);
  }
  log(`    ${JSON.stringify(json)}`);
  log();
  return { status: res.status, body: json, requestId: rid };
}
function check(no, title, cond, actual) {
  sum[cond ? 'sesuai' : 'tidak'] += 1;
  if (!cond) process.exitCode = 1;
  log(`[${no}] PERIKSA: ${title} → ${cond ? 'SESUAI' : 'TIDAK SESUAI'}`);
  if (actual !== undefined) log(`    nilai aktual: ${JSON.stringify(actual)}`);
  log();
}
const audit = (no, id) => call(no, `Baca audit objek ${id} (HR)`, 'GET', `/api/v1/audit-events?objectId=${id}`, T.hr);

async function main() {
  bar('UJI MINGGU 9 F-4 (BAGIAN AUDIT): AU-01 s.d. AU-06, BUG-01, BUG-02, T-08');
  log(`Versi kode    : ${sha()} (package.json ${require('../package.json').version})`);
  log(`Node.js       : ${process.version}`);
  log(`Waktu uji     : ${new Date().toISOString()} (UTC)`);
  log('Mode          : MOCK. Referensi karyawan dari seed, token uji seed (pengganti Kelompok 1), tanggal demo 2026-11-09.');
  log(`Penyimpanan   : SQLite sementara ${path.basename(DATA_FILE)} (dibuat baru dari seed pada awal uji).`);
  log('Token disamarkan (12 karakter pertama + ***). Semua data fiktif.');
  log();

  await start('Sesi 1');
  bar('AU-01 Keputusan COO lalu CEO tercatat lengkap');
  await call('AU-01a', 'Sebelum: pengajuan Nadia', 'GET', `/api/v1/leave-requests/${NADIA_PENDING}`, T.nadia, undefined, 200);
  await call('AU-01b', 'Sebelum: saldo Nadia', 'GET', '/api/v1/leave-balances/EMP-001?year=2026', T.nadia, undefined, 200);
  await call('AU-01c', 'COO menyetujui', 'POST', `/api/v1/leave-requests/${NADIA_PENDING}/decisions`, T.coo, { decision: 'APPROVE' }, 200, 'P9-AU01-COO');
  const ceo = await call('AU-01d', 'CEO menyetujui (tanpa X-Request-Id: layanan membuatkan)', 'POST', `/api/v1/leave-requests/${NADIA_PENDING}/decisions`, T.ceo, { decision: 'APPROVE' }, 200);
  const a1 = await audit('AU-01e', NADIA_PENDING);
  const [evCeo, evCoo] = a1.body.items;
  check('AU-01f', 'Dua catatan: LEAVE_APPROVED_COO oleh COO dan LEAVE_APPROVED_CEO oleh CEO, masing-masing punya eventId',
    a1.body.items.length === 2 && evCoo.action === 'LEAVE_APPROVED_COO' && evCoo.actorRole === 'COO' && evCeo.action === 'LEAVE_APPROVED_CEO' && evCeo.actorRole === 'CEO' && evCoo.eventId && evCeo.eventId,
    a1.body.items.map((e) => [e.eventId, e.action, e.actorRole, e.actorUserId]));
  check('AU-01g', 'Sebelum/sesudah: PENDING_COO → PENDING_CEO → APPROVED, saldo sisa 9 → 6',
    evCoo.before.status === 'PENDING_COO' && evCoo.after.status === 'PENDING_CEO' && evCeo.after.status === 'APPROVED' && evCeo.before.remainingDays === 9 && evCeo.after.remainingDays === 6,
    { coo: [evCoo.before.status, evCoo.after.status], ceo: [evCeo.before.status, evCeo.after.status, evCeo.before.remainingDays, evCeo.after.remainingDays] });
  check('AU-01h', 'Korelasi: requestId audit sama dengan X-Request-Id permintaan', evCoo.requestId === 'P9-AU01-COO' && evCeo.requestId === ceo.requestId, [evCoo.requestId, evCeo.requestId]);
  const l1 = await call('AU-01i', 'Riwayat saldo Nadia (BUG-02: pelaku tampil)', 'GET', '/api/v1/leave-balances/EMP-001/ledger?year=2026', T.nadia, undefined, 200);
  check('AU-01j', 'Ledger USAGE -3 dengan actorUserId CEO dan entryId sama dengan ledgerEntryId di audit',
    l1.body.items[0].entryType === 'USAGE' && l1.body.items[0].changeDays === -3 && l1.body.items[0].actorUserId === evCeo.actorUserId && evCeo.after.ledgerEntryId === l1.body.items[0].entryId,
    l1.body.items[0]);

  bar('AU-02 Pembatalan cuti yang sudah disetujui');
  await call('AU-02a', 'Karyawan lain mencoba membatalkan', 'POST', `/api/v1/leave-requests/${NADIA_PENDING}/cancel`, T.sinta, undefined, 403);
  await call('AU-02b', 'Nadia membatalkan', 'POST', `/api/v1/leave-requests/${NADIA_PENDING}/cancel`, T.nadia, undefined, 200, 'P9-AU02-BATAL');
  const a2 = await audit('AU-02c', NADIA_PENDING);
  const evCancel = a2.body.items[0];
  check('AU-02d', 'LEAVE_CANCELLED oleh Nadia (EMPLOYEE), APPROVED → CANCELLED, saldo 6 → 9, requestId P9-AU02-BATAL',
    evCancel.action === 'LEAVE_CANCELLED' && evCancel.actorRole === 'EMPLOYEE' && evCancel.before.status === 'APPROVED' && evCancel.after.status === 'CANCELLED'
    && evCancel.before.remainingDays === 6 && evCancel.after.remainingDays === 9 && evCancel.requestId === 'P9-AU02-BATAL', evCancel);

  bar('AU-03 Tindakan tanpa izin atau transisi tidak sah');
  const sinta = await call('AU-03a', 'Sinta mengajukan cuti tahunan 30 Nov', 'POST', '/api/v1/leave-requests', T.sinta, { leaveType: 'ANNUAL', startDate: '2026-11-30', endDate: '2026-11-30', reason: 'Urusan keluarga' }, 201);
  const sid = sinta.body.leaveRequestId;
  await call('AU-03b', 'Karyawan memutus pengajuan', 'POST', `/api/v1/leave-requests/${sid}/decisions`, T.nadia, { decision: 'APPROVE' }, 403);
  await call('AU-03c', 'COO menolak tanpa alasan', 'POST', `/api/v1/leave-requests/${sid}/decisions`, T.coo, { decision: 'REJECT' }, 422);
  await call('AU-03d', 'CEO memutus saat masih PENDING_COO', 'POST', `/api/v1/leave-requests/${sid}/decisions`, T.ceo, { decision: 'APPROVE' }, 409);
  const a3 = await audit('AU-03e', sid);
  check('AU-03f', 'Hanya ada LEAVE_SUBMITTED; tidak ada catatan keputusan palsu dari tindakan yang ditolak', a3.body.items.length === 1 && a3.body.items[0].action === 'LEAVE_SUBMITTED', a3.body.items.map((e) => e.action));

  bar('Hak akses audit');
  await call('AKS-1', 'Karyawan membaca audit', 'GET', '/api/v1/audit-events', T.nadia, undefined, 403);
  await call('AKS-2', 'Layanan F-5 membaca audit', 'GET', '/api/v1/audit-events', T.f5, undefined, 403);
  await call('AKS-3', 'COO membaca audit', 'GET', '/api/v1/audit-events?limit=5', T.coo, undefined, 200);
  await call('AKS-4', 'HR mencoba menghapus audit', 'DELETE', '/api/v1/audit-events', T.hr, undefined, 404);
  await stop('Sesi 1');

  bar('AU-04 Audit dan data tetap ada setelah layanan dijalankan ulang (BUG-01)');
  await start('Sesi 2 (restart, berkas basis data sama)');
  const r4 = await call('AU-04a', 'Pengajuan Nadia setelah restart', 'GET', `/api/v1/leave-requests/${NADIA_PENDING}`, T.nadia, undefined, 200);
  const a4 = await audit('AU-04b', NADIA_PENDING);
  const l4 = await call('AU-04c', 'Riwayat saldo Nadia setelah restart', 'GET', '/api/v1/leave-balances/EMP-001/ledger?year=2026', T.nadia, undefined, 200);
  check('AU-04d', 'Status CANCELLED, 2 keputusan, 3 catatan audit, ledger memuat USAGE dan REFUND baru',
    r4.body.status === 'CANCELLED' && r4.body.decisions.length === 2 && a4.body.items.length === 3 && l4.body.items[0].entryType === 'REFUND' && l4.body.items[1].entryType === 'USAGE',
    { status: r4.body.status, keputusan: r4.body.decisions.length, audit: a4.body.items.map((e) => e.action), ledger: l4.body.items.map((e) => `${e.entryType} ${e.changeDays}`) });
  check('AU-04e', 'eventId sebelum dan sesudah restart sama', a4.body.items[2].eventId === evCoo.eventId && a4.body.items[1].eventId === evCeo.eventId);
  await call('AU-04f', 'Karyawan tetap tidak boleh membaca audit setelah restart', 'GET', `/api/v1/audit-events?objectId=${NADIA_PENDING}`, T.nadia, undefined, 403);
  await stop('Sesi 2');

  bar('AU-05 Kegagalan penulisan audit disimulasikan');
  await start('Sesi 3 (saklar --simulate-audit-failure)', ['--simulate-audit-failure']);
  await call('AU-05a', 'Kesehatan layanan menunjukkan simulasi aktif', 'GET', '/health', undefined, undefined, 200);
  const before5 = await audit('AU-05b', sid);
  await call('AU-05c', 'COO menyetujui pengajuan Sinta saat audit gagal', 'POST', `/api/v1/leave-requests/${sid}/decisions`, T.coo, { decision: 'APPROVE' }, 500, 'P9-AU05-GAGAL');
  const r5 = await call('AU-05d', 'Pengajuan Sinta sesudah kegagalan', 'GET', `/api/v1/leave-requests/${sid}`, T.sinta, undefined, 200);
  const after5 = await audit('AU-05e', sid);
  check('AU-05f', 'Rollback: status tetap PENDING_COO, keputusan 0, jumlah audit tidak bertambah', r5.body.status === 'PENDING_COO' && r5.body.decisions.length === 0 && after5.body.items.length === before5.body.items.length,
    { status: r5.body.status, keputusan: r5.body.decisions.length, auditSebelum: before5.body.items.length, auditSesudah: after5.body.items.length });
  await stop('Sesi 3');
  await start('Sesi 4 (simulasi dimatikan, berkas basis data sama)');
  const r5b = await call('AU-05g', 'Basis data setelah restart: pengajuan Sinta', 'GET', `/api/v1/leave-requests/${sid}`, T.sinta, undefined, 200);
  check('AU-05h', 'Basis data juga tidak berubah (bukan hanya memori)', r5b.body.status === 'PENDING_COO' && r5b.body.decisions.length === 0, r5b.body.status);
  await call('AU-05i', 'COO menyetujui ulang setelah pemulihan', 'POST', `/api/v1/leave-requests/${sid}/decisions`, T.coo, { decision: 'APPROVE' }, 200, 'P9-AU05-PULIH');

  bar('AU-06 Permintaan diulang');
  await call('AU-06a', 'COO mengirim keputusan yang sama lagi', 'POST', `/api/v1/leave-requests/${sid}/decisions`, T.coo, { decision: 'APPROVE' }, 409, 'P9-AU06-ULANG');
  const a6 = await audit('AU-06b', sid);
  check('AU-06c', 'Hanya satu LEAVE_APPROVED_COO (dari P9-AU05-PULIH); kiriman ulang tidak menambah audit',
    a6.body.items.filter((e) => e.action === 'LEAVE_APPROVED_COO').length === 1 && a6.body.items[0].requestId === 'P9-AU05-PULIH', a6.body.items.map((e) => `${e.action} ${e.requestId}`));

  bar('T-08 / BUG-04 Batas cuti hamil/melahirkan 3 bulan (Q-09)');
  const mat = (endDate) => ({ leaveType: 'MATERNITY', startDate: '2027-01-04', endDate, reason: 'Cuti melahirkan', attachmentIds: ATT });
  await call('T08-a', 'Satu tahun (kasus temuan UTS)', 'POST', '/api/v1/leave-requests', T.sinta, mat('2027-12-31'), 422);
  await call('T08-b', 'Lebih satu hari dari 3 bulan', 'POST', '/api/v1/leave-requests', T.sinta, mat('2027-04-04'), 422);
  await call('T08-c', 'Tepat 3 bulan (4 Jan s.d. 3 Apr 2027)', 'POST', '/api/v1/leave-requests', T.sinta, mat('2027-04-03'), 201);
  await stop('Sesi 4');

  bar('RINGKASAN');
  log(`Pemeriksaan sesuai: ${sum.sesuai} | tidak sesuai: ${sum.tidak}`);
  fs.writeFileSync(path.join(ROOT, 'bukti', 'p9-audit-log.txt'), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(ROOT, 'bukti', 'p9-audit-responses.json'), `${JSON.stringify(responses, null, 2)}\n`);
  console.log('\nLog uji disimpan di bukti/p9-audit-log.txt');
  fs.rmSync(path.dirname(DATA_FILE), { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err);
  if (proc) proc.kill();
  process.exit(1);
});
