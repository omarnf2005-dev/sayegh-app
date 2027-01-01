'use strict';
// M6, M7, M8 (eng-review 2027-01-01, /mnt/project-files/eng-review/report.md). Before these fixes:
//  M6: an object or array where a handler expects text (cust_id, card_no, ex_ref, stamp_no, barcode, origin…), an op that is not an
//      object, or an op.t outside the Date range reached the statement binding and /sync/push answered 500. The web client keeps a
//      batch that fails with 500 and retries it forever, so every later op of that device stayed stuck.
//  M7: the e-mail check at /auth/register is quadratic; 'a@' + 65k dots stalled the event loop about 2 s for every store.
//  M8: request bodies were decoded chunk by chunk (raw += c), so an Arabic letter split across two chunks was stored as U+FFFD.
// Runs on in-memory SQLite, through the real HTTP paths. Each rejection uses a message that already exists (no new text).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

let srv;
let base;
let db;
let T;
const id = () => crypto.randomUUID();
const op = (type, payload, t = Date.now()) => ({ op_id: id(), type, payload, t });

async function call(method, path, token, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
const push = (ops, device = 'd') => call('POST', '/sync/push', T, { device, ops });

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const pw = 'input-pass-0001';
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الإدخال', name: 'المالك', password: pw, password_confirm: pw, accept_legal: true });
  T = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'المالك', password: pw })).token;
  assert.equal((await push([op('price.set', { prices: { 18: 80000, 21: 90000, 24: 100000 } })])).results[0].status, 'applied');
});
after(() => { srv.close(); });

let n = 0;
const item = async () => {
  const iid = 'item-ih-' + String(++n).padStart(4, '0');
  assert.equal((await push([op('item.add', { item: { id: iid, name: 'خاتم', w: 4.5, k: 21, origin: 'عراقي محلي', stamped: true } })])).results[0].status, 'applied');
  return iid;
};

test('M6: objects or arrays in text fields are a clean INVALID rejection (200), and the batch goes on', async () => {
  const cases = [
    ['sale', { item_id: await item(), pay: 'cash', received: true, cust_id: { a: 1 } }],
    ['sale', { item_id: await item(), pay: 'card', received: true, card_no: { a: 1 } }],
    ['sale', { item_id: await item(), pay: 'cash', received: true, ex_ref: { a: 1 } }],
    ['item.add', { item: { id: 'item-ih-x1', name: 'x', w: 1, k: 21, origin: 'عراقي محلي', stamp_no: { a: 1 } } }],
    ['item.add', { item: { id: 'item-ih-x2', name: 'x', w: 1, k: 21, origin: 'عراقي محلي', barcode: [1] } }],
    ['item.add', { item: { id: 'item-ih-x3', name: 'x', w: 1, k: 21, origin: { a: 1 } } }],
    ['amanah.add', { customer: 'أ', w: 1, k: 21, due: '2027-01-05', reason: 'فحص', cust_id: [1] }],
  ];
  const ok = await item();
  const r = await push([...cases.map(([t, p]) => op(t, p)), op('sale', { item_id: ok, pay: 'cash', received: true })]);
  assert.equal(r.s, 200);
  for (const x of r.results.slice(0, -1)) assert.deepEqual([x.status, x.code, x.key], ['rejected', 'INVALID', 'common.value_invalid']);
  assert.equal(r.results.at(-1).status, 'applied');
});

test('M6: an op that is not an object, or has no string op_id, is rejected with the op_id message, not a 500', async () => {
  const r = await push([null, 5, 'x', { op_id: ['abcdef1'], type: 'sale', payload: {} }]);
  assert.equal(r.s, 200);
  assert.deepEqual(r.results.map((x) => x.key), Array(4).fill('ops.op_id_invalid'));
});

test('M6: op.t outside the Date range is rejected with the time message; a device that is not text is dropped', async () => {
  const r = await push([op('sale', { item_id: await item(), pay: 'cash', received: true }, -9e15)]);
  assert.deepEqual([r.s, r.results[0].key], [200, 'ops.op_time_invalid']);
  const s = await push([op('sale', { item_id: await item(), pay: 'cash', received: true })], { a: 1 });
  assert.deepEqual([s.s, s.results[0].status], [200, 'applied']);
});

test('M6: attempt.log accepts its own kinds only, not Object.prototype keys', async () => {
  const r = await push([op('attempt.log', { kind: 'toString' }), op('attempt.log', { kind: 'constructor' })]);
  assert.deepEqual(r.results.map((x) => x.key), ['ops.attempt_kind_unknown', 'ops.attempt_kind_unknown']);
});

test('M7: a 65k-character e-mail is refused fast with the existing message', async () => {
  const t0 = performance.now();
  const r = await call('POST', '/auth/register', null, { store_name: 'متجر البريد', name: 'المالك', password: 'input-pass-0002', email: 'a@' + '.'.repeat(65400) + '@' });
  const ms = performance.now() - t0;
  assert.equal(r.s, 400);
  assert.ok(ms < 500, `took ${ms.toFixed(0)} ms`);
});

test('M8: an Arabic letter split across two body chunks arrives intact', async () => {
  const iid = 'item-ih-split1';
  const body = Buffer.from(JSON.stringify({ device: 'd', ops: [op('item.add', { item: { id: iid, name: 'سوار الذهب', w: 2, k: 21, origin: 'عراقي محلي' } })] }));
  const cut = body.indexOf(Buffer.from('ذ')) + 1; // between the two bytes of «ذ»
  const res = await new Promise((resolve, reject) => {
    const rq = http.request(base + '/sync/push', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + T, 'content-length': body.length } }, (r) => { let s = ''; r.on('data', (c) => (s += c)); r.on('end', () => resolve({ s: r.statusCode, j: JSON.parse(s) })); });
    rq.on('error', reject);
    rq.write(body.subarray(0, cut));
    setTimeout(() => { rq.end(body.subarray(cut)); }, 50);
  });
  assert.deepEqual([res.s, res.j.results[0].status], [200, 'applied']);
  const st = await call('GET', '/state', T);
  assert.equal(st.items.find((i) => i.id === iid).name, 'سوار الذهب');
});
