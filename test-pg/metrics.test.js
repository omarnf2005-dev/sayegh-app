'use strict';
// P5-S2.2 (docs/migration-plan.md «P5-S2: PR plan»; phase-5.md item 2): the platform metrics of lib/domain/metrics.ts on
// hand-computed fixtures, with a fixed clock. What it proves:
//  1. the helpers: the Baghdad day, per-mille rounded half up, the same day k months later (end of a short month), the period rules;
//  2. a day: the counts per state, the paying stores, MRR (a yearly plan divided by 12, half up), ARR and «at risk», from the
//     snapshot of the day alone; no snapshot says so;
//  3. a period: new, activations, churn (from a paid state only; a cancellation at period end counts when it takes effect),
//     suspensions apart, reactivations, upgrades and downgrades with their MRR effect from the snapshots around them (a mid-period
//     upgrade), the churn rate on the first day's paying stores (null for a zero base or no snapshot), payments and refunds and the
//     refund rate; the period bounds: the first millisecond in, the end out;
//  4. the trial funnel at its bounds: paid at the trial's end exactly, at 30 days after it exactly, a millisecond later, never;
//  5. retention cohorts by activation month at 1, 3 and 6 months, the 31st moving to the end of a short month, null when not due or
//     not snapshotted;
//  6. the event names the code reads are those billing writes: a real trial, activation, upgrade and lapse;
//  7. on PostgreSQL as dhahab_app under RLS through the DEFINER functions, and EXPLAIN for the three new indexes (PERF-4).
// SQLite in memory, and two cases on PostgreSQL (needs DATABASE_URL); run with test:pg (separate from the 412).
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const dbjs = require('../db.js');
const B = require('../billing');
const M = require('../lib/domain/metrics.ts');

const DAY = 86400e3, H3 = 3 * 3600e3;
const NOV1 = Date.UTC(2026, 10, 1) - H3; // the first millisecond of 1 November 2026 in Baghdad
let db;
const store = (id) => db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,1) ON CONFLICT DO NOTHING').run(id, 'محل ' + id);
const ev = (id, t, type, b, a) => { store(id); db.prepare('INSERT INTO subscription_events(store_id,t,type,actor,reason,before,after) VALUES(?,?,?,?,?,?,?)').run(id, t, type, 'system', '', b ? JSON.stringify(b) : null, a ? JSON.stringify(a) : null); };
const snap = (id, day, status, mrr, kind = 'paid') => {
  store(id);
  db.prepare("INSERT INTO store_daily_snapshots(store_id,day,rev,status,kind,period,price_iqd,mrr_iqd,taken_at,taken_by,reason) VALUES(?,?,1,?,?,'month',?,?,1,'system','')").run(id, day, status, kind, mrr, mrr);
};

before(async () => { db = await dbjs.open(':memory:'); });

test('the helpers: the Baghdad day, per-mille half up, k months later, and the period rules', () => {
  assert.equal(M.dayStart('2026-11-01'), NOV1);
  for (const bad of ['2026-02-30', '2026-13-01', '26-11-01', '2026-11-1', '', null, 5]) assert.ok(Number.isNaN(M.dayStart(bad)), String(bad));
  assert.deepEqual([M.permille(1, 3), M.permille(2, 3), M.permille(1, 2000), M.permille(1, 2001), M.permille(0, 5), M.permille(5, 5), M.permille(3, 0)], [333, 667, 1, 0, 0, 1000, null]);
  assert.deepEqual([M.addMonthsDay('2026-01-31', 1), M.addMonthsDay('2028-01-31', 1), M.addMonthsDay('2026-12-15', 1), M.addMonthsDay('2026-08-31', 6), M.addMonthsDay('2026-03-31', 3)],
    ['2026-02-28', '2028-02-29', '2027-01-15', '2027-02-28', '2026-06-30']);
  const p = M.period('2026-11-01', '2026-11-30');
  assert.deepEqual([p.start, p.end], [NOV1, NOV1 + 30 * DAY]);
  assert.equal(M.period('2026-01-01', '2027-01-01').from, '2026-01-01', '366 days is allowed');
  for (const [a, b] of [['2026-11-02', '2026-11-01'], ['2026-01-01', '2027-01-02'], ['2026-11-01', 'x'], [undefined, '2026-11-01']]) {
    assert.throws(() => M.period(a, b), (e) => e.code === 'BAD_PERIOD', `${a}..${b}`);
  }
});

