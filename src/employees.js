'use strict';
// Direktori referensi karyawan.
// Mode "seed": membaca seed/seed.json bagian employees (mock Kelompok 2).
// Mode "f2": memanggil API-K02-17 GET {F2_BASE_URL}/api/v1/referensi/sdm/{employeeId} milik Kelompok 2.
// Autentikasi ke F-2 (BUG-INT-02, F2_AUTH): "static" memakai token tetap F2_TOKEN (F-2 s.d. c8cac72);
// "f1" memakai JWT dari layanan identitas Kelompok 1 (F-2 6bed45c ke atas), yaitu JWT pengguna yang sedang
// mengakses (bila login lewat F-1) atau JWT akun layanan F-4 hasil login ke F-1 (lihat src/f1-client.js).
// API-K02-17 belum memuat tanggal masuk kerja dan status aktif (INT-02), sehingga dua field itu sementara diambil dari
// seed/seed.json bagian employeeSupplements sampai Kelompok 2 menambahkannya.

const { createServiceTokenProvider } = require('./f1-client');

class ReferenceError503 extends Error {
  constructor(message) {
    super(message);
    this.status = 503;
    this.code = 'REFERENCE_UNAVAILABLE';
  }
}

// statusKerja Kelompok 2 → jenis kerja F-4. Hanya karyawan yang dapat mengajukan cuti (Q-02).
// Nilai lain (kontrak, magang, mitra) belum diputuskan mitra dan ditandai OTHER (INT-07).
const STATUS_MAP = { karyawan: 'EMPLOYEE', tenaga_ahli: 'EXPERT' };

// BUG-INT-01: F-2 6bed45c menulis "Karyawan" dan "Tenaga Ahli", versi lama "karyawan" dan "tenaga_ahli".
// Pencocokan tidak membedakan huruf besar/kecil, spasi, garis bawah, atau tanda hubung.
const normalizeStatus = (s) => String(s ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '_');

function createEmployeeDirectory({
  seed, source = 'seed', baseUrl = '', token = '', timeoutMs = 3000, fetchImpl = fetch, onCall = null,
  auth = 'static', serviceTokens = null, f1 = {},
}) {
  const local = new Map(seed.employees.map((e) => [e.employeeId, e]));
  const supplements = seed.employeeSupplements || {};
  const cache = new Map();

  if (source !== 'f2') {
    return {
      mode: 'seed',
      async get(id) {
        return local.get(id) || null;
      },
      name: (id) => local.get(id)?.displayName ?? null,
    };
  }

  // INTEGRASI-K2 Mode f2: data karyawan diambil dari API-K02-17 milik Kelompok 2 (INT-01).
  // Hasilnya dipetakan: namaLengkap → displayName, statusKerja → employmentType (STATUS_MAP), isArsip → tidak aktif.
  const root = baseUrl.replace(/\/+$/, '');
  const service = auth === 'f1' ? (serviceTokens || createServiceTokenProvider({ ...f1, timeoutMs, fetchImpl })) : null;

  // INTEGRASI-K2 Token untuk F-2: JWT pengguna F-1 bila ada, selain itu JWT akun layanan F-4 (mode f1) atau token tetap.
  async function credential(userJwt, refresh = false) {
    if (auth !== 'f1') return { token, kind: 'static' };
    if (userJwt) return { token: userJwt, kind: 'user' };
    try {
      return { token: await service.get({ refresh }), kind: 'service' };
    } catch (err) {
      throw new ReferenceError503(`Token layanan F-4 untuk Kelompok 2 tidak dapat diperoleh dari layanan identitas Kelompok 1 (${err.message}).`);
    }
  }

  return {
    mode: 'f2',
    authMode: auth,
    async get(id, { userJwt = null } = {}) {
      const url = `${root}/api/v1/referensi/sdm/${encodeURIComponent(id)}`;
      // Jejak panggilan sisi konsumen: waktu UTC, method, URL, dan status respons F-2 (token tidak dicatat).
      const trace = (status, note) => {
        const entry = { at: new Date().toISOString(), method: 'GET', url, status, note };
        if (onCall) onCall(entry);
        if (process.env.F2_CALL_LOG === '1') console.log(`[panggilan F-2] ${entry.at} GET ${url} -> ${status}${note ? ` (${note})` : ''}`);
      };
      const call = async (cred) => {
        try {
          return await fetchImpl(url, {
            headers: { Authorization: `Bearer ${cred.token}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (err) {
          // INTEGRASI-K2 Layanan Kelompok 2 tidak dapat dihubungi atau melewati batas waktu → 503, pengajuan tidak disimpan.
          trace('-', `gagal terhubung: ${err.name}; token ${cred.kind}`);
          throw new ReferenceError503('Layanan referensi karyawan (Kelompok 2) tidak dapat dihubungi. Coba lagi beberapa saat.');
        }
      };
      let cred = await credential(userJwt);
      let res = await call(cred);
      trace(res.status, `token ${cred.kind}`);
      // JWT akun layanan bisa kedaluwarsa atau F-1 dijalankan ulang: minta token baru sekali, lalu ulangi panggilan.
      if (res.status === 401 && cred.kind === 'service') {
        cred = await credential(null, true);
        res = await call(cred);
        trace(res.status, 'token service (diperbarui)');
      }
      // INTEGRASI-K2 404 dari Kelompok 2 → karyawan tidak ditemukan (404 EMPLOYEE_NOT_FOUND di F-4, pesan diseragamkan INT-06).
      if (res.status === 404) return null;
      // INTEGRASI-K2 Token F-4 ditolak Kelompok 2 → 503, karena masalahnya ada pada akses antarlayanan, bukan pada pengguna.
      if (res.status === 401 || res.status === 403) {
        throw new ReferenceError503('Layanan referensi karyawan (Kelompok 2) menolak akses layanan F-4. Hubungi admin sistem.');
      }
      if (res.status !== 200) {
        throw new ReferenceError503('Layanan referensi karyawan (Kelompok 2) sedang bermasalah. Coba lagi beberapa saat.');
      }
      const ref = await res.json();
      const extra = supplements[ref.employeeId] || {};
      const employee = {
        employeeId: ref.employeeId,
        displayName: ref.namaLengkap,
        employmentType: STATUS_MAP[normalizeStatus(ref.statusKerja)] || 'OTHER',
        statusKerja: ref.statusKerja,
        hireDate: extra.hireDate ?? null,
        // Profil yang diarsipkan di F-2 (isArsip true, mulai 6bed45c) dianggap tidak aktif.
        active: ref.isArsip === true ? false : (extra.active ?? true),
        archived: ref.isArsip === true,
        source: 'f2',
      };
      cache.set(employee.employeeId, employee);
      return employee;
    },
    name: (id) => cache.get(id)?.displayName ?? null,
  };
}

module.exports = { createEmployeeDirectory, ReferenceError503, normalizeStatus };
