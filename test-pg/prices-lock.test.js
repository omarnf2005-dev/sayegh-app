'use strict';
// M1.2b step 3b, PR 8: prices.js under the per-store write lock (decision 23), on a real PostgreSQL 16 server with the migrated
// baseline. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL. Helpers in ./lib/ops-pg.js. Production code
// runs as is through handles bound to two adapter clients (two "servers"); the in-process withStoreLock queue is gone, so only
// the lock in the database keeps the two servers apart. What it proves:
//  1. a quota reservation of syncStore (block 1) and one of testConnection from two servers at one unit below the daily limit:
//     exactly one fetch goes out and the counter ends at the limit (READ COMMITTED alone lets both read the same counter);
//  2. a reservation from the other server while applyPending holds between its read and its save is not lost, and the held
//     prices are applied (3b (ح2-7), the fix of PR #101 folded in);
//  3. a manual price set from the other server while syncStore's block 2 has passed its pause check waits; it lands after the
//     automatic price, so the manual price stays the latest and the automatic fetch is paused;
//  4. a database error inside block 2 (in applyOp, or after it in the merge) rolls back only block 2's work; the failure is still
//     noted and merged on the outer transaction (rule ش), the reservation of block 1 stays, and a failed merge takes the applied
//     prices back with it (all or nothing);
//  5. the store lock is the first statement of every prices.js transaction.
// Mutations checked by hand for this PR are listed in its description.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { bindClient } = require('../lib/db/client-of.ts');
const { LOCK_SQL } = require('../lib/db/store-lock.ts');
const O = require('../ops');
const P = require('../prices');
const { gate, pendingAfter, withDb, wrapClient, count } = require('./lib/ops-pg.js');

let savedEnv;
before(() => { savedEnv = process.env.DATA_KEY; process.env.DATA_KEY = crypto.randomBytes(16).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.DATA_KEY; else process.env.DATA_KEY = savedEnv; });

const NOW = Date.now();
const today = new Date(NOW).toISOString().slice(0, 10);
const PA = { 18: 90000, 21: 105000, 22: 110000, 24: 120000 };
const goldBody = { data: { gramByCarat: [24, 22, 21, 18].map((k) => ({ karat: k, iqd: PA[k] })) } };
const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));
function counting() {
  const f = async () => { f.n++; return { status: 200, ok: true, json: async () => goldBody }; };
  f.n = 0;
  return f;
}
// S1 on IQWealth with a key and the licence accepted, and the given status.
async function prep(sql, iqwStatus) {
  await sql`UPDATE stores SET price_source='iqwealth', iqw_key=${P.enc('key-' + crypto.randomBytes(6).toString('hex'))}, iqw_license=1, iqw_status=${iqwStatus}, iqw_review=0 WHERE id='S1'`;
}
const status = async (sql) => JSON.parse((await sql`SELECT iqw_status s FROM stores WHERE id='S1'`)[0].s || '{}');
// A handle on `client` whose transactions hold right after the `nth` scoped read that matches `re` (counted over every
// transaction of the handle), until `release` opens.
function heldAfter(client, re, nth = 1) {
  const reached = gate(), release = gate();
  let seen = 0;
  const h = {};
  bindClient(h, wrapClient(client, (t) => {
    const one = t.one;
    t.one = async (q, p) => { const r = await one.call(t, q, p); if (re.test(q) && ++seen === nth) { reached.open(); await release.p; } return r; };
    return t;
  }));
  return { h, reached: reached.p, release: release.open };
}
const STORE_ROW = /^SELECT \* FROM stores WHERE id=\?$/;
const STATUS_ROW = /^SELECT iqw_status FROM stores WHERE id=\?$/;

