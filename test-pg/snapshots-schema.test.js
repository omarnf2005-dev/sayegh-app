'use strict';
// P5-S1.1: the daily snapshots table of lib/db/migrations/0006_daily_snapshots.sql and db.js (docs/migration-plan.md «P5-S1: PR
// plan»), on SQLite and on a real PostgreSQL 16 server. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL.
// What it proves:
//  1. append-only on both databases, by the error's kind (dbErrorKind 'trigger': SQLSTATE P0001, SQLite 1811), not by its text;
//     a correction is a new row with the next rev and a reason, and the CHECKs refuse a first row with a reason, a correction
//     without one, an unknown status, a negative amount and a day that is not YYYY-MM-DD;
//  2. the application (dhahab_app) neither reads nor writes the table, with or without a store context; through the functions it
//     writes one row per store, day and rev (a second write of the same key is no row, as INSERT ... ON CONFLICT DO NOTHING on
//     SQLite), and reads the day as it stands (the latest rev);
//  3. EXPLAIN (PERF-1): the day across stores is served by ix_snap_day, one store's history by the primary key.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const dbjs = require('../db.js');
const { clientOf } = require('../lib/db/client-of.ts');
const { dbErrorKind } = require('../lib/db/errors.ts');
const { withDb } = require('./lib/ops-pg.js');

const APP = 'dhahab_app';
const COLS = 'store_id, day, rev, status, plan_id, plan_code, kind, period, price_iqd, mrr_iqd, branches, users, last_activity, open_orders, taken_at, taken_by, reason';
const row = (o = {}) => ({ store_id: 'S1', day: '2026-12-25', rev: 1, status: 'active', plan_id: 'P0', plan_code: 'p0', kind: 'paid', period: 'month', price_iqd: 30000,
  mrr_iqd: 30000, branches: 1, users: 2, last_activity: 5, open_orders: 0, taken_at: 10, taken_by: 'system', reason: '', ...o });
const vals = (r) => COLS.split(', ').map((c) => r[c]);
const INSERT = `INSERT INTO store_daily_snapshots(${COLS}) VALUES(${COLS.split(', ').map(() => '?').join(',')}) ON CONFLICT DO NOTHING`;
const caught = async (p) => { try { await p; return null; } catch (e) { return e; } };

// The same checks on a client of either database (as its owner)
async function rules(c, label) {
  assert.equal((await c.run(INSERT, vals(row()))).changes, 1, `${label}: the first row`);
  assert.equal((await c.run(INSERT, vals(row({ mrr_iqd: 1 })))).changes, 0, `${label}: the same store, day and rev again is no row`);
  for (const [what, sql] of [['update', "UPDATE store_daily_snapshots SET mrr_iqd=1"], ['delete', 'DELETE FROM store_daily_snapshots']]) {
    assert.equal(dbErrorKind(await caught(c.run(sql))), 'trigger', `${label}: ${what} refused by the trigger`);
  }
  assert.equal((await c.run(INSERT, vals(row({ rev: 2, mrr_iqd: 25000, reason: 'تصحيح المبلغ', taken_by: 'admin-1' })))).changes, 1, `${label}: a correction`);
  for (const [what, o] of [['a first row with a reason', { day: '2026-12-26', reason: 'x' }], ['a correction without one', { rev: 3 }],
    ['an unknown status', { day: '2026-12-26', status: 'gone' }], ['a negative amount', { day: '2026-12-26', mrr_iqd: -1 }],
    ['a negative price', { day: '2026-12-26', price_iqd: -1 }], ['a day not YYYY-MM-DD', { day: '2026-1-26' }], ['rev 0', { day: '2026-12-26', rev: 0, reason: 'x' }]]) {
    assert.equal(dbErrorKind(await caught(c.run(INSERT, vals(row(o))))), 'check', `${label}: ${what}`);
  }
  const all = await c.all('SELECT rev, mrr_iqd, reason FROM store_daily_snapshots ORDER BY store_id, day, rev');
  assert.deepEqual(all.map((r) => [r.rev, r.mrr_iqd, r.reason]), [[1, 30000, ''], [2, 25000, 'تصحيح المبلغ']], `${label}: the first row as it was written`);
}

