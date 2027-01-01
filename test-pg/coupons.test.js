'use strict';
// C.1 (docs/migration-plan.md «9. P6»؛ /mnt/project-files/plans/coupons-plan.md): كوبونات الاشتراك قبل التجربة، بقرار المالك 2027-01-01
// («ابنها الآن»، «موافق على اقتراحاتك»، و«1أ 2أ»: أقصى خصم 90%، وكل المدد مع تصفية اختيارية). يثبت على SQLite وعلى PostgreSQL 16:
//  1. إنشاء الكوبون: الرمز والنوع والقيمة والحدّ والباقات والمدد والتاريخ، والرمز بلا حساسية حالة، والرمز المكرر 409؛
//  2. الخصم: النسبة بالنصف لأعلى إلى أقرب دينار، وسقف 90% للثابت والنسبة، بلا تقريب 250؛
//  3. العرض والطلب: المبلغ بعد الخصم وسعر الباقة والخصم والرمز، ومعرّف الكوبون لا يصل إلى المتجر، والطلب يحجز، والطلب نفسه يُعاد؛
//  4. التحرير: الإلغاء والانتهاء والرفض تحرّر الحجز، والقبول يجعله مستعملاً، والإيصال يحمل السعر والخصم والرمز؛
//  5. القواعد: مرة لكل متجر، الدفعة الأولى فقط، الترقية لا، أقصى العدد، الباقات والمدد، الانتهاء آخر يوم بغداد، الموقوف كالمجهول؛
//  6. القفل: الشروط لا تتغيّر بعد أول حجز (الدالة والمشغّل)، والحدّ يرتفع فقط، ولا حذف لكوبون ولا لحجز، والحجز لا يرجع؛
//  7. الحجز قبل الإيقاف أو الانتهاء يبقى بخصمه، والاسترداد يُبقي الاستعمال، والترقية تحسب من سعر الباقة لا المدفوع.
// ومسارات لوحة المنصة والمتجر وحدّ المحاولات في coupons-routes.test.js، والتسابق على PostgreSQL في coupons-race.test.js.
// منفصل عن npm test (الـ 412 كما هي).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbjs = require('../db.js');
const B = require('../billing');
const P = require('../payments');
const K = require('../lib/domain/coupons.ts');
const { withDb } = require('./lib/ops-pg.js');

// منتصف يوم بغداد 2026-06-15 (09:00 UTC = 12:00 بغداد)
const NOW = Date.UTC(2026, 5, 15, 9, 0, 0), HOUR = 36e5, DAY = 864e5;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'coupons-'));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));
let seq = 0;

/** SQLite: قاعدة في الذاكرة، والمتجران S3 وS4 في تجربة، والباقة PP (50,000 شهرياً و500,000 سنوياً) وPX (80,000 شهرياً)، وطريقة استلام. */
async function sqliteEnv(fn) {
  const db = await dbjs.open(':memory:');
  const run = (q, ...p) => db.prepare(q).run(...p);
  for (const s of ['S3', 'S4']) run('INSERT INTO stores(id,name,created_at) VALUES(?,?,1)', s, 'محل ' + s);
  run("INSERT INTO plans(id,code,name,internal,features,created_at) VALUES('PP','pp','احترافية',0,'{}',1),('PX','px','ممتازة',0,'{}',1)");
  run("INSERT INTO plan_prices(plan_id,period,price_iqd,active,version,created_at) VALUES('PP','month',50000,1,1,1),('PP','year',500000,1,1,1),('PX','month',80000,1,1,1)");
  run("INSERT INTO payment_methods(id,kind,label,active,created_at) VALUES('M1','zaincash','زين كاش',1,1)");
  for (const s of ['S3', 'S4']) await B.startTrial(db, s, { now: NOW });
  await fn({ h: db, row: async (q, ...p) => db.prepare(q).get(...p), exec: async (q) => db.exec(q) });
}
async function pgEnv(fn) {
  await withDb(async ({ ha, sql }) => {
    for (const s of ['S3', 'S4']) await sql`INSERT INTO stores (id, name, created_at) VALUES (${s}, ${'محل ' + s}, 1)`;
    await sql`INSERT INTO plans (id, code, name, internal, features, created_at) VALUES ('PT', 'trial', 'تجربة', 1, '{}', 1), ('PP', 'pp', 'احترافية', 0, '{}', 1), ('PX', 'px', 'ممتازة', 0, '{}', 1)`;
    await sql`INSERT INTO plan_prices (plan_id, period, price_iqd, active, version, created_at) VALUES ('PP', 'month', 50000, 1, 1, 1), ('PP', 'year', 500000, 1, 1, 1), ('PX', 'month', 80000, 1, 1, 1)`;
    await sql`INSERT INTO payment_methods (id, kind, label, active, created_at) VALUES ('M1', 'zaincash', 'زين كاش', 1, 1)`;
    for (const s of ['S3', 'S4']) await B.startTrial(ha, s, { now: NOW });
    await fn({
      h: ha,
      row: async (q, ...p) => {
        let n = 0;
        const r = (await sql.unsafe(q.replace(/\?/g, () => '$' + ++n), p))[0];
        return r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v]));
      },
      exec: (q) => sql.unsafe(q),
    });
  }, { items: [] });
}
const both = async (fn) => { for (const [name, env] of [['SQLite', sqliteEnv], ['PostgreSQL', pgEnv]]) await env((e) => fn({ ...e, name })); };

