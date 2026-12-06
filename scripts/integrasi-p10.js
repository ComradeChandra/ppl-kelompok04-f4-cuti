'use strict';
// Uji ulang minggu 10: BUG-INT-01 (statusKerja huruf kapital) dan BUG-INT-02 (F-2 hanya menerima JWT F-1)
// terhadap layanan ASLI: F-2 terbaru (repo derrwnd/PPL-F-2, PostgreSQL) dan F-1 (repo Izra29/PPL_F1).
// Jalankan F-2 dan F-1 dengan JWT_SECRET yang sama, lalu:
//   npm run integrasi:p10 -- --f2-sha=6bed45c --f1-sha=66451a0 [--sebelum=<folder F-4 v1.3.0>]
// Variabel: F2_BASE_URL (bawaan http://localhost:8080), F1_BASE_URL (bawaan http://localhost:4100),
// F1_JWT_SECRET (rahasia bersama), F1_SERVICE_USERNAME / F1_SERVICE_PASSWORD (akun layanan F-4 di F-1).
// Hasil: bukti/p10-bug-int-log.txt dan bukti/p10-bug-int-responses.json.
const fs = require('node:fs');
const path = require('node:path');

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const F2 = (process.env.F2_BASE_URL || 'http://localhost:8080').replace(/\/+$/, '');
const F1 = (process.env.F1_BASE_URL || 'http://localhost:4100').replace(/\/+$/, '');
const SECRET = process.env.F1_JWT_SECRET || 'ganti-dengan-rahasia-acak-minimal-32-karakter';
const SVC_USER = process.env.F1_SERVICE_USERNAME || 'super.admin';
const SVC_PASS = process.env.F1_SERVICE_PASSWORD || 'Password123!';
const F2_SHA = arg('f2-sha') || '(tidak dicatat)';
const F1_SHA = arg('f1-sha') || '(tidak dicatat)';
const SEBELUM = arg('sebelum');
const DEMO = '2026-11-09';
const SANDY = '01929b4a-5f10-7a22-9d44-3c8f1b2e7a90';
const UNKNOWN = '01a1598a-0000-7933-8239-589944b35d99';
const annual = { leaveType: 'ANNUAL', startDate: '2026-11-23', endDate: '2026-11-24', reason: 'Uji integrasi minggu 10' };

const lines = [];
const responses = [];
const sum = { sesuai: 0, tidak: 0 };
const calls = [];
const log = (s = '') => { lines.push(s); console.log(s); };
const mask = (t) => (t ? `${String(t).slice(0, 16)}***` : '-');
const onCall = (e) => calls.push(e);

