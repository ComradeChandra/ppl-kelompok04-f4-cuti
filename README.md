# F-4 Pengajuan dan Persetujuan Cuti

Repositori layanan F-4 Pengajuan dan Persetujuan Cuti untuk ERP PT Anaheim Nimbus Universal
(Proyek Perangkat Lunak, Kelas F, Kelompok 4).

Alur utama yang berjalan: **ajukan → validasi → keputusan COO/CEO → status**. Data karyawan dapat dibaca dari API
Kelompok 2 (lihat bagian integrasi) atau mock seed; token F-1 dan hari libur F-3 masih memakai mock seed.

## Isi repositori

| Path | Isi |
|---|---|
| `openapi/openapi.yaml` | Kontrak OpenAPI 3.0.3 versi 1.3.0 (1.0.0 dibekukan untuk asesmen tengah semester; perubahan di `CHANGELOG.md`). |
| `openapi/examples/` | Contoh respons JSON fiktif yang sama dengan contoh di `openapi.yaml`. |
| `CHANGELOG.md` | Riwayat perubahan kontrak dan alasannya. |
| `src/` | Kode layanan Node.js tanpa dependensi tambahan; `src/store.js` berisi penyimpanan permanen SQLite (`node:sqlite`) dan tabel audit. |
| `seed/seed.json` | Data fiktif: karyawan (mock F-2), token uji per peran (mock F-1), hari libur (mock F-3), saldo, dan pengajuan awal. |
| `test/` | Uji otomatis alur utama, kasus gagal, dan API-K04-07. |
| `scripts/demo.js` | Skrip demo alur utama minggu 4; hasilnya disimpan di `bukti/demo-log.txt`. |
| `scripts/integrasi-f2.js` | Uji integrasi pertemuan 6 terhadap API Kelompok 2 yang berjalan; hasilnya di `bukti/p6-integrasi-f2-log.txt`. |
| `scripts/uji-p9-audit.js` | Uji pertemuan 9 bagian audit: AU-01 s.d. AU-06 (termasuk restart proses dan simulasi audit gagal) dan T-08; hasilnya di `bukti/p9-qa-log.txt` dan `bukti/p9-qa-responses.json`. |
| `scripts/integrasi-f1.js` | Uji INT-03: login di layanan Kelompok 1 lalu memakai JWT-nya di F-4; hasilnya di `bukti/p9-integrasi-f1-log.txt`. |
| `scripts/integrasi-p10.js` | Uji ulang minggu 10 (BUG-INT-01/02) terhadap F-2 terbaru dan F-1 asli; hasilnya di `bukti/p10-bug-int-log.txt`. |
| `scripts/reset-data.js` | Mengosongkan penyimpanan permanen (`npm run reset-data`) agar layanan dimulai lagi dari seed. |
| `scripts/uji-p5.js` | Uji pertemuan 5: buat, lihat, ubah draf dan validasi VAL-01 sampai VAL-05; hasilnya di `bukti/p5-log.txt`. |
| `bukti/` | Log dan respons mentah demo minggu 4 (`demo-*`), uji pertemuan 5 (`p5-*`), dan integrasi pertemuan 6 (`p6-*`). |
| `.env.example` | Konfigurasi contoh untuk lingkungan lokal. |
| `.github/workflows/check.yml` | CI: `npm ci`, `npm test`, `npm run build`, `npm run demo`, `npm run uji:p5`, dan `npm run uji:p9` pada setiap push dan pull request. |

## Prasyarat

- Node.js 22.13 atau lebih baru (npm terpasang bersama Node.js). Basis data memakai SQLite bawaan Node.js
  (`node:sqlite`), sehingga tidak perlu memasang server basis data atau paket tambahan.
- Data disimpan permanen di `data/f4-cuti.db` (dapat diubah dengan `DATA_FILE`). Saat pertama dijalankan, berkas
  ini diisi dari `seed/seed.json`; setelah itu data tetap ada walaupun layanan dijalankan ulang.

## Menjalankan aplikasi

```bash
cp .env.example .env      # Windows: copy .env.example .env
npm ci
npm start
```

Layanan berjalan di `http://localhost:3000`. `DEMO_TODAY=2026-10-27` pada `.env` mengunci tanggal
"hari ini" agar aturan H-7 dan gugur otomatis memberi hasil yang sama setiap kali didemokan.
Kosongkan nilainya untuk memakai tanggal berjalan (Asia/Jakarta).