const make = (h, b) => K.createCoupon(h, { kind: 'percent', value: 20, max_uses: 5, ...b }, { actor: 'omar-admin', now: NOW });
const sub = (extra = {}) => ({ kind: 'subscribe', plan_id: 'PP', period: 'month', ...extra });
const order = (h, store, extra, now = NOW) => P.createOrder(h, store, null, sub(extra), now);
const approve = async (h, store, o, now = NOW) => {
  await P.submitProof(h, store, null, { order_id: o.id, method_id: 'M1', reference_no: 'REF-' + ++seq, paid_at: now, amount: o.amount_iqd, proof: { data: PNG.toString('base64') }, ack_refund_policy: true }, { uploadDir: DIR, now });
  return P.approveOrder(h, o.id, { actor: 'مدير', now });
};
const code = (c) => (e) => { assert.equal(e.code, c, `${e.code}: ${e.message}`); return true; };
const counts = async (row, id) => { const r = await row('SELECT reserved, used FROM coupons WHERE id=?', id); return [Number(r.reserved), Number(r.used)]; };

test('creating a coupon: the code, kind, value, limit, plans, periods and date are checked; the code ignores case', async () => {
  await both(async ({ h }) => {
    const c = await make(h, { code: 'gold 2027', plan_ids: ['PP'], periods: ['year', 'month', 'year'], expires_on: '2026-12-31', note: ' أول عميل ' });
    assert.deepEqual([c.code, c.kind, Number(c.value), Number(c.max_uses), c.plan_ids, c.periods, c.expires_on, c.active, c.note], ['GOLD2027', 'percent', 20, 5, ['PP'], ['month', 'year'], '2026-12-31', true, 'أول عميل']);
    for (const [b, err] of [
      [{ code: 'AB1' }, 'BAD_CODE'], [{ code: 'A'.repeat(21) }, 'BAD_CODE'], [{ code: 'ذهب2027' }, 'BAD_CODE'],
      [{ code: 'KIND1', kind: 'free' }, 'BAD_KIND'],
      [{ code: 'PCT91', value: 91 }, 'BAD_VALUE'], [{ code: 'PCT0', value: 0 }, 'BAD_VALUE'], [{ code: 'PCTX', value: 12.5 }, 'BAD_VALUE'],
      [{ code: 'FIX0', kind: 'fixed', value: 0 }, 'BAD_VALUE'],
      [{ code: 'MAX0', max_uses: 0 }, 'BAD_MAX_USES'], [{ code: 'MAXX', max_uses: 1.5 }, 'BAD_MAX_USES'],
      [{ code: 'PLN1', plan_ids: ['NOPE'] }, 'BAD_PLANS'], [{ code: 'PLN2', plan_ids: 'PP' }, 'BAD_PLANS'],
      [{ code: 'PER1', periods: ['week'] }, 'BAD_PERIODS'],
      [{ code: 'DAT1', expires_on: '2026-02-30' }, 'BAD_DATE'], [{ code: 'DAT2', expires_on: '15/06/2026' }, 'BAD_DATE'],
    ]) await assert.rejects(() => make(h, b), code(err), JSON.stringify(b));
    assert.equal(Number((await make(h, { code: 'PCT90', value: 90 })).value), 90);
    await assert.rejects(() => make(h, { code: 'Gold2027' }), (e) => e.code === 'COUPON_CODE_TAKEN' && e.status === 409);
  });
});

