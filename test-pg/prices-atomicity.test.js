'use strict';
// M1.2b step 3a, PR 4: atomicity of prices.js after the DbClient conversion. Runs prices.js on an in-memory SQLite database
// (no PostgreSQL needed); separate from `npm test` on purpose (the 412 stay untouched).
// The old code reserved the daily quota in one synchronous section (read, check, increment, save with no await in between). Reads and
// writes are async now, so each read-check-write must be one transaction on the live status or two parallel calls both read the same
// counter and both write the same increment (a lost update):
//  1. syncStore block 1 and testConnection reserve inside ONE client.tx; the counter never passes the quota and equals the number of
//     fetches that really went out.
//  2. fin() merges into the live status in ONE tx; a reservation made while another call is in its block 2 survives, and the merged
//     result survives the reservation (swept over the whole interleaving window, one microtask at a time).
//     The same for applyPending: it applies the held prices (await applyOp) and then merges its result into the live status, so a
//     reservation of testConnection or syncStore made in between is kept.
//  3. a failing step inside a reservation or a merge rolls the whole tx back: nothing half-written, no fetch for a failed reservation.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { open } = require('../db');
const P = require('../prices');

const STORE = 'R1';
const PA = { 18: 90000, 21: 105000, 22: 110000, 24: 120000 };
const goldBody = { data: { gramByCarat: [24, 22, 21, 18].map((k) => ({ karat: k, iqd: PA[k] })) } };
let savedEnv;
before(() => { savedEnv = process.env.DATA_KEY; process.env.DATA_KEY = crypto.randomBytes(16).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.DATA_KEY; else process.env.DATA_KEY = savedEnv; });

const NOW = Date.now(); // one clock for every call: the daily counter is keyed by the UTC day of `now`
const today = new Date(NOW).toISOString().slice(0, 10);
const reqStatus = (n) => JSON.stringify({ req: { d: today, n } });
const status = (db) => JSON.parse(db.prepare('SELECT iqw_status s FROM stores WHERE id=?').get(STORE).s || '{}');
const auditN = (db, like) => db.prepare('SELECT COUNT(*) c FROM audit WHERE store_id=? AND det LIKE ?').get(STORE, like).c;
async function mkStore(iqwStatus = '', key = crypto.randomBytes(9).toString('hex')) {
  const db = await open(':memory:');
  db.prepare('INSERT INTO stores(id,name,created_at,price_source,iqw_key,iqw_license,iqw_status,iqw_review) VALUES(?,?,?,?,?,1,?,0)')
    .run(STORE, 'محل', Date.now(), 'iqwealth', key ? P.enc(key) : '', iqwStatus);
  db.prepare('INSERT INTO branches(id,store_id,name,active) VALUES(?,?,?,1)').run('main', STORE, 'الفرع الرئيسي');
  return db;
}
// counts the fetches that really went out; resolves at once
function counting() {
  const f = async () => { f.n++; return { status: 200, ok: true, json: async () => goldBody }; };
  f.n = 0;
  return f;
}
// a fetch the test settles by hand (as in test16.js)
function controlled() {
  const waiting = [], f = () => new Promise((resolve) => waiting.push(resolve));
  const settle = (i) => waiting[i]({ status: 200, ok: true, json: async () => goldBody });
  return { f, settle, waiting };
}
async function until(cond, label) {
  for (let i = 0; i < 2000; i++) { if (cond()) return; await new Promise((r) => setImmediate(r)); }
  throw new Error('until: condition never became true: ' + label);
}
const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));
const failStatusWrites = (db) => db.exec("CREATE TRIGGER fail_status BEFORE UPDATE OF iqw_status ON stores BEGIN SELECT RAISE(ABORT, 'forced failure'); END");

test('1: عشرة syncStore متوازية قرب الحد: الجلبات الصادرة = المتبقي من الحصة بالضبط، والعدّاد يساوي الجلبات', async () => {
  const db = await mkStore(reqStatus(P.DAILY_LIMIT - 3)), f = counting();
  const rs = await Promise.all(Array.from({ length: 10 }, () => P.syncStore(db, STORE, { force: true, now: NOW, fetchImpl: f })));
  assert.equal(f.n, 3, 'only the 3 remaining units of the quota went out');
  assert.equal(status(db).req.n, P.DAILY_LIMIT, 'counter equals the quota, never above it');
  assert.equal(rs.filter((r) => r.ok === false && /بلغنا/.test(r.msg)).length, 7, 'the other 7 were refused by the quota check');
  assert.equal(rs.filter((r) => r.ok === true).length, 3);
});

