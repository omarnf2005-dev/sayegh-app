'use strict';
// قرار المالك 2027-01-01 («نعم أضفه»، على اقتراح مراجعة الهندسة لمصدر الأسعار): طريقة اعتماد لكل متجر (0027_price_review.sql وdb.js)،
// «مراجعة قبل الاعتماد» افتراضياً لكل متجر قديم وجديد، و«تلقائي مع الحماية» كما كان قبلها. يثبت:
//  1. الافتراضي مراجعة: /state يعطي iqw_status.review صحيحاً، وعلى PostgreSQL العمود NOT NULL بقيمة 1؛
//  2. الجلب الذي يغيّر سعراً لا يمسّ أسعار البيع: ينتظر في pending بجانب الحالية مع وقت المصدر ووقت الجلب، والبائع لا يعتمد؛
//  3. اعتماد المالك كما جُلب: مصدر api، والتدقيق يذكر من اعتمد والمصدر؛ وجلب بلا تغيير لا يترك معلّقاً؛
//  4. التعديل قبل الاعتماد: ترتيب غير منطقي أو عيار زائد أو ناقص يُرفض ولا يُطبَّق شيء، والصحيح يُطبَّق تعديلاً يدوياً ويُدقَّق؛
//  5. «تلقائي مع الحماية» للمالك وحده: الجلب يُطبَّق فوراً كما كان، وقيمة غير منطقية للطريقة تُرفض، والتدقيق يذكر الطريقة؛
//  6. الشاشة الرئيسية تعرض «أسعار جديدة بانتظار اعتمادك» للمراجعة، ونص القفزة المفاجئة كما كان لغيرها.
// منفصل عن npm test (الـ 412 كما هي).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const P = require('../lib/domain/prices.ts');
const H = require('../web/src/app/home.ts');
const { withDb } = require('./lib/ops-pg.js');

let db, srv, base, O, Sl, sid, savedKey;
const call = async (method, p, token, body) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch { /* */ }
  return { s: r.status, ...j, text };
};
const PA = { 24: 120000, 22: 110000, 21: 105000, 18: 90000 }, PB = { 24: 124000, 22: 113000, 21: 108000, 18: 93000 }, PC = { 24: 126000, 22: 115000, 21: 110000, 18: 94000 };
const gold = (pr) => ({ data: { gramByCarat: Object.entries(pr).map(([k, v]) => ({ karat: +k, iqd: v })), timestamp: '2027-01-01T08:00:00Z' } });
const stub = (pr) => async () => ({ status: 200, ok: true, json: async () => gold(pr) });
const sync = (pr) => P.syncStore(db, sid, { force: true, fetchImpl: stub(pr) });
const state = async (t = O) => (await call('GET', '/state', t)).store;
const sale = async () => (await call('GET', '/state', O)).prices;
const lastRows = (n) => db.prepare('SELECT k,price,source,by FROM price_history WHERE store_id=? ORDER BY id DESC LIMIT ?').all(sid, n);
const audits = (like) => db.prepare("SELECT user AS by,det FROM audit WHERE store_id=? AND type='مصدر الأسعار' AND det LIKE ? ORDER BY seq").all(sid, like).map((x) => ({ ...x }));

