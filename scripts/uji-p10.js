'use strict';
// Uji minggu 10 F-4: integrasi domain SDM → cuti → payroll.
// Rantai: F-2 (referensi karyawan, API nyata lokal) → F-4 (pengajuan dan persetujuan cuti) → API-K04-07 status cuti
// yang dibaca layanan F-5 (payroll; dipanggil dengan token layanan F-5 dari seed karena aplikasi F-5 belum tersedia).
// Prasyarat: layanan F-2 berjalan di F2_BASE_URL (bawaan http://localhost:8080).
// Jalankan dari akar repo: node scripts/uji-p10.js . <SHA F-2> [akhiran]
//   → menulis bukti/p10-integrasi[-akhiran]-log.txt dan bukti/p10-integrasi[-akhiran]-responses.json.
// Bukti tersimpan: bukti/p10-integrasi-log.txt (5 Des, dc5b2fa) dan bukti/p10-integrasi-ulang-log.txt (7 Des, 322d1e8).
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execSync } = require('node:child_process');

const repo = path.resolve(process.argv[2] || '.');
const F2_SHA = process.argv[3] || '(tidak dicatat)';
const SUFFIX = process.argv[4] ? `-${process.argv[4].replace(/[^a-z0-9]/gi, '')}` : '';
const { createApp } = require(path.join(repo, 'src', 'app'));
const { createEmployeeDirectory } = require(path.join(repo, 'src', 'employees'));
const SEED = path.join(repo, 'seed', 'seed.json');
const F2 = (process.env.F2_BASE_URL || 'http://localhost:8080').replace(/\/+$/, '');
const DEMO = '2026-11-09';
const SANDY = '01929b4a-5f10-7a22-9d44-3c8f1b2e7a90';
const sha = (() => { try { return execSync('git rev-parse HEAD', { cwd: repo }).toString().trim(); } catch { return '?'; } })();
const version = require(path.join(repo, 'package.json')).version;

const lines = [];
const responses = [];
const summary = [];
const calls = [];
const log = (s = '') => { lines.push(s); console.log(s); };
const mask = (t) => (t ? `${t.slice(0, 9)}***` : '-');
let seq = 0;

