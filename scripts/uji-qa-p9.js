'use strict';
// Uji ulang QA minggu 9 (Silma): memeriksa ulang TC-01 s.d. TC-09, AU-01 s.d. AU-06, dan BUG-01 s.d. BUG-04
// pada versi yang sedang diperiksa. Skrip ini ditulis terpisah dari uji-p9.js agar menjadi pemeriksaan kedua.
// Setiap kelompok uji memakai layanan baru dari seed dengan tanggal demo 2026-11-09 (mode mock),
// sehingga hasilnya dapat diulang. Hasil ditulis ke bukti/p9-qa-log.txt dan bukti/p9-qa-responses.json.
// Pemakaian: node scripts/uji-qa-p9.js
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { startServer, IDS } = require('../test/helpers');

const ROOT = path.join(__dirname, '..');
const lines = [];
const responses = [];
const sum = { lulus: 0, gagal: 0, observasi: 0, bugTerbuka: 0, bugTidak: 0 };
const log = (s = '') => { lines.push(s); console.log(s); };
const T = { nadia: 'token-uji-karyawan', sinta: 'token-uji-karyawan-2', coo: 'token-uji-coo', ceo: 'token-uji-ceo' };
const ATT = ['0192f1b0-1d2e-7f30-8a4b-5c6d7e8f9a0b']; // ID lampiran fiktif (unggah lampiran belum ada)
const annual = (a, b) => ({ leaveType: 'ANNUAL', startDate: a, endDate: b, reason: 'Urusan keluarga' });
const dec = (id) => `/api/v1/leave-requests/${id}/decisions`;
const bar = (t) => { log('='.repeat(78)); log(t); log('='.repeat(78)); log(); };

async function step(s, no, title, method, url, token, body, expect) {
  const res = await s.call(method, url, token, body);
  const ok = res.status === expect;
  responses.push({ no, method, url, status: res.status, body: res.body });
  log(`[${no}] ${title}`);
  log(`    ${method} ${url}  (token: ${token ? `${token.slice(0, 12)}***` : '-'})`);
  if (body) log(`    body: ${JSON.stringify(body)}`);
  if (ok) { sum.lulus += 1; log(`    → HTTP ${res.status} (sesuai harapan)`); } else { sum.gagal += 1; process.exitCode = 1; log(`    → HTTP ${res.status} (GAGAL: diharapkan ${expect})`); }
  log(`    ${JSON.stringify(res.body)}`);
  log();
  return res;
}
function check(no, title, cond, actual) {
  if (cond) sum.lulus += 1; else { sum.gagal += 1; process.exitCode = 1; }
  log(`[${no}] PERIKSA: ${title} → ${cond ? 'SESUAI' : 'TIDAK SESUAI'}`);
  if (actual !== undefined) log(`    nilai aktual: ${JSON.stringify(actual)}`);
  log();
}
// Pemeriksaan temuan terbuka: tidak memengaruhi kode keluar.
function bug(no, title, reproduced, actual) {
  if (reproduced) sum.bugTerbuka += 1; else sum.bugTidak += 1;
  log(`[${no}] ${title} → ${reproduced ? 'TEREPRODUKSI (masih terbuka)' : 'TIDAK TEREPRODUKSI (kemungkinan sudah diperbaiki, verifikasi manual)'}`);
  if (actual !== undefined) log(`    nilai aktual: ${JSON.stringify(actual)}`);
  log();
}
function obs(no, text, actual) {
  sum.observasi += 1;
  log(`[${no}] OBSERVASI: ${text}`);
  if (actual !== undefined) log(`    nilai aktual: ${JSON.stringify(actual)}`);
  log();
}
const bal = async (s, token, emp) => (await s.call('GET', `/api/v1/leave-balances/${emp}`, token)).body;
const mine = async (s, token) => (await s.call('GET', '/api/v1/leave-requests?scope=mine', token)).body.items;
const ledger = async (s, token, emp) => (await s.call('GET', `/api/v1/leave-balances/${emp}/ledger`, token)).body.items;
const detail = async (s, token, id) => (await s.call('GET', `/api/v1/leave-requests/${id}`, token)).body;