test('1: syncStore وtestConnection متوازيان: كل حجز يقابله جلب، والعدّاد لا يتجاوز الحد', async () => {
  const db = await mkStore(reqStatus(P.DAILY_LIMIT - 6)), f = counting(), calls = [];
  for (let i = 0; i < 6; i++) { calls.push(P.syncStore(db, STORE, { force: true, now: NOW, fetchImpl: f })); calls.push(P.testConnection(db, STORE, null, { now: NOW, fetchImpl: f })); }
  await Promise.all(calls);
  assert.equal(f.n, 6, 'exactly the remaining 6 units went out of 12 attempts');
  assert.equal(status(db).req.n, P.DAILY_LIMIT, 'counter == start + fetches issued == the quota');
});

test('2: حجز يصل أثناء الكتلة 2 لطلب آخر لا يضيع، ونتيجة الدمج لا تضيع (مسح نقطة التداخل ميكروثانية بميكروثانية)', async () => {
  let swept = 0;
  for (let offset = 0; offset <= 120; offset++) {
    const db = await mkStore(), c = controlled(), f = counting();
    const a = P.syncStore(db, STORE, { force: true, now: NOW, fetchImpl: c.f });
    await until(() => c.waiting.length === 1, 'first fetch issued (offset ' + offset + ')');
    c.settle(0);
    for (let i = 0; i < offset; i++) await null; // where the reservation of B lands relative to A's block 2
    const b = P.testConnection(db, STORE, null, { now: NOW, fetchImpl: f });
    const [ra, rb] = await Promise.all([a, b]);
    assert.equal(ra.ok, true, 'A succeeded (offset ' + offset + ')');
    assert.equal(rb.ok, true, 'B succeeded (offset ' + offset + ')');
    const s = status(db);
    assert.equal(s.req.n, 2, 'both reservations survive A\'s merge (offset ' + offset + ')');
    assert.equal(s.ok, true, 'A\'s merged result survives B\'s reservation (offset ' + offset + ')');
    assert.equal(f.n, 1);
    swept++;
  }
  assert.equal(swept, 121);
});

for (const [name, reserve] of [['testConnection', (db, f) => P.testConnection(db, STORE, null, { now: NOW, fetchImpl: f })], ['syncStore', (db, f) => P.syncStore(db, STORE, { force: true, now: NOW, fetchImpl: f })]]) {
  test(`2: حجز ${name} أثناء applyPending لا يضيع، واعتماد الأسعار المعلّقة لا يضيع (مسح نقطة التداخل)`, async () => {
    const lost = [];
    for (let offset = 0; offset <= 160; offset++) {
      const db = await mkStore(JSON.stringify({ req: { d: today, n: 5 }, ok: false, msg: 'قفزة', pending: { prices: PA, ts: null } })), f = counting();
      const a = P.applyPending(db, STORE, 'المالك', NOW);
      for (let i = 0; i < offset; i++) await null; // where the reservation lands relative to applyPending's read, applyOp and save
      const [ra, rb] = await Promise.all([a, reserve(db, f)]);
      assert.equal(ra.ok, true, 'the approval succeeded (offset ' + offset + ')');
      assert.equal(rb.ok, true, name + ' succeeded (offset ' + offset + ')');
      assert.equal(f.n, 1);
      const s = status(db);
      assert.equal(s.ok, true); assert.equal(s.pending, null, 'the approved prices are no longer pending (offset ' + offset + ')');
      assert.equal(s.applied_t, NOW);
      if (s.req.n !== 6) lost.push(offset);
    }
    assert.deepEqual(lost, [], 'offsets at which the reservation (5 -> 6) was overwritten');
  });
}