before(async () => {
  savedKey = process.env.DATA_KEY; process.env.DATA_KEY = crypto.randomBytes(16).toString('hex');
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  sid = (await call('POST', '/auth/register', null, { store_name: 'متجر المراجعة', name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
  O = (await call('POST', '/auth/login', null, { store_id: sid, name: 'مالك', password: 'password-1' })).token;
  await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'password-2' });
  Sl = (await call('POST', '/auth/login', null, { store_id: sid, name: 'بائع', password: 'password-2' })).token;
  assert.equal((await call('POST', '/prices/source', O, { source: 'iqwealth', license: true, api_key: 'test-key-' + crypto.randomBytes(6).toString('hex') })).ok, true);
  assert.equal((await call('POST', '/sync/push', O, { device: 'd', ops: [{ op_id: 'op-pr-0', type: 'price.set', payload: { prices: PA }, t: Date.now() }] })).results[0].status, 'applied');
  db.prepare('UPDATE stores SET iqw_pause_until=0 WHERE id=?').run(sid); // التعديل اليدوي أوقف الجلب مؤقتاً؛ force يتجاوزه على أي حال
});
after(async () => {
  srv.closeAllConnections(); await new Promise((r) => srv.close(r));
  if (savedKey === undefined) delete process.env.DATA_KEY; else process.env.DATA_KEY = savedKey;
});

test('review before apply is the default: /state says so, and on PostgreSQL the column is NOT NULL with default 1', async () => {
  assert.equal((await state()).iqw_status.review, true);
  assert.equal(db.prepare('SELECT iqw_review FROM stores WHERE id=?').get(sid).iqw_review, 1);
  await withDb(async ({ sql }) => {
    const [c] = await sql`SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name='stores' AND column_name='iqw_review'`;
    assert.deepEqual([c.is_nullable, c.column_default], ['NO', '1']);
  });
});

test('a fetch that changes a price waits beside the current prices, sales keep the current prices, and a seller cannot approve', async () => {
  const r = await sync(PB);
  assert.deepEqual([r.ok, r.applied, r.pending], [true, false, true]);
  const ss = (await state()).iqw_status;
  assert.deepEqual(ss.pending.prices, { 18: 93000, 21: 108000, 22: 113000, 24: 124000 });
  assert.equal(ss.pending.review, true); assert.equal(ss.pending.ts, '2027-01-01T08:00:00Z'); assert.ok(ss.pending.fetched_t > 0);
  assert.equal(ss.ok, true); assert.equal(ss.msg, '');
  assert.equal((await sale())['21'], 105000, 'sales keep the current price');
  assert.equal((await call('POST', '/prices/apply-pending', Sl, {})).s, 403);
  assert.equal((await call('POST', '/prices/source', Sl, { source: 'iqwealth', review: false })).s, 403);
});

test('the owner approves as fetched: source api, the audit names who and where from; a fetch with no change leaves nothing pending', async () => {
  assert.equal((await call('POST', '/prices/apply-pending', O, {})).ok, true);
  assert.equal((await sale())['21'], 108000);
  assert.deepEqual(lastRows(4).map((x) => [x.source, x.by]), Array(4).fill(['api', 'مالك']));
  assert.deepEqual(audits('اعتماد الأسعار المجلوبة%'), [{ by: 'مالك', det: 'اعتماد الأسعار المجلوبة · IQWealth' }]);
  assert.equal((await state()).iqw_status.pending, null);
  const r = await sync(PB);
  assert.equal(r.ok, true); assert.equal((await state()).iqw_status.pending, null, 'nothing new to approve');
});

test('editing before approval: a bad order, an extra or a missing carat is refused and nothing applies; a good edit applies as the owner’s own price', async () => {
  await sync(PC);
  const bad = [{ 24: 100000, 22: 115000, 21: 110000, 18: 94000 }, { ...PC, 14: 70000 }, { 24: 126000, 21: 110000, 18: 94000 }, { ...PC, 21: '110000' }, [1, 2]];
  for (const prices of bad) assert.equal((await call('POST', '/prices/apply-pending', O, { prices })).s, 400, JSON.stringify(prices));
  assert.equal((await sale())['21'], 108000, 'nothing applied');
  assert.ok((await state()).iqw_status.pending, 'still waiting');
  assert.equal((await call('POST', '/prices/apply-pending', O, { prices: { ...PC, 21: 109500 } })).ok, true);
  assert.equal((await sale())['21'], 109500); assert.equal((await sale())['24'], 126000);
  assert.ok(lastRows(4).every((x) => x.source === 'manual' && x.by === 'مالك'));
  assert.equal(audits('%بعد تعديلها%').length, 1);
  assert.equal((await state()).iqw_status.pending, null);
});

test('automatic with guard is the owner’s choice: a fetch applies at once as before; an invalid mode is refused; the audit says which mode', async () => {
  db.prepare('UPDATE stores SET iqw_pause_until=0 WHERE id=?').run(sid);
  assert.equal((await call('POST', '/prices/source', O, { source: 'iqwealth', review: 'no' })).s, 400);
  assert.equal((await call('POST', '/prices/source', O, { source: 'iqwealth', review: false })).ok, true);
  assert.equal((await state()).iqw_status.review, false);
  assert.equal(audits('%تلقائي مع الحماية%').length, 1);
  const r = await sync(PB);
  assert.equal(r.applied, true); assert.equal((await sale())['21'], 108000);
  assert.equal((await call('POST', '/prices/source', O, { source: 'iqwealth' })).ok, true);
  assert.equal((await state()).iqw_status.review, false, 'kept when not sent');
  assert.equal((await call('POST', '/prices/source', O, { source: 'iqwealth', review: true })).ok, true);
  assert.equal((await state()).iqw_status.review, true);
  assert.equal(audits('%· مراجعة قبل الاعتماد%').length, 2, 'the first setup and this change');
});

test('home shows «أسعار جديدة بانتظار اعتمادك» for a review, and the sudden-jump text as before otherwise', () => {
  const s = { auth: { user: { role: 'owner' } }, st: { price_source: 'iqwealth', iqw_status: { ok: true, pending: { prices: PB, review: true } } } };
  assert.equal(H.needs(s)[0].text, 'أسعار جديدة بانتظار اعتمادك');
  const j = { ...s, st: { ...s.st, iqw_status: { ok: false, msg: 'x', pending: { prices: PB } } } };
  assert.equal(H.needs(j)[0].text, 'أسعار IQWealth الجديدة تغيّرت أكثر من 15% وتنتظر اعتمادك');
  assert.equal(H.needs({ ...s, auth: { user: { role: 'seller' } } }).length, 0);
});
