'use strict';
// M3.4.4 (docs/migration-plan.md, M3.4; the coordinator's review of #225): GET /invoices?op=1 adds each invoice's operation id (op_id), so the
// new screens find an invoice's number by its operation and never by its contents. Without op the rows stay exactly as test8.js pins them.
// On an in-memory SQLite database through the real /sync/push path (no PostgreSQL needed):
//  1. with ?op=1 every row carries the op_id it was pushed with, as its last field, and is otherwise the row /invoices returns;
//  2. without op (or with op=) no row has op_id; any other value of op is refused with 400 and its message;
//  3. a seller gets their own invoices only, with op_id and without the cost, as before.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

let db, srv, base, O, Sl;
let n = 0;
async function call(method, path, token, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function applied(token, type, payload) {
  const op_id = `op-inv-${++n}-${Math.random().toString(36).slice(2, 8)}`;
  const res = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id, type, payload, t: Date.now() }] });
  assert.equal(res.s, 200, type);
  assert.equal(res.results[0].status, 'applied', `${type}: ${JSON.stringify(res.results[0])}`);
  return op_id;
}
const item = (id) => ({ item: { id, name: 'خاتم ' + id, w: 5, k: 21, origin: 'عراقي محلي', stamped: true } });

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الفواتير', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  O = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' })).token;
  await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'password-2' });
  Sl = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'بائع', password: 'password-2' })).token;
  await applied(O, 'price.set', { prices: { 18: 90000, 21: 100000, 24: 115000 } });
  for (const id of ['inv-item-1', 'inv-item-2', 'inv-item-3']) await applied(O, 'item.add', item(id));
});
after(async () => { await new Promise((r) => srv.close(r)); });

test('?op=1 carries each invoice\'s operation id, and the rest of the row is unchanged', async () => {
  const sale = await applied(O, 'sale', { item_ids: ['inv-item-1'], pay: 'cash', received: true });
  const scrap = await applied(O, 'scrap.buy', { w: 2, k: 21, price: 90000, received: true });
  const plain = (await call('GET', '/invoices', O)).rows, withOp = (await call('GET', '/invoices?op=1', O)).rows;
  assert.equal(withOp.length, plain.length);
  assert.ok(plain.every((r) => !('op_id' in r)), 'without op the rows are as test8.js pins them');
  withOp.forEach((r, i) => {
    // INV.3: ?op=1 also carries the invoice's print mode and card fields after op_id (test-pg/invoice-fields.test.js)
    // INV.4: and a sale invoice's returns last (test-pg/sale-return.test.js)
    // L.13.3: and the receipt's verification code, after the card fields (test-pg/receipt-verify.test.js)
    const { op_id, print_mode, card_bank, card_last4, verify_token, returns, ...rest } = r;
    assert.deepEqual(rest, plain[i], 'the same row');
    assert.deepEqual(Object.keys(r).slice(-5 - (r.type === 'sale' ? 1 : 0)), ['op_id', 'print_mode', 'card_bank', 'card_last4', 'verify_token', ...(r.type === 'sale' ? ['returns'] : [])], 'extra last fields');
    assert.match(verify_token, /^[0-9a-f]{32}$/, 'made by the server: these operations send none');
    assert.deepEqual(returns, r.type === 'sale' ? [] : undefined, 'no return yet');
    assert.deepEqual([print_mode, card_bank, card_last4], ['detailed', null, null]);
  });
  assert.equal(withOp.find((r) => r.type === 'sale').op_id, sale);
  assert.equal(withOp.find((r) => r.type === 'scrap').op_id, scrap);
  assert.deepEqual((await call('GET', '/invoices?op=', O)).rows, plain, 'op= is as absent');
});

test('any other value of op is refused', async () => {
  for (const v of ['0', '2', 'true', 'x', '1.0']) {
    const r = await call('GET', '/invoices?op=' + v, O);
    assert.deepEqual([r.s, r.error, r.message], [400, 'INVALID', 'op يجب أن يكون 1'], v);
  }
});

test('a seller gets their own invoices only, with op_id and without the cost', async () => {
  const mine = await applied(Sl, 'sale', { item_ids: ['inv-item-2'], pay: 'cash', received: true });
  await applied(O, 'sale', { item_ids: ['inv-item-3'], pay: 'cash', received: true });
  const rows = (await call('GET', '/invoices?op=1', Sl)).rows;
  assert.deepEqual(rows.map((r) => [r.by, r.op_id]), [['بائع', mine]]);
  assert.ok(rows[0].lines.every((l) => !('cost' in l)), 'no cost for a seller');
  assert.ok((await call('GET', '/invoices?op=1', O)).rows.length >= 3, 'the owner sees them all');
});