test('the discount rounds half up to the nearest dinar and never passes 90% of the price', () => {
  assert.equal(K.discountFor({ kind: 'percent', value: 50 }, 1001), 501);
  assert.equal(K.discountFor({ kind: 'percent', value: 15 }, 33333), 5000); // 4,999.95
  assert.equal(K.discountFor({ kind: 'percent', value: 15 }, 33330), 5000); // 4,999.5
  assert.equal(K.discountFor({ kind: 'percent', value: 15 }, 33329), 4999); // 4,999.35
  assert.equal(K.discountFor({ kind: 'percent', value: 90 }, 50000), 45000);
  assert.equal(K.discountFor({ kind: 'fixed', value: 60000 }, 50000), 45000);
  assert.equal(K.discountFor({ kind: 'fixed', value: 7777 }, 50000), 7777); // no 250 rounding
  assert.equal(K.MAX_DISCOUNT_PCT, 90);
});

test('the quote shows the price, the discount and the amount; the order reserves one use and asking again gives the same order', async () => {
  await both(async ({ h, row }) => {
    const c = await make(h, { code: 'WELCOME20' });
    const q = await P.quote(h, 'S3', sub({ coupon: ' welcome20 ' }), NOW);
    assert.deepEqual([q.amount_iqd, q.list_price_iqd, q.discount_iqd, q.coupon], [40000, 50000, 10000, { code: 'WELCOME20', kind: 'percent', value: 20 }]);
    assert.equal(JSON.stringify(q).includes(c.id), false, 'the coupon id stays on the server');
    const plain = await P.quote(h, 'S3', sub(), NOW);
    assert.equal(plain.amount_iqd, 50000); assert.equal('discount_iqd' in plain, false);
    const o = await order(h, 'S3', { coupon: 'welcome20' });
    assert.deepEqual([Number(o.amount_iqd), Number(o.list_price_iqd), Number(o.discount_iqd), o.coupon_code, o.price_snapshot.coupon.code], [40000, 50000, 10000, 'WELCOME20', 'WELCOME20']);
    assert.deepEqual(await counts(row, c.id), [1, 0]);
    const r = await row('SELECT status, store_id, list_price_iqd, discount_iqd FROM coupon_redemptions WHERE order_id=?', o.id);
    assert.deepEqual([r.status, r.store_id, Number(r.list_price_iqd), Number(r.discount_iqd)], ['reserved', 'S3', 50000, 10000]);
    assert.equal((await order(h, 'S3', { coupon: 'WELCOME20' })).id, o.id);
    assert.deepEqual(await counts(row, c.id), [1, 0]);
    await assert.rejects(() => P.quote(h, 'S3', sub({ coupon: 'WELCOME20', period: 'year' }), NOW), code('COUPON_HELD'));
    const v = await P.orderView(h, o);
    assert.deepEqual([v.amount_iqd, v.list_price_iqd, v.discount_iqd, v.coupon_code], [40000, 50000, 10000, 'WELCOME20']);
    // a pending order without a coupon is not handed back for a request with one
    const p = await order(h, 'S4');
    const pc = await order(h, 'S4', { coupon: 'WELCOME20' });
    assert.notEqual(pc.id, p.id); assert.equal(Number(pc.amount_iqd), 40000);
  });
});

