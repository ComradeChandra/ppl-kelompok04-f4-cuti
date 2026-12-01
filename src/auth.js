'use strict';
// Autentikasi pengguna F-4 (INT-03).
// - mode seed (bawaan): token uji di seed/seed.json (pengganti login Kelompok 1).
// - mode f1 (AUTH_SOURCE=f1): token JWT dari layanan Kelompok 1 (POST /auth/login, repo Izra29/PPL_F1).
//   Token HS256 diverifikasi di F-4 dengan rahasia bersama (F1_JWT_SECRET) tanpa paket tambahan,
//   lalu F-4 memanggil GET /identity/accounts/{accountId} di F-1 untuk mengambil employeeId dan status akun.
const crypto = require('node:crypto');

// Pemetaan roleCode F-1 ke peran F-4. F-1 belum punya peran HR; ADMIN dipetakan ke HR (asumsi, menunggu konfirmasi).
// Peran fungsional lain (PM, AM, TW, TL, CTO, CFO, SPECIALIST) dipakai sebagai pegawai biasa; jenis tenaga ahli
// tetap ditentukan oleh statusKerja dari referensi karyawan Kelompok 2 (Q-02).
const ROLE_MAP = {
  CEO: 'CEO', COO: 'COO', ADMIN: 'HR',
  EMPLOYEE: 'EMPLOYEE', SPECIALIST: 'EMPLOYEE', PM: 'EMPLOYEE', AM: 'EMPLOYEE', TW: 'EMPLOYEE', TL: 'EMPLOYEE', CTO: 'EMPLOYEE', CFO: 'EMPLOYEE',
};

class AuthError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const fromB64url = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

// Verifikasi JWT HS256: tanda tangan, alg, dan exp. Mengembalikan payload atau null.
function verifyJwt(token, secret, nowSec = Math.floor(Date.now() / 1000)) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header;
  let payload;
  try {
    header = JSON.parse(fromB64url(parts[0]).toString('utf8'));
    payload = JSON.parse(fromB64url(parts[1]).toString('utf8'));
  } catch {
    return null;
  }
  if (header.alg !== 'HS256') return null;
  const expected = crypto.createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest();
  const given = fromB64url(parts[2]);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  if (typeof payload.exp === 'number' && payload.exp <= nowSec) return null;
  return payload;
}

// Dipakai uji otomatis untuk membuat token seperti F-1.
function signJwt(payload, secret) {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  return `${head}.${body}.${b64url(crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest())}`;
}

function createAuthenticator({ seed, source = 'seed', baseUrl = '', jwtSecret = '', timeoutMs = 3000, fetchImpl = fetch } = {}) {
  const unauthorized = () => new AuthError(401, 'UNAUTHORIZED', 'Sesi berakhir, silakan login kembali.');
  const bearer = (req) => (req.headers.authorization || '').match(/^Bearer (.+)$/)?.[1] || null;

  if (source !== 'f1') {
    return {
      mode: 'seed',
      async authenticate(req) {
        const account = seed.testTokens[bearer(req)];
        if (!account) throw unauthorized();
        return account;
      },
    };
  }

  const root = baseUrl.replace(/\/+$/, '');
  return {
    mode: 'f1',
    async authenticate(req) {
      const token = bearer(req);
      // Token layanan (F-3, F-5) belum diterbitkan F-1, sehingga tetap memakai token uji seed.
      const service = token && seed.testTokens[token];
      if (service && service.role.startsWith('SERVICE_')) return service;
      const claims = token && verifyJwt(token, jwtSecret);
      if (!claims || typeof claims.accountId !== 'string') throw unauthorized();
      let res;
      try {
        res = await fetchImpl(`${root}/identity/accounts/${encodeURIComponent(claims.accountId)}`, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new AuthError(503, 'IDENTITY_UNAVAILABLE', 'Layanan identitas Kelompok 1 tidak dapat dihubungi. Coba lagi beberapa saat lagi.');
      }
      if (res.status === 401 || res.status === 404) throw unauthorized();
      if (res.status !== 200) throw new AuthError(503, 'IDENTITY_UNAVAILABLE', 'Layanan identitas Kelompok 1 membalas kesalahan. Coba lagi beberapa saat lagi.');
      const acc = await res.json();
      if (acc.status !== 'active') throw new AuthError(403, 'FORBIDDEN', 'Akun tidak aktif atau terkunci di layanan identitas.');
      const roleCode = acc.roleCode || claims.roleCode;
      const role = ROLE_MAP[roleCode];
      if (!role) throw new AuthError(403, 'FORBIDDEN', `Peran "${roleCode}" belum dipetakan untuk modul cuti.`);
      return { userId: acc.accountId, employeeId: acc.employeeId || null, role, roleCode, name: acc.name || null };
    },
  };
}

module.exports = { createAuthenticator, verifyJwt, signJwt, AuthError, ROLE_MAP };
