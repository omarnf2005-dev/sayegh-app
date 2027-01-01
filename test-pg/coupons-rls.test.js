'use strict';
// C.1، مراجعة المنسّق على #468: على PostgreSQL، دور التطبيق dhahab_app يقرأ الكوبونات ولا يكتبها، وكل كتابة دالة SECURITY DEFINER في
// 0026_coupons.sql. يثبت:
//  1. dhahab_app لا يُدرج ولا يعدّل في coupons ولا في coupon_redemptions مباشرة (42501)، ويقرأ الكوبونات وحجوزات متجره وحده؛
//  2. حركات المتجر تأخذ المتجر من app.store_id: لا حجز لطلب متجر آخر، ولا حركة بلا سياق، ولا حجز لطلب لا يحمل رمز الكوبون،
//     ولا استعمال لطلب لم يُقبل؛ وحفظ اللوحة يُرفض داخل سياق متجر؛
//  3. المسار كله بدور التطبيق (عميل المحوّل بدور dhahab_app): اللوحة تنشئ، والمتجر يطلب ويلغي ويطلب، واللوحة تقبل، والعدّادات صحيحة.
// منفصل عن npm test (الـ 412 كما هي).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const postgres = require('postgres').default;
const { createPostgresClient } = require('../lib/db/adapters/postgres.ts');
const { bindClient } = require('../lib/db/client-of.ts');
const B = require('../billing');
const P = require('../payments');
const K = require('../lib/domain/coupons.ts');
const { URL_, withDb } = require('./lib/ops-pg.js');

const NOW = Date.UTC(2026, 5, 15, 9, 0, 0);
const SUB = { kind: 'subscribe', plan_id: 'PP', period: 'month' };
const APP = 'dhahab_app';
const ROLLBACK = new Error('rollback');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

async function env(fn) {
  await withDb(async ({ ha, sql, name, client }) => {
    for (const s of ['S3', 'S4']) await sql`INSERT INTO stores (id, name, created_at) VALUES (${s}, ${'محل ' + s}, 1)`;
    await sql`INSERT INTO plans (id, code, name, internal, features, created_at) VALUES ('PT', 'trial', 'تجربة', 1, '{}', 1), ('PP', 'pp', 'احترافية', 0, '{}', 1)`;
    await sql`INSERT INTO plan_prices (plan_id, period, price_iqd, active, version, created_at) VALUES ('PP', 'month', 50000, 1, 1, 1)`;
    await sql`INSERT INTO payment_methods (id, kind, label, active, created_at) VALUES ('M1', 'zaincash', 'زين كاش', 1, 1)`;
    for (const s of ['S3', 'S4']) await B.startTrial(ha, s, { now: NOW });
    const app = postgres(URL_, { database: name, max: 1, connection: { role: APP }, onnotice: () => {} });
    try { await fn({ ha, sql, name, client, app }); } finally { await app.end({ timeout: 5 }); }
  }, { items: [] });
}
/** One transaction as dhahab_app in the context of `store` (or none), always rolled back. Returns fn's value or the error. */
async function inStore(app, store, fn) {
  let out;
  await app.begin(async (tx) => {
    if (store) await tx`SELECT set_config('app.store_id', ${store}, true)`;
    try { out = await fn(tx); } catch (e) { out = e; }
    throw ROLLBACK;
  }).catch((e) => { if (e !== ROLLBACK) throw e; });
  return out;
}

test('dhahab_app reads coupons and its own reservations, and writes neither table directly', async () => {
  await env(async ({ ha, app }) => {
    const c = await K.createCoupon(ha, { code: 'READONLY', kind: 'percent', value: 10, max_uses: 3 }, { now: NOW });
    const o4 = await P.createOrder(ha, 'S4', null, { ...SUB, coupon: 'READONLY' }, NOW);
    assert.deepEqual((await inStore(app, 'S3', (tx) => tx`SELECT code FROM coupons`)).map((r) => r.code), ['READONLY']);
    assert.equal((await inStore(app, 'S3', (tx) => tx`SELECT * FROM coupon_redemptions`)).length, 0, 'not the other store\'s reservation');
    assert.equal((await inStore(app, 'S4', (tx) => tx`SELECT * FROM coupon_redemptions`)).length, 1);
    for (const [store, stmt] of [
      ['S3', "INSERT INTO coupons(id,code,kind,value,max_uses,created_at,updated_at) VALUES('x','ROGUE1','percent',90,999,1,1)"],
      ['S3', `UPDATE coupons SET max_uses=999 WHERE id='${c.id}'`],
      ['S3', `UPDATE coupons SET active=0 WHERE id='${c.id}'`],
      [null, `UPDATE coupons SET value=90 WHERE id='${c.id}'`],
      ['S4', `INSERT INTO coupon_redemptions(coupon_id,store_id,order_id,status,list_price_iqd,discount_iqd,created_at) VALUES('${c.id}','S4','${o4.id}','reserved',50000,5000,1)`],
      ['S4', `UPDATE coupon_redemptions SET status='used' WHERE order_id='${o4.id}'`],
    ]) {
      const e = await inStore(app, store, (tx) => tx.unsafe(stmt));
      assert.equal(e && e.code, '42501', stmt);
    }
  });
});