async function br01() {
  bar('BR-01 Tenggat H-7 hari kerja (TC-01 s.d. TC-03), karyawan Sinta EMP-003, hari ini Senin 2026-11-09');
  const s = await startServer('2026-11-09');
  const n0 = (await mine(s, T.sinta)).length;
  await step(s, 'TC-01', 'Berhasil: cuti tahunan 30 Nov (lebih dari H-7)', 'POST', '/api/v1/leave-requests', T.sinta, annual('2026-11-30', '2026-11-30'), 201);
  await step(s, 'TC-02', 'Ditolak: mulai 11 Nov (2 hari kerja dari hari ini)', 'POST', '/api/v1/leave-requests', T.sinta, annual('2026-11-11', '2026-11-11'), 422);
  check('TC-02a', 'penolakan tidak menyimpan data', (await mine(s, T.sinta)).length === n0 + 1, { awal: n0, sekarang: (await mine(s, T.sinta)).length });
  await step(s, 'TC-03a', 'Batas: mulai 17 Nov (6 hari kerja) ditolak', 'POST', '/api/v1/leave-requests', T.sinta, annual('2026-11-17', '2026-11-17'), 422);
  await step(s, 'TC-03b', 'Batas: mulai 18 Nov (tepat 7 hari kerja) diterima', 'POST', '/api/v1/leave-requests', T.sinta, annual('2026-11-18', '2026-11-18'), 201);
  check('TC-03c', 'jumlah pengajuan bertambah hanya dari yang diterima (TC-01 dan TC-03b)', (await mine(s, T.sinta)).length === n0 + 2, { awal: n0, sekarang: (await mine(s, T.sinta)).length });
  await s.close();
}

async function br02() {
  bar('BR-02 Saldo dapat diajukan (TC-04 s.d. TC-06)');
  let s = await startServer('2026-11-09');
  await step(s, 'TC-04', 'Berhasil: Sinta (saldo 12) mengajukan 2 hari kerja (30 Nov sampai 1 Des)', 'POST', '/api/v1/leave-requests', T.sinta, annual('2026-11-30', '2026-12-01'), 201);
  await s.close();
  s = await startServer('2026-11-09');
  const b0 = await bal(s, T.nadia, 'EMP-001');
  check('TC-05-awal', 'prasyarat Nadia: sisa 9, menunggu 3, dapat diajukan 6', b0.remainingDays === 9 && b0.pendingDays === 3 && b0.availableDays === 6, { remainingDays: b0.remainingDays, pendingDays: b0.pendingDays, availableDays: b0.availableDays });
  await step(s, 'TC-05', 'Ditolak: Nadia mengajukan 7 hari kerja (1 sampai 9 Des), dapat diajukan hanya 6', 'POST', '/api/v1/leave-requests', T.nadia, annual('2026-12-01', '2026-12-09'), 422);
  const b1 = await bal(s, T.nadia, 'EMP-001');
  check('TC-05a', 'saldo tidak berubah setelah penolakan', b1.remainingDays === 9 && b1.availableDays === 6, { remainingDays: b1.remainingDays, availableDays: b1.availableDays });
  await s.close();
  s = await startServer('2026-11-09');
  await step(s, 'TC-06a', 'Batas: Nadia mengajukan tepat 6 hari kerja (1 sampai 8 Des), sama dengan saldo dapat diajukan', 'POST', '/api/v1/leave-requests', T.nadia, annual('2026-12-01', '2026-12-08'), 201);
  const b2 = await bal(s, T.nadia, 'EMP-001');
  check('TC-06b', 'dapat diajukan menjadi 0 tanpa memotong sisa (sisa tetap 9)', b2.availableDays === 0 && b2.remainingDays === 9, { availableDays: b2.availableDays, remainingDays: b2.remainingDays });
  await step(s, 'TC-06c', 'Batas: tambah 1 hari kerja (10 Des) ditolak', 'POST', '/api/v1/leave-requests', T.nadia, annual('2026-12-10', '2026-12-10'), 422);
  await s.close();
}

