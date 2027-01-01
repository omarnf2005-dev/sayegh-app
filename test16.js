'use strict';
// M1.2.4: سباق التزامن في مصدر الأسعار (prices.js). قاعدة مؤقتة في الذاكرة فقط، وجلب وهمي يحسمه الاختبار يدوياً.
// المفتاح يُولَّد وقت التشغيل ولا يُطبع ولا يظهر في أي اسم اختبار أو رسالة.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { open } = require('./db');
const { applyOp } = require('./ops');
const P = require('./prices');

const STORE = 'R1';
const PA = { 18: 90000, 21: 105000, 22: 110000, 24: 120000 };
const goldBody = { data: { gramByCarat: [24, 22, 21, 18].map((k) => ({ karat: k, iqd: PA[k] })) } };
let savedEnv;
before(() => { savedEnv = process.env.DATA_KEY; process.env.DATA_KEY = crypto.randomBytes(16).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.DATA_KEY; else process.env.DATA_KEY = savedEnv; });

// جلب وهمي: كل استدعاء يُعلَّق حتى يستدعي الاختبار settle(i, ...)
function controlled() {
  const waiting = [];
  const fetchImpl = () => new Promise((resolve) => waiting.push(resolve));
  const settle = (i, status = 200, body = goldBody) => waiting[i]({ status, ok: status >= 200 && status < 300, json: async () => body });
  return { fetchImpl, settle, waiting };
}
async function mkStore(status = '') {
  const db = await open(':memory:');
  db.prepare('INSERT INTO stores(id,name,created_at,price_source,iqw_key,iqw_license,iqw_status,iqw_review) VALUES(?,?,?,?,?,1,?,0)')
    .run(STORE, 'محل', Date.now(), 'iqwealth', P.enc(crypto.randomBytes(9).toString('hex')), status);
  db.prepare('INSERT INTO branches(id,store_id,name,active) VALUES(?,?,?,1)').run('main', STORE, 'الفرع الرئيسي');
  return db;
}
const status = (db) => JSON.parse(db.prepare('SELECT iqw_status s FROM stores WHERE id=?').get(STORE).s || '{}');
const rows = (db, k) => db.prepare('SELECT COUNT(*) c FROM price_history WHERE store_id=? AND k=?').get(STORE, k).c;
const histTotal = (db) => db.prepare('SELECT COUNT(*) c FROM price_history WHERE store_id=?').get(STORE).c;
const latest = (db, k) => (db.prepare('SELECT price FROM price_history WHERE store_id=? AND k=? ORDER BY t DESC,id DESC LIMIT 1').get(STORE, k) || {}).price;
const manualSet = (db, prices) => applyOp(db, { store: STORE, user: { name: 'المالك', role: 'owner', branch_id: 'main' } }, { op_id: 'm-' + crypto.randomUUID(), type: 'price.set', payload: { prices }, t: Date.now() });
const tick = () => new Promise((r) => setImmediate(r));
// انتظار حتمي (بلا مؤقتات زمنية): يمنح حلقة الأحداث دورات setImmediate حتى يتحقق الشرط، ويفشل برسالة واضحة إن لم يتحقق.
// يُستعمل ليبدأ الاختبار بعد أن يكون الجلب قد أُرسل فعلاً، بدل افتراض أن syncStore يحجز الحصة ويُرسل الطلب بشكل متزامن.
async function until(cond, label) {
  for (let i = 0; i < 2000; i++) {
    if (cond()) return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error('until: condition never became true: ' + label);
}

test('تزامن: جلبان متوازيان بـ force يُحسب كلاهما، وصف واحد لكل عيار، وتدقيق واحد', async () => {
  const db = await mkStore(), c = controlled();
  const a = P.syncStore(db, STORE, { force: true, fetchImpl: c.fetchImpl }), b = P.syncStore(db, STORE, { force: true, fetchImpl: c.fetchImpl });
  await until(() => c.waiting.length === 2, 'both fetches issued');
  assert.equal(c.waiting.length, 2, 'both requests really went out');
  assert.equal(status(db).req.n, 2, 'quota reserved for both before any response');
  c.settle(0); c.settle(1);
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.ok, true); assert.equal(rb.ok, true);
  assert.equal(status(db).req.n, 2);
  for (const k of [18, 21, 22, 24]) assert.equal(rows(db, k), 1, 'one price row for karat ' + k);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM audit WHERE store_id=? AND type='تحديث سعر'").get(STORE).c, 1);
  assert.equal([ra, rb].filter((r) => r.applied).length, 1, 'only one of the two applied');
});

