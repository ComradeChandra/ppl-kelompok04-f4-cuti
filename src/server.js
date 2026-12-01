'use strict';
const http = require('node:http');
const { getConfig } = require('./config');
const { createApp } = require('./app');

const config = getConfig();
const app = createApp(config.seedFile, {
  demoToday: config.demoToday,
  employees: config.employees,
  auth: config.auth,
  dataFile: config.dataFile,
  simulateAuditFailure: config.simulateAuditFailure,
});
const server = http.createServer(app);
server.listen(config.port, () => {
  console.log(`Layanan F-4 berjalan di http://localhost:${server.address().port}`);
  if (config.demoToday) console.log(`Tanggal demo dikunci: ${config.demoToday}`);
  console.log(config.employees.source === 'f2'
    ? `Referensi karyawan: API Kelompok 2 di ${config.employees.baseUrl}`
    : 'Referensi karyawan: mock seed/seed.json');
  console.log(config.auth.source === 'f1'
    ? `Autentikasi: JWT layanan identitas Kelompok 1 di ${config.auth.baseUrl}`
    : 'Autentikasi: token uji seed/seed.json (mock Kelompok 1)');
  console.log(`Penyimpanan permanen: ${config.dataFile} (kosongkan dengan npm run reset-data)`);
  if (config.simulateAuditFailure) console.log('PERHATIAN: simulasi kegagalan audit AKTIF (AU-05). Setiap perubahan akan dibatalkan.');
});
