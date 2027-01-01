'use strict';
// H4 وH5 (المراجعة الهندسية 2027-01-01، eng-review/report.md): طابور الجهاز في مفتاح مستقل يُحفظ أولاً، وكل عملية باسم من كتبها. يثبت:
//  H5. 1. الطابور في OUTBOX_KEY ونسخته في الحالة المشتركة؛ وطابور قديم في الحالة المشتركة وحدها يُقرأ ثم يُحفظ في مفتاحه؛
//      2. امتلاء التخزين بالحالة الكبيرة لا يُسقط العملية: تُسجَّل في مفتاح الطابور وتُرسل؛
//      3. تعذّر حفظ الطابور نفسه يرمي outbox.full ولا يسجّل شيئاً (كان الفشل يُبتلع فتضيع العملية بصمت)؛
//      4. عملية في نسخة الحالة المشتركة وليست في المفتاح (تبويب أقدم) لا تضيع.
//  H4. 5. كل عملية تحمل uid مستخدم الجلسة، ولا يُرسل الجهاز إلا عمليات من دخل، ويعدّ عمليات غيره لـ«الرئيسية» (home_m.25)؛
//      6. الخادم يرفض عملية uid فيها غير مستخدم الجلسة (OTHER_USER) ولا يحفظ نتيجتها، فتُقبل حين يرسلها صاحبها؛
//      7. دخول مستخدم آخر يمسح بيانات المتجر، ودخول المستخدم نفسه لا يمسحها، والخروج يمسحها، والطابور يبقى في كل حال.
// منفصل عن npm test (الـ 412 كما هي).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const C = require('../web/src/client/index.ts');
const H = require('../web/src/app/home.ts');
const { ar } = require('../web/src/i18n/ar.ts');

let db, srv, base, O, Sl, sid, oId, sId;
const call = async (method, p, token, body) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch { /* */ }
  return { s: r.status, ...j };
};
/** تخزين في الذاكرة، و«ممتلئ» لمفتاح بعينه: كتابة أطول من max ترمي كما يرمي localStorage حين يمتلئ. */
const mem = (init = {}, full = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { if (k in full && String(v).length > full[k]) throw new Error('QuotaExceededError'); m.set(k, String(v)); }, m, full };
};
const subOf = (tok) => JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString()).sub;
const login = (storage, token, name = 'مالك', role = 'owner') => C.applyLogin(storage, { token, user: { name, role }, store_id: sid, store_name: 'متجر الطابور' });
const priceOp = (v) => ({ prices: { 18: v, 21: v + 15000, 24: v + 30000 } });

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الطابور', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  sid = reg.store_id;
  O = (await call('POST', '/auth/login', null, { store_id: sid, name: 'مالك', password: 'password-1' })).token;
  await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'password-2' });
  Sl = (await call('POST', '/auth/login', null, { store_id: sid, name: 'بائع', password: 'password-2' })).token;
  oId = subOf(O); sId = subOf(Sl);
});
after(async () => { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); });

test('H5: the queue lives in its own key with a copy in the shared state, and an old shared-only queue moves over', () => {
  const s = mem(); login(s, O);
  const op = C.enqueue(s, 'price.set', priceOp(90000));
  assert.deepEqual(JSON.parse(s.getItem(C.OUTBOX_KEY)).map((o) => o.op_id), [op.op_id]);
  assert.deepEqual(JSON.parse(s.getItem(C.KEY)).outbox.map((o) => o.op_id), [op.op_id], 'the shared copy is kept as before');
  const old = { op_id: 'old-1', type: 'price.set', payload: priceOp(91000), t: Date.now(), sid };
  const legacy = mem({ [C.KEY]: JSON.stringify({ ...C.defaults(), sid, outbox: [old] }) });
  assert.equal(legacy.getItem(C.OUTBOX_KEY), null);
  assert.deepEqual(C.load(legacy).outbox.map((o) => o.op_id), ['old-1'], 'read from the shared state while its key is empty');
  C.update(legacy, () => {});
  assert.deepEqual(JSON.parse(legacy.getItem(C.OUTBOX_KEY)).map((o) => o.op_id), ['old-1'], 'then saved in its key');
});

test('H5: a full store for the big state keeps the new operation, which is then sent', async () => {
  const s = mem(); login(s, O);
  s.full[C.KEY] = 10; // الحالة المشتركة لا تُكتب بعد الآن
  const op = C.enqueue(s, 'price.set', priceOp(92000));
  assert.deepEqual(C.load(s).outbox.map((o) => o.op_id), [op.op_id]);
  const api = C.createApi((u, o) => fetch(u, o), () => O, base);
  const r = await C.pushAll(s, api);
  assert.equal(r.applied, 1);
  assert.deepEqual(C.load(s).outbox, []);
});

test('H5: when the queue itself cannot be saved, enqueue throws outbox.full and queues nothing', () => {
  const s = mem(); login(s, O);
  s.full[C.OUTBOX_KEY] = 5;
  assert.throws(() => C.enqueue(s, 'price.set', priceOp(93000)), (e) => e instanceof C.OutboxFull && e.message === ar['outbox.full']);
  assert.deepEqual(C.load(s).outbox, []);
  assert.equal(JSON.parse(s.getItem(C.KEY)).outbox.length, 0, 'nothing reached the shared copy either');
  assert.throws(() => C.enqueueMany(s, [{ type: 'price.set', payload: priceOp(93000) }]), C.OutboxFull);
});

