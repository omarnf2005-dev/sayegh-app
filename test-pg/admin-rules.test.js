'use strict';
// Behavioural tests of the platform admin rules (admin.js; lib/domain/admin.ts from M1.4.9) that no test pinned, found by the
// mutations of M1.4.9 (docs/migration-plan.md, M1.4). Eight mutations survived the 412 and a full test:pg run, on admin.js of main
// and on the moved file alike: gaps that were there before the move. Each test below kills one or two:
//  1. a request body of exactly 1e6 bytes is read, one byte more is refused 413 TOO_LARGE;
//  2. an admin name has at most 40 characters (40 is created, 41 is BAD_NAME);
//  3. a name locked after five failed logins stays locked for 60 seconds: refused at 59.999 s, signed in at 60 s;
//  4. a page of subscribers has at most 200 rows (a size of 201 is read as 200);
//  5. a plan name has 2 to 60 characters (1 and 61 are BAD_NAME, 2 and 60 are created);
//  6. a plan description is cut at 300 characters;
//  7. a plan code has at most 30 characters (30 is created, 31 is BAD_CODE).
// Every test runs on SQLite (db.js, in memory) and on PostgreSQL 16 (the migrated baseline, the application's adapter), through the
// admin handler with a fake request. Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412
// stay untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const dbjs = require('../db.js');
const { withDb } = require('./lib/ops-pg.js');

let savedEnv;
before(() => { savedEnv = process.env.JWT_SECRET; process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = savedEnv; });
const A = require('../admin');
const { totp } = require('../server');

const PASSWORD = 'admin-pass-123';

/** One fake HTTP exchange with an admin handler (kept across calls, as one server keeps it): returns { status, body }. */
async function call(handler, method, p, { token, body, raw } = {}) {
  const payload = raw !== undefined ? raw : body === undefined ? null : Buffer.from(JSON.stringify(body));
  const req = { method, headers: token ? { authorization: 'Bearer ' + token } : {}, socket: { remoteAddress: '127.0.0.1' }, async *[Symbol.asyncIterator]() { if (payload) yield payload; } };
  let status, out;
  const res = { writeHead(s) { status = s; }, end(b) { out = b; } };
  assert.equal(await handler(req, res, new URL('http://local' + p)), true);
  return { status, body: JSON.parse(out) };
}

/** Runs fn({ h, handler, token, admin }) on SQLite and on PostgreSQL, with one owner admin. */
async function both(fn) {
  const run = async (h) => {
    const admin = await A.createAdmin(h, { name: 'admin-' + crypto.randomUUID().slice(0, 8), password: PASSWORD, role: 'owner' });
    await fn({ h, handler: A.handler(h, { uploadDir: os.tmpdir() }), token: A.makeToken(admin, Date.now()), admin });
  };
  await run(await dbjs.open(':memory:'));
  await withDb(({ ha }) => run(ha), { items: [] });
}

test('a request body of exactly 1e6 bytes is read; one byte more is refused 413 TOO_LARGE', async () => {
  await both(async ({ handler }) => {
    const body = (n) => { const head = '{"name":"x","password":"', tail = '"}'; return Buffer.from(head + 'a'.repeat(n - head.length - tail.length) + tail); };
    assert.equal(body(1e6).length, 1e6);
    const atLimit = await call(handler, 'POST', '/admin/api/login', { raw: body(1e6) });
    assert.notEqual(atLimit.status, 413, JSON.stringify(atLimit.body));
    const over = await call(handler, 'POST', '/admin/api/login', { raw: body(1e6 + 1) });
    assert.equal(over.status, 413); assert.equal(over.body.error, 'TOO_LARGE');
  });
});

test('an admin name has at most 40 characters', async () => {
  await both(async ({ h }) => {
    const name = (n) => 'n' + crypto.randomUUID().replace(/-/g, '').slice(0, 7) + 'x'.repeat(n - 8);
    assert.equal((await A.createAdmin(h, { name: name(40), password: PASSWORD })).name.length, 40);
    await assert.rejects(() => A.createAdmin(h, { name: name(41), password: PASSWORD }), (e) => e instanceof A.AdminError && e.code === 'BAD_NAME');
  });
});

test('a name locked after five failed logins stays locked for 60 seconds: refused at 59.999 s, signed in at 60 s', async () => {
  await both(async ({ handler, admin }) => {
    const realNow = Date.now, t0 = realNow.call(Date);
    try {
      Date.now = () => t0;
      for (let i = 0; i < 5; i++) assert.equal((await call(handler, 'POST', '/admin/api/login', { body: { name: admin.name, password: 'wrong-password-1', code: '000000' } })).status, 401);
      const at = async (dt) => { Date.now = () => t0 + dt; return call(handler, 'POST', '/admin/api/login', { body: { name: admin.name, password: PASSWORD, code: totp(admin.totp_secret, t0 + dt) } }); };
      const locked = await at(60e3 - 1);
      assert.equal(locked.status, 429); assert.equal(locked.body.error, 'LOCKED');
      const open = await at(60e3);
      assert.equal(open.status, 200, JSON.stringify(open.body));
    } finally { Date.now = realNow; }
  });
});

test('a page of subscribers has at most 200 rows', async () => {
  await both(async ({ handler, token }) => {
    for (const [asked, got] of [[200, 200], [201, 200], [0, 25], [1, 1]]) {
      const r = await call(handler, 'GET', '/admin/api/subscribers?size=' + asked, { token });
      assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.size, got, 'size=' + asked);
    }
  });
});

test('a plan name has 2 to 60 characters, a plan code at most 30, and a description is cut at 300', async () => {
  await both(async ({ handler, token }) => {
    let n = 0;
    const code = (len = 8) => ('p' + (++n) + crypto.randomUUID().replace(/-/g, '')).slice(0, len).padEnd(len, 'z');
    const create = (plan) => call(handler, 'POST', '/admin/api/plans', { token, body: { code: code(), name: 'باقة', prices: { month: 1000 }, ...plan } });
    for (const len of [1, 61]) { const r = await create({ name: 'ب'.repeat(len) }); assert.equal(r.status, 400, 'name ' + len); assert.equal(r.body.error, 'BAD_NAME'); }
    for (const len of [2, 60]) { const r = await create({ name: 'ب'.repeat(len) }); assert.equal(r.status, 200, 'name ' + len + ' ' + JSON.stringify(r.body)); assert.equal(r.body.plan.name.length, len); }
    const c30 = await create({ code: code(30) }); assert.equal(c30.status, 200, JSON.stringify(c30.body)); assert.equal(c30.body.plan.code.length, 30);
    const c31 = await create({ code: code(31) }); assert.equal(c31.status, 400); assert.equal(c31.body.error, 'BAD_CODE');
    const d = await create({ description: 'و'.repeat(301) }); assert.equal(d.status, 200, JSON.stringify(d.body)); assert.equal(d.body.plan.description, 'و'.repeat(300));
  });
});
