'use strict';
// R3 (docs/security-review.md): an item op whose item id is missing or not a string. Before the fix getItem passed it to SQLite,
// which threw, so /sync/push answered 500 for the whole batch and the other ops in it failed too. Now each such op is rejected
// NOT_FOUND with its existing text, like an id that names no item, and the rest of the batch applies. No new text.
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

let db, srv, base, O, n = 0;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
const op = (type, payload) => ({ op_id: 'op-ig-' + (++n) + '-' + Math.random().toString(36).slice(2, 8), type, payload, t: Date.now() });
const pushAll = (ops) => call('POST', '/sync/push', O, { device: 'd', ops });

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const sid = (await call('POST', '/auth/register', null, { store_name: 'متجر المعرّفات', name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
  O = (await call('POST', '/auth/login', null, { store_id: sid, name: 'مالك', password: 'password-1' })).token;
  const r = await pushAll([op('price.set', { prices: { 18: 98000, 21: 121500, 24: 141000 } }), op('branch.set', { id: 'b2', name: 'الكرادة' })]);
  assert.deepEqual(r.results.map((x) => x.status), ['applied', 'applied']);
});
after(() => srv.close());

test('an item op without a string item id is rejected NOT_FOUND, and the batch goes on', async () => {
  const cases = [
    ['item.transfer', { to: 'b2' }, 'القطعة غير موجودة'],
    ['item.setpub', { pub: true }, 'القطعة غير موجودة'],
    ['item.stamp', { stamp_no: 'S-1' }, 'القطعة غير موجودة'],
    ['item.setstatus', { status: 'محجوز' }, 'القطعة غير موجودة'],
    ['item.transfer', { item_id: null, to: 'b2' }, 'القطعة غير موجودة'],
    ['item.transfer', { item_id: '', to: 'b2' }, 'القطعة غير موجودة'],
    ['item.transfer', { item_id: { id: 'x' }, to: 'b2' }, 'القطعة غير موجودة'],
    ['item.transfer', { item_id: 12345678, to: 'b2' }, 'القطعة غير موجودة'],
    ['sale', { pay: 'cash', received: true }, 'قطعة غير موجودة'],
    ['sale', { item_ids: [null], pay: 'cash', received: true }, 'قطعة غير موجودة'],
  ];
  const good = op('item.add', { item: { id: 'ig-item-1', name: 'خاتم', w: 2, k: 21, origin: 'عراقي محلي', stamped: true } });
  const r = await pushAll([...cases.map(([type, payload]) => op(type, payload)), good]);
  assert.equal(r.s, 200, JSON.stringify(r));
  cases.forEach(([type, payload, message], i) => assert.deepEqual([r.results[i].status, r.results[i].code, r.results[i].message], ['rejected', 'NOT_FOUND', message], type + ' ' + JSON.stringify(payload)));
  assert.equal(r.results[cases.length].status, 'applied', 'the valid op in the same batch');
});

test('a real item id still works for the same ops', async () => {
  const r = await pushAll([op('item.transfer', { item_id: 'ig-item-1', to: 'b2' }), op('item.setpub', { item_id: 'ig-item-1', pub: true })]);
  assert.deepEqual(r.results.map((x) => x.status), ['applied', 'applied']);
  const missing = await pushAll([op('item.transfer', { item_id: 'no-such-item', to: 'main' })]);
  assert.deepEqual([missing.results[0].status, missing.results[0].code, missing.results[0].message], ['rejected', 'NOT_FOUND', 'القطعة غير موجودة'], 'an id that names no item, as before');
});
