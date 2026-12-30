// P8a.7 (docs/migration-plan.md «14. FX ثم P8a»، PERF-5): سكربت حمل محلي بلا اعتماد. يشغّل الخادم داخل العملية (createApp) على
// قاعدة SQLite مؤقتة، كالإنتاج اليوم، ويقيس بـ fetch المدمج في Node:
//   login      N دخولاً بالتوازي C، والوقت لكل دخول (الوسيط وp95) وعدد الدخول في الثانية؛
//   sync       1000 عملية item.add في /sync/push بدفعات 200 (حدّ المسار)، والوقت لكل دفعة وعدد العمليات في الثانية؛
//   analytics  R طلباً لـ GET /analytics على متجر فيه القطع الألف، الوسيط وp95.
// خارج npm test وtest:pg: يُشغَّل يدوياً، والأرقام محلية تُكتب في الخطة («P8a.7 كما نُفّذ»). وقياس Supabase وCloudflare في قائمة الإطلاق.
//   node --disable-warning=ExperimentalWarning scripts/load/run.mjs [--logins 200] [--concurrency 20] [--ops 1000] [--analytics 30]
// والدخول من عنوان واحد، فـ 300 دخول في 10 دقائق هو حدّ P8a.2 لكل IP؛ والافتراضي 200 تحته.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const arg = (name, d) => { const i = process.argv.indexOf('--' + name); const v = i > 0 ? Number(process.argv[i + 1]) : d; if (!Number.isSafeInteger(v) || v <= 0) { console.error(`--${name} must be a positive integer`); process.exit(1); } return v; };
const LOGINS = arg('logins', 200), CONC = arg('concurrency', 20), OPS = arg('ops', 1000), AN = arg('analytics', 30);
const BATCH = 200;

const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
const ms = (x) => x.toFixed(1);
const report = (name, xs, wall, unit = 1) => console.log(`${name.padEnd(10)} n=${xs.length}  median ${ms(pct(xs, 50))} ms  p95 ${ms(pct(xs, 95))} ms  max ${ms(Math.max(...xs))} ms  ${((xs.length * unit) / (wall / 1000)).toFixed(1)}/s`);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dhahab-load-'));
const db = await require('../../db.js').open(path.join(dir, 'load.db'));
const { createApp } = require('../../server.js');
const srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'a'), uploadDir: path.join(dir, 'u'), googleClientId: '', webDir: path.join(dir, 'w') }));
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const call = async (method, p, body, tok) => {
  const t = performance.now();
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  return { s: r.status, j, dt: performance.now() - t };
};
const must = (r, what) => { if (r.s !== 200) { console.error(what, r.s, JSON.stringify(r.j).slice(0, 300)); process.exit(1); } return r; };

try {
  const pass = 'load-pass-' + '0001';
  const reg = must(await call('POST', '/auth/register', { store_name: 'متجر الحمل', name: 'المالك', password: pass, password_confirm: pass, accept_legal: true }), 'register');
  const store = reg.j.store_id;
  console.log(`node ${process.version}, ${os.cpus()[0]?.model || 'cpu'} x${os.cpus().length}, SQLite file in ${os.tmpdir()}`);

  // login
  const lt = []; let next = 0, token = '';
  const t0 = performance.now();
  await Promise.all(Array.from({ length: CONC }, async () => {
    while (next < LOGINS) { next++; const r = must(await call('POST', '/auth/login', { store_id: store, name: 'المالك', password: pass }), 'login'); lt.push(r.dt); token = r.j.token; }
  }));
  report('login', lt, performance.now() - t0);

  // sync: price.set ثم OPS قطعة
  must(await call('POST', '/sync/push', { ops: [{ op_id: 'load-price-0001', type: 'price.set', t: Date.now(), payload: { prices: { 18: 80000, 21: 100000, 24: 115000 } } }] }, token), 'price.set');
  const st = []; const t1 = performance.now();
  for (let b = 0; b < OPS; b += BATCH) {
    const ops = Array.from({ length: Math.min(BATCH, OPS - b) }, (_, i) => { const n = b + i; return { op_id: 'load-op-' + String(n).padStart(6, '0'), type: 'item.add', t: Date.now(), payload: { item: { id: 'load-it-' + String(n).padStart(6, '0'), name: 'قطعة ' + n, w: 1 + (n % 40) / 4, k: [18, 21, 24][n % 3], origin: ['عراقي محلي', 'إماراتي', 'تركي'][n % 3] } } }; });
    const r = must(await call('POST', '/sync/push', { ops }, token), 'sync');
    const bad = r.j.results.filter((x) => x.status !== 'applied');
    if (bad.length) { console.error('sync rejected', JSON.stringify(bad[0])); process.exit(1); }
    st.push(r.dt);
  }
  const syncWall = performance.now() - t1;
  report('sync/200', st, syncWall, BATCH);
  console.log(`sync total ${OPS} ops in ${ms(syncWall)} ms = ${(OPS / (syncWall / 1000)).toFixed(1)} ops/s`);

  // analytics
  const at = []; const t2 = performance.now();
  for (let i = 0; i < AN; i++) at.push(must(await call('GET', '/analytics', null, token), 'analytics').dt);
  report('analytics', at, performance.now() - t2);
} finally {
  await new Promise((r) => srv.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
}
