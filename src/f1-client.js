'use strict';
// Klien layanan identitas Kelompok 1 (repo Izra29/PPL_F1) untuk token akun layanan F-4 (BUG-INT-02).
// F-2 6bed45c hanya menerima JWT HS256 yang diterbitkan F-1. Untuk panggilan tanpa JWT pengguna (token uji seed,
// layanan F-3/F-5), F-4 login ke F-1 dengan akun layanannya (F1_SERVICE_USERNAME / F1_SERVICE_PASSWORD),
// menyimpan accessToken sampai 60 detik sebelum exp, lalu login ulang bila kedaluwarsa atau ditolak.

const decodeExp = (jwt) => {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    return null;
  }
};

function createServiceTokenProvider({ baseUrl = '', username = '', password = '', timeoutMs = 3000, fetchImpl = fetch, now = () => Date.now() } = {}) {
  let cached = null; // { token, exp }
  const root = baseUrl.replace(/\/+$/, '');
  return {
    async get({ refresh = false } = {}) {
      if (!username || !password) throw new Error('F1_SERVICE_USERNAME dan F1_SERVICE_PASSWORD belum diatur');
      if (!refresh && cached && (cached.exp === null || cached.exp * 1000 - 60000 > now())) return cached.token;
      let res;
      try {
        res = await fetchImpl(`${root}/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ emailOrUsername: username, password }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        throw new Error(`F-1 tidak dapat dihubungi: ${err.name}`);
      }
      if (res.status !== 200) throw new Error(`login akun layanan ditolak F-1 (HTTP ${res.status})`);
      const body = await res.json();
      if (!body.accessToken) throw new Error('respons login F-1 tidak memuat accessToken');
      cached = { token: body.accessToken, exp: decodeExp(body.accessToken) };
      return cached.token;
    },
    clear() {
      cached = null;
    },
  };
}

module.exports = { createServiceTokenProvider, decodeExp };