async function br03() {
  bar('BR-03 Persetujuan berurutan dan hak akses (TC-07 s.d. TC-09) + pemeriksaan audit (AU-01 s.d. AU-06)');
  let s = await startServer('2026-11-09');
  const id = IDS.nadiaPending;
  log('Prasyarat: pengajuan seed Nadia 16-18 Nov, PENDING_COO, saldo sisa 9.');
  log();
  await step(s, 'TC-08a', 'Ditolak: karyawan EMP-003 mencoba menyetujui', 'POST', dec(id), T.sinta, { decision: 'APPROVE' }, 403);
  await step(s, 'TC-08b', 'Ditolak: COO menolak tanpa alasan', 'POST', dec(id), T.coo, { decision: 'REJECT' }, 422);
  let d = await detail(s, T.nadia, id);
  let b = await bal(s, T.nadia, 'EMP-001');
  check('AU-03', 'data tetap: status PENDING_COO, keputusan 0, sisa 9, tidak ada audit sukses palsu', d.status === 'PENDING_COO' && d.decisions.length === 0 && b.remainingDays === 9, { status: d.status, keputusan: d.decisions.length, sisa: b.remainingDays });
  await step(s, 'TC-09a', 'Batas: CEO memutus saat masih PENDING_COO', 'POST', dec(id), T.ceo, { decision: 'APPROVE' }, 409);
  await step(s, 'TC-07a', 'Berhasil: COO menyetujui', 'POST', dec(id), T.coo, { decision: 'APPROVE' }, 200);
  await step(s, 'TC-07b', 'Berhasil: CEO menyetujui', 'POST', dec(id), T.ceo, { decision: 'APPROVE' }, 200);
  d = await detail(s, T.nadia, id);
  b = await bal(s, T.nadia, 'EMP-001');
  let led = await ledger(s, T.nadia, 'EMP-001');
  const usage = led.find((e) => e.entryType === 'USAGE' && e.leaveRequestId === id);
  check('TC-07c', 'status APPROVED, saldo 9 → 6 (terpakai 6), 2 keputusan, ledger USAGE -3 untuk pengajuan yang sama', d.status === 'APPROVED' && b.remainingDays === 6 && b.usedDays === 6 && d.decisions.length === 2 && usage && usage.changeDays === -3, { status: d.status, sisa: b.remainingDays, terpakai: b.usedDays, keputusan: d.decisions.length, usage: usage && usage.changeDays });
  // AU-01: aktor, objek, waktu
  check('AU-01a', 'keputusan memuat tahap, keputusan, dan waktu (decidedAt RFC 3339 UTC)', d.decisions.every((x) => x.stage && x.decision && /Z$/.test(x.decidedAt)), d.decisions.map((x) => `${x.stage}:${x.decision}@${x.decidedAt}`));
  obs('AU-01b', 'pelaku (approverUserId) disimpan di layanan tetapi TIDAK dikembalikan oleh GET detail pengajuan; tidak ada eventId maupun requestId', { fieldKeputusan: Object.keys(d.decisions[0] || {}), fieldLedger: Object.keys(usage || {}) });
  await step(s, 'TC-09b', 'Batas/AU-06: COO memutus ulang setelah APPROVED', 'POST', dec(id), T.coo, { decision: 'APPROVE' }, 409);
  d = await detail(s, T.nadia, id);
  b = await bal(s, T.nadia, 'EMP-001');
  check('AU-06', 'kirim ulang tidak mengubah data: keputusan tetap 2, sisa tetap 6', d.decisions.length === 2 && b.remainingDays === 6, { keputusan: d.decisions.length, sisa: b.remainingDays });
  // AU-02: perubahan penting kedua = pembatalan
  await step(s, 'AU-02a', 'Pembatalan oleh karyawan lain (EMP-003) ditolak', 'POST', `/api/v1/leave-requests/${id}/cancel`, T.sinta, null, 403);
  const c = await step(s, 'AU-02b', 'Pembatalan cuti APPROVED oleh pemilik sebelum tanggal mulai', 'POST', `/api/v1/leave-requests/${id}/cancel`, T.nadia, null, 200);
  b = await bal(s, T.nadia, 'EMP-001');
  led = await ledger(s, T.nadia, 'EMP-001');
  const refund = led.find((e) => e.entryType === 'REFUND' && e.leaveRequestId === id);
  check('AU-02c', 'CANCELLED dengan cancelledAt, saldo 6 → 9, ledger REFUND +3 untuk pengajuan yang sama', c.body.status === 'CANCELLED' && /Z$/.test(c.body.cancelledAt || '') && b.remainingDays === 9 && refund && refund.changeDays === 3, { status: c.body.status, cancelledAt: c.body.cancelledAt, sisa: b.remainingDays, refund: refund && refund.changeDays });
  // AU-04b: akses baca dan ubah/hapus
  await step(s, 'AU-04b-1', 'Karyawan lain (EMP-003) membaca ledger Nadia', 'GET', '/api/v1/leave-balances/EMP-001/ledger', T.sinta, null, 403);
  for (const m of ['DELETE', 'PUT', 'PATCH']) {
    await step(s, `AU-04b-${m}`, `Pengguna biasa mencoba ${m} pada ledger (tidak ada endpoint ubah/hapus)`, m, '/api/v1/leave-balances/EMP-001/ledger', T.nadia, m === 'DELETE' ? null : { x: 1 }, 404);
  }
  // BUG-02: kelengkapan audit
  const head = await fetch(`${s.base}/api/v1/leave-balances/EMP-001/ledger`, { headers: { Authorization: `Bearer ${T.nadia}` } });
  const hasReq = head.headers.has('x-request-id');
  const hasActor = led.some((e) => 'actorUserId' in e);
  bug('BUG-02', 'Audit belum lengkap: ledger memuat actorUserId dan respons memuat X-Request-Id?', !(hasReq && hasActor), { actorUserIdDiLedger: hasActor, headerXRequestId: hasReq });
  // AU-04 / BUG-01: restart layanan
  await s.close();
  s = await startServer('2026-11-09');
  d = await detail(s, T.nadia, id);
  b = await bal(s, T.nadia, 'EMP-001');
  led = await ledger(s, T.nadia, 'EMP-001');
  const kembali = d.status === 'PENDING_COO' && d.decisions.length === 0 && b.remainingDays === 9;
  log('(layanan dimatikan lalu dinyalakan ulang, mensimulasikan restart)');
  log();
  bug('BUG-01 / AU-04', 'Audit hilang setelah restart: setelah dinyalakan ulang, pengajuan kembali ke seed dan keputusan/ledger yang tadi dibuat tidak ada?', kembali, { status: d.status, keputusan: d.decisions.length, sisa: b.remainingDays, entriLedger: led.length });
  log('[AU-05] BELUM DAPAT DIUJI: belum ada penyimpanan audit terpisah dan saklar simulasi kegagalan penulisan (terkait BUG-01 dan BUG-02).');
  log();
  await s.close();
}