test('SQLite (db.js): append-only by the trigger, corrections as new rows, the CHECKs', async () => {
  const db = await dbjs.open(':memory:');
  const c = clientOf(db);
  await c.run("INSERT INTO stores(id,name,created_at) VALUES('S1','محل',1)");
  await rules(c, 'SQLite');
});

test('PostgreSQL (0006): the same, as the owner', async () => {
  await withDb(async ({ client }) => { await rules(client({}, { allowContextFree: true }), 'PostgreSQL'); });
});

test('dhahab_app: nothing on the table itself; one row per key through dhahab_snap_insert, and the day through the read functions', async () => {
  await withDb(async ({ client, sql }) => {
    const app = client({ connection: { role: APP } });
    for (const [what, q, p] of [['select', 'SELECT * FROM store_daily_snapshots', []], ['insert', INSERT, vals(row())]]) {
      const e = await caught(app.all(q, p));
      assert.equal(e?.code, '42501', `no ${what} for the application`);
    }
    await sql.begin(async (tx) => { // with a store context too
      await tx`SET LOCAL ROLE dhahab_app`;
      await tx`SELECT set_config('app.store_id', 'S1', true)`;
      assert.equal((await caught(tx`SELECT * FROM store_daily_snapshots`))?.code, '42501', 'not in a store context either');
      throw new Error('rollback');
    }).catch((e) => { if (e.message !== 'rollback') throw e; });
    const put = (o) => app.one(`SELECT * FROM dhahab_snap_insert(${COLS.split(', ').map(() => '?').join(', ')})`, vals(row(o)));
    assert.equal((await put({})).n, 1);
    assert.equal((await put({ mrr_iqd: 1 })).n, 0, 'the same key again: no row, no error');
    assert.equal((await put({ store_id: 'S2', mrr_iqd: 10000 })).n, 1);
    assert.equal((await put({ rev: 2, mrr_iqd: 20000, reason: 'تصحيح', taken_by: 'admin-1' })).n, 1, 'a correction');
    assert.equal(dbErrorKind(await caught(put({ rev: 3 }))), 'check', 'a correction without a reason, through the function too');
    const day = await app.all('SELECT * FROM dhahab_snap_day(?)', ['2026-12-25']);
    assert.deepEqual(day.map((r) => [r.store_id, r.rev, r.mrr_iqd]), [['S1', 2, 20000], ['S2', 1, 10000]], 'the latest rev of each store');
    assert.deepEqual((await app.all('SELECT * FROM dhahab_snap_revs(?, ?)', ['S1', '2026-12-25'])).map((r) => [r.rev, r.mrr_iqd]), [[1, 30000], [2, 20000]]);
    assert.deepEqual((await app.all('SELECT * FROM dhahab_snap_taken(?)', ['2026-12-25'])).map((r) => r.store_id), ['S1', 'S2']);
    assert.deepEqual(await app.all('SELECT * FROM dhahab_snap_day(?)', ['2026-12-26']), []);
    // the row the function wrote is the row asked for, every column
    const got = await client({}, { allowContextFree: true }).one('SELECT * FROM store_daily_snapshots WHERE store_id=?', ['S2']);
    assert.deepEqual(COLS.split(', ').map((k) => got[k]), vals(row({ store_id: 'S2', mrr_iqd: 10000 })));
  });
});

test('EXPLAIN (PERF-1): the day by ix_snap_day, one store\'s history by the primary key', async () => {
  await withDb(async ({ sql }) => {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      const plan = async (q) => (await tx.unsafe(`EXPLAIN ${q}`)).map((r) => r['QUERY PLAN']).join('\n');
      assert.match(await plan("SELECT * FROM store_daily_snapshots WHERE day='2026-12-25'"), /ix_snap_day/);
      assert.match(await plan("SELECT * FROM store_daily_snapshots WHERE store_id='S1' AND day='2026-12-25' ORDER BY rev"), /store_daily_snapshots_pkey/);
      assert.match(await plan("SELECT * FROM store_daily_snapshots WHERE store_id='S1' ORDER BY day, rev"), /store_daily_snapshots_pkey/);
      throw new Error('rollback');
    }).catch((e) => { if (e.message !== 'rollback') throw e; });
  });
});
