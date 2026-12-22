'use strict';
// M1.2b step 3b, PR 5: billing.js writers under the per-store write lock (decision 23), on a real PostgreSQL 16 server with the
// migrated baseline. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL. Helpers in ./lib/ops-pg.js.
// Production code runs as is through handles bound to two adapter clients (two "servers"). What it proves:
//  1. ensureSubscription in parallel for a store without a subscription inserts one row and logs one partner.assigned event
//     (the read stays unlocked; the insert is locked and ON CONFLICT DO NOTHING; the event only for the inserting call);
//  2. two parallel extends of one trial apply one after the other (+5 days twice = +10, not +5);
//  3. two parallel ticks from two servers log one status event for a lapsed trial, and tick holds the store lock while it
//     decides: an extend from another server waits, and the event chain stays consistent (trial -> readonly -> trial);
//  4. the tick guard alone (WHERE last_status = the re-read value) stops a second status event when its re-read is stale;
//  5. the lock is the first statement of each billing writer's transaction, and extend runs as a savepoint under a parent
//     that locked the same store (the optional tx of PR 5, for admin.js in PR 11).
// Mutations checked by hand for this PR are listed in its description.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { bindClient } = require('../lib/db/client-of.ts');
const { LOCK_SQL, withStoreTx } = require('../lib/db/store-lock.ts');
const B = require('../billing');
const { gate, pendingAfter, withDb, wrapClient, count, stale } = require('./lib/ops-pg.js');

const DAY = 864e5, T0 = Date.UTC(2026, 0, 1);
const R = 'سبب اختبار التزامن';

// Stores S3 and S4 with no subscription, and the trial plan (billing's default trial_plan_code). subscription_events is
// append-only (a trigger forbids DELETE), so each scenario uses a store of its own.
async function prep(sql) {
  await sql`INSERT INTO stores (id, name, created_at) VALUES ('S3', 'محل 3', 1), ('S4', 'محل 4', 1)`;
  await sql`INSERT INTO plans (id, code, name, features, created_at) VALUES ('PT', 'trial', 'تجربة', '{}', 1)`;
}
const events = async (sql, store, like = '%') => (await sql`SELECT type, before, after FROM subscription_events WHERE store_id=${store} AND type LIKE ${like} ORDER BY id`).map((r) => ({ ...r }));

test('ensureSubscription in parallel for a store without one: one row, one partner.assigned event', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    await prep(sql);
    const subs = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => B.ensureSubscription(i % 2 ? ha : hb, 'S3', T0)));
    for (const s of subs) assert.equal(s.kind, 'partner');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM subscriptions WHERE store_id='S3'"), 1);
    assert.equal((await events(sql, 'S3')).filter((e) => e.type === 'partner.assigned').length, 1);
  });
});

test('two parallel extends of one trial from two servers apply one after the other (no lost update)', async () => {
  await withDb(async ({ a, ha, hb, sql }) => {
    await prep(sql);
    await B.startTrial(ha, 'S3', { now: T0 });
    const now = T0 + DAY;
    // Server A's extend is held right after it read the subscription inside its transaction.
    const read = gate(), release = gate();
    const slow = wrapClient(a, (t) => {
      const one = t.one;
      t.one = async (q, p) => { const r = await one.call(t, q, p); if (/^SELECT \* FROM subscriptions WHERE store_id=\?$/.test(q)) { read.open(); await release.p; } return r; };
      return t;
    });
    const hs = {};
    bindClient(hs, slow);
    const first = B.extend(hs, 'S3', { days: 5, now, reason: R });
    await read.p;
    const second = B.extend(hb, 'S3', { days: 5, now, reason: R });
    assert.equal(await pendingAfter(second, 400), 'pending', 'the second extend must wait for the store lock');
    release.open();
    await Promise.all([first, second]);
    assert.equal(Number((await B.getSubscription(ha, 'S3')).trial_ends_at), T0 + 24 * DAY); // 14 + 5 + 5
    assert.equal((await events(sql, 'S3', 'admin.extended')).length, 2);
  });
});

