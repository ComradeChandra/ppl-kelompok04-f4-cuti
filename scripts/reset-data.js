'use strict';
// Mengosongkan penyimpanan permanen sehingga layanan berikutnya dimulai lagi dari seed/seed.json.
// Hentikan layanan (npm start) lebih dulu sebelum menjalankan skrip ini.
const fs = require('node:fs');
const { getConfig } = require('../src/config');

const { dataFile } = getConfig();
let removed = 0;
for (const f of [dataFile, `${dataFile}-wal`, `${dataFile}-shm`]) {
  if (fs.existsSync(f)) {
    fs.rmSync(f);
    removed += 1;
  }
}
console.log(removed ? `Penyimpanan dikosongkan: ${dataFile}` : `Belum ada penyimpanan di ${dataFile}; tidak ada yang dihapus.`);
