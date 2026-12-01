'use strict';
// INT-03: autentikasi dengan JWT dari layanan identitas Kelompok 1 (AUTH_SOURCE=f1), memakai F-1 tiruan.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, IDS } = require('./helpers');
const { signJwt } = require('../src/auth');

const SECRET = 'rahasia-uji-minimal-32-karakter-xxxxx';
const ACCOUNTS = {
  'acc-nadia-0001': { accountId: 'acc-nadia-0001', employeeId: 'EMP-001', name: 'Nadia', roleCode: 'EMPLOYEE', status: 'active' },
  'acc-coo-0001': { accountId: 'acc-coo-0001', employeeId: 'EMP-005', name: 'Bima', roleCode: 'COO', status: 'active' },
  'acc-admin-0001': { accountId: 'acc-admin-0001', employeeId: 'EMP-007', name: 'Admin', roleCode: 'ADMIN', status: 'active' },
  'acc-locked-0001': { accountId: 'acc-locked-0001', employeeId: 'EMP-003', name: 'Sinta', roleCode: 'EMPLOYEE', status: 'locked' },
};
const tokenFor = (accountId, extra = {}) => signJwt({ accountId, roleCode: ACCOUNTS[accountId]?.roleCode || 'EMPLOYEE', exp: Math.floor(Date.now() / 1000) + 600, ...extra }, SECRET);

async function fakeF1() {
  const server = http.createServer((req, res) => {
    const m = req.url.match(/^\/identity\/accounts\/([^/]+)$/);
    const acc = m && ACCOUNTS[decodeURIComponent(m[1])];
    res.writeHead(acc ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(acc || { code: 'ACCOUNT_NOT_FOUND', message: 'accountId tidak ditemukan.' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test('INT-03: JWT Kelompok 1 diterima, peran dan employeeId diambil dari F-1', async (t) => {
  const f1 = await fakeF1();
  t.after(f1.close);
  const s = await startServer('2026-10-19', { auth: { source: 'f1', baseUrl: f1.url, jwtSecret: SECRET } });
  t.after(s.close);
  assert.equal((await s.call('GET', '/health')).body.authSource, 'f1');

  const mine = await s.call('GET', '/api/v1/leave-requests?scope=mine', tokenFor('acc-nadia-0001'));
  assert.equal(mine.status, 200);
  assert.ok(mine.body.items.some((r) => r.leaveRequestId === IDS.nadiaPending), 'employeeId EMP-001 dari F-1 dipakai');
  const coo = await s.call('POST', `/api/v1/leave-requests/${IDS.nadiaPending}/decisions`, tokenFor('acc-coo-0001'), { decision: 'APPROVE' });
  assert.equal(coo.status, 200);
  assert.equal(coo.body.decidedBy, 'acc-coo-0001', 'userId pelaku = accountId F-1');
  // ADMIN F-1 dipetakan ke HR sehingga boleh membaca audit.
  const audit = await s.call('GET', `/api/v1/audit-events?objectId=${IDS.nadiaPending}`, tokenFor('acc-admin-0001'));
  assert.equal(audit.status, 200);
  assert.equal(audit.body.items[0].actorUserId, 'acc-coo-0001');
});

test('INT-03: token palsu, kedaluwarsa, akun terkunci, dan F-1 mati ditolak', async (t) => {
  const f1 = await fakeF1();
  const s = await startServer('2026-10-19', { auth: { source: 'f1', baseUrl: f1.url, jwtSecret: SECRET } });
  t.after(s.close);
  const forged = signJwt({ accountId: 'acc-nadia-0001', roleCode: 'CEO', exp: Math.floor(Date.now() / 1000) + 600 }, 'rahasia-lain');
  assert.equal((await s.call('GET', '/api/v1/leave-requests', forged)).status, 401);
  assert.equal((await s.call('GET', '/api/v1/leave-requests', tokenFor('acc-nadia-0001', { exp: 1 }))).status, 401);
  assert.equal((await s.call('GET', '/api/v1/leave-requests', tokenFor('acc-tidak-ada'))).status, 401);
  assert.equal((await s.call('GET', '/api/v1/leave-requests', 'token-uji-karyawan')).status, 401, 'token uji seed tidak berlaku di mode f1');
  assert.equal((await s.call('GET', '/api/v1/leave-requests', tokenFor('acc-locked-0001'))).status, 403);
  assert.equal((await s.call('GET', '/api/v1/leave-status?employeeId=EMP-001&from=2026-11-01&to=2026-11-30', 'token-uji-f5')).status, 200, 'token layanan F-5 tetap berlaku');
  await f1.close();
  const down = await s.call('GET', '/api/v1/leave-requests', tokenFor('acc-nadia-0001'));
  assert.equal(down.status, 503);
  assert.equal(down.body.code, 'IDENTITY_UNAVAILABLE');
});
