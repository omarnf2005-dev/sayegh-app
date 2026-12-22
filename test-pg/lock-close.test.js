'use strict';
// M1.2b step 3b, PR 12 (close-out), on a real PostgreSQL 16 server with the migrated baseline. Separate from `npm test` (the 412
// stay untouched). Needs DATABASE_URL. Helpers in ./lib/ops-pg.js. What it proves:
//  1. the billing.js write functions that take a tx (R3) refuse a tx that has not locked their store, and one that locked another
//     store, before any statement (the check the acceptance of PR 5's deviations asked for); a tx locked on the store works;
//  2. createStore locks the new store's row right after inserting it, so its trial starts on a locked tx;
//  3. the receipt year is the calendar year in Baghdad (Asia/Baghdad, UTC+3): an approval at 00:30 on 1 January in Baghdad
//     (21:30 UTC on 31 December) gets the new year's first number, and one at 23:59 in Baghdad the old year's.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { lockStore, lockedStore } = require('../lib/db/store-lock.ts');
const B = require('../billing');
const P = require('../payments');
const U = require('../users');
const { withDb, count, caught } = require('./lib/ops-pg.js');

const reason = 'سبب الاختبار';
const CALLS = [
  ['extend', (h, tx) => B.extend(h, 'S1', { days: 3, reason, tx })],
  ['setSuspended', (h, tx) => B.setSuspended(h, 'S1', true, { reason, tx })],
  ['changePlan', (h, tx) => B.changePlan(h, 'S1', 'P0', { reason, force: true, tx })],
  ['setTrialDays', (h, tx) => B.setTrialDays(h, 'S1', 20, { reason, tx })],
  ['activate', (h, tx) => B.activate(h, 'S1', { planId: 'P0', period: 'month', tx })],
  ['startTrial', (h, tx) => B.startTrial(h, 'S1', { tx })],
];

test('billing.js write functions refuse a tx that did not lock their store, before any statement', async () => {
  await withDb(async ({ a, ha, sql }) => {
    const before = await count(sql, "SELECT COUNT(*) n FROM subscription_events WHERE store_id='S1'");
    for (const [name, call] of CALLS) {
      const e1 = await caught(a.tx((t) => call(ha, t)));
      assert.match(e1.message, /قفل المتجر مفقود: المعاملة الأب لم تقفل المتجر S1/, name + ' with an unlocked tx');
      const e2 = await caught(a.tx(async (t) => call(ha, (await lockStore(t, 'S2')).tx)));
      assert.match(e2.message, /قفل المتجر مفقود: المعاملة الأب قفلت المتجر S2 لا S1/, name + ' with a tx locked on another store');
    }
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM subscription_events WHERE store_id='S1'"), before, 'nothing was written');
    await sql`UPDATE subscriptions SET kind='trial', trial_ends_at=${Date.now() + 864e5} WHERE store_id='S1'`;
    const sub = await a.tx(async (t) => B.extend(ha, 'S1', { days: 3, reason, tx: (await lockStore(t, 'S1')).tx }));
    assert.ok(sub.trial_ends_at > Date.now() + 3 * 864e5, 'a tx locked on the store works');
  });
});

test('createStore locks the new store right after inserting it, and its trial starts on that locked tx', async () => {
  await withDb(async ({ ha, sql }) => {
    await sql`INSERT INTO plans (id, code, name, internal, features, created_at) VALUES ('PT', 'trial', 'تجربة', 1, '{}', 1)`;
    const locked = [];
    const real = B.startTrial;
    B.startTrial = async (db, store, opts) => { locked.push(lockedStore(opts.tx)); return real(db, store, opts); };
    try {
      const sid = await U.createStore(ha, 'محل جديد', 'المالك', 'owner-pass-1');
      assert.deepEqual(locked, [sid], 'startTrial got a tx locked on the new store');
      assert.equal(await count(sql, `SELECT COUNT(*) n FROM subscriptions WHERE store_id='${sid}' AND kind='trial'`), 1);
    } finally { B.startTrial = real; }
  });
});

test('the receipt year is the calendar year in Baghdad: 00:30 on 1 January in Baghdad is the new year, 23:59 the old one', async () => {
  assert.equal(P.receiptYear(Date.UTC(2026, 11, 31, 20, 59, 59, 999)), 2026, '23:59:59.999 on 31 December in Baghdad');
  assert.equal(P.receiptYear(Date.UTC(2026, 11, 31, 21, 0, 0, 0)), 2027, '00:00 on 1 January in Baghdad');
  assert.equal(P.receiptYear(Date.UTC(2027, 11, 31, 23, 0)), 2028, '02:00 on 1 January in Baghdad, still 31 December in UTC');
  await withDb(async ({ ha, sql }) => {
    await sql`INSERT INTO plans (id, code, name, internal, features, created_at) VALUES ('PT', 'trial', 'تجربة', 1, '{}', 1), ('PP', 'pro', 'احترافية', 0, '{}', 1)`;
    await sql`INSERT INTO plan_prices (plan_id, period, price_iqd, active, version, created_at) VALUES ('PP', 'month', 50000, 1, 1, 1)`;
    await sql`INSERT INTO stores (id, name, created_at) VALUES ('S3', 'محل 3', 1)`;
    await sql`INSERT INTO payment_methods (id, kind, label, active, created_at) VALUES ('M1', 'zaincash', 'زين كاش', 1, 1)`;
    const T0 = Date.UTC(2026, 11, 31, 18, 0); // 21:00 on 31 December in Baghdad
    await B.startTrial(ha, 'S3', { now: T0 });
    const approveAt = async (now) => {
      const o = await P.createOrder(ha, 'S3', null, { kind: 'subscribe', plan_id: 'PP', period: 'month' }, now);
      await sql`UPDATE payment_orders SET status='submitted' WHERE id=${o.id}`;
      return (await P.approveOrder(ha, o.id, { actor: 'مدير', now })).receipt_no;
    };
    assert.equal(await approveAt(Date.UTC(2026, 11, 31, 20, 59)), 'SUB-2026-0001', '23:59 on 31 December in Baghdad');
    assert.equal(await approveAt(Date.UTC(2026, 11, 31, 21, 30)), 'SUB-2027-0001', '00:30 on 1 January in Baghdad, 21:30 UTC on 31 December');
  });
});