async function bugs() {
  bar('BUG-03 dan BUG-04');
  const src = fs.readFileSync(path.join(ROOT, 'web', 'src', 'lib', 'api.ts'), 'utf8');
  const m = src.match(/export function isConnectionError[\s\S]*?\n}\n/);
  const handles = !!m && m[0].includes('REFERENCE_UNAVAILABLE');
  log('(BUG-03 hanya diperiksa dari kode, BUKAN uji layar; verifikasi di layar tetap diperlukan: mode f2, matikan F-2, buat draf, cari tombol Coba lagi)');
  bug('BUG-03', 'Tombol Coba lagi tidak muncul untuk 503: isConnectionError belum mengenali REFERENCE_UNAVAILABLE?', !handles, { isConnectionError: m ? m[0].trim().split('\n').slice(0, 3).join(' ') : 'tidak ditemukan' });
  const s = await startServer('2026-11-09');
  const r = await s.call('POST', '/api/v1/leave-requests', T.sinta, { leaveType: 'MATERNITY', startDate: '2026-12-07', endDate: '2027-12-06', reason: 'Persalinan', attachmentIds: ATT });
  responses.push({ no: 'BUG-04', method: 'POST', url: '/api/v1/leave-requests', status: r.status, body: r.body });
  bug('BUG-04', 'Cuti hamil/melahirkan 1 tahun (7 Des 2026 sampai 6 Des 2027) diterima padahal rujukan Q-09 menyebut 3 bulan?', r.status === 201, { status: r.status, kode: r.body.code || r.body.status });
  await s.close();
}

(async () => {
  let sha = 'tidak diketahui';
  try { sha = cp.execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim(); } catch (e) { /* abaikan */ }
  log('UJI ULANG QA MINGGU 9 F-4: TC-01 s.d. TC-09, AU-01 s.d. AU-06, BUG-01 s.d. BUG-04');
  log(`Penguji: Silma Tsania Nurrasy (QA) | Versi: ${sha} | Node.js ${process.version} | Dijalankan: ${new Date().toISOString()}`);
  log('Tanggal demo dikunci 2026-11-09 | Data: seed/seed.json (fiktif) | Mode MOCK: referensi karyawan dari seed, token uji seed (bukan Kelompok 1 asli)');
  log('Token disamarkan pada log. Keberhasilan dengan mock hanya membuktikan skenario dalam lingkungan simulasi.');
  log();
  await br01();
  await br02();
  await br03();
  await bugs();
  bar('RINGKASAN');
  log(`Pemeriksaan sesuai harapan: ${sum.lulus} | gagal: ${sum.gagal} | observasi: ${sum.observasi}`);
  log(`Temuan terbuka yang masih bisa direproduksi: ${sum.bugTerbuka} | tidak bisa direproduksi: ${sum.bugTidak}`);
  const dir = path.join(ROOT, 'bukti');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'p9-qa-log.txt'), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(dir, 'p9-qa-responses.json'), `${JSON.stringify(responses, null, 2)}\n`);
  console.log('Log uji disimpan di bukti/p9-qa-log.txt');
})();
