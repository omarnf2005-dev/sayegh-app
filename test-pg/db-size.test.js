'use strict';
// M1 (المراجعة الهندسية 2027-01-01): حجم القاعدة مقابل حدّ الباقة. يثبت:
//  1. الحدّ من DB_SIZE_LIMIT_MB (الافتراضي 500 MB، وقيمة غير صالحة تعطي الافتراضي)، والمستويات ok تحت 80% وwarn من 80% وfull من 95%؛
//  2. القياس على SQLite (الصفحات في حجمها) وعلى PostgreSQL بدور التطبيق (pg_database_size)، وهو يكبر مع البيانات؛
//  3. GET /admin/api/db-size لمالك المنصة وحده، وsizeCheck يكتب سطراً في السجل بالأرقام وحدها حين لا يكون ok.
// منفصل عن npm test (الـ 412 كما هي).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const A = require('../admin');
const S = require('../lib/db/size.ts');
const { withDb } = require('./lib/ops-pg.js');

const MB = 1024 * 1024;
let db, srv, base, n = 0;
const tokOf = async (role) => A.makeToken(await A.createAdmin(db, { name: role + '-sz-' + (++n), password: 'admin-pass-12345', role }), Date.now());
const call = async (p, tok) => { const r = await fetch(base + '/admin/api' + p, { headers: tok ? { authorization: 'Bearer ' + tok } : {} }); return { s: r.status, j: await r.json() }; };

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { await new Promise((r) => srv.close(r)); });

test('M1: the limit is DB_SIZE_LIMIT_MB (500 MB by default) and the levels turn at 80% and 95%', () => {
  assert.equal(S.sizeLimit({}), 500 * MB);
  assert.equal(S.sizeLimit({ DB_SIZE_LIMIT_MB: '8192' }), 8192 * MB);
  for (const bad of ['', '0', '-5', 'abc']) assert.equal(S.sizeLimit({ DB_SIZE_LIMIT_MB: bad }), 500 * MB, JSON.stringify(bad));
  const L = 500 * MB;
  assert.deepEqual(S.sizeLevel(100 * MB, L), { bytes: 100 * MB, limit: L, pct: 20, level: 'ok' });
  assert.equal(S.sizeLevel(399 * MB, L).level, 'ok');
  assert.equal(S.sizeLevel(400 * MB, L).level, 'warn');
  assert.equal(S.sizeLevel(474 * MB, L).level, 'warn');
  assert.equal(S.sizeLevel(475 * MB, L).level, 'full');
  assert.equal(S.sizeLevel(600 * MB, L).pct, 120);
});

test('M1 SQLite: the size is read and grows with the data', async () => {
  const a = await S.dbBytes(db);
  assert.ok(Number.isSafeInteger(a) && a > 0);
  db.exec('CREATE TABLE sz_pad(x TEXT)'); const ins = db.prepare('INSERT INTO sz_pad VALUES(?)');
  for (let i = 0; i < 200; i++) ins.run('x'.repeat(4000));
  assert.ok((await S.dbBytes(db)) > a + 500000, 'about 800 KB more');
  db.exec('DROP TABLE sz_pad');
});

test('M1 PostgreSQL: the application role reads the database size', async () => {
  await withDb(async ({ ha }) => {
    const b = await S.dbBytes(ha);
    assert.ok(Number.isSafeInteger(b) && b > MB, String(b));
    const r = await S.dbSize(ha, { DB_SIZE_LIMIT_MB: '1' });
    assert.equal(r.level, 'full', 'a migrated database is well over 1 MB');
  });
});

test('M1: GET /admin/api/db-size for the platform owner alone', async () => {
  const r = await call('/db-size', await tokOf('owner'));
  assert.equal(r.s, 200);
  assert.deepEqual(Object.keys(r.j).sort(), ['bytes', 'level', 'limit', 'pct']);
  assert.equal(r.j.limit, S.sizeLimit()); assert.equal(r.j.level, 'ok');
  for (const role of ['support', 'finance']) assert.equal((await call('/db-size', await tokOf(role))).s, 403, role);
  assert.equal((await call('/db-size')).s, 401);
});

test('M1: sizeCheck writes one log line with the numbers only when the level is not ok', async () => {
  const lines = [], log = (...a) => lines.push(a);
  const old = process.env.DB_SIZE_LIMIT_MB;
  try {
    process.env.DB_SIZE_LIMIT_MB = '100000';
    assert.equal((await S.sizeCheck(db, log)).level, 'ok'); assert.equal(lines.length, 0);
    process.env.DB_SIZE_LIMIT_MB = String(1 / 1024 / 1024); // 1 byte
    const r = await S.sizeCheck(db, log);
    assert.equal(r.level, 'full');
    assert.deepEqual(lines, [['[db-size]', JSON.stringify(r)]]);
  } finally { if (old === undefined) delete process.env.DB_SIZE_LIMIT_MB; else process.env.DB_SIZE_LIMIT_MB = old; }
});
