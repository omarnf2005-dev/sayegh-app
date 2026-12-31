'use strict';
// P8a.2 (docs/migration-plan.md «14. FX ثم P8a», part of SEC-3): rate limits on the sign-in and payment routes, the body limit of each
// route, and no internal detail in a 500. What it proves:
//  1. the rule (hitRate) on SQLite and on PostgreSQL: max requests in a fixed window pass, the next is refused with the time left, the
//     window does not slide, a new window starts from one, and two keys never share a count;
//  2. over HTTP: each limited route answers 429 RATE_LIMITED («محاولات كثيرة، انتظر قليلاً») with Retry-After once its counter is
//     at the limit (the counter is set in the table, so the test does not send hundreds of requests), counted by the address for the
//     open routes, by the user for the account's routes and by the store for the payments; another address, user or store is not
//     affected; a route with no limit is never refused; and the platform sign-in has its limit too;
//  3. the body limit: 64 KB on every store POST route but /sync/push (2 MB) and /payments/orders/submit (3.2 MB), 413 TOO_BIG above;
//  4. a 500 carries {error:'SERVER', message:'خطأ داخلي'} and nothing else, no stack and no internal message, from a store route, from
//     /admin/api and from the public API, whatever the error said.
// Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) { console.error('test:pg needs DATABASE_URL'); process.exit(1); }
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const G = require('../lib/auth/guard.ts');
const A = require('../lib/domain/admin.ts');
const { createApp } = require('../server.js');
const { withDb } = require('./lib/ops-pg.js');

const MIN = 60e3, T0 = Date.UTC(2026, 11, 30, 9, 0, 0), PW = 'owner-pass-1', MSG = 'محاولات كثيرة، انتظر قليلاً';
async function both(fn) {
  const db = await dbjs.open(':memory:');
  await fn({ db, name: 'SQLite' });
  await withDb(async ({ ha }) => fn({ db: ha, name: 'PostgreSQL' }), { items: [] });
}

test('P8a.2 the rule: a fixed window, the time left, a new window from one, and keys apart', async () => {
  await both(async ({ db, name }) => {
    const rule = { max: 3, win: 10 * MIN };
    for (let i = 0; i < 3; i++) assert.equal(await G.hitRate(db, 'k1', rule, T0 + i * MIN), 0, `${name}: request ${i + 1} passes`);
    assert.equal(await G.hitRate(db, 'k1', rule, T0 + 4 * MIN), 6 * MIN, `${name}: the fourth waits until the window that began at T0 ends`);
    assert.equal(await G.hitRate(db, 'k1', rule, T0 + 10 * MIN - 1), 1, `${name}: a refused request does not move the window`);
    assert.equal(await G.hitRate(db, 'k2', rule, T0 + 4 * MIN), 0, `${name}: another key has its own count`);
    assert.equal(await G.hitRate(db, 'k1', rule, T0 + 10 * MIN), 0, `${name}: at the instant the window ends a new one starts`);
    assert.equal(await G.hitRate(db, 'k1', rule, T0 + 11 * MIN), 0); assert.equal(await G.hitRate(db, 'k1', rule, T0 + 12 * MIN), 0);
    assert.equal(await G.hitRate(db, 'k1', rule, T0 + 13 * MIN), 7 * MIN, `${name}: the new window counted from one`);
    assert.equal(await G.isLocked(db, ['rl:k1'], T0 + 13 * MIN), false, `${name}: a rate row never reads as a sign-in lock`);
  });
});

