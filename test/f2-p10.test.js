'use strict';
// Minggu 10: BUG-INT-01 (statusKerja huruf kapital) dan BUG-INT-02 (F-2 hanya menerima JWT F-1).
// F-2 dan F-1 tiruan meniru repo derrwnd/PPL-F-2 commit 6bed45c (src/middlewares/auth.middleware.ts,
// database/schema.sql) dan Izra29/PPL_F1 (POST /auth/login). Uji dengan layanan asli: scripts/integrasi-p10.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer } = require('./helpers');
const { signJwt, verifyJwt } = require('../src/auth');
const { normalizeStatus } = require('../src/employees');

const SECRET = 'rahasia-bersama-f1-f2-f4-minimal-32-karakter';
const SANDY = '01929b4a-5f10-7a22-9d44-3c8f1b2e7a90';
const RINA = '01a1598a-6356-7933-8239-589944b35d30';
const BAGUS = '01a1598a-7777-7933-8239-589944b35d31';
const FAJAR = '01a1598a-9999-7933-8239-589944b35d33';
// Seed F-2 6bed45c: statusKerja huruf kapital, isArsip untuk profil yang diarsipkan.
const REF = {
  [SANDY]: { employeeId: SANDY, nomorPegawai: 'SDM-2026-001', namaLengkap: 'Sandy Walsh', jabatan: 'Project Manager', statusKerja: 'Karyawan', isArsip: false },
  [RINA]: { employeeId: RINA, nomorPegawai: 'SDM-2026-002', namaLengkap: 'Rina Maharani', jabatan: 'Junior Programmer', statusKerja: 'Kontrak', isArsip: false },
  [BAGUS]: { employeeId: BAGUS, nomorPegawai: 'SDM-2026-003', namaLengkap: 'Bagus Pratama', jabatan: 'IOT Technician', statusKerja: 'Tenaga Ahli', isArsip: false },
  [FAJAR]: { employeeId: FAJAR, nomorPegawai: 'SDM-2026-005', namaLengkap: 'Fajar Nugroho', jabatan: 'Administrasi', statusKerja: 'Mitra', isArsip: true },
};
const jwtFor = (accountId, roleCode, extra = {}) => signJwt({ accountId, roleCode, exp: Math.floor(Date.now() / 1000) + 600, ...extra }, SECRET);

async function fakeServices() {
  const f2calls = [];
  const logins = [];
  const f2 = http.createServer((req, res) => {
    const send = (c, b) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    const claims = verifyJwt(token, SECRET);
    f2calls.push({ url: req.url, claims });
    if (!claims || !claims.accountId || !claims.roleCode) return send(401, { code: 401, message: 'Token tidak valid atau telah kadaluwarsa.' });
    const m = req.url.match(/^\/api\/v1\/referensi\/sdm\/([^/]+)$/);
    const ref = m && REF[decodeURIComponent(m[1])];
    return ref ? send(200, ref) : send(404, { code: 404, message: 'Profil SDM tidak ditemukan.' });
  });
  const f1 = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const send = (c, b) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
      const { emailOrUsername, password } = JSON.parse(body || '{}');
      logins.push(emailOrUsername);
      if (req.url !== '/auth/login' || emailOrUsername !== 'layanan.f4' || password !== 'Rahasia123!') return send(401, { code: 'INVALID_CREDENTIALS', message: 'Salah.' });
      return send(200, { accessToken: jwtFor('acc-layanan-f4', 'ADMIN'), accountId: 'acc-layanan-f4', roleCode: 'ADMIN' });
    });
  });
  await Promise.all([f2, f1].map((s) => new Promise((r) => s.listen(0, '127.0.0.1', r))));
  return {
    f2url: `http://127.0.0.1:${f2.address().port}`, f1url: `http://127.0.0.1:${f1.address().port}`, f2calls, logins,
    close: () => Promise.all([f2, f1].map((s) => new Promise((r) => s.close(r)))),
  };
}
const f2Options = (svc, extra = {}) => ({
  employees: { source: 'f2', baseUrl: svc.f2url, auth: 'f1', f1: { baseUrl: svc.f1url, username: 'layanan.f4', password: 'Rahasia123!', ...extra } },
});
const annual = { leaveType: 'ANNUAL', startDate: '2026-11-23', endDate: '2026-11-24', reason: 'Urusan keluarga' };

test('BUG-INT-01: pencocokan statusKerja tidak membedakan huruf, spasi, dan garis bawah', () => {
  for (const s of ['karyawan', 'Karyawan', ' KARYAWAN ']) assert.equal(normalizeStatus(s), 'karyawan');
  for (const s of ['tenaga_ahli', 'Tenaga Ahli', 'TENAGA-AHLI', 'tenaga  ahli']) assert.equal(normalizeStatus(s), 'tenaga_ahli');
});

