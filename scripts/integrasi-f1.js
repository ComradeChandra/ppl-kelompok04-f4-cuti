'use strict';
// Uji integrasi INT-03 (pertemuan 9): login di layanan identitas Kelompok 1, lalu memakai token JWT-nya di F-4.
// Jalankan layanan F-1 lebih dulu (repo Izra29/PPL_F1: npm install, npm start → port 4100), lalu:
//   npm run integrasi:f1 -- --f1-sha=a623478
// Variabel: F1_BASE_URL (bawaan http://localhost:4100), F1_JWT_SECRET (bawaan nilai contoh .env.example F-1).
// Mode: autentikasi NYATA dari F-1; referensi karyawan tetap mock seed. Hasil: bukti/p9-integrasi-f1-log.txt.
const fs = require('node:fs');
const path = require('node:path');
const { startServer, IDS } = require('../test/helpers');

const F1 = (process.env.F1_BASE_URL || 'http://localhost:4100').replace(/\/+$/, '');
const SECRET = process.env.F1_JWT_SECRET || 'ganti-dengan-rahasia-acak-minimal-32-karakter';
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const F1_SHA = arg('f1-sha') || process.env.F1_SHA || '(tidak dicatat)';
const DEMO = '2026-11-09';
const lines = [];
const responses = [];
const sum = { sesuai: 0, tidak: 0 };
const log = (s = '') => { lines.push(s); console.log(s); };
const mask = (t) => (t ? `${t.slice(0, 16)}***` : '-');

