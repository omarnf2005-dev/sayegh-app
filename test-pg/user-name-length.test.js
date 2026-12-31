'use strict';
// Launch gap (docs/launch-checklist.md, BM): a login name had a length limit at registration alone (2 to 60 characters after
// trimming). Adding a user and renaming one had none, so POST /users took a name of thousands of characters. Now both refuse a
// name over 60 characters with the registration's existing text, «اسم المستخدم من 2 إلى 60 حرفاً». The minimum stays at
// registration alone: a one-letter user name has always been accepted when the owner adds a user, and test7.js (one of the 412)
// relies on it. No new text; registration is unchanged.
// Needs DATABASE_URL only because test:pg asks it of every file (this one runs on SQLite).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

const MSG = 'اسم المستخدم من 2 إلى 60 حرفاً';
let db, srv, base, SID, O;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  SID = (await call('POST', '/auth/register', null, { store_name: 'متجر الأسماء', name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
  O = (await call('POST', '/auth/login', null, { store_id: SID, name: 'مالك', password: 'password-1' })).token;
});
after(() => srv.close());

test('adding a user: at most 60 characters after trimming, else 400 with the registration text', async () => {
  for (const name of ['ع'.repeat(61), ' ' + 'ع'.repeat(61) + ' ', 'x'.repeat(5000)]) {
    const r = await call('POST', '/users', O, { name, role: 'seller', password: 'seller-pass-1' });
    assert.deepEqual([r.s, r.message], [400, MSG], JSON.stringify(name.slice(0, 10)) + ' length ' + name.length);
  }
  for (const name of ['ع', 'عل', 'ب'.repeat(60), ' ' + 'د'.repeat(60) + ' ']) assert.equal((await call('POST', '/users', O, { name, role: 'seller', password: 'seller-pass-1' })).s, 200, 'length ' + name.length);
  const list = (await call('GET', '/users', O)).users.map((u) => u.name.trim());
  assert.deepEqual(list, ['مالك', 'ع', 'عل', 'ب'.repeat(60), 'د'.repeat(60)], 'no rejected name was stored; one letter as before');
  const bad = await call('POST', '/users', O, { name: 'ع', role: 'boss', password: 'seller-pass-1' });
  assert.equal(bad.message, 'بيانات المستخدم غير صالحة', 'the older check still comes first');
});

test('renaming a user: the same limit, and a rejected rename changes nothing', async () => {
  const u = (await call('GET', '/users', O)).users.find((x) => x.name === 'عل');
  for (const name of ['ع'.repeat(61), 'x'.repeat(5000)]) {
    const r = await call('POST', '/users/update', O, { id: u.id, name });
    assert.deepEqual([r.s, r.message], [400, MSG], 'length ' + name.length);
  }
  assert.ok((await call('GET', '/users', O)).users.some((x) => x.id === u.id && x.name === 'عل'), 'the name is as it was');
  assert.equal((await call('POST', '/users/update', O, { id: u.id, name: 'ج'.repeat(60) })).s, 200);
  assert.ok((await call('GET', '/users', O)).users.some((x) => x.id === u.id && x.name === 'ج'.repeat(60)));
});

test('registration keeps its rule and text, the minimum included', async () => {
  for (const name of ['ع', 'ع'.repeat(61)]) {
    const r = await call('POST', '/auth/register', null, { store_name: 'متجر آخر', name, password: 'password-1', password_confirm: 'password-1' });
    assert.deepEqual([r.s, r.message], [400, MSG], 'length ' + name.length);
  }
});