test('quota at one unit below the limit, syncStore and testConnection from two servers: one fetch, counter at the limit', async () => {
  await withDb(async ({ a: client, hb, sql }) => {
    await prep(sql, JSON.stringify({ req: { d: today, n: P.DAILY_LIMIT - 1 } }));
    const f = counting(), slow = heldAfter(client, STORE_ROW);
    const first = settle(P.syncStore(slow.h, 'S1', { force: true, now: NOW, fetchImpl: f }));
    await slow.reached; // block 1 read the counter (99) and has not saved yet
    const second = settle(P.testConnection(hb, 'S1', null, { now: NOW, fetchImpl: f }));
    assert.equal(await pendingAfter(second, 400), 'pending', 'the second reservation must wait for the store lock');
    slow.release();
    const [ra, rb] = await Promise.all([first, second]);
    assert.equal(ra.ok && rb.ok, true);
    assert.equal(f.n, 1, 'exactly one fetch went out');
    assert.equal(ra.v.ok, true, 'syncStore reserved the last unit and applied');
    assert.equal(rb.v.ok, false); assert.match(rb.v.message, /حدّ الطلبات/);
    assert.equal((await status(sql)).req.n, P.DAILY_LIMIT, 'counter == the limit, never above');
  });
});

test('a reservation from the other server while applyPending holds between its read and its save is kept, and the held prices are applied', async () => {
  await withDb(async ({ a: client, hb, sql }) => {
    await prep(sql, JSON.stringify({ req: { d: today, n: 5 }, ok: false, msg: 'قفزة', pending: { prices: PA, ts: null } }));
    const f = counting(), slow = heldAfter(client, STATUS_ROW);
    const first = settle(P.applyPending(slow.h, 'S1', 'المالك', NOW));
    await slow.reached; // applyPending read the pending status
    const second = settle(P.testConnection(hb, 'S1', null, { now: NOW, fetchImpl: f }));
    assert.equal(await pendingAfter(second, 400), 'pending', 'the reservation must wait for the store lock');
    slow.release();
    const [ra, rb] = await Promise.all([first, second]);
    assert.equal(ra.ok && ra.v.ok, true, 'the approval succeeded');
    assert.equal(rb.ok && rb.v.ok, true, 'testConnection succeeded');
    const s = await status(sql);
    assert.equal(s.req.n, 6, 'the reservation (5 -> 6) survived the approval');
    assert.equal(s.pending, null); assert.equal(s.ok, true); assert.equal(s.applied_t, NOW);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM price_history WHERE store_id='S1' AND source='api' AND k=21 AND price=105000"), 1);
  });
});

test('a manual price from the other server while block 2 has passed its pause check waits, and stays the latest price', async () => {
  await withDb(async ({ a: client, hb, sql }) => {
    await prep(sql, '');
    const f = counting(), slow = heldAfter(client, STORE_ROW, 2); // the 2nd store read is block 2's re-read (after the fetch)
    const first = settle(P.syncStore(slow.h, 'S1', { force: true, now: NOW, fetchImpl: f }));
    await slow.reached;
    const manual = { op_id: 'man-' + crypto.randomUUID(), type: 'price.set', payload: { prices: { 18: 80000, 21: 95000, 24: 110000 } }, t: NOW + 1 };
    const second = settle(O.applyOp(hb, { store: 'S1', user: { name: 'المالك', role: 'owner', branch_id: 'main' } }, manual));
    assert.equal(await pendingAfter(second, 400), 'pending', 'the manual price must wait for the store lock');
    slow.release();
    const [ra, rb] = await Promise.all([first, second]);
    assert.equal(ra.ok && ra.v.ok && ra.v.applied, true, 'the automatic fetch applied first');
    assert.equal(rb.ok && rb.v.status, 'applied');
    const latest = (await sql`SELECT price, source FROM price_history WHERE store_id='S1' AND k=21 ORDER BY t DESC, id DESC LIMIT 1`)[0];
    assert.deepEqual({ price: Number(latest.price), source: latest.source }, { price: 95000, source: 'manual' }, 'the manual price is the latest');
    assert.ok(Number((await sql`SELECT iqw_pause_until p FROM stores WHERE id='S1'`)[0].p) > NOW, 'the automatic fetch is paused after the manual price');
    assert.equal((await O.verifyAudit(hb, 'S1')).ok, true);
  });
});

