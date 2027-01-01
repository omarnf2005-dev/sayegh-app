'use strict';
// H6 المرحلة 1 (المراجعة الهندسية 2027-01-01، مذكرة eng-review/h6-design.md): /state بمؤشّر الجهاز (since) ومفتاحه (key: الدور والفرع) لا يقرأ
// القطع ولا الزبائن حين لا سطر item أو customer في changes منذ المؤشّر، ويرد items_same بدلهما، والباقي طازج كما كان. يثبت:
//  1. بلا since اللقطة كاملة كما كانت، وبـ since وkey صحيحين لا قطع ولا زبائن، والأسعار والإعدادات حاضرة؛
//  2. إضافة قطعة أو زبون بعد المؤشّر تعيدهما، وتغيير سعر وحده لا يعيدهما؛
//  3. مفتاح لا يطابق الدور والفرع، أو مؤشّر أكبر من مؤشّر المتجر، أو غير عددي، أو صفر: لقطة كاملة؛
//  4. الجهاز (pullState): يبقي قطعه وزبائنه في الرد الخفيف، ويطلب لقطة كاملة بعد 10 دقائق، وبعد دخول جديد، وبعد رفض في المزامنة.
// منفصل عن npm test (الـ 412 كما هي).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const C = require('../web/src/client/index.ts');
const Pull = require('../web/src/client/pull.ts');

let db, srv, base, O, Sl, sid, T;
const call = async (method, p, token, body) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch { /* */ }
  return { s: r.status, ...j };
};
let n = 0;
const push = async (token, type, payload) => (await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id: `op-light-${++n}-${crypto.randomUUID().slice(0, 6)}`, type, payload, t: Date.now() }] })).results[0];
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
const addItem = (name) => push(O, 'item.add', { item: { id: crypto.randomUUID(), name, w: 5, k: 21, origin: T, stamped: true, status: 'جديد', note: '' } });

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر اللقطة', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  sid = reg.store_id;
  O = (await call('POST', '/auth/login', null, { store_id: sid, name: 'مالك', password: 'password-1' })).token;
  await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'password-2' });
  Sl = (await call('POST', '/auth/login', null, { store_id: sid, name: 'بائع', password: 'password-2' })).token;
  T = (await call('GET', '/state', O)).origins[0].name;
  assert.equal((await push(O, 'price.set', { prices: { 18: 90000, 21: 105000, 24: 120000 } })).status, 'applied');
  assert.equal((await addItem('خاتم')).status, 'applied');
});
after(async () => { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); });

test('without since the snapshot is whole; with since and the right key it leaves items and customers out and keeps the rest', async () => {
  const full = await call('GET', '/state', O);
  assert.ok(Array.isArray(full.items) && full.items.length === 1 && Array.isArray(full.customers)); assert.equal('items_same' in full, false);
  const light = await call('GET', `/state?since=${full.cursor}&key=owner:main`, O);
  assert.equal(light.items_same, true); assert.equal('items' in light, false); assert.equal('customers' in light, false);
  assert.equal(light.cursor, full.cursor); assert.equal(light.prices['21'], 105000); assert.ok(light.store && light.entitlement && Array.isArray(light.amanat) && Array.isArray(light.wa));
  assert.equal(light.branch, full.branch); assert.equal(light.role, 'owner');
});

test('an item or a customer written after the cursor brings them back; a price change alone does not', async () => {
  let c = (await call('GET', '/state', O)).cursor;
  assert.equal((await push(O, 'price.set', { prices: { 18: 91000, 21: 106000, 24: 121000 } })).status, 'applied');
  let r = await call('GET', `/state?since=${c}&key=owner:main`, O);
  assert.equal(r.items_same, true, 'prices are not items'); assert.equal(r.prices['21'], 106000, 'fresh prices'); assert.ok(r.cursor > c);
  c = r.cursor;
  assert.equal((await addItem('سوار')).status, 'applied');
  r = await call('GET', `/state?since=${c}&key=owner:main`, O);
  assert.equal(r.items_same, undefined); assert.equal(r.items.length, 2);
  c = r.cursor;
  assert.equal((await push(O, 'customer.set', { id: crypto.randomUUID(), name: 'زبون', phone: '07701234567' })).status, 'applied');
  r = await call('GET', `/state?since=${c}&key=owner:main`, O);
  assert.equal(r.items_same, undefined); assert.equal(r.customers.length, 1);
});

test('a key that is not the role and branch, a cursor ahead of the store, a non-number and zero all give the whole snapshot', async () => {
  const c = (await call('GET', '/state', O)).cursor;
  for (const q of [`since=${c}&key=seller:main`, `since=${c}`, `since=${c + 1000}&key=owner:main`, 'since=abc&key=owner:main', 'since=0&key=owner:main', `since=${c}.5&key=owner:main`]) {
    const r = await call('GET', '/state?' + q, O);
    assert.equal(r.items_same, undefined, q); assert.ok(Array.isArray(r.items), q);
  }
  const s = await call('GET', `/state?since=${c}&key=seller:main`, Sl);
  assert.equal(s.items_same, true, 'the seller with its own key'); assert.equal(s.role, 'seller');
});

test('the device keeps its items and customers on a light reply, and asks for a whole snapshot after 10 minutes, a new login and a refused op', async () => {
  const st = mem(), seen = [];
  C.applyLogin(st, { token: O, store_id: sid, store_name: 'متجر اللقطة', user: { name: 'مالك', role: 'owner' } });
  const raw = C.createApi((u, o) => fetch(u, o), () => C.load(st).auth.token, base), api = (m, p, b) => { if (p.startsWith('/state')) seen.push(p); return raw(m, p, b); };
  const now = Date.now();
  await C.pullState(st, api, false, now);
  assert.equal(seen.at(-1), '/state', 'first read is whole');
  const items = C.load(st).items.map((i) => i.id).sort(), cu = C.load(st).cu.length;
  await C.pullState(st, api, false, now + 60e3);
  assert.match(seen.at(-1), /^\/state\?since=\d+&key=owner%3Amain$/);
  assert.deepEqual(C.load(st).items.map((i) => i.id).sort(), items, 'items kept'); assert.equal(C.load(st).cu.length, cu, 'customers kept');
  await C.pullState(st, api, false, now + Pull.FULL_EVERY + 1);
  assert.equal(seen.at(-1), '/state', 'whole after 10 minutes');
  await C.pullState(st, api, false, now + Pull.FULL_EVERY + 2);
  assert.match(seen.at(-1), /since=/, 'light again from the new whole snapshot');
  C.applyLogin(st, { token: O, store_id: sid, store_name: 'متجر اللقطة', user: { name: 'مالك', role: 'owner' } });
  await C.pullState(st, api, false, now + Pull.FULL_EVERY + 3);
  assert.equal(seen.at(-1), '/state', 'whole after a login');
  C.update(st, (x) => { x.outbox.push({ op_id: 'op-light-bad-1', type: 'customer.set', payload: { id: crypto.randomUUID(), name: 'زبون', phone: '12' }, t: Date.now(), sid }); });
  const sum = await C.syncAll(st, api);
  assert.equal(sum.rejected.length, 1); assert.equal(seen.at(-1), '/state', 'whole after a refused op');
});