Endpoint dasar: `GET /health` dan `GET /openapi.yaml`.

Untuk kembali ke data seed (misalnya sebelum demo), hentikan layanan lalu jalankan `npm run reset-data`.

## Jejak audit dan penyimpanan permanen (pertemuan 9)

- Setiap perubahan penting (buat dan ubah draf, kirim, keputusan COO/CEO, pembatalan, gugur otomatis) membuat satu
  catatan di tabel `audit_events`: `eventId`, `occurredAt`, `actorUserId`, `actorRole`, `action`, objek, nilai
  `before`/`after` (status dan saldo), `result`, `reason`, `requestId`, dan `serviceVersion`.
- Setiap respons membawa header `X-Request-Id`. Kirim header ini dari klien untuk menelusuri permintaan; bila tidak
  dikirim, layanan membuat UUID v7.
- Audit dibaca lewat `GET /api/v1/audit-events?objectId={leaveRequestId}` (HR, COO, CEO; peran lain 403). Tidak ada
  endpoint untuk mengubah atau menghapus audit.
- Perubahan data dan auditnya ditulis dalam satu transaksi. Bila audit gagal, semuanya dibatalkan dan layanan membalas
  `500 AUDIT_WRITE_FAILED`. Simulasi kegagalan: `npm run start:audit-gagal` (atau `SIMULATE_AUDIT_FAILURE=true`).
- Uji lengkap dengan restart proses: `npm run uji:p9` (hasil di `bukti/p9-qa-log.txt` dan `bukti/p9-qa-responses.json`).

## F-2 terbaru dengan JWT Kelompok 1 (minggu 10)

F-2 mulai commit 6bed45c memakai PostgreSQL dan hanya menerima JWT dari layanan identitas Kelompok 1. Untuk memakainya:

1. Jalankan F-1 dan F-2 dengan `JWT_SECRET` yang sama (F-2 juga perlu `DATABASE_URL` PostgreSQL dan `node database/setup.js`).
2. Di `.env` F-4 isi `EMPLOYEE_SOURCE=f2`, `F2_BASE_URL`, `F2_AUTH=f1`, `F1_BASE_URL`, `F1_SERVICE_USERNAME`, dan
   `F1_SERVICE_PASSWORD` (akun layanan F-4 di F-1), lalu `npm start`.
3. Bila pengguna login lewat F-1 (`AUTH_SOURCE=f1`), JWT pengguna itu yang diteruskan ke F-2.

Uji ulang terhadap layanan asli: `npm run integrasi:p10 -- --f2-sha=<SHA F-2> --f1-sha=<SHA F-1>` dengan `F2_BASE_URL`,
`F1_BASE_URL`, dan `F1_JWT_SECRET`; hasil di `bukti/p10-bug-int-log.txt`. statusKerja F-2 dicocokkan tanpa membedakan
huruf ("Karyawan" = "karyawan"), dan profil arsip (`isArsip`) dianggap tidak aktif.

## Login Kelompok 1 (INT-03, pertemuan 9)

Mode bawaan memakai token uji seed. Untuk memakai login asli layanan identitas Kelompok 1 (repo `Izra29/PPL_F1`):

1. Jalankan F-1: `npm install` lalu `npm start` di repo F-1 (port 4100).
2. Di `.env` F-4 isi `AUTH_SOURCE=f1`, `F1_BASE_URL=http://localhost:4100`, dan `F1_JWT_SECRET` sama dengan
   `JWT_SECRET` F-1, lalu `npm start`.
3. Login di F-1 (`POST /auth/login`), lalu pakai `accessToken` sebagai `Authorization: Bearer ...` ke F-4.

F-4 memverifikasi JWT HS256 sendiri (tanpa paket tambahan), lalu mengambil `employeeId` dan status akun dari
`GET /identity/accounts/{accountId}`. Pemetaan peran (asumsi, menunggu konfirmasi): COO→COO, CEO→CEO, ADMIN→HR,
peran lain→EMPLOYEE. Token layanan F-3/F-5 tetap memakai token uji seed. Uji: `npm run integrasi:f1 -- --f1-sha=<SHA F-1>`
(hasil di `bukti/p9-integrasi-f1-log.txt`).