test('a database error inside block 2 rolls back its nested scope only: the failure is noted and merged, the reservation stays', async () => {
  await withDb(async ({ ha, sql }) => {
    await prep(sql, JSON.stringify({ req: { d: today, n: 3 } }));
    await sql.unsafe(`CREATE FUNCTION no_api() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.source='api' THEN RAISE EXCEPTION 'forced api failure'; END IF; RETURN NEW; END $$`);
    await sql.unsafe('CREATE TRIGGER no_api BEFORE INSERT ON price_history FOR EACH ROW EXECUTE FUNCTION no_api()');
    const f = counting();
    const r = await P.syncStore(ha, 'S1', { force: true, now: NOW, fetchImpl: f });
    assert.equal(r.ok, false);
    assert.match(r.msg, /forced api failure/);
    const s = await status(sql);
    assert.equal(s.req.n, 4, 'the reservation of block 1 stays');
    assert.equal(s.ok, false); assert.match(s.msg, /forced api failure/);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM price_history WHERE store_id='S1' AND source='api'"), 0, 'nothing of the failed apply was written');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM audit WHERE store_id='S1' AND det LIKE 'تعذّر الجلب: %forced api failure%'"), 1, 'the failure is in the audit once');
    assert.equal((await O.verifyAudit(ha, 'S1')).ok, true);
  });
});

test('a database error after the apply, in the merge of block 2, rolls back the applied prices with the nested scope; the failure is still noted on the outer transaction', async () => {
  await withDb(async ({ ha, sql }) => {
    await prep(sql, JSON.stringify({ req: { d: today, n: 3 } }));
    // only the success merge writes "ok":true; the reservation of block 1 and the failure merge do not
    await sql.unsafe(`CREATE FUNCTION no_ok() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.iqw_status LIKE '%"ok":true%' THEN RAISE EXCEPTION 'forced merge failure'; END IF; RETURN NEW; END $$`);
    await sql.unsafe('CREATE TRIGGER no_ok BEFORE UPDATE OF iqw_status ON stores FOR EACH ROW EXECUTE FUNCTION no_ok()');
    const r = await P.syncStore(ha, 'S1', { force: true, now: NOW, fetchImpl: counting() });
    assert.equal(r.ok, false);
    assert.match(r.msg, /forced merge failure/);
    const s = await status(sql);
    assert.equal(s.req.n, 4, 'the reservation of block 1 stays');
    assert.equal(s.ok, false); assert.match(s.msg, /forced merge failure/);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM price_history WHERE store_id='S1' AND source='api'"), 0, 'the applied prices were rolled back with the failed merge: all or nothing');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM audit WHERE store_id='S1' AND det LIKE 'تعذّر الجلب: %forced merge failure%'"), 1);
    assert.equal((await O.verifyAudit(ha, 'S1')).ok, true);
  });
});

test('the store lock is the first statement of every prices.js transaction', async () => {
  await withDb(async ({ a: client, sql }) => {
    await prep(sql, JSON.stringify({ req: { d: today, n: 0 }, ok: false, msg: 'قفزة', pending: { prices: PA, ts: null } }));
    const firsts = [];
    const h = {}, root = Object.create(client);
    root.tx = (fn) => client.tx((t) => { // top-level transactions only: their first statement must be the lock
      const w = Object.create(t);
      let first = true;
      for (const m of ['one', 'all', 'run']) w[m] = async (q, p) => { if (first) { first = false; firsts.push(q); } return t[m](q, p); };
      w.tx = (g) => { first = false; return t.tx(g); };
      return fn(w);
    });
    bindClient(h, root);
    const f = counting();
    assert.equal((await P.applyPending(h, 'S1', 'المالك', NOW)).ok, true);
    assert.equal((await P.syncStore(h, 'S1', { force: true, now: NOW, fetchImpl: f })).ok, true);
    assert.equal((await P.testConnection(h, 'S1', null, { now: NOW, fetchImpl: f })).ok, true);
    assert.ok(firsts.length >= 4, 'applyPending, two syncStore blocks and testConnection: ' + firsts.length);
    for (const q of firsts) assert.equal(q, LOCK_SQL.postgres);
  });
});
