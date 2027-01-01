'use strict';
// C.1 (D4): التسابق على الكوبون على PostgreSQL وحده (M1.2b): خادمان (عميلان) يطلبان آخر استعمال لمتجرين في اللحظة نفسها، فيأخذه
// واحد ويُرفض الآخر بـ COUPON_USED_UP، ويبقى العدّاد 1؛ ومتجر واحد يرسل طلبين متوازيين بالكوبون نفسه، فيبقى حجز واحد وطلب واحد.
// منفصل عن npm test (الـ 412 كما هي).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const B = require('../billing');
const P = require('../payments');
const K = require('../lib/domain/coupons.ts');
const { withDb } = require('./lib/ops-pg.js');

const NOW = Date.UTC(2026, 5, 15, 9, 0, 0);
const SUB = { kind: 'subscribe', plan_id: 'PP', period: 'month' };

async function env(fn) {
  await withDb(async ({ ha, hb, sql }) => {
    for (const s of ['S3', 'S4']) await sql`INSERT INTO stores (id, name, created_at) VALUES (${s}, ${'محل ' + s}, 1)`;
    await sql`INSERT INTO plans (id, code, name, internal, features, created_at) VALUES ('PT', 'trial', 'تجربة', 1, '{}', 1), ('PP', 'pp', 'احترافية', 0, '{}', 1)`;
    await sql`INSERT INTO plan_prices (plan_id, period, price_iqd, active, version, created_at) VALUES ('PP', 'month', 50000, 1, 1, 1), ('PP', 'year', 500000, 1, 1, 1)`;
    await sql`INSERT INTO payment_methods (id, kind, label, active, created_at) VALUES ('M1', 'zaincash', 'زين كاش', 1, 1)`;
    for (const s of ['S3', 'S4']) await B.startTrial(ha, s, { now: NOW });
    await fn({ ha, hb, sql });
  }, { items: [] });
}

test('two servers race two stores for the last use: one order takes it, the other is refused, and the count stays 1', async () => {
  await env(async ({ ha, hb, sql }) => {
    const c = await K.createCoupon(ha, { code: 'LASTONE', kind: 'percent', value: 10, max_uses: 1 }, { now: NOW });
    for (let round = 0; round < 3; round++) {
      const got = await Promise.allSettled([P.createOrder(ha, 'S3', null, { ...SUB, coupon: 'LASTONE' }, NOW), P.createOrder(hb, 'S4', null, { ...SUB, coupon: 'LASTONE' }, NOW)]);
      const ok = got.filter((g) => g.status === 'fulfilled'), no = got.filter((g) => g.status === 'rejected');
      assert.equal(ok.length, 1, JSON.stringify(got.map((g) => g.status)));
      assert.equal(no[0].reason.code, 'COUPON_USED_UP', String(no[0].reason && no[0].reason.message));
      const [r] = await sql`SELECT reserved, used FROM coupons WHERE id = ${c.id}`;
      assert.deepEqual([Number(r.reserved), Number(r.used)], [1, 0]);
      assert.equal(Number((await sql`SELECT COUNT(*) n FROM coupon_redemptions WHERE coupon_id = ${c.id} AND status = 'reserved'`)[0].n), 1);
      const winner = ok[0].value;
      await P.cancelOrder(ha, winner.store_id, winner.id, NOW + 1); // free it for the next round
    }
  });
});

test('one store sends two orders with the same coupon at once: one order and one reservation', async () => {
  await env(async ({ ha, hb, sql }) => {
    const c = await K.createCoupon(ha, { code: 'TWICE', kind: 'fixed', value: 5000, max_uses: 5 }, { now: NOW });
    const got = await Promise.allSettled([P.createOrder(ha, 'S3', null, { ...SUB, coupon: 'TWICE' }, NOW), P.createOrder(hb, 'S3', null, { ...SUB, coupon: 'twice' }, NOW)]);
    assert.deepEqual(got.map((g) => g.status), ['fulfilled', 'fulfilled'], JSON.stringify(got.map((g) => g.reason && g.reason.message)));
    assert.equal(got[0].value.id, got[1].value.id);
    assert.equal(Number((await sql`SELECT COUNT(*) n FROM coupon_redemptions WHERE coupon_id = ${c.id}`)[0].n), 1);
    assert.equal(Number((await sql`SELECT reserved FROM coupons WHERE id = ${c.id}`)[0].reserved), 1);
  });
});