test('cancelling, expiring and rejecting release the use; approving makes it used and the receipt carries price, discount and code', async () => {
  await both(async ({ h, row }) => {
    const c = await make(h, { code: 'LOOP10', kind: 'fixed', value: 10000, max_uses: 1 });
    const o1 = await order(h, 'S3', { coupon: 'LOOP10' });
    await P.cancelOrder(h, 'S3', o1.id, NOW + 1);
    assert.deepEqual(await counts(row, c.id), [0, 0]);
    assert.equal((await row('SELECT status FROM coupon_redemptions WHERE order_id=?', o1.id)).status, 'released');
    const o2 = await order(h, 'S3', { coupon: 'LOOP10' }, NOW + 2);
    assert.deepEqual(await counts(row, c.id), [1, 0]);
    const ttl = (await B.getSettings(h)).order_ttl_hours * HOUR;
    await P.expireOrders(h, NOW + 2 + ttl);
    assert.deepEqual(await counts(row, c.id), [0, 0]);
    assert.equal((await row('SELECT status FROM coupon_redemptions WHERE order_id=?', o2.id)).status, 'released');
    const t3 = NOW + 2 + ttl + 1;
    const o3 = await order(h, 'S3', { coupon: 'LOOP10' }, t3);
    await P.submitProof(h, 'S3', null, { order_id: o3.id, method_id: 'M1', reference_no: 'REF-' + ++seq, paid_at: t3, amount: 40000, proof: { data: PNG.toString('base64') }, ack_refund_policy: true }, { uploadDir: DIR, now: t3 });
    await P.rejectOrder(h, o3.id, { actor: 'مدير', reason: 'المبلغ لم يصل', now: t3 + 1 });
    assert.deepEqual(await counts(row, c.id), [0, 0]);
    const t4 = t3 + 2, o4 = await order(h, 'S3', { coupon: 'LOOP10' }, t4);
    const a = await approve(h, 'S3', o4, t4);
    assert.deepEqual(await counts(row, c.id), [0, 1]);
    assert.equal((await row('SELECT status FROM coupon_redemptions WHERE order_id=?', o4.id)).status, 'used');
    const rc = await P.receiptFor(h, a.receipt_no, 'S3');
    assert.deepEqual([rc.amount_iqd, rc.list_price_iqd, rc.discount_iqd, rc.coupon_code], [40000, 50000, 10000, 'LOOP10']);
    // the subscription keeps the list price, so an upgrade is prorated from 50,000 like for any store
    assert.equal((await B.getSubscription(h, 'S3')).price_snapshot.price_iqd, 50000);
    const up = await B.quoteUpgrade(h, 'S3', 'PX', t4 + 15 * DAY);
    assert.equal(up.from.price_iqd, 50000);
    await assert.rejects(() => P.quote(h, 'S3', { kind: 'upgrade', plan_id: 'PX', coupon: 'LOOP10' }, t4 + DAY), code('COUPON_FIRST_ONLY'));
    // once per store, and the first payment only
    await assert.rejects(() => P.quote(h, 'S3', sub({ coupon: 'LOOP10' }), t4 + DAY), code('COUPON_ALREADY_USED'));
    await make(h, { code: 'SECOND' });
    await assert.rejects(() => P.quote(h, 'S3', sub({ coupon: 'SECOND' }), t4 + DAY), code('COUPON_FIRST_ONLY'));
    // a refund leaves the use as used
    const r = await P.createRefund(h, 'S3', null, { order_id: o4.id, reason: 'duplicate', details: 'دفعتان للفترة نفسها' }, t4 + DAY);
    await P.decideRefund(h, r.id, { actor: 'مدير', decision: 'approve', amount: 40000, method: 'زين كاش', ref: 'RF-1', action: 'none', now: t4 + DAY });
    assert.deepEqual(await counts(row, c.id), [0, 1]);
  });
});

test('the limit, plans, periods, expiry day and inactive coupons', async () => {
  await both(async ({ h }) => {
    await make(h, { code: 'ONLYONE', max_uses: 1 });
    await order(h, 'S3', { coupon: 'ONLYONE' });
    await assert.rejects(() => P.quote(h, 'S4', sub({ coupon: 'ONLYONE' }), NOW), code('COUPON_USED_UP'));
    await make(h, { code: 'PXONLY', plan_ids: ['PX'] });
    await assert.rejects(() => P.quote(h, 'S4', sub({ coupon: 'PXONLY' }), NOW), code('COUPON_PLAN'));
    await make(h, { code: 'YEARLY', periods: ['year'] });
    await assert.rejects(() => P.quote(h, 'S4', sub({ coupon: 'YEARLY' }), NOW), code('COUPON_PERIOD'));
    assert.equal((await P.quote(h, 'S4', sub({ coupon: 'YEARLY', period: 'year' }), NOW)).amount_iqd, 400000);
    await make(h, { code: 'LASTDAY', expires_on: '2026-06-15' });
    const end = Date.UTC(2026, 5, 15, 21, 0, 0); // 00:00 of 2026-06-16 in Baghdad
    assert.equal((await P.quote(h, 'S4', sub({ coupon: 'LASTDAY' }), end - 1)).discount_iqd, 10000);
    await assert.rejects(() => P.quote(h, 'S4', sub({ coupon: 'LASTDAY' }), end), code('COUPON_EXPIRED'));
    const off = await make(h, { code: 'SLEEPING', active: false });
    assert.equal(off.active, false);
    const unknown = await P.quote(h, 'S4', sub({ coupon: 'NOSUCHCODE' }), NOW).catch((e) => e);
    const inactive = await P.quote(h, 'S4', sub({ coupon: 'SLEEPING' }), NOW).catch((e) => e);
    assert.deepEqual([inactive.code, String(inactive.message)], [unknown.code, String(unknown.message)]);
    assert.equal(unknown.code, 'COUPON_INVALID');
    await assert.rejects(() => P.quote(h, 'S4', sub({ coupon: 'x' }), NOW), code('COUPON_INVALID'));
  });
});

