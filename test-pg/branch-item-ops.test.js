'use strict';
// M11 and M14 (eng-review 2027-01-01, /mnt/project-files/eng-review/report.md). Before these fixes:
//  M11: a seller of the main branch could stamp, reserve or release, print a label for, or hand back the amanah of an item in another
//       branch; sale and sale.return already refused that with WRONG_BRANCH (BM.4). The owner still acts on every branch.
//  M14: an item inside an open work order could be set back to «جديد» with item.setstatus, sold, and then workorder.receive marked
//       the sold piece «مُسلَّمة» («استُهلكت في W-…»): the same gold sold and turned into new stock, and the return then refused.
// Runs on in-memory SQLite through /sync/push; the rejections reuse existing messages (no new text).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

let srv;
let base;
let O;
let S;
const op = (type, payload) => ({ op_id: 'op-bi-' + crypto.randomUUID(), type, payload, t: Date.now() });
async function call(method, path, token, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
const push = async (tok, ...ops) => { const r = await call('POST', '/sync/push', tok, { device: 'd', ops }); assert.equal(r.s, 200, JSON.stringify(r)); return r.results; };
const applied = (rs) => rs.forEach((x) => assert.equal(x.status, 'applied', JSON.stringify(x)));
const item = (id, branch, extra = {}) => op('item.add', { item: { id, name: 'قطعة ' + id, w: 3, k: 21, origin: 'عراقي محلي', stamped: true, ...extra }, branch });

before(async () => {
  const db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const pw = 'branch-pass-0001';
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الفروع', name: 'المالك', password: pw, password_confirm: pw, accept_legal: true });
  O = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'المالك', password: pw })).token;
  applied(await push(O, op('price.set', { prices: { 18: 80000, 21: 90000, 24: 100000 } }), op('branch.set', { id: 'b2', name: 'الكرادة' })));
  assert.equal((await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'seller-pass-01' })).s, 200);
  S = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'بائع', password: 'seller-pass-01' })).token;
});
after(() => { srv.close(); });

test('M11: a main-branch seller cannot stamp, set the status of, or label an item of another branch; the owner can', async () => {
  applied(await push(O, item('bi-b2-1', 'b2', { stamped: false }), item('bi-main-1', 'main', { stamped: false })));
  const r = await push(S, op('item.stamp', { item_id: 'bi-b2-1', stamp_no: 'FAKE-1' }), op('item.setstatus', { item_id: 'bi-b2-1', status: 'محجوزة' }), op('label.printed', { item_ids: ['bi-b2-1'] }));
  for (const x of r) assert.deepEqual([x.status, x.code, x.key], ['rejected', 'WRONG_BRANCH', 'ops.item_other_branch']);
  applied(await push(S, op('item.stamp', { item_id: 'bi-main-1', stamp_no: 'OK-1' }), op('item.setstatus', { item_id: 'bi-main-1', status: 'محجوزة' }), op('label.printed', { item_ids: ['bi-main-1'] })));
  applied(await push(O, op('item.stamp', { item_id: 'bi-b2-1', stamp_no: 'OWN-1' }), op('item.setstatus', { item_id: 'bi-b2-1', status: 'محجوزة' })));
});

test('M11: a main-branch seller cannot hand back an amanah kept in another branch', async () => {
  const [a] = await push(O, op('amanah.add', { customer: 'أم علي', w: 7, k: 21, due: '2027-02-01', reason: 'فحص', branch: 'b2' }));
  assert.equal(a.status, 'applied');
  const [r] = await push(S, op('amanah.return', { item_id: a.item_id }));
  assert.deepEqual([r.status, r.code], ['rejected', 'WRONG_BRANCH']);
  applied(await push(O, op('amanah.return', { item_id: a.item_id })));
});

test('M14: an item in an open work order cannot be released by a status change, so it is not sold and then consumed', async () => {
  applied(await push(O, op('workshop.set', { id: 'ws-bi-0001', name: 'ورشة', phone: '' }), item('bi-wo-1', 'main')));
  applied(await push(O, op('workorder.create', { id: 'wo-bi-0001', workshop_id: 'ws-bi-0001', due: '2027-02-01', item_ids: ['bi-wo-1'], w_expected: 2.9 })));
  const [r] = await push(S, op('item.setstatus', { item_id: 'bi-wo-1', status: 'جديد' }));
  assert.deepEqual([r.status, r.code, r.key], ['rejected', 'ITEM_UNAVAILABLE', 'ops.status_locked']);
  const [s] = await push(S, op('sale', { item_ids: ['bi-wo-1'], pay: 'cash', received: true }));
  assert.notEqual(s.status, 'applied', 'an item at the workshop is not for sale');
  const [rc] = await push(O, op('workorder.receive', { id: 'wo-bi-0001', items: [{ id: 'bi-wo-out-1', name: 'خاتم جديد', w: 2.9, k: 21, origin: 'عراقي محلي' }] }));
  assert.equal(rc.status, 'applied', JSON.stringify(rc));
  const st = await call('GET', '/state', O);
  assert.ok(!st.items.some((i) => i.id === 'bi-wo-1'), 'the consumed piece left the stock');
  assert.ok(st.items.some((i) => i.id === 'bi-wo-out-1'), 'the new piece is in stock');
});

test('M14: a manual «عند الورشة» without a work order can still be set back by its branch', async () => {
  applied(await push(O, item('bi-man-1', 'main')));
  applied(await push(S, op('item.setstatus', { item_id: 'bi-man-1', status: 'عند الورشة' }), op('item.setstatus', { item_id: 'bi-man-1', status: 'جديد' })));
});