test('a day: counts, paying stores, MRR with a yearly plan, ARR and at risk, from that day\'s snapshot alone', async () => {
  const day = '2026-10-15';
  snap('D1', day, 'active', 10000); // a yearly 120001: 10000.08 → 10000, as P5-S1 stores it
  snap('D2', day, 'cancelled_pending', 2500);
  snap('D3', day, 'grace', 3334);
  snap('D4', day, 'trial', 0, 'trial');
  snap('D5', day, 'readonly', 0);
  snap('D6', day, 'active', 0, 'partner');
  snap('D7', day, 'suspended', 0);
  const m = await M.dayMetrics(db, day);
  assert.deepEqual(m.counts, { none: 0, trial: 1, active: 2, cancelled_pending: 1, grace: 1, readonly: 1, expired: 0, suspended: 1 });
  assert.deepEqual([m.taken, m.stores, m.paying, m.mrr, m.arr, m.atRisk], [true, 7, 3, 15834, 15834 * 12, 3334], 'the partner is active but not paying');
  const none = await M.dayMetrics(db, '2026-10-16');
  assert.deepEqual([none.taken, none.stores, none.mrr], [false, 0, 0]);
  await assert.rejects(M.dayMetrics(db, '2026-10-32'), (e) => e.code === 'BAD_PERIOD');
});

test('a period: the flows, the churn rate on the first day, plan moves with their MRR effect, payments and refunds, and the bounds', async () => {
  const first = '2026-11-01', t = (d, h = 0) => NOV1 + d * DAY + h * 3600e3; // day d of November (0-based) in Baghdad
  // the first day's paying stores: four (a trial and a partner do not count)
  for (const id of ['P1', 'P2', 'P3', 'P4']) snap(id, first, 'active', 10000);
  snap('P5', first, 'trial', 0, 'trial'); snap('P6', first, 'active', 0, 'partner');
  ev('N1', NOV1, 'trial.started', null, { trial_ends_at: t(14) }); // the first millisecond: in
  ev('N2', t(3), 'partner.assigned');
  ev('N3', NOV1 - 1, 'trial.started', null, { trial_ends_at: t(13) }); // the last millisecond of October: out
  ev('N1', t(10), 'activated', { kind: 'trial' }, { kind: 'paid' });
  ev('P1', t(5), 'status.grace', { status: 'active' }, { status: 'grace' });
  ev('P1', t(12), 'status.readonly', { status: 'grace' }, { status: 'readonly' }); // churn from grace
  ev('P2', t(8), 'status.readonly', { status: 'cancelled_pending' }, { status: 'readonly' }); // a cancellation at period end, effective now
  ev('P2', t(20), 'status.expired', { status: 'readonly' }, { status: 'expired' }); // already counted
  ev('P7', t(21), 'status.expired', { status: 'grace' }, { status: 'expired' }); // straight to expired (the server was down): churn
  ev('P5', t(9), 'status.readonly', { status: 'trial' }, { status: 'readonly' }); // a trial lapsing is not churn
  ev('P3', t(11), 'status.suspended', { status: 'active' }, { status: 'suspended' });
  ev('R1', t(15), 'status.active', { status: 'readonly' }, { status: 'active' }); // back
  ev('R2', t(16), 'status.active', { status: 'expired' }, { status: 'active' });
  ev('R3', t(17), 'status.active', { status: 'trial' }, { status: 'active' }); // not a return
  // a mid-period upgrade with snapshots around it: 10000 → 15000
  ev('P4', t(14, 10), 'upgraded', { plan_id: 'basic' }, { plan_id: 'pro' });
  snap('P4', '2026-11-14', 'active', 10000); snap('P4', '2026-11-16', 'active', 15000);
  // a downgrade applied at renewal: 15000 → 7000; and one with no snapshot after
  ev('U1', t(18, 2), 'renewed', { plan_id: 'pro', pending_plan_id: 'basic' }, { plan_id: 'basic' });
  snap('U1', '2026-11-18', 'active', 15000); snap('U1', '2026-11-20', 'active', 7000);
  ev('U2', t(19), 'renewed', { plan_id: 'pro', pending_plan_id: 'basic' }, { plan_id: 'basic' });
  ev('U3', t(19), 'renewed', { plan_id: 'pro', pending_plan_id: null }, { plan_id: 'pro' }); // a plain renewal
  ev('U4', t(19), 'renewed', { plan_id: 'basic', pending_plan_id: null }, { plan_id: 'pro' }); // a plan chosen at a renewal after a lapse: not a scheduled change
  ev('U5', t(19), 'renewed', { plan_id: 'pro', pending_plan_id: 'pro', pending_period: 'year' }, { plan_id: 'pro' }); // a scheduled period change on the same plan
  ev('X1', NOV1 + 30 * DAY, 'activated'); // the end: out
  // payments and refunds: approved in the period, and the bounds
  const order = (id, sid, amount, at, status = 'approved') => { store(sid); db.prepare("INSERT INTO payment_orders(id,store_id,kind,plan_id,period,amount_iqd,status,created_at,expires_at,decided_at) VALUES(?,?,'subscribe','p','month',?,?,1,2,?)").run(id, sid, amount, status, at); };
  order('o1', 'N1', 30000, t(10)); order('o2', 'P4', 5000, t(14, 10)); order('o3', 'P4', 99999, NOV1 + 30 * DAY); order('o4', 'P4', 88888, t(2), 'rejected');
  const refund = (id, oid, sid, amount, at, status = 'approved') => db.prepare("INSERT INTO refund_requests(id,store_id,order_id,reason,status,refund_amount,refunded_at,created_at,updated_at) VALUES(?,?,?,'duplicate',?,?,?,1,1)").run(id, sid, oid, status, amount, at);
  refund('r1', 'o1', 'N1', 7000, t(12)); refund('r2', 'o4', 'P4', 1, NOV1 - 1); refund('r3', 'o2', 'P4', 50, t(13), 'rejected');
  const f = await M.flowMetrics(db, first, '2026-11-30');
  assert.deepEqual([f.new, f.activations, f.churned, f.suspended, f.reactivated, f.upgrades, f.downgrades], [2, 1, 3, 1, 2, 1, 2]);
  assert.deepEqual([f.churn_base, f.churn_rate], [4, 750], '3 churned against the 4 paying on 1 November');
  assert.deepEqual(f.plan_moves, { net_mrr_iqd: 5000 - 8000, without_snapshots: 1 });
  assert.deepEqual(f.payments, { count: 2, total_iqd: 35000 });
  assert.deepEqual(f.refunds, { count: 1, total_iqd: 7000, rate: 200 });
  const empty = await M.flowMetrics(db, '2026-09-01', '2026-09-30');
  assert.deepEqual([empty.churn_base, empty.churn_rate, empty.refunds.rate], [null, null, null], 'no snapshot on the first day, no payments');
  snap('Z1', '2026-08-01', 'trial', 0, 'trial');
  assert.deepEqual([(await M.flowMetrics(db, '2026-08-01', '2026-08-31')).churn_base, (await M.flowMetrics(db, '2026-08-01', '2026-08-31')).churn_rate], [0, null], 'a zero base gives null, not zero');
});

