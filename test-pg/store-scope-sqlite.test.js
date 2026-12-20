'use strict';
// M1.2b-H3, SQLite-only behaviour (this file can go when SQLite is removed, together with `insertScoped` in ops.js).
// The existence checks of the handlers are scoped by store_id, but the SQLite schema still has a GLOBAL primary key on id. An id that
// another store already uses therefore passes the check and reaches the INSERT. Without the conversion in `insertScoped` that INSERT
// throws a UNIQUE violation, /sync/push answers 500 and the outbox retries the op forever (a poison op). These tests run the real
// handlers through the real /sync/push path on an in-memory SQLite database, with two stores that use the SAME id, and require a
// clean rejection stored in ops: HTTP 200, status rejected, no second row, the other store's row untouched, and a re-push of the same
// op_id answering duplicate. On PostgreSQL the key is (store_id, id) and the INSERT succeeds; test-pg/store-scope-guard.test.js covers that.
// Needs no PostgreSQL. Separate from `npm test` on purpose: under `npm run test:on-pg` the SQLite behaviour does not exist.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

const DUP = 'المعرّف مستخدم';
const DUP_ITEM = 'معرّف قطعة غير صالح أو مكرر';
let db;
let srv;
let base;
let A;
let B;
let n = 0;

async function call(method, path, token, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function newStore(name) {
  const reg = await call('POST', '/auth/register', null, { store_name: name, name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  const lg = await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' });
  return { id: reg.store_id, token: lg.token };
}
/** One op through /sync/push: { s: HTTP status, r: the result }. A fixed `op_id` re-pushes the same operation. */
async function push(st, type, payload, op_id = 'op-' + type.replace(/\W/g, '') + '-' + ++n + '-' + Math.random().toString(36).slice(2, 8)) {
  const res = await call('POST', '/sync/push', st.token, { device: 'd', ops: [{ op_id, type, payload, t: Date.now() }] });
  return { s: res.s, r: (res.results || [])[0], op_id };
}
const ok = async (st, type, payload) => {
  const x = await push(st, type, payload);
  assert.equal(x.s, 200, type);
  assert.equal(x.r.status, 'applied', `${type}: ${JSON.stringify(x.r)}`);
  return x;
};
const rows = (table, col, id) => db.prepare(`SELECT * FROM ${table} WHERE ${col}=?`).all(id);

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  A = await newStore('متجر أ');
  B = await newStore('متجر ب');
  for (const [st, tag] of [[A, 'a'], [B, 'b']]) {
    await ok(st, 'price.set', { prices: { 9: 50000, 14: 70000, 18: 90000, 21: 100000, 22: 105000, 24: 115000 } });
    await ok(st, 'workshop.set', { id: 'ws-own-' + tag, name: 'ورشة', phone: '9647700000000' });
    await ok(st, 'supplier.set', { id: 'sup-own-' + tag, name: 'مورد', phone: '9647700000000' });
    await ok(st, 'workorder.create', { id: 'wo-own-' + tag, workshop_id: 'ws-own-' + tag, due: '2030-01-01', k: 21, w_in: 10, w_expected: 9.9, item_ids: [] });
    await ok(st, 'po.create', { id: 'po-own-' + tag, supplier_id: 'sup-own-' + tag, currency: 'IQD', lines: [{ w: 10, k: 21, price: 100000, origin: 'تركي' }], due: '2030-01-01' });
  }
});
after(async () => {
  await new Promise((r) => srv.close(r));
});

// type, payload for a store tag, table and id column that hold the colliding id, the id, the message of the old rejection
const SET_SITES = [
  ['customer.set', () => ({ id: 'dup-customer', name: 'زبون', phone: '9647700000001' }), 'customers', 'id', 'dup-customer', DUP],
  ['workshop.set', () => ({ id: 'dup-workshop', name: 'ورشة', phone: '9647700000002' }), 'workshops', 'id', 'dup-workshop', DUP],
  ['supplier.set', () => ({ id: 'dup-supplier', name: 'مورد', phone: '9647700000003' }), 'suppliers', 'id', 'dup-supplier', DUP],
  ['item.add', () => ({ item: { id: 'dup-item-1', name: 'خاتم', w: 5, k: 21, origin: 'تركي' } }), 'items', 'id', 'dup-item-1', DUP],
];
const EXISTS_SITES = [
  ['workorder.create', (t) => ({ id: 'dup-workorder', workshop_id: 'ws-own-' + t, due: '2030-01-01', k: 21, w_in: 10, w_expected: 9.9, item_ids: [] }), 'work_orders', 'id', 'dup-workorder', DUP],
  ['po.create', (t) => ({ id: 'dup-purchase', supplier_id: 'sup-own-' + t, currency: 'IQD', lines: [{ w: 10, k: 21, price: 100000, origin: 'تركي' }], due: '2030-01-01' }), 'purchase_orders', 'id', 'dup-purchase', DUP],
  ['supplier.pay', (t) => ({ id: 'dup-payment', supplier_id: 'sup-own-' + t, amount: 1000 }), 'supplier_payments', 'id', 'dup-payment', DUP],
  ['wa.queue', () => ({ id: 'dup-whatsapp', phone: '9647700000004', text: 'مرحباً', kind: 'custom' }), 'wa_queue', 'id', 'dup-whatsapp', DUP],
  ['amanah.add', () => ({ item_id: 'dup-amanah', customer: 'زبون', w: 2, k: 21, due: '2030-01-01', reason: 'فحص' }), 'items', 'id', 'dup-amanah', DUP],
];
const RECEIVE_SITES = [
  ['workorder.receive', (t) => ({ id: 'wo-own-' + t, items: [{ id: 'dup-received', name: 'قطعة', w: 5, k: 21, origin: 'تركي', stamped: true }], fee: 0 }), 'items', 'id', 'dup-received', DUP_ITEM, 'work_orders', 'wo-own-'],
  ['po.receive', (t) => ({ po_id: 'po-own-' + t, items: [{ id: 'dup-po-received', line: 0, name: 'قطعة', w: 5, k: 21, origin: 'تركي', stamped: true }] }), 'items', 'id', 'dup-po-received', DUP_ITEM, 'purchase_orders', 'po-own-'],
];

/** Store A takes the id, then store B uses the same id: B must get a clean stored rejection and A's row must not change. */
async function crossStore([type, payload, table, col, id, message, ownTable, ownPrefix]) {
  await ok(A, type, payload('a'));
  const before = JSON.stringify(rows(table, col, id));
  assert.equal(rows(table, col, id).length, 1, `${type}: store A's row exists`);
  const x = await push(B, type, payload('b'));
  assert.equal(x.s, 200, `${type}: HTTP ${x.s}, expected 200 (a 500 is the poison op)`);
  assert.equal(x.r.status, 'rejected', `${type}: ${JSON.stringify(x.r)}`);
  assert.equal(x.r.code, 'INVALID', type);
  assert.equal(x.r.message, message, type);
  assert.equal(JSON.stringify(rows(table, col, id)), before, `${type}: the row of the other store changed or a second row appeared`);
  assert.equal(rows(table, col, id).every((r) => r.store_id === A.id), true, `${type}: a row of store B exists`);
  const stored = db.prepare('SELECT result FROM ops WHERE store_id=? AND op_id=?').get(B.id, x.op_id);
  assert.ok(stored, `${type}: the rejection is stored in ops`);
  assert.equal(JSON.parse(stored.result).status, 'rejected');
  if (ownTable) assert.equal(db.prepare(`SELECT status FROM ${ownTable} WHERE id=?`).get(ownPrefix + 'b').status, 'open', `${type}: the order of store B is untouched (the whole op rolled back)`);
  const again = await push(B, type, payload('b'), x.op_id);
  assert.equal(again.s, 200, `${type}: re-push HTTP ${again.s}`);
  assert.equal(again.r.duplicate, true, `${type}: re-push answers duplicate`);
  assert.equal(again.r.status, 'rejected', type);
}

test('SQLite store scope: set/add of an id that another store uses is a clean rejection (customer.set, workshop.set, supplier.set, item.add)', async () => {
  for (const site of SET_SITES) await crossStore(site);
});

test('SQLite store scope: the idempotency sites no longer drop a write silently or throw when the id belongs to another store (workorder.create, po.create, supplier.pay, wa.queue, amanah.add)', async () => {
  for (const site of EXISTS_SITES) await crossStore(site);
});

test('SQLite store scope: receiving items with an id that another store uses is a clean rejection with the old message and rolls the whole receipt back (workorder.receive, po.receive)', async () => {
  for (const site of RECEIVE_SITES) await crossStore(site);
  // the receiving store's own order stays receivable: a receipt with a free id still works afterwards
  assert.equal((await push(B, 'workorder.receive', { id: 'wo-own-b', items: [{ id: 'free-received', name: 'قطعة', w: 5, k: 21, origin: 'تركي', stamped: true }], fee: 0 })).r.status, 'applied');
});

test('SQLite store scope: the same store keeps its idempotency (same-store duplicate ids still follow the existing paths) and other errors are not swallowed', async () => {
  // a second op with the same id in the SAME store: customer.set updates, the exists sites answer applied/exists, nothing is rejected
  await ok(A, 'customer.set', { id: 'same-customer', name: 'قبل', phone: '9647700000005' });
  const upd = await push(A, 'customer.set', { id: 'same-customer', name: 'بعد', phone: '9647700000005' });
  assert.equal(upd.r.status, 'applied');
  assert.equal(rows('customers', 'id', 'same-customer')[0].name, 'بعد');
  await ok(A, 'item.add', { item: { id: 'same-item-1', name: 'خاتم', w: 5, k: 21, origin: 'تركي' } });
  assert.equal((await push(A, 'item.add', { item: { id: 'same-item-1', name: 'خاتم', w: 5, k: 21, origin: 'تركي' } })).r.note, 'exists');
  await ok(A, 'supplier.pay', { id: 'same-payment', supplier_id: 'sup-own-a', amount: 1000 });
  assert.equal((await push(A, 'supplier.pay', { id: 'same-payment', supplier_id: 'sup-own-a', amount: 1000 })).r.note, 'exists');
  assert.equal(rows('supplier_payments', 'id', 'same-payment').length, 1);
  // a receipt that repeats an item id of the SAME store is still the old rejection for a duplicate
  await ok(A, 'workorder.create', { id: 'wo-same-a', workshop_id: 'ws-own-a', due: '2030-01-01', k: 21, w_in: 10, w_expected: 9.9, item_ids: [] });
  const same = await push(A, 'workorder.receive', { id: 'wo-same-a', items: [{ id: 'same-item-1', name: 'قطعة', w: 5, k: 21, origin: 'تركي', stamped: true }], fee: 0 });
  assert.equal(same.r.status, 'rejected');
  assert.equal(same.r.message, DUP_ITEM);
  // only a UNIQUE violation becomes a rejection: any other error is rethrown unchanged (and at once)
  const { insertScoped } = require('../ops.js');
  const { Reject } = require('../engine.js');
  const boom = new Error('boom');
  await assert.rejects(() => insertScoped({ run: async () => { throw boom; } }, 'INSERT', []), (e) => e === boom);
  await assert.rejects(() => insertScoped({ run: async () => { throw new Error('UNIQUE constraint failed: customers.id'); } }, 'INSERT', []), (e) => e instanceof Reject && e.code === 'INVALID' && e.message === DUP);
  const { clientOf } = require('../lib/db/client-of.ts');
  await assert.rejects(
    () => clientOf(db).tx((tx) => insertScoped(tx, 'INSERT INTO customers(id) VALUES(?)', ['not-null-violation'])),
    (e) => !(e instanceof Reject) && /NOT NULL/i.test(e.message),
    'a NOT NULL violation is not a UNIQUE violation',
  );
});