test('H5: an operation only in the shared copy (an older tab) is not lost', () => {
  const s = mem(); login(s, O);
  const a = C.enqueue(s, 'price.set', priceOp(94000));
  const shared = JSON.parse(s.getItem(C.KEY));
  shared.outbox.push({ op_id: 'tab-1', type: 'price.set', payload: priceOp(94500), t: Date.now(), sid });
  s.setItem(C.KEY, JSON.stringify(shared));
  assert.deepEqual(C.load(s).outbox.map((o) => o.op_id), [a.op_id, 'tab-1']);
});

test('H4: each operation carries its user; only the signed-in user\'s are sent; the others are counted for home', async () => {
  const s = mem(); login(s, Sl, 'بائع', 'seller');
  const mineOp = C.enqueue(s, 'attempt.log', { kind: 'later', detail: 'H4' }); // عملية يملكها البائع
  assert.equal(mineOp.uid, sId);
  C.update(s, (x) => { x.outbox.push({ op_id: 'owner-1', type: 'price.set', payload: priceOp(95500), t: Date.now(), sid, uid: oId }); });
  let st = C.load(s);
  assert.deepEqual(C.mine(st).map((o) => o.op_id), [mineOp.op_id]);
  assert.deepEqual(C.parked(st).map((o) => o.op_id), ['owner-1']);
  assert.equal(C.othersHere(st), 1);
  const need = H.needs(st).find((n) => n.text === ar['home_m.25'].replace('{n}', '1'));
  assert.ok(need, 'home lists the other user\'s waiting operations');
  assert.equal(need.to, null);
  let seen = [];
  const api = async (m, p, b) => { if (p === '/sync/push') seen = b.ops.map((o) => o.op_id); return C.createApi((u, o) => fetch(u, o), () => Sl, base)(m, p, b); };
  await C.pushAll(s, api);
  assert.deepEqual(seen, [mineOp.op_id], 'the owner\'s operation is not sent under the seller\'s session');
  st = C.load(s);
  assert.deepEqual(st.outbox.map((o) => o.op_id), ['owner-1'], 'and it stays on the device');
  assert.equal(st.rej.length, 0, 'nothing refused: the seller\'s own operation went through');
  login(s, O);
  st = C.load(s);
  assert.deepEqual(C.mine(st).map((o) => o.op_id), ['owner-1'], 'its user signs in: it is his to send');
  assert.equal(C.othersHere(st), 0);
  assert.equal((await C.pushAll(s, C.createApi((u, o) => fetch(u, o), () => O, base))).applied, 1);
});

test('H4: the server refuses an operation tagged with another user and keeps no result, so its owner can still send it', async () => {
  const op = { op_id: 'x-' + crypto.randomUUID(), type: 'price.set', payload: priceOp(96000), t: Date.now(), uid: oId };
  const r = (await call('POST', '/sync/push', Sl, { device: 'd', ops: [op] })).results[0];
  assert.equal(r.status, 'rejected');
  assert.equal(r.code, 'OTHER_USER');
  assert.equal(r.op_id, op.op_id);
  assert.equal((await call('POST', '/sync/push', O, { device: 'd', ops: [op] })).results[0].status, 'applied');
  const plain = { op_id: 'x-' + crypto.randomUUID(), type: 'price.set', payload: priceOp(96500), t: Date.now() };
  assert.equal((await call('POST', '/sync/push', O, { device: 'd', ops: [plain] })).results[0].status, 'applied', 'an operation with no uid is as before');
  const own = { ...plain, op_id: 'x-' + crypto.randomUUID(), uid: oId };
  assert.equal((await call('POST', '/sync/push', O, { device: 'd', ops: [own] })).results[0].status, 'applied');
});

test('H4: another user signing in clears the store data, the same user does not, logout does; the queue stays every time', () => {
  const s = mem(); login(s, O);
  const keep = C.enqueue(s, 'price.set', priceOp(97000));
  C.update(s, (x) => { x.items = [{ id: 'i1' }]; x.cu = [{ id: 'c1' }]; x.invL = [{ no: 1 }]; });
  login(s, O);
  assert.deepEqual(C.load(s).items, [{ id: 'i1' }], 'same user: nothing cleared');
  login(s, Sl, 'بائع', 'seller');
  let st = C.load(s);
  assert.deepEqual([st.items, st.cu, st.invL], [[], [], []], 'another user: the store data is cleared');
  assert.deepEqual(st.outbox.map((o) => o.op_id), [keep.op_id]);
  C.update(s, (x) => { x.items = [{ id: 'i2' }]; });
  C.applyLogout(s);
  st = C.load(s);
  assert.equal(st.auth, null);
  assert.deepEqual(st.items, [], 'logout clears the store data');
  assert.deepEqual(st.outbox.map((o) => o.op_id), [keep.op_id], 'and keeps the queue');
  assert.equal(s.getItem(C.USER_KEY), sId);
});