test('the store moves take the store from the context, and the console save refuses one', async () => {
  await env(async ({ ha, app }) => {
    const c = await K.createCoupon(ha, { code: 'MOVES', kind: 'percent', value: 10, max_uses: 3 }, { now: NOW });
    const other = await K.createCoupon(ha, { code: 'OTHERONE', kind: 'percent', value: 10, max_uses: 3 }, { now: NOW });
    const o4 = await P.createOrder(ha, 'S4', null, { ...SUB, coupon: 'MOVES' }, NOW);
    const o3 = await P.createOrder(ha, 'S3', null, SUB, NOW); // without a coupon
    const call = (store, q, p) => inStore(app, store, (tx) => tx.unsafe(q, p));
    const msg = (e) => String(e && e.message);
    assert.match(msg(await call('S3', 'SELECT dhahab_coupon_reserve($1, $2, $3)', [c.id, o4.id, NOW])), /not a pending order of this store/);
    assert.match(msg(await call(null, 'SELECT dhahab_coupon_reserve($1, $2, $3)', [c.id, o4.id, NOW])), /need a store context/);
    assert.match(msg(await call('S3', 'SELECT dhahab_coupon_reserve($1, $2, $3)', [c.id, o3.id, NOW])), /with this coupon/, 'an order without the code');
    assert.match(msg(await call('S4', 'SELECT dhahab_coupon_reserve($1, $2, $3)', [other.id, o4.id, NOW])), /with this coupon/, 'another coupon than the order\'s');
    assert.match(msg(await call(null, 'SELECT dhahab_coupon_release($1)', [NOW])), /need a store context/);
    assert.equal((await call('S4', 'SELECT dhahab_coupon_use($1, $2) AS ok', [o4.id, NOW]))[0].ok, false, 'a pending order is not used');
    assert.equal((await call('S3', 'SELECT dhahab_coupon_use($1, $2) AS ok', [o4.id, NOW]))[0].ok, false, 'nor another store\'s');
    assert.equal((await call('S3', 'SELECT dhahab_coupon_release($1) AS n', [NOW]))[0].n, 0);
    const save = "SELECT dhahab_admin_coupon_save(1, 'zz', 'ROGUE2', 'percent', 90, 999, '[]', '[]', NULL, 1, '', NULL, 1)";
    assert.match(msg(await call('S3', save, [])), /console only/);
    assert.match(msg(await call(null, save, [])), /console only/, 'no store context is not enough: the console marks its transaction');
    const marked = await inStore(app, null, async (tx) => { await tx`SELECT set_config('app.console', 'coupons', true)`; return tx.unsafe(save); });
    assert.equal(marked[0].dhahab_admin_coupon_save, true, 'the console\'s own transaction saves');
    assert.match(msg(await inStore(app, 'S3', async (tx) => { await tx`SELECT set_config('app.console', 'coupons', true)`; return tx.unsafe(save); })), /console only/, 'never in a store context');
    const [r] = await call('S4', 'SELECT reserved, used FROM coupons WHERE id = $1', [c.id]);
    assert.deepEqual([r.reserved, r.used], [1, 0]);
  });
});

test('the whole path as dhahab_app: the console creates, the store orders, cancels and orders again, the console approves', async () => {
  await env(async ({ client, sql }) => {
    const h = {};
    bindClient(h, client({ connection: { role: APP } }));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coupons-rls-'));
    try {
      const c = await K.createCoupon(h, { code: 'ASAPP', kind: 'fixed', value: 5000, max_uses: 2 }, { now: NOW });
      const [, edited] = await K.updateCoupon(h, c.id, { note: 'من اللوحة' }, { now: NOW });
      assert.equal(edited.note, 'من اللوحة');
      const o1 = await P.createOrder(h, 'S3', null, { ...SUB, coupon: 'asapp' }, NOW);
      await P.cancelOrder(h, 'S3', o1.id, NOW + 1);
      const o2 = await P.createOrder(h, 'S3', null, { ...SUB, coupon: 'ASAPP' }, NOW + 2);
      assert.equal(Number(o2.amount_iqd), 45000);
      await P.submitProof(h, 'S3', null, { order_id: o2.id, method_id: 'M1', reference_no: 'REF-RLS', paid_at: NOW + 2, amount: 45000, proof: { data: PNG.toString('base64') }, ack_refund_policy: true }, { uploadDir: dir, now: NOW + 2 });
      const a = await P.approveOrder(h, o2.id, { actor: 'مدير', now: NOW + 3 });
      assert.equal((await P.receiptFor(h, a.receipt_no, 'S3')).discount_iqd, 5000);
      const [r] = await sql`SELECT reserved, used FROM coupons WHERE id = ${c.id}`;
      assert.deepEqual([r.reserved, r.used], [0, 1]);
      assert.deepEqual((await sql`SELECT status FROM coupon_redemptions ORDER BY id`).map((x) => x.status), ['released', 'used']);
      assert.deepEqual((await K.couponView(h, c.id)).uses.map((u) => u.status), ['used', 'released']);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