test('the trial funnel at its bounds: paid at the end, at 30 days after it, a millisecond later, never', async () => {
  const s = Date.UTC(2026, 6, 1) - H3, end = s + 14 * DAY; // July 2026
  for (const [id, paid] of [['F1', end], ['F2', end + 1], ['F3', end + 30 * DAY], ['F4', end + 30 * DAY + 1], ['F5', null], ['F6', s + DAY]]) {
    ev(id, s + 1000, 'trial.started', null, { trial_ends_at: end });
    if (paid !== null) ev(id, paid, 'activated');
  }
  ev('F1', s + 2000, 'trial.started', null, { trial_ends_at: end }); // a second start counts once
  ev('F7', s - 1, 'trial.started', null, { trial_ends_at: end }); // June: out
  ev('F7', s + DAY, 'activated');
  const f = await M.trialFunnel(db, '2026-07-01', '2026-07-31', end + 60 * DAY);
  assert.deepEqual([f.started, f.paid_in_trial, f.paid_within_30d, f.paid_later, f.never], [6, 2, 2, 1, 1]);
  assert.deepEqual(f.rates, { paid_in_trial: 333, paid_within_30d: 333, paid_later: 167, never: 167 });
  const early = await M.trialFunnel(db, '2026-07-01', '2026-07-31', end);
  assert.deepEqual([early.paid_in_trial, early.never], [2, 4], 'what has not happened by now is not paid yet');
});

test('retention: cohorts by activation month at 1, 3 and 6 months; the 31st moves to the end of a short month; null when not due', async () => {
  const at = (day) => M.dayStart(day) + 5 * 3600e3;
  ev('C1', at('2026-01-31'), 'activated'); ev('C2', at('2026-01-10'), 'activated'); ev('C3', at('2026-02-05'), 'activated');
  ev('C9', at('2025-12-31'), 'activated'); // December: out
  snap('C1', '2026-02-28', 'active', 1); snap('C2', '2026-02-10', 'grace', 1); snap('C3', '2026-03-05', 'readonly', 0);
  snap('C1', '2026-04-30', 'cancelled_pending', 1); snap('C2', '2026-04-10', 'expired', 0); snap('C3', '2026-05-05', 'active', 1);
  snap('CX', '2026-07-31', 'active', 1); // a snapshot of the 6-month day for C1, without C1: not retained
  const r = await M.retention(db, '2026-01', '2026-02', at('2026-08-01'));
  assert.deepEqual(r, [
    { month: '2026-01', size: 2, m1: { due: 2, retained: 2, rate: 1000 }, m3: { due: 2, retained: 1, rate: 500 }, m6: { due: 1, retained: 0, rate: 0 } },
    { month: '2026-02', size: 1, m1: { due: 1, retained: 0, rate: 0 }, m3: { due: 1, retained: 1, rate: 1000 }, m6: null },
  ], 'C2 has no snapshot of 10 July, and C3\'s six months are not due');
  const soon = await M.retention(db, '2026-01', '2026-01', at('2026-02-28') - 6 * 3600e3);
  assert.equal(soon[0].m1.due, 1, 'C2 was due on 10 February, C1 not before 28 February');
  for (const [a, b] of [['2026-13', '2026-12'], ['2026-02', '2026-01'], ['2026-1', '2026-02'], ['2025-01', '2026-02']]) await assert.rejects(M.retention(db, a, b), (e) => e.code === 'BAD_PERIOD', `${a}..${b}`);
});