function record(no, title, where, method, url, token, body, res, json, expect) {
  const ok = expect === undefined || res.status === expect;
  sum[ok ? 'sesuai' : 'tidak'] += 1;
  if (!ok) process.exitCode = 1;
  responses.push({ no, where, method, url, status: res.status, body: json });
  log(`[${no}] ${title}`);
  log(`    ${where}: ${method} ${url}  (token: ${mask(token)})`);
  if (body) log(`    body: ${JSON.stringify(body.password ? { ...body, password: '***' } : body)}`);
  log(`    → HTTP ${res.status} ${expect === undefined ? '' : ok ? '(sesuai harapan)' : `(TIDAK SESUAI: diharapkan ${expect})`}`);
  const shown = json && json.accessToken ? { ...json, accessToken: mask(json.accessToken) } : json;
  log(`    ${JSON.stringify(shown)}`);
  log();
}
async function f1(no, title, method, url, body, expect) {
  const res = await fetch(F1 + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  record(no, title, 'F-1', method, url, null, body, res, json, expect);
  return json;
}
async function f4(s, no, title, method, url, token, body, expect) {
  const res = await s.call(method, url, token, body);
  record(no, title, 'F-4', method, url, token, body, { status: res.status }, res.body, expect);
  return res;
}

(async () => {
  try {
    await (await fetch(`${F1}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(3000) })).text();
  } catch {
    console.error(`Layanan F-1 tidak terjangkau di ${F1}. Jalankan dulu repo Izra29/PPL_F1 (npm install, npm start).`);
    process.exit(1);
  }
  const s = await startServer(DEMO, { auth: { source: 'f1', baseUrl: F1, jwtSecret: SECRET } });
  log('UJI INTEGRASI INT-03: LOGIN KELOMPOK 1 (PRODUSEN TOKEN) → LAYANAN F-4 (KONSUMEN)');
  log(`Produsen: ${F1} POST /auth/login dan GET /identity/accounts/{accountId} (repo Izra29/PPL_F1, commit ${F1_SHA})`);
  log(`Konsumen: layanan F-4 ${require('../package.json').version}, AUTH_SOURCE=f1, verifikasi JWT HS256 dengan rahasia bersama | Tanggal demo: ${DEMO}`);
  log(`Dijalankan: ${new Date().toISOString()} | Node ${process.version}`);
  log('Masih mock: referensi karyawan (seed), kalender libur. Token dan kata sandi disamarkan. Semua data fiktif.');
  log('Pemetaan peran (asumsi, menunggu konfirmasi): COO→COO, CEO→CEO, ADMIN→HR, peran lain→EMPLOYEE.');
  log('='.repeat(78));
  log();

  const emp = await f1('F1-01', 'Karyawan dwi.saputra login di F-1', 'POST', '/auth/login', { emailOrUsername: 'dwi.saputra', password: 'Password123!' }, 200);
  await f4(s, 'F1-02', 'Kesehatan F-4 menunjukkan autentikasi mode f1', 'GET', '/health', null, null, 200);
  await f4(s, 'F1-03', 'Token F-1 dipakai membuka daftar pengajuan sendiri di F-4', 'GET', '/api/v1/leave-requests?scope=mine', emp.accessToken, null, 200);
  await f4(s, 'F1-04', 'Karyawan F-1 mengajukan cuti; employeeId dari F-1 belum ada di referensi karyawan F-4', 'POST', '/api/v1/leave-requests', emp.accessToken,
    { leaveType: 'ANNUAL', startDate: '2026-11-30', endDate: '2026-11-30', reason: 'Uji INT-03' }, 404);

  const coo = await f1('F1-05', 'COO yuril.salsabila login di F-1', 'POST', '/auth/login', { emailOrUsername: 'yuril.salsabila', password: 'Password123!' }, 200);
  await f4(s, 'F1-06', 'COO dengan token F-1 membuka antrean persetujuan', 'GET', '/api/v1/leave-requests?scope=approval', coo.accessToken, null, 200);
  const dec = await f4(s, 'F1-07', 'COO dengan token F-1 menyetujui pengajuan Nadia', 'POST', `/api/v1/leave-requests/${IDS.nadiaPending}/decisions`, coo.accessToken, { decision: 'APPROVE' }, 200);
  const admin = await f1('F1-08', 'ADMIN super.admin login di F-1 (dipetakan ke HR)', 'POST', '/auth/login', { emailOrUsername: 'super.admin', password: 'Password123!' }, 200);
  const audit = await f4(s, 'F1-09', 'HR (ADMIN F-1) membaca audit keputusan tadi', 'GET', `/api/v1/audit-events?objectId=${IDS.nadiaPending}`, admin.accessToken, null, 200);
  const ev = audit.body.items?.[0];
  const okActor = ev && ev.actorUserId === coo.accountId && dec.body.decidedBy === coo.accountId;
  sum[okActor ? 'sesuai' : 'tidak'] += 1;
  log(`[F1-10] PERIKSA: pelaku keputusan dan audit = accountId F-1 COO (${coo.accountId}) → ${okActor ? 'SESUAI' : 'TIDAK SESUAI'}`);
  log();

  log('KASUS DITOLAK');
  log();
  await f1('F1-11', 'Kata sandi salah di F-1', 'POST', '/auth/login', { emailOrUsername: 'dwi.saputra', password: 'salah' }, 401);
  await f1('F1-12', 'Akun terkunci (amaliyah) di F-1', 'POST', '/auth/login', { emailOrUsername: 'amaliyah', password: 'Password123!' }, 403);
  await f4(s, 'F1-13', 'Token F-1 yang diubah (tanda tangan rusak) ditolak F-4', 'GET', '/api/v1/leave-requests', `${emp.accessToken.slice(0, -4)}AAAA`, null, 401);
  await f4(s, 'F1-14', 'Token uji seed tidak berlaku saat mode f1', 'GET', '/api/v1/leave-requests', 'token-uji-karyawan', null, 401);
  await f4(s, 'F1-15', 'Karyawan (token F-1) mencoba membaca audit', 'GET', '/api/v1/audit-events', emp.accessToken, null, 403);
  await s.close();

  log('='.repeat(78));
  log(`RINGKASAN: sesuai ${sum.sesuai} | tidak sesuai ${sum.tidak}`);
  log('Temuan: (1) seed F-1 belum punya akun CEO dan HR, sehingga tahap CEO belum dapat diuji dengan token F-1;');
  log('(2) employeeId akun F-1 belum sama dengan data Kelompok 2/F-4 (contoh dwi.saputra ...7a92 tidak ada di referensi karyawan,');
  log('    COO yuril.salsabila memakai employeeId ...7a90 yang di Kelompok 2 milik Sandy Walsh). Perlu kesepakatan data uji lintas kelompok.');
  const dir = path.join(__dirname, '..', 'bukti');
  fs.writeFileSync(path.join(dir, 'p9-integrasi-f1-log.txt'), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(dir, 'p9-integrasi-f1-responses.json'), `${JSON.stringify(responses, null, 2)}\n`);
  console.log('\nLog integrasi disimpan di bukti/p9-integrasi-f1-log.txt');
})().catch((err) => { console.error(err); process.exit(1); });