## Menjalankan demo alur utama

```bash
npm run demo
```

Skrip menjalankan layanan dari seed, lalu memanggil API secara berurutan:

1. Karyawan melihat saldo, lalu mengajukan cuti tahunan 2 sampai 4 November 2026 → `PENDING_COO`.
2. COO menyetujui → `PENDING_CEO`; CEO menyetujui → `APPROVED`, saldo berkurang dari 9 menjadi 6.
3. F-5 membaca status cuti November melalui API-K04-07.
4. Kasus ditolak: kurang dari H-7 hari kerja (422), melebihi saldo (422), COO memutus ulang (409),
   karyawan mencoba menyetujui (403).

Hasilnya tercetak di terminal dan tersimpan di `bukti/demo-log.txt`.

## Integrasi API referensi karyawan Kelompok 2 (pertemuan 6)

Secara bawaan data karyawan dibaca dari mock `seed/seed.json`. Untuk memakai API Kelompok 2
(API-K02-17 `GET /api/v1/referensi/sdm/{employeeId}`, repo `derrwnd/PPL-F-2`):

1. Jalankan layanan F-2 di folder repo F-2: `npm install` lalu `npx tsx src/app.ts` (port 8080).
2. Di repo ini, isi `.env`:
   ```
   EMPLOYEE_SOURCE=f2
   F2_BASE_URL=http://localhost:8080
   F2_TOKEN=token-coo
   ```
3. Jalankan `npm start`. `GET /health` menampilkan `"employeeSource": "f2"`.
4. Uji integrasi otomatis (alur berhasil dan kasus gagal): `npm run integrasi:f2`.
   Hasilnya di `bukti/p6-integrasi-f2-log.txt`.

Akun uji untuk karyawan F-2: `token-uji-karyawan-f2` (Sandy Walsh, statusKerja karyawan) dan
`token-uji-karyawan-f2-kontrak` (Rina Maharani, statusKerja kontrak). Tanggal masuk kerja keduanya sementara
diambil dari `seed/seed.json` bagian `employeeSupplements` karena API-K02-17 belum memuatnya.

Bila API Kelompok 2 tidak terjangkau, operasi yang membutuhkan referensi karyawan dibalas
`503 REFERENCE_UNAVAILABLE` tanpa menyimpan data.

## Uji pertemuan 5: draf pengajuan dan validasi dasar

```bash
npm run uji:p5
```

Skrip menjalankan B-01 sampai B-13 pada tanggal demo 2026-10-27: buat draf (`submit: false`), lihat, ubah
dengan `PATCH`, lihat ulang, lalu kasus ditolak VAL-01 (tanggal bertumpuk, 409), VAL-02 (tanggal akhir
sebelum tanggal mulai, 400), VAL-03 (karyawan EMP-999 tidak dikenal, 404), VAL-04 (bukan pemilik 403;
sudah dikirim 409), VAL-05 (kurang dari H-7 hari kerja, 422), dan request tanpa token (401).
Hasilnya tersimpan di `bukti/p5-log.txt`.

```bash
# Buat draf, ubah draf, lalu kirim draf (ganti {id} dengan leaveRequestId dari respons pertama)
curl -X POST http://localhost:3000/api/v1/leave-requests \
  -H "Authorization: Bearer token-uji-karyawan" -H "Content-Type: application/json" \
  -d '{"leaveType":"ANNUAL","startDate":"2026-11-09","endDate":"2026-11-11","reason":"Menghadiri pernikahan saudara","submit":false}'
curl -X PATCH http://localhost:3000/api/v1/leave-requests/{id} \
  -H "Authorization: Bearer token-uji-karyawan" -H "Content-Type: application/json" \
  -d '{"endDate":"2026-11-12","reason":"Menghadiri pernikahan saudara di luar kota"}'
curl -X POST http://localhost:3000/api/v1/leave-requests/{id}/submit -H "Authorization: Bearer token-uji-karyawan"
```

## Mencoba manual dengan curl