async function start(employees) {
  const server = http.createServer(createApp(SEED, { demoToday: DEMO, employees }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

async function step(s, id, title, method, url, token, body, expect) {
  seq += 1;
  const requestId = `p10-${id.toLowerCase()}-${String(seq).padStart(2, '0')}`;
  const before = calls.length;
  const res = await fetch(s.base + url, {
    method,
    headers: { 'X-Request-Id': requestId, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  const ok = res.status === expect;
  const at = new Date().toISOString();
  responses.push({ id, at, method, url, requestId: res.headers.get('x-request-id'), status: res.status, body: data });
  log(`[${id}] ${title}`);
  log(`    ${method} ${url}   token: ${mask(token)}   X-Request-Id: ${res.headers.get('x-request-id')}   waktu: ${at}`);
  if (body) log(`    body: ${JSON.stringify(body)}`);
  log(`    → HTTP ${res.status} ${ok ? '(sesuai harapan)' : `(DIHARAPKAN ${expect})`}`);
  log(`    ${JSON.stringify(data)}`);
  const made = calls.slice(before);
  if (made.length) log(`    Panggilan F-4 ke F-2: ${made.map((c) => `GET ${c.url.replace(F2, '')} -> ${c.status}${c.note ? ` (${c.note})` : ''}`).join('; ')}`);
  log();
  summary.push([id, ok]);
  if (!ok) process.exitCode = 1;
  return { status: res.status, body: data };
}
const check = (id, text, ok) => { log(`[${id}] ${text} → ${ok ? 'SESUAI' : 'TIDAK SESUAI'}`); log(); summary.push([id, ok]); if (!ok) process.exitCode = 1; };
const status5 = (s, from, to, id, title, token = 'token-uji-f5', employeeId = SANDY, expect = 200) =>
  step(s, id, title, 'GET', `/api/v1/leave-status?employeeId=${employeeId}&from=${from}&to=${to}`, token, null, expect);

(async () => {
  try { await (await fetch(`${F2}/`, { signal: AbortSignal.timeout(3000) })).text(); } catch {
    console.error(`F-2 tidak terjangkau di ${F2}.`); process.exit(1);
  }
  const live = { source: 'f2', baseUrl: F2, token: 'token-coo', onCall: (c) => calls.push(c) };
  log('UJI MINGGU 10 F-4: INTEGRASI DOMAIN SDM → CUTI → PAYROLL');
  log(`F-4: repo ComradeChandra/ppl-kelompok04-f4-cuti SHA ${sha} (kontrak ${version}), dijalankan dari skrip (penyimpanan SQLite di memori, mulai dari seed)`);
  log(`F-2: ${F2} API-K02-17, repo derrwnd/PPL-F-2 commit ${F2_SHA}, API NYATA lokal; token layanan ke F-2 disamarkan`);
  log('F-5: aplikasi F-5 belum tersedia untuk diuji; API-K04-07 dipanggil dengan token layanan F-5 (token-uji-f5, MOCK F-1)');
  log(`F-1: token pengguna dari seed (AUTH_SOURCE=seed, MOCK). Tanggal demo ${DEMO} (Senin, Asia/Jakarta). Dijalankan ${new Date().toISOString()}, Node ${process.version}`);
  log('='.repeat(84));

  // ---------------- INT-01 ----------------
  log('INT-01 ALUR BERHASIL: karyawan F-2 → pengajuan dan persetujuan F-4 → status cuti untuk F-5');
  let s = await start(live);
  await step(s, 'INT-01.0', 'F-5 membaca status cuti Sandy November sebelum ada pengajuan', 'GET', `/api/v1/leave-status?employeeId=${SANDY}&from=2026-11-01&to=2026-11-30`, 'token-uji-f5', null, 200);
  const created = await step(s, 'INT-01.1', 'Sandy (employeeId dari F-2) mengirim cuti tahunan 23-24 Nov 2026', 'POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2',
    { leaveType: 'ANNUAL', startDate: '2026-11-23', endDate: '2026-11-24', reason: 'Urusan keluarga' }, 201);
  const id = created.body?.leaveRequestId;
  await step(s, 'INT-01.2', 'COO menyetujui (tahap 1)', 'POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-coo', { decision: 'APPROVE' }, 200);
  await step(s, 'INT-01.3', 'CEO menyetujui (keputusan akhir)', 'POST', `/api/v1/leave-requests/${id}/decisions`, 'token-uji-ceo', { decision: 'APPROVE' }, 200);
  const st = await status5(s, '2026-11-01', '2026-11-30', 'INT-01.4', 'F-5 membaca status cuti Sandy periode payroll November');
  const item = st.body?.items?.[0];
  check('INT-01.5', `Jejak ID: employeeId F-2 ${SANDY} sama di F-4 dan respons untuk F-5; leaveRequestId ${id}; status ${item?.status}; workingDaysInRange ${item?.workingDaysInRange}; paid ${item?.paid}`,
    st.body?.employeeId === SANDY && item?.leaveRequestId === id && item?.status === 'APPROVED' && item?.workingDaysInRange === 2 && item?.paid === true);
  const au = await step(s, 'INT-01.6', 'HR membaca jejak audit pengajuan ini', 'GET', `/api/v1/audit-events?objectId=${id}`, 'token-uji-hr', null, 200);
  const actions = (au.body?.items || []).map((e) => `${e.action}(${e.actorRole}, req ${e.requestId})`);
  log(`    Audit: ${actions.join('; ')}`);
  check('INT-01.7', 'Audit memuat SUBMITTED, APPROVED_COO, APPROVED_CEO dengan requestId yang sama dengan request INT-01.1 s.d. INT-01.3',
    ['p10-int-01.1-02', 'p10-int-01.2-03', 'p10-int-01.3-04'].every((r) => (au.body?.items || []).some((e) => e.requestId === r)));
  log('='.repeat(84));

  // ---------------- INT-03 ----------------
  log('INT-03 PERUBAHAN SUMBER: Sandy membatalkan cuti yang sudah disetujui → status untuk F-5 ikut berubah');
  await step(s, 'INT-03.1', 'Sandy membatalkan pengajuan sebelum tanggal mulai', 'POST', `/api/v1/leave-requests/${id}/cancel`, 'token-uji-karyawan-f2', null, 200);
  const after = await status5(s, '2026-11-01', '2026-11-30', 'INT-03.2', 'F-5 membaca ulang periode November');
  check('INT-03.3', `Sebelum pembatalan 1 cuti APPROVED (2 hari kerja); sesudah ${after.body?.items?.length} item`, after.body?.items?.length === 0);
  const au2 = await step(s, 'INT-03.4', 'HR membaca audit pembatalan', 'GET', `/api/v1/audit-events?objectId=${id}&action=LEAVE_CANCELLED`, 'token-uji-hr', null, 200);
  const c = au2.body?.items?.[0];
  check('INT-03.5', `Audit LEAVE_CANCELLED: pelaku ${c?.actorRole}, before ${JSON.stringify(c?.before)}, after ${JSON.stringify(c?.after)}`,
    c?.before?.status === 'APPROVED' && c?.after?.status === 'CANCELLED');
  log('INT-03b BATAS PERIODE (rentang inklusif) dengan pengajuan baru 30 Nov - 1 Des');
  const c2 = await step(s, 'INT-03.6', 'Sandy mengirim cuti tahunan 30 Nov - 1 Des 2026 (melewati batas bulan)', 'POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2',
    { leaveType: 'ANNUAL', startDate: '2026-11-30', endDate: '2026-12-01', reason: 'Acara keluarga' }, 201);
  await step(s, 'INT-03.7', 'COO menyetujui', 'POST', `/api/v1/leave-requests/${c2.body?.leaveRequestId}/decisions`, 'token-uji-coo', { decision: 'APPROVE' }, 200);
  await step(s, 'INT-03.8', 'CEO menyetujui', 'POST', `/api/v1/leave-requests/${c2.body?.leaveRequestId}/decisions`, 'token-uji-ceo', { decision: 'APPROVE' }, 200);
  const nov = await status5(s, '2026-11-01', '2026-11-30', 'INT-03.9', 'F-5 periode November (to = 30 Nov, tepat di batas)');
  const des = await status5(s, '2026-12-01', '2026-12-31', 'INT-03.10', 'F-5 periode Desember (from = 1 Des, tepat di batas)');
  check('INT-03.11', `Cuti lintas bulan: workingDays ${nov.body?.items?.[0]?.workingDays}; November workingDaysInRange ${nov.body?.items?.[0]?.workingDaysInRange}, Desember ${des.body?.items?.[0]?.workingDaysInRange}`,
    nov.body?.items?.[0]?.workingDaysInRange === 1 && des.body?.items?.[0]?.workingDaysInRange === 1);
  await s.close();
  log('='.repeat(84));

  // ---------------- INT-02 ----------------
  log('INT-02 GAGAL ATAU DITOLAK');
  s = await start(live);
  await status5(s, '2026-11-01', '2026-11-30', 'INT-02.1', 'Peran tidak sesuai: token karyawan membaca API status cuti (khusus F-3/F-5)', 'token-uji-karyawan-f2', SANDY, 403);
  await status5(s, '2026-11-01', '2026-11-30', 'INT-02.2', 'Tanpa token', null, SANDY, 401);
  await status5(s, '2026-11-01', '2026-11-30', 'INT-02.3', 'employeeId tidak dikenal F-2 (UUID v7 asing)', 'token-uji-f5', '01929b4a-0000-7000-8000-000000000000', 404);
  await status5(s, '2026-11-01', '2026-12-15', 'INT-02.4', 'Rentang lebih dari 31 hari', 'token-uji-f5', SANDY, 400);
  await s.close();
  const down = await start({ source: 'f2', baseUrl: 'http://127.0.0.1:9', token: 'token-coo', timeoutMs: 1500, onCall: (x) => calls.push(x) });
  const t0 = Date.now();
  await status5(down, '2026-11-01', '2026-11-30', 'INT-02.5', 'Layanan F-2 mati: F-5 membaca status cuti', 'token-uji-f5', SANDY, 503);
  log(`    Durasi sampai respons: ${Date.now() - t0} ms (batas waktu panggilan ke F-2 1500 ms)`);
  await step(down, 'INT-02.6', 'Layanan F-2 mati: Sandy mengirim pengajuan', 'POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2',
    { leaveType: 'ANNUAL', startDate: '2026-11-23', endDate: '2026-11-24', reason: 'Urusan keluarga' }, 503);
  await step(down, 'INT-02.7', 'Kondisi data setelah gagal: daftar pengajuan Sandy (dibaca tanpa F-2)', 'GET', '/api/v1/leave-requests?scope=mine', 'token-uji-karyawan-f2', null, 200);
  await down.close();
  log('='.repeat(84));

  // ---------------- INT-04 (simulasi kontrak F-2 terbaru) ----------------
  log('INT-04 SIMULASI: respons API-K02-17 versi F-2 terbaru (commit 6bed45c, PostgreSQL) yang memakai statusKerja "Karyawan" (huruf kapital)');
  log('    Ini SIMULASI: F-2 6bed45c membutuhkan PostgreSQL yang tidak tersedia di mesin uji. Bentuk respons diambil dari database/schema.sql F-2.');
  const fakeFetch = async () => new Response(JSON.stringify({ employeeId: SANDY, nomorPegawai: 'SDM-2026-001', namaLengkap: 'Sandy Walsh', jabatanId: '01929b4a-83a1-7d55-8b12-9f7c2e4a6b10', namaJabatan: 'Project Manager', statusKerja: 'Karyawan' }), { status: 200 });
  const dirNew = createEmployeeDirectory({ seed: JSON.parse(fs.readFileSync(SEED, 'utf8')), source: 'f2', baseUrl: 'http://f2-sim', token: 'x', fetchImpl: fakeFetch });
  const sim = http.createServer(createApp(SEED, { demoToday: DEMO, employeeDirectory: dirNew }));
  await new Promise((r) => sim.listen(0, '127.0.0.1', r));
  const simS = { base: `http://127.0.0.1:${sim.address().port}` };
  await step(simS, 'INT-04.1', 'Sandy (statusKerja "Karyawan") mengirim cuti tahunan; harapan bisnis: diterima 201 karena ia karyawan', 'POST', '/api/v1/leave-requests', 'token-uji-karyawan-f2',
    { leaveType: 'ANNUAL', startDate: '2026-11-23', endDate: '2026-11-24', reason: 'Urusan keluarga' }, 201);
  await new Promise((r) => sim.close(r));
  log('='.repeat(84));

  const ok = summary.filter(([, v]) => v).length;
  log(`RINGKASAN: ${summary.length} pemeriksaan, ${ok} sesuai, ${summary.length - ok} tidak sesuai.`);
  log(summary.map(([i, v]) => `${i}:${v ? 'OK' : 'X'}`).join('  '));
  fs.writeFileSync(path.join(repo, 'bukti', `p10-integrasi${SUFFIX}-log.txt`), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(repo, 'bukti', `p10-integrasi${SUFFIX}-responses.json`), JSON.stringify(responses, null, 2));
})().catch((e) => { console.error(e); process.exitCode = 1; });