function check(no, title, ok, actual) {
  sum[ok ? 'sesuai' : 'tidak'] += 1;
  if (!ok) process.exitCode = 1;
  log(`[${no}] PERIKSA: ${title} → ${ok ? 'SESUAI' : 'TIDAK SESUAI'}`);
  if (actual !== undefined) log(`    nilai aktual: ${JSON.stringify(actual)}`);
  log();
}
async function step(s, no, title, method, url, token, body, expect) {
  const before = calls.length;
  const res = await s.call(method, url, token, body, { 'X-Request-Id': `p10-${no.toLowerCase()}` });
  const ok = expect === undefined || res.status === expect;
  sum[ok ? 'sesuai' : 'tidak'] += 1;
  if (!ok) process.exitCode = 1;
  responses.push({ no, method, url, status: res.status, requestId: res.headers?.get?.('x-request-id') ?? null, body: res.body });
  log(`[${no}] ${title}`);
  log(`    F-4: ${method} ${url}  (token: ${mask(token)}, X-Request-Id: p10-${no.toLowerCase()})`);
  if (body) log(`    body: ${JSON.stringify(body)}`);
  log(`    → HTTP ${res.status} ${expect === undefined ? '' : ok ? '(sesuai harapan)' : `(TIDAK SESUAI: diharapkan ${expect})`}`);
  log(`    ${JSON.stringify(res.body)}`);
  const made = calls.slice(before);
  log(`    Panggilan F-4 ke F-2: ${made.length ? made.map((c) => `${c.at} GET ${c.url.replace(F2, '')} -> ${c.status}${c.note ? ` (${c.note})` : ''}`).join(' | ') : 'tidak ada'}`);
  log();
  return res;
}
async function f1Login(no, username, password, expect) {
  const res = await fetch(`${F1}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ emailOrUsername: username, password }) });
  const json = await res.json();
  const ok = res.status === expect;
  sum[ok ? 'sesuai' : 'tidak'] += 1;
  if (!ok) process.exitCode = 1;
  log(`[${no}] Login F-1 ${username}`);
  log(`    F-1: POST /auth/login → HTTP ${res.status} ${ok ? '(sesuai harapan)' : `(TIDAK SESUAI: diharapkan ${expect})`}; accountId ${json.accountId ?? '-'}, roleCode ${json.roleCode ?? '-'}, accessToken ${mask(json.accessToken)}`);
  log();
  return json;
}

(async () => {
  for (const [name, url] of [['F-2', `${F2}/api/v1/referensi/sdm/${SANDY}`], ['F-1', `${F1}/auth/login`]]) {
    try { await fetch(url, { method: name === 'F-1' ? 'POST' : 'GET', signal: AbortSignal.timeout(3000) }); } catch {
      console.error(`${name} tidak terjangkau di ${url}. Jalankan layanannya lebih dulu.`);
      process.exit(1);
    }
  }
  const { startServer } = require('../test/helpers');
  log('UJI ULANG MINGGU 10: BUG-INT-01 DAN BUG-INT-02 TERHADAP F-2 DAN F-1 ASLI');
  log(`F-4: layanan F-4 ${require('../package.json').version} | tanggal demo ${DEMO} | Node ${process.version} | dijalankan ${new Date().toISOString()}`);
  log(`F-2: ${F2} API-K02-17 GET /api/v1/referensi/sdm/{employeeId} (repo derrwnd/PPL-F-2, commit ${F2_SHA}, basis data PostgreSQL)`);
  log(`F-1: ${F1} POST /auth/login, GET /identity/accounts/{accountId} (repo Izra29/PPL_F1, commit ${F1_SHA})`);
  log(`Akun layanan F-4 di F-1: ${SVC_USER} (SEMENTARA, menunggu akun layanan khusus F-4 dari Kelompok 1). Token dan kata sandi disamarkan.`);
  log(`Lingkungan: ${process.platform}; F-2 dan F-1 dijalankan lokal dari repo masing-masing tanpa perubahan kode; F-2 memakai PostgreSQL lokal.`);
  log('Masih mock: tanggal masuk kerja (seed employeeSupplements), kalender libur, pemanggil F-5 (token uji seed). Semua data fiktif.');
  log('='.repeat(78));
  log();

  const svcLogin = await fetch(`${F1}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ emailOrUsername: SVC_USER, password: SVC_PASS }) }).then((r) => r.json());

  if (SEBELUM) {
    log('SEBELUM PERBAIKAN: F-4 v1.3.0 (folder pembanding) terhadap F-2 yang sama');
    log();
    const old = require(path.resolve(SEBELUM, 'test/helpers'));
    const s1 = await old.startServer(DEMO, { employees: { source: 'f2', baseUrl: F2, token: 'token-coo', onCall } });
    const r1 = await step(s1, 'S-01', 'v1.3.0 memakai token tetap token-coo: F-2 menolak, F-4 membalas 503 (BUG-INT-02 terbukti)', 'POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2', annual, 503);
    await s1.close();
    const s2 = await old.startServer(DEMO, { employees: { source: 'f2', baseUrl: F2, token: svcLogin.accessToken, onCall } });
    const r2 = await step(s2, 'S-02', 'v1.3.0 dengan JWT F-1 dipasang manual: F-2 menjawab "Karyawan", F-4 menolak 403 (BUG-INT-01 terbukti)', 'POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2', annual, 403);
    await s2.close();
    check('S-03', 'Kedua bug terbukti pada layanan asli', r1.status === 503 && r2.status === 403 && /Karyawan/.test(r2.body.message), [r1.body.code, r2.body.message]);
  }

  log('SESUDAH PERBAIKAN A: token uji seed untuk pengguna, F-4 memakai JWT akun layanan dari F-1 ke F-2 (F2_AUTH=f1)');
  log();
  const employeesA = { source: 'f2', baseUrl: F2, auth: 'f1', f1: { baseUrl: F1, username: SVC_USER, password: SVC_PASS }, onCall };
  const a = await startServer(DEMO, { employees: employeesA });
  await step(a, 'A-01', 'Kesehatan layanan: referensi f2 dengan autentikasi f1', 'GET', '/health', null, null, 200);
  const created = await step(a, 'A-02', 'Sandy Walsh (F-2: "Karyawan") mengajukan cuti tahunan 23-24 Nov', 'POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2', annual, 201);
  const id = created.body.leaveRequestId;
  const det = await step(a, 'A-03', 'Detail pengajuan memuat nama dari F-2', 'GET', `/api/v1/leave-requests/${id}`, 'token-uji-karyawan-f2', null, 200);
  await step(a, 'A-04', 'COO menyetujui', 'POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-coo', { decision: 'APPROVE' }, 200);
  await step(a, 'A-05', 'CEO menyetujui', 'POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-ceo', { decision: 'APPROVE' }, 200);
  const st = await step(a, 'A-06', 'Layanan F-5 membaca status cuti November (F-4 memeriksa employeeId ke F-2 dengan JWT layanan)', 'GET', `/api/v1/leave-status?employeeId=${SANDY}&from=2026-11-01&to=2026-11-30`, 'token-uji-f5', null, 200);
  check('A-07', 'Alur sampai titik F-5: nama Sandy Walsh, 1 item APPROVED, workingDaysInRange 2',
    det.body.employeeName === 'Sandy Walsh' && st.body.items?.length === 1 && st.body.items[0].status === 'APPROVED' && st.body.items[0].workingDaysInRange === 2,
    { employeeName: det.body.employeeName, items: st.body.items });
  await step(a, 'A-08', 'Bagus Pratama (F-2: "Tenaga Ahli") mengajukan: ditolak sebagai tenaga ahli', 'POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2-ahli', annual, 403);
  await step(a, 'A-09', 'Rina Maharani (F-2: "Kontrak") mengajukan: status kerja belum diatur mitra (INT-07)', 'POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2-kontrak', annual, 403);
  await step(a, 'A-10', 'Fajar Nugroho (F-2: isArsip true) mengajukan: tidak aktif', 'POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2-arsip', annual, 403);
  await step(a, 'A-11', 'HR membuka saldo employeeId yang tidak ada di F-2', 'GET', `/api/v1/leave-balances/${UNKNOWN}`, 'token-uji-hr', null, 404);
  await a.close();

  log('SESUDAH PERBAIKAN B: pengguna login lewat F-1 (AUTH_SOURCE=f1), JWT pengguna diteruskan ke F-2');
  log();
  const b = await startServer(DEMO, { employees: employeesA, auth: { source: 'f1', baseUrl: F1, jwtSecret: SECRET } });
  const yuril = await f1Login('B-01', 'yuril.salsabila', 'Password123!', 200);
  const own = await step(b, 'B-02', 'COO yuril (employeeId F-1 = Sandy di F-2) mengajukan cuti 30 Nov-1 Des: langsung ke CEO (Q-10)', 'POST', '/api/v1/leave-requests', yuril.accessToken,
    { leaveType: 'ANNUAL', startDate: '2026-11-30', endDate: '2026-12-01', reason: 'Uji JWT pengguna' }, 201);
  const userCall = calls.at(-1);
  check('B-03', 'F-2 dipanggil dengan JWT pengguna (bukan akun layanan) dan status PENDING_CEO', own.body.status === 'PENDING_CEO' && /token user/.test(userCall?.note || ''), { status: own.body.status, panggilan: userCall?.note });
  await step(b, 'B-04', 'Token F-1 yang diubah ditolak F-4 sebelum memanggil F-2', 'GET', '/api/v1/leave-requests', `${yuril.accessToken.slice(0, -4)}AAAA`, null, 401);
  await b.close();

  log('KASUS GAGAL');
  log();
  const g1 = await startServer(DEMO, { employees: { ...employeesA, f1: { baseUrl: F1, username: SVC_USER, password: 'salah' } } });
  await step(g1, 'G-01', 'Kata sandi akun layanan salah: token tidak diperoleh, pengajuan tidak diteruskan (503)', 'POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2', annual, 503);
  const kosong1 = await g1.call('GET', '/api/v1/leave-requests?scope=mine', 'token-uji-karyawan-f2');
  check('G-02', 'Tidak ada pengajuan tersimpan setelah G-01', kosong1.body.items.length === 0, kosong1.body.items.length);
  await g1.close();
  const g3 = await startServer(DEMO, { employees: { ...employeesA, baseUrl: 'http://127.0.0.1:9' } });
  await step(g3, 'G-03', 'F-2 tidak terjangkau: 503 REFERENCE_UNAVAILABLE', 'POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2', annual, 503);
  await g3.close();

  log('='.repeat(78));
  log(`RINGKASAN: sesuai ${sum.sesuai} | tidak sesuai ${sum.tidak}`);
  const dir = path.join(__dirname, '..', 'bukti');
  fs.writeFileSync(path.join(dir, 'p10-bug-int-log.txt'), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(dir, 'p10-bug-int-responses.json'), `${JSON.stringify(responses, null, 2)}\n`);
  console.log('\nLog disimpan di bukti/p10-bug-int-log.txt');
})().catch((err) => { console.error(err); process.exit(1); });
