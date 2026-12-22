'use strict';
// M1.2b step 3b, PR 6r: subscription receipt numbering is a gapless yearly sequence (SUB-<year>-<n>, restarting at 1 every UTC
// year), the technical director's decision under the owner's explicit delegation (2026-12-22). On a real PostgreSQL 16 server
// with the migrated baseline; separate from `npm test`. Needs DATABASE_URL. Helpers in ./lib/ops-pg.js. What it proves:
//  1. parallel approvals for different stores from two "servers": receipts numbered 1..N, no duplicate and no gap;
//  2. an approval that fails after it took its number leaves no gap: its increment rolls back with it;
//  3. the year boundary (the calendar year in Baghdad since 3b PR 12): the last approval of a year and the first of the next each
//     start or continue their own sequence;
//  4. the year row of receipt_counters is the last lock the approval waits for (L4): after it the transaction only inserts new
//     rows (receipts, subscription_events) or updates the order row it already holds.
// Mutation checked by hand (listed in the PR description): taking the number by read-then-write instead of the atomic upsert
// fails test 1.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { bindClient } = require('../lib/db/client-of.ts');
const B = require('../billing');
const P = require('../payments');
const { withDb, wrapClient } = require('./lib/ops-pg.js');

const SUB = { kind: 'subscribe', plan_id: 'PP', period: 'month' };
const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));
const Y = P.receiptYear(Date.now());

// `n` stores on a trial, a purchasable plan with a monthly price, one payment method, and one submitted order per store.
async function prep(sql, ha, n, now) {
  await sql`INSERT INTO plans (id, code, name, internal, features, created_at) VALUES ('PT', 'trial', 'تجربة', 1, '{}', 1), ('PP', 'pro', 'احترافية', 0, '{}', 1)`;
  await sql`INSERT INTO plan_prices (plan_id, period, price_iqd, active, version, created_at) VALUES ('PP', 'month', 50000, 1, 1, 1)`;
  await sql`INSERT INTO payment_methods (id, kind, label, active, created_at) VALUES ('M1', 'zaincash', 'زين كاش', 1, 1)`;
  const ids = [];
  for (let i = 0; i < n; i++) {
    const s = 'R' + String(i).padStart(2, '0');
    await sql`INSERT INTO stores (id, name, created_at) VALUES (${s}, ${'محل ' + s}, 1)`;
    await B.startTrial(ha, s, { now });
    const o = await P.createOrder(ha, s, null, SUB, now);
    await sql`UPDATE payment_orders SET status='submitted' WHERE id=${o.id}`;
    ids.push(o.id);
  }
  return ids;
}
const receiptNos = async (sql) => (await sql`SELECT no FROM receipts ORDER BY no`).map((r) => r.no);
const seq = (year, n) => Array.from({ length: n }, (_, i) => `SUB-${year}-${String(i + 1).padStart(4, '0')}`);

test('parallel approvals for different stores from two servers: receipts 1..N with no duplicate and no gap', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    const ids = await prep(sql, ha, 12, Date.now());
    const rs = await Promise.all(ids.map((id, i) => settle(P.approveOrder(i % 2 ? ha : hb, id, { actor: 'مدير' }))));
    assert.ok(rs.every((r) => r.ok), JSON.stringify(rs.filter((r) => !r.ok).map((r) => r.e.message)));
    assert.deepEqual(await receiptNos(sql), seq(Y, 12));
    assert.deepEqual(rs.map((r) => r.v.receipt_no).sort(), seq(Y, 12));
    assert.equal(Number((await sql`SELECT last FROM receipt_counters WHERE year=${Y}`)[0].last), 12);
  });
});

test('an approval that fails after taking its number leaves no gap', async () => {
  await withDb(async ({ ha, sql }) => {
    const [a, b, c] = await prep(sql, ha, 3, Date.now());
    await sql.unsafe(`CREATE FUNCTION t_fail_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.order_id = '${b}' THEN RAISE EXCEPTION 'forced receipt failure'; END IF; RETURN NEW; END; $$`);
    await sql.unsafe('CREATE TRIGGER t_fail_receipt BEFORE INSERT ON receipts FOR EACH ROW EXECUTE FUNCTION t_fail_receipt()');
    assert.equal((await P.approveOrder(ha, a, { actor: 'مدير' })).receipt_no, `SUB-${Y}-0001`);
    const failed = await settle(P.approveOrder(ha, b, { actor: 'مدير' }));
    assert.equal(failed.ok, false);
    assert.match(failed.e.message, /forced receipt failure/);
    assert.equal((await sql`SELECT status FROM payment_orders WHERE id=${b}`)[0].status, 'submitted'); // the whole approval rolled back
    assert.equal((await P.approveOrder(ha, c, { actor: 'مدير' })).receipt_no, `SUB-${Y}-0002`); // the next number, no gap
    assert.deepEqual(await receiptNos(sql), seq(Y, 2));
  });
});

test('the year boundary (Asia/Baghdad): the last approval of a year continues its sequence, the first of the next year starts at 1', async () => {
  await withDb(async ({ ha, sql }) => {
    const endOfYear = Date.UTC(2027, 11, 31, 20, 59, 59, 999), newYear = Date.UTC(2027, 11, 31, 21, 0, 0, 0); // 23:59:59.999 and 00:00 in Baghdad (UTC+3)
    const [a, b, c] = await prep(sql, ha, 3, endOfYear - 1000);
    assert.equal((await P.approveOrder(ha, a, { actor: 'مدير', now: endOfYear - 500 })).receipt_no, 'SUB-2027-0001');
    assert.equal((await P.approveOrder(ha, b, { actor: 'مدير', now: endOfYear })).receipt_no, 'SUB-2027-0002');
    assert.equal((await P.approveOrder(ha, c, { actor: 'مدير', now: newYear })).receipt_no, 'SUB-2028-0001');
    assert.deepEqual((await sql`SELECT year, last FROM receipt_counters ORDER BY year`).map((r) => [r.year, Number(r.last)]), [[2027, 2], [2028, 1]]);
  });
});

test('L4: the receipt_counters year row is the last lock the approval waits for', async () => {
  await withDb(async ({ a, sql, ha }) => {
    const [id] = await prep(sql, ha, 1, Date.now());
    const seen = [];
    const h = {};
    bindClient(h, wrapClient(a, (t) => {
      for (const m of ['one', 'all', 'run', 'query']) { const f = t[m]; t[m] = (q, p) => { seen.push(q); return f.call(t, q, p); }; }
      return t;
    }));
    await P.approveOrder(h, id, { actor: 'مدير' });
    const at = seen.findIndex((q) => q.startsWith('INSERT INTO receipt_counters'));
    assert.ok(at > 0, seen.join('\n'));
    // Everything after it: reads, inserts of new rows, and the update of the order row this transaction already updated.
    const after = seen.slice(at + 1).filter((q) => !q.startsWith('SELECT'));
    for (const q of after) assert.ok(/^INSERT INTO (receipts|subscription_events)\(/.test(q) || /^UPDATE payment_orders SET receipt_no=\? WHERE id=\?$/.test(q), q);
    assert.ok(seen.slice(0, at).some((q) => /^UPDATE payment_orders SET status='approved'/.test(q)), 'the order row is locked before the counter');
  });
});