test('BUG-INT-01 + BUG-INT-02: karyawan F-2 "Karyawan" diterima lewat JWT akun layanan F-4 dari F-1', async (t) => {
  const svc = await fakeServices();
  const s = await startServer('2026-11-03', f2Options(svc));
  t.after(async () => { await s.close(); await svc.close(); });
  const health = await s.call('GET', '/health');
  assert.equal(health.body.employeeAuth, 'f1');
  const created = await s.call('POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2', annual);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.status, 'PENDING_COO');
  const detail = await s.call('GET', `/api/v1/leave-requests/${created.body.leaveRequestId}`, 'token-uji-karyawan-f2');
  assert.equal(detail.body.employeeName, 'Sandy Walsh');
  // F-2 menerima JWT akun layanan; login ke F-1 hanya sekali karena token disimpan sampai mendekati exp.
  assert.equal(svc.f2calls[0].claims.accountId, 'acc-layanan-f4');
  await s.call('GET', `/api/v1/leave-balances/${SANDY}`, 'token-uji-karyawan-f2');
  assert.deepEqual(svc.logins, ['layanan.f4']);
});

test('BUG-INT-01: "Tenaga Ahli" ditolak sebagai tenaga ahli, "Kontrak" belum diatur, profil arsip tidak aktif', async (t) => {
  const svc = await fakeServices();
  const s = await startServer('2026-11-03', f2Options(svc));
  t.after(async () => { await s.close(); await svc.close(); });
  const ahli = await s.call('POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2-ahli', annual);
  assert.equal(ahli.status, 403);
  assert.match(ahli.body.message, /tenaga ahli/i);
  const kontrak = await s.call('POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2-kontrak', annual);
  assert.equal(kontrak.status, 403);
  assert.match(kontrak.body.message, /Kontrak/);
  const arsip = await s.call('POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2-arsip', annual);
  assert.equal(arsip.status, 403);
  assert.match(arsip.body.message, /aktif/);
});

test('BUG-INT-02: JWT pengguna F-1 diteruskan ke F-2 saat AUTH_SOURCE=f1', async (t) => {
  const svc = await fakeServices();
  // Layanan identitas tiruan untuk autentikasi pengguna F-4 (GET /identity/accounts/{id}).
  const ident = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ accountId: 'acc-yuril', employeeId: SANDY, roleCode: 'COO', status: 'active' }));
  });
  await new Promise((r) => ident.listen(0, '127.0.0.1', r));
  const s = await startServer('2026-11-03', {
    ...f2Options(svc),
    auth: { source: 'f1', baseUrl: `http://127.0.0.1:${ident.address().port}`, jwtSecret: SECRET },
  });
  t.after(async () => { await s.close(); await svc.close(); await new Promise((r) => ident.close(r)); });
  const userJwt = jwtFor('acc-yuril', 'COO');
  const created = await s.call('POST', '/api/v1/leave-requests', userJwt, annual);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.status, 'PENDING_CEO', 'COO mengajukan → langsung ke CEO (Q-10)');
  assert.equal(svc.f2calls[0].claims.accountId, 'acc-yuril', 'F-2 menerima identitas pengguna asli');
  assert.deepEqual(svc.logins, [], 'tidak perlu login akun layanan');
  // Layanan F-5 (token uji seed) tetap memakai JWT akun layanan F-4.
  const status = await s.call('GET', `/api/v1/leave-status?employeeId=${SANDY}&from=2026-11-01&to=2026-11-30`, 'token-uji-f5');
  assert.equal(status.status, 200);
  assert.equal(svc.f2calls.at(-1).claims.accountId, 'acc-layanan-f4');
});

test('BUG-INT-02: JWT layanan diperbarui sekali bila ditolak; tanpa akun layanan atau F-1 mati → 503 tanpa data tersimpan', async (t) => {
  const svc = await fakeServices();
  let now = Date.now();
  const { createServiceTokenProvider } = require('../src/f1-client');
  const provider = createServiceTokenProvider({ baseUrl: svc.f1url, username: 'layanan.f4', password: 'Rahasia123!', now: () => now });
  const s = await startServer('2026-11-03', { employees: { source: 'f2', baseUrl: svc.f2url, auth: 'f1', serviceTokens: provider } });
  t.after(async () => { await s.close(); });
  assert.equal((await s.call('GET', `/api/v1/leave-balances/${SANDY}`, 'token-uji-karyawan-f2')).status, 200);
  now += 11 * 60 * 1000; // melewati exp token pertama
  assert.equal((await s.call('GET', `/api/v1/leave-balances/${SANDY}`, 'token-uji-karyawan-f2')).status, 200);
  assert.equal(svc.logins.length, 2, 'login ulang setelah token mendekati kedaluwarsa');

  const noCreds = await startServer('2026-11-03', f2Options(svc, { username: '', password: '' }));
  t.after(noCreds.close);
  const r1 = await noCreds.call('POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2', annual);
  assert.equal(r1.status, 503);
  assert.equal(r1.body.code, 'REFERENCE_UNAVAILABLE');

  const f1url = svc.f1url;
  await svc.close();
  const down = await startServer('2026-11-03', { employees: { source: 'f2', baseUrl: svc.f2url, auth: 'f1', f1: { baseUrl: f1url, username: 'layanan.f4', password: 'Rahasia123!' } } });
  t.after(down.close);
  const r2 = await down.call('POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2', annual);
  assert.equal(r2.status, 503);
  const mine = await down.call('GET', '/api/v1/leave-requests?scope=mine', 'token-uji-karyawan-f2');
  assert.equal(mine.body.items.length, 0, 'pengajuan yang gagal tidak tersimpan');
});