```bash
# 1. Karyawan mengajukan cuti tahunan
curl -X POST http://localhost:3000/api/v1/leave-requests \
  -H "Authorization: Bearer token-uji-karyawan" -H "Content-Type: application/json" \
  -d '{"leaveType":"ANNUAL","startDate":"2026-11-02","endDate":"2026-11-04","reason":"Acara keluarga"}'

# 2. COO lalu CEO menyetujui (ganti {id} dengan leaveRequestId dari langkah 1)
curl -X POST http://localhost:3000/api/v1/leave-requests/{id}/decisions \
  -H "Authorization: Bearer token-uji-coo" -H "Content-Type: application/json" -d '{"decision":"APPROVE"}'
curl -X POST http://localhost:3000/api/v1/leave-requests/{id}/decisions \
  -H "Authorization: Bearer token-uji-ceo" -H "Content-Type: application/json" -d '{"decision":"APPROVE"}'

# 3. F-5 membaca status cuti
curl -H "Authorization: Bearer token-uji-f5" \
  "http://localhost:3000/api/v1/leave-status?employeeId=EMP-001&from=2026-11-01&to=2026-11-30"
```

## Menjalankan uji

```bash
npm test
npm run build
```

`npm test` menguji alur utama, validasi (H-7, saldo, kelayakan, lintas tahun, bentrok tanggal, tenaga ahli,
cuti sakit, cuti haid, cuti hamil 3 bulan), transisi status (403, 409, 422), pembatalan, gugur otomatis, idempotensi,
API-K04-07 (200, 400, 401, 403, 404), serta jejak audit, hak akses audit, penyimpanan setelah restart, dan
rollback saat audit gagal (`test/audit.test.js`). `npm run build` memeriksa berkas wajib, keabsahan JSON, dan
memuat aplikasi.

## Data fiktif dan akun uji (mock F-1)

Token hanya untuk uji lokal, bukan token F-1 asli.

| Token | Peran | Karyawan |
|---|---|---|
| `token-uji-karyawan` | EMPLOYEE | EMP-001 Nadia Prameswari (berhak, sisa saldo 9 hari, 1 pengajuan menunggu) |
| `token-uji-karyawan-2` | EMPLOYEE | EMP-003 Sinta Maharani (karyawan lain, untuk uji kepemilikan) |
| `token-uji-karyawan-3` | EMPLOYEE | EMP-999 (tidak ada di referensi karyawan, untuk uji relasi data) |
| `token-uji-karyawan-baru` | EMPLOYEE | EMP-002 Raka Wiratama (masa kerja belum 12 bulan) |
| `token-uji-karyawan-sinta` | EMPLOYEE | EMP-003 Sinta Maharani (sudah 1 hari cuti haid Oktober) |
| `token-uji-tenaga-ahli` | EMPLOYEE | EMP-004 Laras Anindita (tenaga ahli, ditolak mengajukan) |
| `token-uji-coo` | COO | Bima Saputra |
| `token-uji-ceo` | CEO | Maya Lestari |
| `token-uji-hr` | HR | Dewi Kartika |
| `token-uji-f3` / `token-uji-f5` | Akun layanan F-3 / F-5 | - |

Data selalu kembali ke isi `seed/seed.json` setiap kali layanan dijalankan ulang.

## Mengganti mock dengan API asli

Bagian yang akan diganti ada di `src/app.js` (fungsi `auth` untuk token F-1, peta `employees` untuk
data F-2, dan `holidays` untuk kalender F-3). Setelah kelompok pemilik menerbitkan API, alamatnya
ditambahkan ke `.env` dan `npm run demo` dijalankan ulang dengan skenario yang sama.

## Membuka kontrak OpenAPI

- https://editor.swagger.io → File > Import URL →
  `https://raw.githubusercontent.com/ComradeChandra/ppl-kelompok04-f4-cuti/main/openapi/openapi.yaml`
- Mock dari kontrak: `npx @stoplight/prism-cli mock openapi/openapi.yaml` (berjalan di `http://127.0.0.1:4010`).

## Konvensi

- employeeId mengikuti seed bersama kelas dari Kelompok 2 (contoh `EMP-001`); ID yang diterbitkan F-4 dan userId berupa UUID v7.
- Tanggal cuti `YYYY-MM-DD`; waktu kejadian RFC 3339 UTC; zona bisnis Asia/Jakarta.
- Status cuti (draf dipakai sejak 1.1.0): `DRAFT`, `PENDING_COO`, `PENDING_CEO`, `APPROVED`, `REJECTED`, `CANCELLED`, `EXPIRED`.
- Kesalahan: `{ "code": "...", "message": "..." }`.