test('terms lock after the first reservation; the limit only rises; nothing is deleted and a reservation never moves back', async () => {
  await both(async ({ h, row, exec }) => {
    const c = await make(h, { code: 'LOCKME', max_uses: 3 });
    const [, edited] = await K.updateCoupon(h, c.id, { value: 25, max_uses: 2, periods: ['month'] }, { now: NOW });
    assert.deepEqual([Number(edited.value), Number(edited.max_uses), edited.periods], [25, 2, ['month']]);
    const o = await order(h, 'S3', { coupon: 'LOCKME' });
    for (const b of [{ value: 30 }, { kind: 'fixed', value: 1000 }, { code: 'LOCKED2' }, { plan_ids: ['PP'] }, { periods: [] }])
      await assert.rejects(() => K.updateCoupon(h, c.id, b, { now: NOW }), code('COUPON_LOCKED'), JSON.stringify(b));
    await assert.rejects(() => K.updateCoupon(h, c.id, { max_uses: 1 }, { now: NOW }), code('COUPON_MAX_DOWN'));
    const [, more] = await K.updateCoupon(h, c.id, { max_uses: 4, expires_on: '2026-07-01', note: 'تمديد', active: false }, { now: NOW });
    assert.deepEqual([Number(more.max_uses), more.expires_on, more.note, more.active], [4, '2026-07-01', 'تمديد', false]);
    // the order reserved before the coupon was deactivated keeps its discount and is approved
    await approve(h, 'S3', await P.getOrder(h, o.id));
    assert.deepEqual(await counts(row, c.id), [0, 1]);
    const id = c.id.replace(/'/g, "''");
    await assert.rejects(() => exec(`UPDATE coupons SET value=40 WHERE id='${id}'`), /locked after first use/);
    await assert.rejects(() => exec(`DELETE FROM coupons WHERE id='${id}'`), /never deleted/);
    await assert.rejects(() => exec(`DELETE FROM coupon_redemptions WHERE order_id='${o.id}'`), /kept/);
    await assert.rejects(() => exec(`UPDATE coupon_redemptions SET status='released' WHERE order_id='${o.id}'`), /only move/);
    await assert.rejects(() => exec(`UPDATE coupon_redemptions SET discount_iqd=1 WHERE order_id='${o.id}'`), /only move/);
    assert.equal(await K.updateCoupon(h, 'nope', { value: 5 }).catch((e) => e.code), 'NOT_FOUND');
  });
});

test('the console view lists coupons newest first with their history across the stores', async () => {
  await both(async ({ h }) => {
    const a = await K.createCoupon(h, { code: 'FIRSTONE', kind: 'percent', value: 10, max_uses: 2 }, { now: NOW });
    const b = await K.createCoupon(h, { code: 'SECONDONE', kind: 'fixed', value: 5000, max_uses: 2 }, { now: NOW + 1 });
    const o3 = await order(h, 'S3', { coupon: 'FIRSTONE' }), o4 = await order(h, 'S4', { coupon: 'FIRSTONE' }, NOW + 5);
    await P.cancelOrder(h, 'S4', o4.id, NOW + 6);
    const page = await K.listCoupons(h, { limit: 1 });
    assert.deepEqual(page.coupons.map((x) => x.code), ['SECONDONE']);
    assert.deepEqual((await K.listCoupons(h, { after: page.next })).coupons.map((x) => x.code), ['FIRSTONE']);
    const v = await K.couponView(h, a.id);
    assert.deepEqual([v.reserved, v.used, v.locked], [1, 0, true]);
    assert.deepEqual(v.uses.map((u) => [u.store_id, u.store_name, u.order_id, u.status, u.discount_iqd]), [['S4', 'محل S4', o4.id, 'released', 5000], ['S3', 'محل S3', o3.id, 'reserved', 5000]]);
    assert.equal((await K.couponView(h, b.id)).locked, false);
    assert.equal(await K.couponView(h, 'nope'), null);
  });
});