let db, srv, base, sid, owner, seller, sid2, owner2;
const call = async (method, p, { token, body, raw, ip } = {}) => {
  const r = await fetch(base + p, { method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), 'content-type': 'application/json', 'x-forwarded-for': ip || '10.0.0.1' }, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch { j = { text: t }; }
  return { s: r.status, retry: r.headers.get('retry-after'), raw: t, ...j };
};
const login = async (store, name, password) => (await call('POST', '/auth/login', { body: { store_id: store, name, password }, ip: '10.200.0.' + crypto.randomInt(250) })).token;
let envWas;
before(async () => {
  envWas = { tp: process.env.TRUST_PROXY, hops: process.env.TRUST_PROXY_HOPS }; process.env.TRUST_PROXY = '1'; process.env.TRUST_PROXY_HOPS = '1';
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { googleClientId: '' })); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}`;
  const reg = async (n, ip) => (await call('POST', '/auth/register', { body: { store_name: n, name: 'المالك', password: PW, password_confirm: PW, accept_legal: true }, ip })).store_id;
  sid = await reg('متجر الحدود', '10.250.0.1'); sid2 = await reg('متجر الحدود الثاني', '10.250.0.2');
  owner = await login(sid, 'المالك', PW); owner2 = await login(sid2, 'المالك', PW);
  await call('POST', '/users', { token: owner, body: { name: 'البائع', role: 'seller', password: 'seller-pass-1' } }); seller = await login(sid, 'البائع', 'seller-pass-1');
});
after(async () => { await new Promise((r) => srv.close(r)); for (const [k, v] of [['TRUST_PROXY', envWas.tp], ['TRUST_PROXY_HOPS', envWas.hops]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
const userId = (store, name) => db.prepare('SELECT id FROM users WHERE store_id=? AND name=?').get(store, name).id;
const fill = (key, max) => db.prepare('INSERT INTO login_guard(k,fails,locks,lock_until,t) VALUES(?,?,0,0,?) ON CONFLICT(k) DO UPDATE SET fails=excluded.fails, t=excluded.t').run('rl:' + key, max, Date.now());
const limited = (r, what) => { assert.equal(r.s, 429, what + ': ' + r.raw); assert.deepEqual({ error: r.error, message: r.message }, { error: 'RATE_LIMITED', message: MSG }, what); assert.ok(Number(r.retry) >= 1 && Number(r.retry) <= 3600, what + ': Retry-After in seconds'); };
const notLimited = (r, what) => assert.notEqual(r.s, 429, what + ': ' + r.raw);

test('P8a.2 over HTTP: the open routes by the address', async () => {
  for (const [p, max] of [['/auth/register', 30], ['/auth/google/register', 30], ['/auth/login', 300], ['/auth/google/login', 300]]) {
    fill(p + '|ip:10.9.0.1', max);
    limited(await call('POST', p, { body: {}, ip: '10.9.0.1' }), p + ' at its limit');
    notLimited(await call('POST', p, { body: {}, ip: '10.9.0.2' }), p + ' from another address');
    fill(p + '|ip:10.9.0.3', max - 1);
    notLimited(await call('POST', p, { body: {}, ip: '10.9.0.3' }), p + ' one below its limit');
  }
});

test('P8a.2 over HTTP: the account routes by the user, the payments by the store, and a route with no limit', async () => {
  const uo = userId(sid, 'المالك'), us = userId(sid, 'البائع');
  for (const p of ['/auth/password', '/auth/totp/setup', '/auth/totp/enable', '/auth/totp/disable', '/auth/google/link']) {
    fill(p + '|user:' + uo, 20);
    limited(await call('POST', p, { token: owner, body: {} }), p + ' at its limit');
    notLimited(await call('POST', p, { token: seller, body: {} }), p + ' for another user of the same store');
  }
  for (const [p, max] of [['/payments/orders', 60], ['/payments/orders/submit', 60], ['/payments/orders/cancel', 60], ['/refunds', 30]]) {
    fill(p + '|store:' + sid, max);
    limited(await call('POST', p, { token: owner, body: {} }), p + ' at its limit');
    notLimited(await call('POST', p, { token: owner2, body: {} }), p + ' for another store');
  }
  fill('/users|user:' + uo, 10000); fill('/users|store:' + sid, 10000); fill('/users|ip:10.0.0.1', 10000);
  notLimited(await call('POST', '/users', { token: owner, body: {} }), 'a route with no limit');
  void us;
});

test('P8a.2 over HTTP: the platform sign-in has its limit by the address', async () => {
  await A.createAdmin(db, { name: 'owner-rate', password: 'admin-pass-12345', role: 'owner' });
  fill('/admin/api/login|ip:10.8.0.1', 300);
  limited(await call('POST', '/admin/api/login', { body: { name: 'owner-rate', password: 'x', code: '000000' }, ip: '10.8.0.1' }), 'platform sign-in at its limit');
  const other = await call('POST', '/admin/api/login', { body: { name: 'owner-rate', password: 'x', code: '000000' }, ip: '10.8.0.2' });
  assert.equal(other.s, 401, 'another address reaches the check');
});

test('P8a.2 the body limit: 64 KB on every store POST route but the sync (2 MB) and the payment proof (3.2 MB)', async () => {
  const pad = (n) => JSON.stringify({ x: 'a'.repeat(n - 8) }); // {"x":"…"} is n bytes
  assert.equal(pad(65536).length, 65536);
  for (const [p, token, L] of [['/users', owner, 65536], ['/auth/register', null, 65536], ['/sync/push', owner, 2e6], ['/payments/orders/submit', owner2, 3.2e6]]) {
    const at = await call('POST', p, { token, raw: pad(L), ip: '10.7.0.' + crypto.randomInt(250) });
    assert.notEqual(at.s, 413, p + ' at its limit');
    const above = await call('POST', p, { token, raw: pad(L + 1), ip: '10.7.0.' + crypto.randomInt(250) });
    assert.deepEqual([above.s, above.error], [413, 'TOO_BIG'], p + ' a byte above');
  }
});

test('P8a.2 a 500 carries no internal detail: store routes, /admin/api and the public API', async () => {
  const SERVER = { error: 'SERVER', message: 'خطأ داخلي' };
  const STORE = { ...SERVER, key: 'http.internal' }; // L.11: a store route adds the message key (not /admin/api, not the public API)
  // a body of null reaches the handler and throws a TypeError (router-rules.test.js): its message stays on the server
  const nul = await call('POST', '/auth/register', { raw: 'null', ip: '10.6.0.1' });
  assert.equal(nul.s, 500); assert.equal(nul.raw, JSON.stringify(STORE), 'exactly the generic body');
  // a database whose tables are gone: neither its message («no such table») nor a stack reaches the client
  const bad = await dbjs.open(':memory:');
  const s2 = http.createServer(createApp(bad, { googleClientId: '' })); await new Promise((r) => s2.listen(0, '127.0.0.1', r)); const b2 = `http://127.0.0.1:${s2.address().port}`;
  bad.exec('DROP TABLE login_guard; DROP TABLE api_keys'); // the first statement of each path now throws «no such table: …» inside node:sqlite
  const errLog = console.error; console.error = () => {};
  try {
    for (const [method, p, body, headers] of [['POST', '/auth/login', { store_id: 'x', name: 'y', password: 'z' }, {}], ['POST', '/admin/api/login', { name: 'a', password: 'b', code: '0' }, {}], ['GET', '/api/v1/prices', undefined, { 'x-api-key': 'dhs_live_x' }]]) {
      const r = await fetch(b2 + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
      const t = await r.text();
      assert.equal(r.status, 500, p);
      assert.deepEqual(JSON.parse(t), p.startsWith('/auth/') ? STORE : SERVER, p + ': the generic body');
      assert.doesNotMatch(t, /no such|table|login_guard|api_keys|sqlite|\.ts|\.js|\bat\s|Error/, p + ': no internal detail');
    }
  } finally { console.error = errLog; await new Promise((r) => s2.close(r)); }
});