test('two parallel ticks log one status event; tick holds the store lock while it decides (an extend waits)', async () => {
  await withDb(async ({ a, ha, hb, sql }) => {
    await prep(sql);
    await B.startTrial(ha, 'S3', { now: T0 });
    const lapsed = T0 + 15 * DAY;
    const [t1, t2] = await Promise.all([B.tick(ha, lapsed), B.tick(hb, lapsed)]);
    assert.deepEqual([...t1, ...t2].filter((x) => x.store_id === 'S3'), [{ store_id: 'S3', from: 'trial', to: 'readonly' }]);
    assert.deepEqual((await events(sql, 'S3', 'status.%')).map((e) => e.type), ['status.readonly']);

    // Store S4 lapses too, and tick is held right after its locked re-read of the subscription.
    await B.startTrial(ha, 'S4', { now: T0 });
    const reread = gate(), release = gate();
    const slow = wrapClient(a, (t) => {
      const one = t.one;
      t.one = async (q, p) => { const r = await one.call(t, q, p); if (/^SELECT \* FROM subscriptions WHERE store_id=\?$/.test(q) && p[0] === 'S4') { reread.open(); await release.p; } return r; };
      return t;
    });
    const hs = {};
    bindClient(hs, slow);
    const ticking = B.tick(hs, lapsed);
    await reread.p;
    const extending = B.extend(hb, 'S4', { days: 30, now: lapsed, reason: R });
    assert.equal(await pendingAfter(extending, 400), 'pending', 'extend must wait for the store lock tick holds');
    release.open();
    assert.deepEqual(await ticking, [{ store_id: 'S4', from: 'trial', to: 'readonly' }]);
    await extending;
    assert.deepEqual(await B.tick(ha, lapsed), [{ store_id: 'S4', from: 'readonly', to: 'trial' }]); // the next tick sees the extension
    const chain = (await events(sql, 'S4', 'status.%')).map((e) => [JSON.parse(e.before).status, JSON.parse(e.after).status]);
    assert.deepEqual(chain, [['trial', 'readonly'], ['readonly', 'trial']]);
  });
});

test('tick guard: a stale re-read of last_status gives no second status event', async () => {
  await withDb(async ({ a, ha, sql }) => {
    await prep(sql);
    await B.startTrial(ha, 'S3', { now: T0 });
    const lapsed = T0 + 15 * DAY;
    assert.equal((await B.tick(ha, lapsed)).length, 1);
    // Another tick that (wrongly) still sees last_status 'trial' both before and inside its transaction.
    const w = stale(a, (q, p, row) => (row && /^SELECT \* FROM subscriptions WHERE store_id=\?$/.test(q) ? { ...row, last_status: 'trial' } : row));
    const realAll = a.all.bind(a);
    w.all = async (q, p) => (await realAll(q, p)).map((r) => (/^SELECT \* FROM subscriptions$/.test(q) ? { ...r, last_status: 'trial' } : r));
    const h = {};
    bindClient(h, w);
    assert.deepEqual(await B.tick(h, lapsed), []);
    assert.deepEqual((await events(sql, 'S3', 'status.%')).map((e) => e.type), ['status.readonly']);
  });
});

test('billing writers: the store lock is the first statement; extend nests under a parent that locked the store', async () => {
  await withDb(async ({ a, ha, sql }) => {
    await prep(sql);
    const seen = [];
    const rec = wrapClient(a, (t) => {
      for (const m of ['one', 'all', 'run', 'query']) { const f = t[m]; t[m] = (q, p) => { seen.push(q); return f.call(t, q, p); }; }
      return t;
    });
    const h = {};
    bindClient(h, rec);
    const firsts = [];
    const step = async (fn) => { seen.length = 0; await fn(); firsts.push(seen[0]); };
    await step(() => B.startTrial(h, 'S4', { now: T0 }));
    await step(() => B.extend(h, 'S4', { days: 1, now: T0, reason: R }));
    await step(() => B.setTrialDays(h, 'S4', 20, { now: T0, reason: R }));
    await step(() => B.setSuspended(h, 'S4', true, { now: T0, reason: R }));
    await step(() => B.setSuspended(h, 'S4', false, { now: T0, reason: R }));
    await step(() => B.changePlan(h, 'S4', 'PT', { now: T0, reason: R }));
    await step(() => B.logEvent(h, 'S4', 'test.event', 'system', '', null, null, T0));
    assert.ok(firsts.every((q) => q === LOCK_SQL.postgres), JSON.stringify(firsts));
    // ensureSubscription reads outside any transaction, unlocked by design (31-d; root reads are not recorded here); the insert's
    // transaction starts with the lock, then the guarded insert
    seen.length = 0;
    await B.ensureSubscription(h, 'S3', T0);
    assert.equal(seen[0], LOCK_SQL.postgres, seen.join(' | '));
    assert.ok(seen[1].startsWith('INSERT INTO subscriptions') && seen[1].includes('ON CONFLICT(store_id) DO NOTHING'), seen.join(' | '));
    const s = await withStoreTx(ha, 'S4', null, (t) => B.extend(ha, 'S4', { days: 2, now: T0, reason: R, tx: t }));
    assert.equal(s.kind, 'trial');
  });
});