test('تزامن: تعديل يدوي أثناء الجلب يمنع السعر الآلي، ومع force يُطبَّق', async () => {
  const db = await mkStore(), c = controlled();
  const a = P.syncStore(db, STORE, { fetchImpl: c.fetchImpl });
  await until(() => c.waiting.length === 1, 'fetch issued before the manual edit');
  assert.equal((await manualSet(db, { 18: 89000, 21: 104000, 24: 119000 })).status, 'applied');
  assert.ok(db.prepare('SELECT iqw_pause_until p FROM stores WHERE id=?').get(STORE).p > Date.now(), 'manual edit set the pause');
  c.settle(0);
  const ra = await a;
  assert.equal(ra.skipped, 'override');
  assert.equal(latest(db, 24), 119000, 'automatic price was not applied');
  const c2 = controlled();
  const b = P.syncStore(db, STORE, { force: true, fetchImpl: c2.fetchImpl });
  await until(() => c2.waiting.length === 1, 'second fetch issued before the manual edit');
  await manualSet(db, { 18: 89500, 21: 104500, 24: 119500 });
  c2.settle(0);
  const rb = await b;
  assert.equal(rb.ok, true); assert.equal(rb.applied, true);
  assert.equal(latest(db, 24), 120000);
});

test('تزامن: اعتماد المعلّق أثناء جلب فاشل لا يُعيد المعلّق', async () => {
  const db = await mkStore(JSON.stringify({ ok: false, msg: 'x', pending: { prices: PA, ts: null } })), c = controlled();
  const a = P.syncStore(db, STORE, { force: true, fetchImpl: c.fetchImpl });
  assert.equal((await P.applyPending(db, STORE, 'المالك')).ok, true);
  assert.equal(status(db).pending, null);
  c.settle(0, 500, {});
  const r = await a;
  assert.equal(r.ok, false);
  assert.equal(status(db).pending, null, 'pending was not restored by the stale copy');
  assert.equal(latest(db, 24), 120000);
});

test('تزامن: testConnection مع syncStore يُحسب الطلبان', async () => {
  const db = await mkStore(), c = controlled();
  const t = P.testConnection(db, STORE, null, { fetchImpl: c.fetchImpl });
  const a = P.syncStore(db, STORE, { force: true, fetchImpl: c.fetchImpl });
  await until(() => c.waiting.length === 2, 'testConnection and syncStore fetches issued');
  assert.equal(c.waiting.length, 2);
  assert.equal(status(db).req.n, 2);
  c.settle(1); await a;
  c.settle(0); const rt = await t;
  assert.equal(rt.ok, true);
  assert.equal(status(db).req.n, 2, 'both requests counted at the end');
  assert.equal(status(db).ok, true, 'sync result kept');
});

test('تزامن: تحويل المصدر إلى يدوي أثناء الجلب لا يُطبّق الأسعار', async () => {
  const db = await mkStore(), c = controlled();
  const a = P.syncStore(db, STORE, { force: true, fetchImpl: c.fetchImpl });
  await until(() => c.waiting.length === 1, 'fetch issued before the source switch');
  db.prepare("UPDATE stores SET price_source='manual' WHERE id=?").run(STORE);
  c.settle(0);
  assert.deepEqual(await a, { skipped: 'manual' });
  assert.equal(histTotal(db), 0);
});

test('تزامن: تغيير المفتاح أثناء الجلب لا يُطبّق نتيجة المفتاح القديم', async () => {
  const db = await mkStore(), c = controlled();
  const a = P.syncStore(db, STORE, { force: true, fetchImpl: c.fetchImpl });
  await until(() => c.waiting.length === 1, 'first fetch issued before the key change');
  db.prepare('UPDATE stores SET iqw_key=? WHERE id=?').run(P.enc(crypto.randomBytes(9).toString('hex')), STORE);
  c.settle(0);
  assert.deepEqual(await a, { skipped: 'key' });
  assert.equal(histTotal(db), 0);
  const c2 = controlled();
  const b = P.syncStore(db, STORE, { force: true, fetchImpl: c2.fetchImpl });
  await until(() => c2.waiting.length === 1, 'second fetch issued before the key change');
  db.prepare('UPDATE stores SET iqw_key=? WHERE id=?').run(P.enc(crypto.randomBytes(9).toString('hex')), STORE);
  c2.settle(0, 401, {});
  assert.deepEqual(await b, { skipped: 'key' }, 'a rejection for the old key is not recorded against the new key');
  assert.notEqual(status(db).ok, false);
});