test('the event names the code reads are those billing writes: a real trial, activation and lapse', async () => {
  const users = require('../lib/domain/users.ts');
  const d2 = await dbjs.open(':memory:');
  const t0 = Date.UTC(2027, 2, 1, 9);
  const reg = await users.register(d2, { store_name: 'متجر حقيقي', name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1', accept_legal: true });
  await B.activate(d2, reg.store_id, { planId: (await B.getPlanByCode(d2, 'pro')).id, period: 'month', now: t0 });
  const sub = d2.prepare('SELECT period_end, grace_ends_at FROM subscriptions WHERE store_id=?').get(reg.store_id);
  await B.tick(d2, t0 + 1);
  await B.tick(d2, sub.grace_ends_at + 1);
  const f = await M.flowMetrics(d2, M.period('2027-03-01', '2027-03-01').from, '2027-04-30');
  assert.deepEqual([f.activations, f.churned], [1, 1], 'activated, then status.readonly from grace');
});

const PG = !!process.env.DATABASE_URL;
test('on PostgreSQL as dhahab_app under RLS through the DEFINER functions; EXPLAIN for the three new indexes', { skip: !PG && 'DATABASE_URL' }, async () => {
  const { withDb } = require('./lib/ops-pg.js');
  const { bindClient } = require('../lib/db/client-of.ts');
  await withDb(async ({ client, sql }) => {
    const h = {}; bindClient(h, client({ connection: { role: 'dhahab_app' } }));
    const t = (d) => NOV1 + d * DAY;
    await sql`INSERT INTO subscription_events (store_id, t, type, actor, before, after) VALUES ('S1', ${t(2)}, 'activated', 'system', NULL, NULL), ('S2', ${t(3)}, 'status.readonly', 'system', '{"status":"grace"}', '{"status":"readonly"}'), ('S2', ${t(40)}, 'activated', 'system', NULL, NULL)`;
    await sql`INSERT INTO store_daily_snapshots (store_id, day, rev, status, kind, period, price_iqd, mrr_iqd, taken_at, taken_by, reason) VALUES ('S1', '2026-11-01', 1, 'active', 'paid', 'month', 9000, 9000, 1, 'system', ''), ('S2', '2026-11-01', 1, 'grace', 'paid', 'month', 6000, 6000, 1, 'system', '')`;
    await sql`INSERT INTO payment_orders (id, store_id, kind, plan_id, period, amount_iqd, status, created_at, expires_at, decided_at) VALUES ('o1', 'S1', 'subscribe', 'P0', 'month', 9000, 'approved', 1, 2, ${t(2)})`;
    await sql`INSERT INTO refund_requests (id, store_id, order_id, reason, status, refund_amount, refunded_at, created_at, updated_at) VALUES ('r1', 'S1', 'o1', 'duplicate', 'approved', 900, ${t(4)}, 1, 1)`;
    const f = await M.flowMetrics(h, '2026-11-01', '2026-11-30');
    assert.deepEqual([f.activations, f.churned, f.churn_base, f.churn_rate, f.payments.total_iqd, f.refunds.total_iqd, f.refunds.rate], [1, 1, 2, 500, 9000, 900, 100]);
    const d = await M.dayMetrics(h, '2026-11-01');
    assert.deepEqual([d.paying, d.mrr, d.atRisk], [2, 15000, 6000]);
    await sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      const plan = async (q) => (await tx.unsafe(`EXPLAIN ${q}`)).map((r) => r['QUERY PLAN']).join('\n');
      assert.match(await plan('SELECT * FROM subscription_events WHERE t >= 1 AND t < 2'), /ix_sub_events_t/);
      assert.match(await plan("SELECT * FROM payment_orders WHERE status='approved' AND decided_at >= 1 AND decided_at < 2"), /ix_pay_decided/);
      assert.match(await plan("SELECT * FROM refund_requests WHERE status='approved' AND refunded_at >= 1 AND refunded_at < 2"), /ix_refund_refunded/);
      throw new Error('rollback');
    }).catch((e) => { if (e.message !== 'rollback') throw e; });
  });
});
