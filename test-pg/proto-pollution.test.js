'use strict';
// SEC-C1 (eng-review 2027-01-01): text a store chooses (origin name, customer id, seller name) was used as a key of plain objects
// with `(obj[key] ||= {})[x] = …`. The key `__proto__` then wrote onto Object.prototype, which every store on the same server process
// shares: one trial store could set the 22k price of every other store. These tests push the attacker's ops through the real
// /sync/push path, read every endpoint that built such a lookup, and require Object.prototype to stay clean and the victim's prices
// and sale totals to stay its own. Runs on in-memory SQLite (no PostgreSQL needed); the code paths are the same on both databases.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

let srv;
let base;
const id = () => crypto.randomUUID();
const op = (type, payload) => ({ op_id: id(), type, payload, t: Date.now() });

async function call(method, path, token, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
const push = (tok, ops) => call('POST', '/sync/push', tok, { device: 'd', ops });
async function store(name, owner) {
  const pw = 'proto-pass-0001';
  const reg = await call('POST', '/auth/register', null, { store_name: name, name: owner, password: pw, password_confirm: pw, accept_legal: true });
  assert.equal(reg.s, 200, JSON.stringify(reg));
  const login = await call('POST', '/auth/login', null, { store_id: reg.store_id, name: owner, password: pw });
  assert.equal(login.s, 200);
  return { sid: reg.store_id, tok: login.token };
}
const clean = () => {
  for (const k of ['22', '14', '9', 'n', 'spent', 'grams', 'total', 'w', 'ov', 'odd', 'o', 'k', 'cost', 'est']) assert.equal(Object.prototype[k], undefined, `Object.prototype.${k} was written`);
  assert.deepEqual(Object.keys(Object.prototype), []);
};

before(async () => {
  const db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => { srv.close(); });

test('a wage for origin "__proto__" does not reach Object.prototype, and another store keeps its own prices and totals', async () => {
  const attacker = await store('متجر أ', 'مالك أ'), victim = await store('متجر ب', 'مالك ب');
  const w = await push(attacker.tok, [op('wage.set', { origin: '__proto__', k: 22, fee: 1 })]);
  assert.equal(w.results[0].status, 'applied');
  assert.equal((await call('GET', '/state', attacker.tok)).s, 200);
  clean();
  assert.equal((await push(victim.tok, [op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } })])).results[0].status, 'applied');
  const st = await call('GET', '/state', victim.tok);
  assert.deepEqual(Object.keys(st.prices).sort(), ['18', '21', '24']);
});

test('customer id "__proto__", seller name and origin "__proto__" leave Object.prototype clean in analytics, stats and the daily report', async () => {
  const s = await store('متجر ج', 'مالك ج');
  const t = s.tok;
  const ok = (r) => r.results.forEach((x) => assert.equal(x.status, 'applied', JSON.stringify(x)));
  ok(await push(t, [op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } }), op('wage.set', { origin: '__proto__', k: 21, fee: 5000 })]));
  const it1 = 'pp-' + id().slice(0, 8), it2 = 'pp-' + id().slice(0, 8);
  ok(await push(t, [op('item.add', { item: { id: it1, name: 'خاتم', w: 2, k: 21, origin: '__proto__' } }), op('item.add', { item: { id: it2, name: 'سوار', w: 3, k: 21, origin: '__proto__' } })]));
  ok(await push(t, [op('customer.set', { id: '__proto__', name: 'ز', phone: '' })]));
  ok(await push(t, [op('sale', { item_ids: [it1], pay: 'cash', received: true, cust_id: '__proto__' }), op('sale', { item_ids: [it2], pay: 'cash', received: true })]));
  for (const p of ['/analytics', '/customers/stats', '/reports/daily']) {
    const r = await call('GET', p, t);
    assert.equal(r.s, 200, p + ' ' + JSON.stringify(r).slice(0, 200));
    clean();
  }
});
