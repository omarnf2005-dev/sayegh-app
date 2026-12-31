'use strict';
// BK.1 (docs/migration-plan.md «15. BK»): maintenance mode for a restore from a backup. What it proves:
//  1. quiesce waits for the work in flight (a slow request) and keeps the one that asked for it (keep); it times out, leaves
//     maintenance and throws MAINTENANCE_TIMEOUT; a second quiesce on top of the first is refused (MAINTENANCE_BUSY); release ends it;
//  2. during maintenance every request that reaches the database (store API, /admin/api, /api/v1, /health) is refused with 503
//     MAINTENANCE and the Arabic message, and the app's files (/sw.js, /app/…, /) are still served; after release they work again;
//  2b. the router counts a request in flight (one still reading its body), so quiesce waits for it;
//  3. a background task skips its turn during maintenance and runs otherwise, counted as work in flight; and every timer in boot.ts runs its task through background().
// SQLite in memory; run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../lib/api/maintenance.ts');

let db, srv, base;
const get = async (p) => { const r = await fetch(base + p); const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ } return { s: r.status, j }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r)); base = 'http://127.0.0.1:' + srv.address().port;
});
after(() => { srv.close(); });

test('BK.1 quiesce: waits for the work in flight, keeps the asker, times out, refuses a second, release ends it', async () => {
  let end; const slow = M.track(() => new Promise((r) => { end = r; }));
  assert.equal(M.busyCount(), 1);
  let entered = false; const q = M.quiesce({ timeout: 2000 }).then((rel) => { entered = true; return rel; });
  await sleep(50); assert.equal(entered, false, 'waits while a request runs'); assert.equal(M.inMaintenance(), true);
  await assert.rejects(M.quiesce(), (e) => e.code === 'MAINTENANCE_BUSY');
  end(); await slow; const release = await q; assert.equal(entered, true); assert.equal(M.busyCount(), 0);
  release(); assert.equal(M.inMaintenance(), false); release(); assert.equal(M.inMaintenance(), false, 'release twice is harmless');
  // keep: the request that asked for maintenance is not waited for
  await M.track(async () => { const rel = await M.quiesce({ keep: 1, timeout: 500 }); assert.equal(M.inMaintenance(), true); rel(); });
  // timeout
  let end2; const stuck = M.track(() => new Promise((r) => { end2 = r; }));
  await assert.rejects(M.quiesce({ timeout: 100 }), (e) => e.code === 'MAINTENANCE_TIMEOUT');
  assert.equal(M.inMaintenance(), false, 'a timeout leaves maintenance'); end2(); await stuck;
  // a failing tracked job is still counted down
  await assert.rejects(M.track(async () => { throw new Error('x'); })); assert.equal(M.busyCount(), 0);
});

test('BK.1 the router: 503 MAINTENANCE for what reaches the database, the app files still served, and back after release', async () => {
  const paths = ['/health', '/state', '/admin/api/me', '/api/v1/inventory', '/legal/status'];
  const was = await Promise.all(paths.map(get));
  const sw = (await get('/sw.js')).s;
  const release = await M.quiesce({ timeout: 1000 });
  try {
    for (const p of paths) { const r = await get(p); assert.equal(r.s, 503, p); assert.deepEqual(r.j, { error: 'MAINTENANCE', message: 'الخادم في صيانة قصيرة. أعد المحاولة بعد دقيقة.', ...(p.startsWith('/api/v1/') ? {} : { key: 'http.maintenance' }) }, p); } // L.11: the message key, but on the public API
    const post = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); assert.equal(post.status, 503);
    assert.equal((await get('/sw.js')).s, sw, 'the service worker is still served');
    for (const p of ['/', '/index.html', '/app/', '/app/login']) assert.notEqual((await get(p)).s, 503, p);
  } finally { release(); }
  const now = await Promise.all(paths.map(get));
  assert.deepEqual(now.map((r) => r.s), was.map((r) => r.s), 'the same answers as before maintenance');
  assert.ok(now.every((r) => r.s !== 503));
});

test('BK.1 the router counts a request in flight: quiesce waits for a request still reading its body', async () => {
  const port = srv.address().port;
  const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/auth/login', headers: { 'content-type': 'application/json' } });
  const done = new Promise((r) => req.on('response', (res) => { res.resume(); res.on('end', () => r(res.statusCode)); }));
  req.write('{"store_id":'); await sleep(100);
  assert.equal(M.busyCount(), 1, 'the open request is counted');
  await assert.rejects(M.quiesce({ timeout: 150 }), (e) => e.code === 'MAINTENANCE_TIMEOUT');
  req.end('"x"}'); assert.notEqual(await done, 503);
  const release = await M.quiesce({ timeout: 500 }); release();
});

test('BK.1 a background task skips its turn during maintenance and is counted otherwise', async () => {
  let runs = 0, seen = -1;
  assert.equal(await M.background(async () => { runs++; seen = M.busyCount(); return 'r'; }), 'r'); assert.equal(runs, 1); assert.equal(seen, 1);
  const release = await M.quiesce({ timeout: 500 });
  assert.equal(await M.background(async () => { runs++; }), undefined); assert.equal(runs, 1, 'skipped');
  release();
  await M.background(async () => { runs++; }); assert.equal(runs, 2);
});

test('BK.1 boot: every timer of a background task goes through background(), so none writes during a restore', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'api', 'boot.ts'), 'utf8');
  const timers = [...src.matchAll(/set(?:Interval|Timeout)\(([^,]+),/g)].map((m) => m[1].trim());
  assert.ok(timers.length >= 5, 'the timers were found: ' + timers.join(' | '));
  for (const cb of timers) assert.match(cb, /^\(\) => background\(\w+\)/, cb);
});
