'use strict';
// M10 (المراجعة الهندسية 2027-01-01؛ قرار المالك «فرعه وحده» 2026-12-29): /sync/pull كان يعيد لكل دور قطع الفروع الأخرى وفواتيرها. يثبت:
//  1. البائع والمحاسب في فرع يرون سطور قطع فرعهم وفواتيره وحدها (قطعة نُقلت من فرعه يرى سطورها قبل النقل فقط)، وما للمتجر كله كما كان؛
//  2. المالك يرى كل شيء كما كان؛
//  3. المؤشّر آخر سطر قُرئ، فلا يعود الجهاز إلى ما حُجب، ويأتي ما بعده.
// منفصل عن npm test (الـ 412 كما هي).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

let db, srv, base, SID, O, S1, S2, AC, n = 0, it = 0;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function push(token, type, payload) {
  const res = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id: 'op-pb-' + (++n) + '-' + Math.random().toString(36).slice(2, 8), type, payload, t: Date.now() }] });
  assert.equal(res.s, 200, JSON.stringify(res));
  return res.results[0];
}
const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: SID, name, password })).token;
async function piece(branch) {
  const iid = 'pb-item-' + (++it);
  assert.equal((await push(O, 'item.add', { item: { id: iid, name: 'قطعة ' + it, w: 4, k: 21, origin: 'عراقي محلي', stamped: true } })).status, 'applied');
  if (branch !== 'main') assert.equal((await push(O, 'item.transfer', { item_id: iid, to: branch })).status, 'applied');
  return iid;
}
const pull = async (t, since = 0) => call('GET', '/sync/pull?since=' + since, t);
const itemIds = (r) => new Set(r.changes.filter((c) => c.entity === 'item').map((c) => c.data.id));
const invNos = (r) => new Set(r.changes.filter((c) => c.entity === 'invoice').map((c) => c.data.no));

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  SID = (await call('POST', '/auth/register', null, { store_name: 'متجر السحب', name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
  O = await login('مالك', 'password-1');
  assert.equal((await push(O, 'price.set', { prices: { 18: 98000, 21: 121500, 24: 141000 } })).status, 'applied');
  assert.equal((await push(O, 'branch.set', { id: 'b2', name: 'الكرادة' })).status, 'applied');
  for (const [name, role, branch_id] of [['علي', 'seller', 'main'], ['سعد', 'seller', 'b2'], ['حسن', 'accountant', 'b2']]) assert.equal((await call('POST', '/users', O, { name, role, password: name + '-pass-1', branch_id })).s, 200);
  S1 = await login('علي', 'علي-pass-1'); S2 = await login('سعد', 'سعد-pass-1'); AC = await login('حسن', 'حسن-pass-1');
});
after(() => { srv.closeAllConnections(); srv.close(); });

test('M10: a branch user pulls their branch\'s items and invoices only, and what belongs to the whole store', async () => {
  const m = await piece('main'), b = await piece('b2'), m2 = await piece('main'), b2 = await piece('b2');
  const sm = await push(S1, 'sale', { item_ids: [m2], pay: 'cash', received: true });
  const sb = await push(S2, 'sale', { item_ids: [b2], pay: 'cash', received: true });
  assert.equal(sm.status, 'applied'); assert.equal(sb.status, 'applied');
  const own = await pull(O), s1 = await pull(S1), s2 = await pull(S2), ac = await pull(AC);
  for (const id of [m, b, m2, b2]) assert.ok(itemIds(own).has(id), 'the owner sees ' + id);
  assert.deepEqual([...invNos(own)].sort(), [sm.invoice_no, sb.invoice_no].sort());
  // a b2 piece was added in main and then moved: the main seller saw its row from when it was main's, never one of b2
  const brOf = (r) => new Set(r.changes.filter((c) => c.entity === 'item').map((c) => c.data.branch));
  assert.deepEqual([...brOf(s1)], ['main'], 'main seller: rows of main only');
  assert.ok(itemIds(s1).has(m) && itemIds(s1).has(m2), 'main seller: the main items');
  assert.deepEqual([...invNos(s1)], [sm.invoice_no], 'main seller: main invoices only');
  for (const r of [s2, ac]) {
    assert.deepEqual([...brOf(r)], ['b2'], 'b2 users: rows of b2 only');
    assert.ok(itemIds(r).has(b) && itemIds(r).has(b2) && !itemIds(r).has(m) && !itemIds(r).has(m2), 'b2 users: no main item');
    assert.deepEqual([...invNos(r)], [sb.invoice_no], 'b2 users: b2 invoices only');
    assert.ok(r.changes.some((c) => c.entity === 'prices') && r.changes.some((c) => c.entity === 'branch'), 'the store\'s prices and branches');
  }
  // the cursor is the last row read, the same for everyone
  assert.equal(s1.cursor, own.cursor);
  assert.equal(s2.cursor, own.cursor);
});

test('M10: after the cursor, a branch user gets only what came after, still within their branch', async () => {
  const first = await pull(S2);
  const m = await piece('main'), b = await piece('b2');
  const next = await pull(S2, first.cursor);
  assert.ok(itemIds(next).has(b) && !itemIds(next).has(m));
  assert.ok(next.cursor > first.cursor);
  const none = await pull(S2, next.cursor);
  assert.deepEqual([none.changes, none.cursor], [[], next.cursor]);
});
