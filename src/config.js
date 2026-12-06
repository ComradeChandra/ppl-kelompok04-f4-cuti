'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Membaca .env sederhana tanpa dependensi tambahan. Variabel lingkungan yang sudah ada tidak ditimpa.
function loadEnv(file = path.join(__dirname, '..', '.env')) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

function getConfig() {
  loadEnv();
  return {
    port: Number(process.env.PORT || 3000),
    seedFile: path.resolve(__dirname, '..', process.env.SEED_FILE || 'seed/seed.json'),
    demoToday: process.env.DEMO_TODAY || null,
    // Berkas basis data SQLite untuk penyimpanan permanen (T-03). Hapus dengan npm run reset-data untuk kembali ke seed.
    dataFile: path.resolve(__dirname, '..', process.env.DATA_FILE || 'data/f4-cuti.db'),
    // AU-05: simulasi kegagalan penulisan audit. Aktif dengan SIMULATE_AUDIT_FAILURE=true atau argumen --simulate-audit-failure.
    simulateAuditFailure: process.env.SIMULATE_AUDIT_FAILURE === 'true' || process.argv.includes('--simulate-audit-failure'),
    // Sumber autentikasi: seed (token uji) atau f1 (JWT dari login Kelompok 1, INT-03).
    auth: {
      source: process.env.AUTH_SOURCE || 'seed',
      baseUrl: process.env.F1_BASE_URL || 'http://localhost:4100',
      jwtSecret: process.env.F1_JWT_SECRET || '',
      timeoutMs: Number(process.env.F1_TIMEOUT_MS || 3000),
    },
    employees: {
      source: process.env.EMPLOYEE_SOURCE || 'seed',
      baseUrl: process.env.F2_BASE_URL || '',
      token: process.env.F2_TOKEN || '',
      timeoutMs: Number(process.env.F2_TIMEOUT_MS || 3000),
      // BUG-INT-02: cara F-4 mengautentikasi diri ke F-2. static = F2_TOKEN (F-2 s.d. c8cac72);
      // f1 = JWT layanan identitas Kelompok 1 (F-2 6bed45c ke atas).
      auth: process.env.F2_AUTH || 'static',
      f1: {
        baseUrl: process.env.F1_BASE_URL || 'http://localhost:4100',
        username: process.env.F1_SERVICE_USERNAME || '',
        password: process.env.F1_SERVICE_PASSWORD || '',
      },
    },
  };
}

module.exports = { getConfig };