test('3: فشل كتابة داخل معاملة الحجز: لا جلب، ولا يُستهلك من الحصة، وتُرفض الدعوة بالخطأ الأصلي', async () => {
  const db = await mkStore(reqStatus(5)), f = counting(), snap = db.prepare('SELECT iqw_status s FROM stores WHERE id=?').get(STORE).s;
  failStatusWrites(db);
  const s1 = await settle(P.syncStore(db, STORE, { force: true, now: NOW, fetchImpl: f }));
  assert.equal(s1.ok, false); assert.match(s1.e.message, /forced failure/);
  const s2 = await settle(P.testConnection(db, STORE, null, { now: NOW, fetchImpl: f }));
  assert.equal(s2.ok, false); assert.match(s2.e.message, /forced failure/);
  assert.equal(f.n, 0, 'no fetch for a reservation that failed');
  assert.equal(db.prepare('SELECT iqw_status s FROM stores WHERE id=?').get(STORE).s, snap, 'status untouched');
});

test('3: مسار «لا مفتاح»: فشل الدمج يلغي سطر التدقيق معه (لا نصف كتابة)، ومن دونه يُكتب الاثنان', async () => {
  const bad = await mkStore('', ''), good = await mkStore('', '');
  failStatusWrites(bad);
  const r = await settle(P.syncStore(bad, STORE, { force: true, now: NOW }));
  assert.equal(r.ok, false); assert.match(r.e.message, /forced failure/);
  assert.equal(auditN(bad, '%لا يوجد مفتاح%'), 0, 'the audit row of the failed attempt was rolled back with the merge');
  assert.equal(status(bad).ok, undefined);
  const ok = await P.syncStore(good, STORE, { force: true, now: NOW });
  assert.equal(ok.ok, false);
  assert.equal(auditN(good, '%لا يوجد مفتاح%'), 1, 'normal path: audit row and merge both written');
  assert.match(status(good).msg, /لا يوجد مفتاح/);
});

test('3: فشل دمج fin بعد الجلب لا يترك نصف حالة: تبقى الحالة كما كانت بعد الحجز', async () => {
  const db = await mkStore(), c = controlled();
  const a = settle(P.syncStore(db, STORE, { force: true, now: NOW, fetchImpl: c.f }));
  await until(() => c.waiting.length === 1, 'fetch issued');
  const reserved = db.prepare('SELECT iqw_status s FROM stores WHERE id=?').get(STORE).s;
  assert.equal(JSON.parse(reserved).req.n, 1, 'the reservation committed before the fetch');
  failStatusWrites(db); // from now on every status merge fails
  c.settle(0);
  const r = await a;
  assert.equal(r.ok, false); assert.match(r.e.message, /forced failure/);
  assert.equal(db.prepare('SELECT iqw_status s FROM stores WHERE id=?').get(STORE).s, reserved, 'no half-written merge: status is exactly the reservation');
});

// FX.2 (docs/migration-plan.md «14. FX ثم P8a», item ب): a source that also gives 9k and 14k used to add a full row of prices on EVERY
// sync, because the comparison read the last price of 18, 21, 22 and 24 only, so 9 and 14 always looked new. Now every karat the
// source gives is compared, and the same prices a minute later add nothing.
test('FX.2: a source with 9k and 14k: the same prices again add no row; a changed 14k adds one', async () => {
  const P9 = { ...PA, 14: 70000, 9: 45000 };
  const body = (p) => ({ data: { gramByCarat: Object.entries(p).map(([k, iqd]) => ({ karat: Number(k), iqd })) } });
  let cur = P9; const f = async () => ({ status: 200, ok: true, json: async () => body(cur) });
  const db = await mkStore(), rows = () => db.prepare('SELECT COUNT(*) c FROM price_history WHERE store_id=?').get(STORE).c;
  const r1 = await P.syncStore(db, STORE, { force: true, now: NOW, fetchImpl: f });
  assert.equal(r1.ok, true, JSON.stringify(r1)); const n1 = rows(); assert.equal(n1, 6, 'one row per karat');
  const r2 = await P.syncStore(db, STORE, { force: true, now: NOW + 60e3, fetchImpl: f });
  assert.equal(r2.ok, true); assert.equal(rows(), n1, 'the same prices a minute later add nothing');
  cur = { ...P9, 14: 71000 };
  await P.syncStore(db, STORE, { force: true, now: NOW + 120e3, fetchImpl: f });
  assert.equal(rows(), n1 + 6, 'a changed karat writes the set again, as before');
});
