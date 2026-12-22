'use strict';
// M1.4.0 (docs/migration-plan.md, M1.4; the coordinator's review of M1.3.1): a behavioural test of the «عند الورشة» status, in place of
// matching the HOLD_STATUSES constant alone. In M1.3.1 dropping «عند الورشة» from HOLD_STATUSES survived the 412 and the golden
// snapshots: it is read only by item.add and item.setstatus in ops.js. Here the real handlers run through the real /sync/push path on
// an in-memory SQLite database (no PostgreSQL needed):
//  1. item.add takes the status «عند الورشة»;
//  2. item.setstatus moves a new item to «عند الورشة» (dropping it from HOLD_STATUSES rejects this: «حالة غير صالحة»);
//  3. a sale of the item while it is «عند الورشة» is refused with ITEM_UNAVAILABLE and the engine's message naming the status
//     (dropping it from BLOCKED lets the sale through);
//  4. item.setstatus back to «جديد», and the sale then goes through;
//  5. an item that was sold cannot be moved to «عند الورشة» (ITEM_UNAVAILABLE).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

const AT_WORKSHOP = 'عند الورشة';
let db;
let srv;
let base;
let S;
let n = 0;

async function call(method, path, token, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function push(type, payload) {
  const res = await call('POST', '/sync/push', S.token, { device: 'd', ops: [{ op_id: `op-hold-${++n}-${Math.random().toString(36).slice(2, 8)}`, type, payload, t: Date.now() }] });
  assert.equal(res.s, 200, type);
  return res.results[0];
}
const applied = async (type, payload) => { const r = await push(type, payload); assert.equal(r.status, 'applied', `${type}: ${JSON.stringify(r)}`); return r; };
const statusOf = (id) => db.prepare('SELECT status FROM items WHERE id=?').get(id).status;
const item = (id, extra = {}) => ({ item: { id, name: 'خاتم', w: 5, k: 21, origin: 'عراقي محلي', stamped: true, ...extra } });
const sale = (id) => ({ item_id: id, pay: 'cash', received: true });

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الورشة', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  const lg = await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' });
  S = { id: reg.store_id, token: lg.token };
  await applied('price.set', { prices: { 18: 90000, 21: 100000, 24: 115000 } });
});
after(async () => { await new Promise((r) => srv.close(r)); });

test('item.add takes the status «عند الورشة»', async () => {
  await applied('item.add', item('hold-add-1', { status: AT_WORKSHOP }));
  assert.equal(statusOf('hold-add-1'), AT_WORKSHOP);
});

test('item.setstatus to «عند الورشة», a sale refused while there, back to «جديد», then the sale goes through', async () => {
  await applied('item.add', item('hold-move-1'));
  assert.equal(statusOf('hold-move-1'), 'جديد');
  await applied('item.setstatus', { item_id: 'hold-move-1', status: AT_WORKSHOP, note: 'تصليح' });
  assert.equal(statusOf('hold-move-1'), AT_WORKSHOP);
  const refused = await push('sale', sale('hold-move-1'));
  assert.equal(refused.status, 'rejected');
  assert.equal(refused.code, 'ITEM_UNAVAILABLE');
  assert.match(refused.message, new RegExp(`غير متاحة للبيع: ${AT_WORKSHOP}`));
  assert.equal(statusOf('hold-move-1'), AT_WORKSHOP, 'the refused sale changed nothing');
  await applied('item.setstatus', { item_id: 'hold-move-1', status: 'جديد' });
  assert.equal(statusOf('hold-move-1'), 'جديد');
  await applied('sale', sale('hold-move-1'));
  assert.notEqual(statusOf('hold-move-1'), 'جديد', 'sold');
});

test('a sold item cannot be moved to «عند الورشة»', async () => {
  await applied('item.add', item('hold-sold-1'));
  await applied('sale', sale('hold-sold-1'));
  const r = await push('item.setstatus', { item_id: 'hold-sold-1', status: AT_WORKSHOP });
  assert.equal(r.status, 'rejected');
  assert.equal(r.code, 'ITEM_UNAVAILABLE');
});
