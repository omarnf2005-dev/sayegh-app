'use strict';
// M1.6.0 (docs/migration-plan.md «M1.6: PR plan»): the dispatch rules of the store router (server.js createApp), the public handler
// (lib/api/public.ts publicHandler, routes.js until M1.6.7) and the platform console handler (lib/api/admin.ts handler, lib/domain/admin.ts until M1.6.8) that no other test pins: each test here kills
// a mutation of those rules that the 412, test:pg and test-pg/routes-table.test.js let through (the list is in the plan, «M1.6.0 كما نُفّذ»).
// So a move of the routing to lib/api/ (M1.6.1 to M1.6.9) that changes one of them fails here. Behaviour as it is today, not as it should be.
// No database server is needed (SQLite in memory): run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const tokenMod = require('../lib/auth/token.ts');
const A = require('../admin.js'); // the console handler (lib/api/admin.ts since M1.6.8) and its token, through the shim

let db, srv, base, dir, owner;
const call = async (method, p, { token, body, raw, headers = {} } = {}) => {
  const r = await fetch(base + p, {
    method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(raw !== undefined || body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
  return { s: r.status, h: Object.fromEntries(r.headers), j, text };
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-rules-'));
  db = await dbjs.open(':memory:');
  // M2.3: webDir بلا بناء صراحةً، فلا يغيّر بناءٌ محلي في web/dist/ جواب /sw.js (حالته مع البناء في test-pg/sw-build.test.js)
  srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), googleClientId: '', webDir: path.join(dir, 'no-build') }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const reg = (await call('POST', '/auth/register', { body: { store_name: 'متجر التوجيه', name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1', accept_legal: true } })).j;
  owner = { store_id: reg.store_id, token: (await call('POST', '/auth/login', { body: { store_id: reg.store_id, name: 'المالك', password: 'owner-pass-1' } })).j.token };
  owner.id = (await db.prepare("SELECT id FROM users WHERE store_id=? AND role='owner'").get(owner.store_id)).id;
});
after(async () => { await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

// ---------- the store router (server.js) ----------
// P8a.3 (SEC-5): كان OPTIONS وكل جواب JSON يحملان CORS بأي أصل (*)؛ صار التطبيق من الأصل نفسه بلا CORS، و/api/v1/* وحدها بـ *
// (test-pg/security-headers.test.js)
test('store router: OPTIONS is a 204 preflight with no CORS headers since P8a.3, on any path', async () => {
  for (const p of ['/state', '/nothing']) {
    const r = await call('OPTIONS', p);
    assert.equal(r.s, 204, p);
    assert.equal(r.h['access-control-allow-origin'], undefined);
    assert.equal(r.h['access-control-allow-headers'], undefined);
    assert.equal(r.h['access-control-allow-methods'], undefined);
  }
});
test('store router: every JSON answer carries no-store and no CORS origin header since P8a.3 (success and error)', async () => {
  for (const r of [await call('GET', '/health'), await call('GET', '/nothing'), await call('GET', '/state')]) {
    assert.equal(r.h['content-type'], 'application/json; charset=utf-8');
    assert.equal(r.h['cache-control'], 'no-store');
    assert.equal(r.h['access-control-allow-origin'], undefined);
  }
});
test('store router: the app page is served at / and /index.html (GET only), the static files by name (GET only)', async () => {
  for (const p of ['/', '/index.html']) {
    const r = await call('GET', p);
    assert.equal(r.s, 200, p); assert.equal(r.h['content-type'], 'text/html; charset=utf-8'); assert.equal(r.h['cache-control'], 'no-cache');
    assert.match(r.text, /^<!DOCTYPE html>/);
  }
  const want = { '/sw.js': 'text/javascript; charset=utf-8', '/manifest.webmanifest': 'application/manifest+json', '/icon.svg': 'image/svg+xml' };
  for (const [p, type] of Object.entries(want)) {
    const r = await call('GET', p);
    assert.equal(r.s, 200, p); assert.equal(r.h['content-type'], type, p); assert.equal(r.h['cache-control'], 'no-cache', p);
    assert.equal(r.text, fs.readFileSync(path.join(__dirname, '..', 'public', p.slice(1)), 'utf8'), p);
  }
  for (const p of ['/', '/index.html', '/sw.js', '/icon.svg']) assert.deepEqual((await call('POST', p, { body: {} })).j, { error: 'NOT_FOUND', message: 'غير موجود', key: 'http.not_found' }, 'POST ' + p);
});
test('store router: an unknown route is 404 NOT_FOUND, and an error body is exactly { error, message, key } (L.11: the message key)', async () => {
  const r = await call('GET', '/nothing');
  assert.equal(r.s, 404);
  assert.deepEqual(r.j, { error: 'NOT_FOUND', message: 'غير موجود', key: 'http.not_found' });
  assert.deepEqual((await call('POST', '/sync/push', { token: owner.token, raw: '{' })).j, { error: 'INVALID', message: 'JSON غير صالح' });
});
test('store router: a session token without a store (st) is refused, even with a valid signature and an active user', async () => {
  const good = await call('GET', '/state', { token: owner.token });
  assert.equal(good.s, 200);
  for (const store_id of [undefined, '', 7]) {
    const t = tokenMod.makeToken({ id: owner.id, store_id });
    assert.ok(tokenMod.readToken(t), 'the token itself is valid');
    const r = await call('GET', '/state', { token: t });
    assert.equal(r.s, 401, String(store_id)); assert.equal(r.j.error, 'AUTH');
  }
});
test('store router: an unexpected error is 500 { error: SERVER, message } (a JSON body of null reaches the handler as null)', async () => {
  const log = console.error; console.error = () => {};
  try {
    const r = await call('POST', '/auth/register', { raw: 'null' });
    assert.equal(r.s, 500);
    assert.deepEqual(r.j, { error: 'SERVER', message: 'خطأ داخلي', key: 'http.internal' });
  } finally { console.error = log; }
});

// ---------- the public handler (lib/api/public.ts publicHandler) ----------
const keyOf = async (body) => (await call('POST', '/apikeys', { token: owner.token, body: { name: 'مفتاح', ...body } })).j;
const api = (method, p, key, o = {}) => call(method, p, { ...o, headers: { 'x-api-key': key, ...(o.headers || {}) } });

test('public handler: the OpenAPI document is open to GET only; any other method on it needs a key', async () => {
  const r = await call('GET', '/api/v1/openapi.json');
  assert.equal(r.s, 200); assert.equal(r.h['access-control-allow-origin'], '*'); assert.equal(r.h['content-type'], 'application/json; charset=utf-8');
  assert.equal((await call('POST', '/api/v1/openapi.json', { body: {} })).s, 401);
});
test('public handler: a revoked key is refused like an unknown one', async () => {
  const k = await keyOf({ scopes: 'read' });
  assert.equal((await api('GET', '/api/v1/prices', k.key)).s, 200);
  assert.equal((await call('POST', '/apikeys/revoke', { token: owner.token, body: { id: k.id } })).s, 200);
  const r = await api('GET', '/api/v1/prices', k.key);
  assert.equal(r.s, 401); assert.equal(r.j.error, 'AUTH');
});
test('public handler: 120 requests a minute per key, the 121st is 429 RATE, and the count starts again after the minute', async () => {
  const k = await keyOf({ scopes: 'read' }), now = Date.now;
  try {
    let t = now(); Date.now = () => t;
    for (let i = 1; i <= 120; i++) assert.equal((await api('GET', '/api/v1/prices', k.key)).s, 200, 'request ' + i);
    const r = await api('GET', '/api/v1/prices', k.key);
    assert.equal(r.s, 429); assert.equal(r.j.error, 'RATE');
    t += 60e3; assert.equal((await api('GET', '/api/v1/prices', k.key)).s, 429, 'still the same minute at exactly 60 s');
    t += 1; assert.equal((await api('GET', '/api/v1/prices', k.key)).s, 200, 'a new minute');
  } finally { Date.now = now; }
});
test('public handler: /pos/webhook needs POST, the pos scope and a live key; read endpoints need GET and the read scope', async () => {
  const pos = await keyOf({ scopes: 'pos' }), sandboxPos = await keyOf({ scopes: 'pos', sandbox: true }), read = await keyOf({ scopes: 'read' });
  assert.equal(sandboxPos.key.startsWith('dhs_test_'), true);
  const hook = { tx_id: 'tx-0001', amount: 1 };
  assert.equal((await api('POST', '/pos/webhook', pos.key, { body: hook })).s, 200);
  for (const [why, r] of [['sandbox key', await api('POST', '/pos/webhook', sandboxPos.key, { body: hook })], ['GET', await api('GET', '/pos/webhook', pos.key)], ['read key', await api('POST', '/pos/webhook', read.key, { body: hook })]]) {
    assert.equal(r.s, 403, why); assert.equal(r.j.error, 'FORBIDDEN', why);
  }
  for (const p of ['/api/v1/prices', '/api/v1/inventory', '/api/v1/sales', '/api/v1/reports/daily']) {
    assert.equal((await api('GET', p, read.key)).s, 200, p);
    const r = await api('POST', p, read.key, { body: {} });
    assert.equal(r.s, 403, 'POST ' + p); assert.equal(r.j.error, 'FORBIDDEN', 'POST ' + p);
  }
});
test('public handler: /pos/webhook takes a tx_id of 4 to 60 word characters and a positive whole amount', async () => {
  const pos = await keyOf({ scopes: 'pos' });
  const s = async (b) => (await api('POST', '/pos/webhook', pos.key, { body: b })).s;
  assert.equal(await s({ tx_id: 'abcd', amount: 1 }), 200);
  assert.equal(await s({ tx_id: 'a'.repeat(60), amount: 1 }), 200);
  assert.equal(await s({ tx_id: 'abc', amount: 1 }), 400);
  assert.equal(await s({ tx_id: 'a'.repeat(61), amount: 1 }), 400);
  assert.equal(await s({ tx_id: 'abcd', amount: 0 }), 400);
  assert.equal(await s({ tx_id: 'abcd', amount: -1 }), 400);
});
test('public handler: the customer portal answers GET only; the workshop portal takes a status by POST only, in_production or ready', async () => {
  const ctok = crypto.randomBytes(16).toString('hex'), wtok = crypto.randomBytes(16).toString('hex');
  await db.prepare('INSERT INTO customers(id,store_id,name,phone,id_no,notes,token,id_image,created_at,active) VALUES(?,?,?,?,?,?,?,?,?,1)').run('c-portal', owner.store_id, 'زبون', '', '', '', ctok, '', Date.now());
  await db.prepare('INSERT INTO workshops(id,store_id,name,phone,token,active) VALUES(?,?,?,?,?,1)').run('w-portal', owner.store_id, 'ورشة', '', wtok);
  const c = await call('GET', '/c/' + ctok);
  assert.equal(c.s, 200); assert.equal(c.h['content-type'], 'text/html; charset=utf-8'); assert.equal(c.h['cache-control'], 'no-store');
  assert.deepEqual((await call('POST', '/c/' + ctok, { body: {} })).j, { error: 'NOT_FOUND', message: 'غير موجود', key: 'http.not_found' }, 'POST on the customer portal falls through to the store router');
  const w = await call('GET', '/w/' + wtok);
  assert.equal(w.s, 200);
  const ws = await call('GET', '/w/' + wtok + '/status');
  assert.equal(ws.s, 200, 'GET on /status shows the page'); assert.equal(ws.text.replace(/ nonce="[^"]+"/g, ''), w.text.replace(/ nonce="[^"]+"/g, '')); // L6: a nonce each answer
  for (const status of ['received', 'x', undefined]) assert.deepEqual((await call('POST', '/w/' + wtok + '/status', { body: { id: 'none', status } })).j, { error: 'INVALID' }, String(status));
});

// ---------- the platform console (lib/domain/admin.ts handler) ----------
const adminToken = async (role, active = 1) => {
  const id = 'adm-rr-' + role + '-' + active;
  await db.prepare("INSERT INTO platform_admins(id,name,role,salt,hash,totp_secret,active,created_at) VALUES(?,?,?,'00','00','',?,1)").run(id, 'مدير ' + id, role, active);
  return A.makeToken({ id, role });
};
// M4.1.1 (موافقة المالك الصريحة 2026-12-25): /admin و/admin/ يحوّلان إلى اللوحة الجديدة /app/admin بترويسات اللوحة. والقديمة على /old/admin
// حُذفت في M4.1.2.
test('console: /admin and /admin/ redirect to /app/admin, with DENY framing, no referrer and no store; the old page at /old/admin is gone', async () => {
  for (const p of ['/admin', '/admin/']) {
    const r = await fetch(base + p, { redirect: 'manual' });
    assert.equal(r.status, 302, p); assert.equal(r.headers.get('location'), '/app/admin', p);
    assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.equal(r.headers.get('referrer-policy'), 'no-referrer'); assert.equal(r.headers.get('cache-control'), 'no-store');
  }
  for (const p of ['/old/admin', '/old/admin/', '/old/admin/x', '/admin/x', '/admin.html']) assert.equal((await call('GET', p)).s, 404, p);
});
test('console: /admin/api/ is its own prefix; /admin/apix is a store route (404 of the store router)', async () => {
  assert.deepEqual((await call('GET', '/admin/apix')).j, { error: 'NOT_FOUND', message: 'غير موجود', key: 'http.not_found' });
  const r = await call('GET', '/admin/api/me');
  assert.equal(r.s, 401); assert.equal(r.j.error, 'UNAUTHENTICATED');
  assert.equal(r.h['x-frame-options'], 'DENY'); assert.equal(r.h['cache-control'], 'no-store'); assert.equal(r.h['content-type'], 'application/json; charset=utf-8');
});
test('console: a body that is not JSON is 400 BAD_JSON; a JSON null is read as {}', async () => {
  const bad = await call('POST', '/admin/api/login', { raw: '{' });
  assert.equal(bad.s, 400); assert.equal(bad.j.error, 'BAD_JSON');
  const nul = await call('POST', '/admin/api/login', { raw: 'null' });
  assert.equal(nul.s, 401); assert.equal(nul.j.error, 'AUTH');
});
test('console: a route matches its method only (404 otherwise), and an inactive admin is signed out', async () => {
  const t = await adminToken('owner');
  assert.equal((await call('GET', '/admin/api/me', { token: t })).s, 200);
  const r = await call('POST', '/admin/api/me', { token: t, body: {} });
  assert.equal(r.s, 404); assert.equal(r.j.error, 'NOT_FOUND');
  const off = await call('GET', '/admin/api/me', { token: await adminToken('owner', 0) });
  assert.equal(off.s, 401); assert.equal(off.j.error, 'UNAUTHENTICATED');
});
test('console: a path parameter is URL-decoded before the route sees it', async () => {
  const t = await adminToken('support');
  assert.match(owner.store_id, /-/, 'the store id has a dash to encode');
  const plain = await call('GET', '/admin/api/subscribers/' + owner.store_id, { token: t });
  assert.equal(plain.s, 200);
  const enc = await call('GET', '/admin/api/subscribers/' + owner.store_id.replace('-', '%2D'), { token: t });
  const clocks = /"(issued_at|server_time|valid_until)":\d+/g, same = (j) => JSON.stringify(j).replace(clocks, '"$1":0'); // the time of each request
  assert.equal(enc.s, 200); assert.equal(same(enc.j), same(plain.j));
});
test('console: the subscribers export is a CSV attachment with no store', async () => {
  const r = await call('GET', '/admin/api/subscribers.csv', { token: await adminToken('finance') });
  assert.equal(r.s, 200);
  assert.equal(r.h['content-type'], 'text/csv; charset=utf-8');
  assert.equal(r.h['content-disposition'], 'attachment; filename="subscribers.csv"');
  assert.equal(r.h['cache-control'], 'no-store');
});
test('console: an unexpected error is 500 { error: SERVER, message }, with the JSON headers', async () => {
  // a database object that is not one makes the session lookup throw a plain error, the one way to reach this branch from outside
  const h = A.handler({}), out = {};
  const res = { writeHead: (s, hd) => { out.s = s; out.h = hd; }, end: (b) => { out.b = String(b); } };
  const log = console.error; console.error = () => {};
  try {
    const handled = await h({ method: 'GET', headers: { authorization: 'Bearer ' + A.makeToken({ id: 'nobody', role: 'owner' }) }, socket: { remoteAddress: '' } }, res, new URL('http://x/admin/api/me'));
    assert.equal(handled, true);
  } finally { console.error = log; }
  assert.equal(out.s, 500);
  assert.deepEqual(JSON.parse(out.b), { error: 'SERVER', message: 'خطأ داخلي' });
  assert.equal(out.h['x-frame-options'], 'DENY'); assert.equal(out.h['cache-control'], 'no-store');
});
test('public handler: /api/v1/inventory returns 2000 items at most, the first by id', async () => {
  const k = await keyOf({ scopes: 'read' });
  const ins = db.prepare('INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES(?,?,?,?,?,?,?)');
  for (let i = 0; i < 2001; i++) await ins.run('inv-' + String(i).padStart(5, '0'), owner.store_id, 'قطعة', 1, 21, 'عراقي محلي', 1);
  const r = await api('GET', '/api/v1/inventory', k.key);
  assert.equal(r.s, 200);
  const ids = r.j.items.map((x) => x.id).filter((id) => id.startsWith('inv-'));
  assert.equal(ids.length, 2000);
  assert.equal(ids[1999], 'inv-01999');
});
