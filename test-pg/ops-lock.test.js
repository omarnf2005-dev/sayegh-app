'use strict';
// M1.2b step 3b, PR 3: ops.js under the per-store write lock (decision 23) and the WHERE guards (decision 31-b), on a real
// PostgreSQL 16 server with the migrated baseline. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL.
// Production code runs as is: applyOp/audit get a handle bound (bindClient, the PR 2 test seam) to a PostgreSQL adapter client.
// Two clients with their own pools stand for two server processes. What it proves:
//  1. two parallel sales of the same item give one invoice and one ITEM_ALREADY_SOLD conflict (acceptance criterion 6 shape);
//  2. the same op_id pushed in parallel from both "servers" is applied once, and the other gets the stored result + duplicate;
//  3. parallel audits and audited ops of one store keep the hash chain valid (criterion 5, race (ح2-3));
//  4. a push that commits while another push of the same store is still open cannot report a cursor that skips the open
//     push's changes (race (ح2-5)): the second push waits for the store lock;
//  5. lock_timeout is a technical error (55P03): nothing is stored in ops and the same op_id succeeds on retry (decision 18);
//  6. the lock is the first statement of applyOp's transaction, and applyOp under a parent that did not lock the store
//     refuses before any statement (L2, L3);
//  7. each of the four guards (item.setstatus, amanah.return, sale, pos_tx) catches a stale check on its own, with the lock
//     out of the picture: the same rejection, conflict or "unverified" result as the check, and no write.
// Mutations checked by hand for this PR are listed in its description (removing the lock fails 2, 3, 4; each guard fails its
// case in 7).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const postgres = require('postgres').default;
const { migrate } = require('../lib/db/migrate.ts');
const { dbErrorKind } = require('../lib/db/errors.ts');
const { createPostgresClient } = require('../lib/db/adapters/postgres.ts');
const { bindClient } = require('../lib/db/client-of.ts');
const { LOCK_SQL } = require('../lib/db/store-lock.ts');
const O = require('../ops');

const URL_ = process.env.DATABASE_URL;
const admin = postgres(URL_, { max: 1, onnotice: () => {} });
let seqNo = 0;
after(async () => { await admin.end({ timeout: 5 }); });

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const gate = () => { let open_; const p = new Promise((r) => { open_ = r; }); return { p, open: open_ }; };
const pendingAfter = async (p, ms) => Promise.race([p.then(() => 'settled', () => 'settled'), delay(ms).then(() => 'pending')]);
const caught = async (p) => { try { await p; } catch (e) { return e; } assert.fail('expected a rejection'); };

const OWNER = { name: 'المالك', role: 'owner', branch_id: 'main' };
const ctx = (store = 'S1') => ({ store, user: OWNER });
const sale = (opId, ids, extra = {}) => ({ op_id: opId, type: 'sale', t: 1_700_000_000_000, payload: { item_ids: ids, pay: 'cash', received: true, ...extra } });
const setStatus = (opId, id, status) => ({ op_id: opId, type: 'item.setstatus', t: 1_700_000_000_000, payload: { item_id: id, status } });

// A scratch database with the baseline, two stores (each on the partner plan, so guardOp lets writes through), a gold price
// and items. `a` and `b` are two adapter clients bound to two handles `ha` and `hb` (two "servers"); `raw()` opens a plain
// Postgres.js connection.
async function withDb(fn, { items = ['i1', 'i2', 'i3', 'i4'] } = {}) {
  const name = `t_opslock_${process.pid}_${++seqNo}`;
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const opts = { database: name, max: 4, onnotice: () => {} };
  const clients = [];
  const client = (extra = {}) => { const c = createPostgresClient(URL_, { ...opts, ...extra }); clients.push(c); return c; };
  const raws = [];
  const raw = () => { const r = postgres(URL_, { database: name, max: 1, onnotice: () => {} }); raws.push(r); return r; };
  const a = client(), b = client();
  const ha = {}, hb = {};
  bindClient(ha, a);
  bindClient(hb, b);
  try {
    const setup = raw();
    await migrate(setup);
    const features = JSON.stringify(Object.fromEntries(require('../billing').FEATURES.map((f) => [f, true])));
    await setup`INSERT INTO plans (id, code, name, features, created_at) VALUES ('P0', 'partner', 'شريك', ${features}, 1)`;
    for (const s of ['S1', 'S2']) {
      await setup`INSERT INTO stores (id, name, created_at) VALUES (${s}, ${'محل ' + s}, 1)`;
      await setup`INSERT INTO subscriptions (store_id, plan_id, kind, started_at, last_status, updated_at) VALUES (${s}, 'P0', 'partner', 1, 'active', 1)`;
      await setup`INSERT INTO price_history (store_id, t, k, price, by) VALUES (${s}, 1, 21, 100000, 'م')`;
      for (const id of items) await setup`INSERT INTO items (id, store_id, name, w, k, origin, updated_at) VALUES (${id}, ${s}, ${'قطعة ' + id}, 2, 21, 'عراقي', 1)`;
    }
    return await fn({ a, b, ha, hb, raw, client, sql: setup, name });
  } finally {
    for (const c of clients) await c.end({ timeout: 5 });
    for (const r of raws) await r.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
  }
}

// A client that behaves like `inner` except that every scoped client it hands out is passed through `wrapScope` first
// (recursively, for nested scopes too). Used to watch statements or to feed a stale read to a guard.
function wrapClient(inner, wrapScope) {
  const wrapTx = (t) => {
    const out = wrapScope(Object.create(t));
    out.tx = (fn) => t.tx((i) => fn(wrapTx(i)));
    return out;
  };
  const root = Object.create(inner);
  root.tx = (fn) => inner.tx((t) => fn(wrapTx(t)));
  return root;
}

const count = async (sql, q, ...p) => Number((await sql.unsafe(q, p))[0].n);

test('two parallel sales of the same item from two servers: one invoice, one ITEM_ALREADY_SOLD conflict', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    const [r1, r2] = await Promise.all([O.applyOp(ha, ctx(), sale('op-sale-a1', ['i1'])), O.applyOp(hb, ctx(), sale('op-sale-b1', ['i1']))]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, ['applied', 'conflict'], JSON.stringify([r1, r2]));
    const lost = r1.status === 'conflict' ? r1 : r2;
    assert.equal(lost.reason, 'ITEM_ALREADY_SOLD');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM invoices WHERE store_id='S1'"), 1);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM conflicts WHERE store_id='S1' AND reason='ITEM_ALREADY_SOLD'"), 1);
    assert.equal((await sql`SELECT seq FROM stores WHERE id='S1'`)[0].seq, '1'); // one number used, none skipped
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM ops WHERE store_id='S1'"), 2);
    assert.deepEqual(await O.verifyAudit(ha, 'S1'), { ok: true, count: 2 }); // the sale and the sync conflict
  });
});

test('the same op_id pushed in parallel from two servers is applied once; the other gets the stored result with duplicate', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    const op = sale('op-same-1', ['i2']);
    const rs = await Promise.all([O.applyOp(ha, ctx(), op), O.applyOp(hb, ctx(), op), O.applyOp(ha, ctx(), op), O.applyOp(hb, ctx(), op)]);
    const first = rs.filter((r) => !r.duplicate);
    assert.equal(first.length, 1, JSON.stringify(rs));
    assert.equal(first[0].status, 'applied');
    for (const r of rs.filter((x) => x.duplicate)) assert.deepEqual({ ...r, duplicate: undefined }, { ...first[0], duplicate: undefined });
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM invoices WHERE store_id='S1'"), 1);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM ops WHERE store_id='S1'"), 1);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM conflicts"), 0);
  });
});

test('parallel audits and audited ops of one store from two servers keep the hash chain valid; another store is unaffected', async () => {
  await withDb(async ({ ha, hb }) => {
    const jobs = [];
    for (let i = 0; i < 12; i++) {
      jobs.push(O.audit(i % 2 ? ha : hb, 'S1', 'م', 'اختبار', 'تدقيق متوازٍ ' + i));
      jobs.push(O.applyOp(i % 2 ? hb : ha, ctx(), { op_id: 'op-att-' + i, type: 'attempt.log', t: 1_700_000_000_000, payload: { kind: 'later', detail: String(i) } }));
      jobs.push(O.audit(i % 2 ? hb : ha, 'S2', 'م', 'اختبار', 'متجر آخر ' + i));
    }
    await Promise.all(jobs);
    assert.deepEqual(await O.verifyAudit(ha, 'S1'), { ok: true, count: 24 });
    assert.deepEqual(await O.verifyAudit(hb, 'S2'), { ok: true, count: 12 });
  });
});

test('race (ح2-5): a push cannot return a cursor that skips the changes of another push of the same store still open', async () => {
  await withDb(async ({ a, hb, sql }) => {
    // Server A holds its applyOp transaction open right after writing its change row, like a slow request.
    const wrote = gate(), release = gate();
    const slow = wrapClient(a, (t) => {
      const run = t.run;
      t.run = async (q, p) => { const r = await run.call(t, q, p); if (/^INSERT INTO changes/.test(q)) { wrote.open(); await release.p; } return r; };
      return t;
    });
    const hs = {};
    bindClient(hs, slow);
    const pushA = O.applyOp(hs, ctx(), setStatus('op-cur-a', 'i1', 'محجوزة'));
    await wrote.p;
    // Server B pushes for the same store, then reads its cursor exactly as /sync/push does (server.js).
    const pushB = (async () => {
      const r = await O.applyOp(hb, ctx(), setStatus('op-cur-b', 'i2', 'محجوزة'));
      const cur = Number((await sql`SELECT COALESCE(MAX(cursor),0) c FROM changes WHERE store_id='S1'`)[0].c);
      const seen = await count(sql, "SELECT COUNT(*) n FROM changes WHERE store_id='S1' AND cursor<=$1", cur);
      return { r, cur, seen };
    })();
    assert.equal(await pendingAfter(pushB, 400), 'pending', 'server B must wait for the store lock while A is open');
    release.open();
    const [ra, { r: rb, cur, seen }] = await Promise.all([pushA, pushB]);
    assert.equal(ra.status, 'applied');
    assert.equal(rb.status, 'applied');
    // Every change at or below the cursor B returned was already visible when B read it: a pull from that cursor misses nothing.
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM changes WHERE store_id='S1' AND cursor<=$1", cur), seen);
    assert.equal(seen, 2);
  });
});

test('lock_timeout while another server holds the store: a technical error (55P03), nothing stored in ops, and the same op_id succeeds later', async () => {
  await withDb(async ({ raw, client, sql }) => {
    const impatient = client({ connection: { lock_timeout: '200' } });
    const hi = {};
    bindClient(hi, impatient);
    const holder = raw();
    const held = gate(), done = gate();
    const holding = holder.begin(async (t) => { await t`SELECT id FROM stores WHERE id='S1' FOR NO KEY UPDATE`; held.open(); await done.p; });
    await held.p;
    const op = sale('op-timeout-1', ['i3']);
    const e = await caught(O.applyOp(hi, ctx(), op));
    assert.equal(e.code, '55P03');
    assert.equal(dbErrorKind(e), 'other');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM ops WHERE store_id='S1'"), 0);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM audit WHERE store_id='S1'"), 0);
    done.open();
    await holding;
    const r = await O.applyOp(hi, ctx(), op);
    assert.equal(r.status, 'applied');
    assert.equal(r.duplicate, undefined);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM invoices WHERE store_id='S1'"), 1);
  });
});

test('applyOp: the store lock is the first statement; under a parent that did not lock the store it refuses before any statement', async () => {
  await withDb(async ({ a }) => {
    const seen = [];
    const rec = wrapClient(a, (t) => {
      for (const m of ['one', 'all', 'run', 'query']) { const f = t[m]; t[m] = (q, p) => { seen.push(q); return f.call(t, q, p); }; }
      return t;
    });
    const h = {};
    bindClient(h, rec);
    await O.applyOp(h, ctx(), setStatus('op-first-1', 'i1', 'محجوزة'));
    assert.equal(seen[0], LOCK_SQL.postgres);
    assert.ok(seen[1].startsWith('SELECT result FROM ops'), seen[1]);
    seen.length = 0;
    await O.audit(h, 'S1', 'م', 'اختبار', 'بلا tx');
    assert.equal(seen.length, 3, seen.join(' | '));
    assert.equal(seen[0], LOCK_SQL.postgres);
    assert.ok(seen[1].startsWith('SELECT hash FROM audit') && seen[2].startsWith('INSERT INTO audit('), seen.join(' | '));
    seen.length = 0;
    const e = await caught(a.tx((t) => O.applyOp(h, ctx(), setStatus('op-first-2', 'i2', 'محجوزة'), t)));
    assert.match(e.message, /قفل المتجر مفقود/);
    assert.deepEqual(seen, []);
  });
});

// Guards: feed the handler a stale row for its check (as if another writer changed the row after the check, which the lock now
// prevents), and show that the guard alone gives the check's own outcome and writes nothing.
function stale(inner, rewrite) {
  return wrapClient(inner, (t) => {
    const one = t.one;
    t.one = async (q, p) => rewrite(q, p, await one.call(t, q, p));
    return t;
  });
}
const staleItem = (ids) => (q, p, row) => (row && /^SELECT \* FROM items WHERE id=\? AND store_id=\?$/.test(q) && ids.includes(p[0]) ? { ...row, status: 'جديد' } : row);

test('guard item.setstatus: a stale "hold status" read of a sold item is rejected ITEM_UNAVAILABLE and the item stays sold', async () => {
  await withDb(async ({ a, sql }) => {
    await sql`UPDATE items SET status='مباع' WHERE store_id='S1' AND id='i1'`;
    const h = {};
    bindClient(h, stale(a, staleItem(['i1'])));
    const r = await O.applyOp(h, ctx(), setStatus('op-g-st', 'i1', 'محجوزة'));
    assert.deepEqual({ status: r.status, code: r.code, message: r.message }, { status: 'rejected', code: 'ITEM_UNAVAILABLE', message: 'لا يمكن تغيير حالة هذه القطعة' });
    assert.equal((await sql`SELECT status FROM items WHERE store_id='S1' AND id='i1'`)[0].status, 'مباع');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM changes WHERE store_id='S1'"), 0);
  });
});

test('guard amanah.return: a stale "not returned" read is rejected NOT_FOUND and the first return stays', async () => {
  await withDb(async ({ a, sql }) => {
    await sql`INSERT INTO amanat (item_id, store_id, customer, reason, due, t, returned_at, returned_by) VALUES ('i1', 'S1', 'زبون', 'فحص', '2026-01-01', 1, 5, 'الأول')`;
    const h = {};
    bindClient(h, stale(a, (q, p, row) => (/^SELECT \* FROM amanat /.test(q) ? { item_id: 'i1', store_id: 'S1', customer: 'زبون', returned_at: null } : row)));
    const r = await O.applyOp(h, ctx(), { op_id: 'op-g-am', type: 'amanah.return', t: 1_700_000_000_000, payload: { item_id: 'i1' } });
    assert.deepEqual({ status: r.status, code: r.code, message: r.message }, { status: 'rejected', code: 'NOT_FOUND', message: 'الأمانة غير موجودة أو سُلِّمت سابقاً' });
    const am = (await sql`SELECT returned_at, returned_by FROM amanat WHERE store_id='S1' AND item_id='i1'`)[0];
    assert.deepEqual({ ...am }, { returned_at: '5', returned_by: 'الأول' });
    assert.equal((await sql`SELECT status FROM items WHERE store_id='S1' AND id='i1'`)[0].status, 'جديد');
  });
});

test('guard sale: a stale "unsold" read gives the same ITEM_ALREADY_SOLD conflict before any write, and rolls back items marked before it', async () => {
  await withDb(async ({ a, sql }) => {
    await sql`UPDATE items SET status='مباع' WHERE store_id='S1' AND id='i2'`;
    const h = {};
    bindClient(h, stale(a, staleItem(['i2'])));
    const r = await O.applyOp(h, ctx(), sale('op-g-sale', ['i1', 'i2']));
    assert.deepEqual({ status: r.status, reason: r.reason, message: r.message }, { status: 'conflict', reason: 'ITEM_ALREADY_SOLD', message: 'بيعت مسبقاً: قطعة i2' });
    assert.equal((await sql`SELECT status FROM items WHERE store_id='S1' AND id='i1'`)[0].status, 'جديد'); // marked first, rolled back
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM invoices WHERE store_id='S1'"), 0);
    assert.equal((await sql`SELECT seq FROM stores WHERE id='S1'`)[0].seq, '0');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM changes WHERE store_id='S1'"), 0);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM conflicts WHERE store_id='S1' AND op_id='op-g-sale'"), 1);
  });
});

test('guard pos_tx: a stale "unused" read of a used POS transaction leaves it as is and the sale is recorded as unverified', async () => {
  await withDb(async ({ a, sql }) => {
    await sql`UPDATE stores SET pos_verify=1 WHERE id='S1'`;
    const h = {};
    bindClient(h, stale(a, (q, p, row) => (/^SELECT \* FROM pos_tx /.test(q) && row ? { ...row, used_by: null } : row)));
    // the price is known: one 2 g item at 100000 with no wage and the default stamp fee; read it from a dry sale on S2
    const dry = await O.applyOp(h, ctx('S2'), sale('op-g-dry', ['i1']));
    const total = dry.total;
    await sql`INSERT INTO pos_tx (store_id, tx_id, amount, t, used_by) VALUES ('S1', 'pos-1', ${total}, 1, 'S-00099')`;
    const r = await O.applyOp(h, ctx(), sale('op-g-pos', ['i1'], { pay: 'card', card_no: 'pos-1' }));
    assert.equal(r.status, 'applied');
    assert.equal(r.total, total);
    assert.equal(r.pos_verified, false);
    assert.equal((await sql`SELECT used_by FROM pos_tx WHERE store_id='S1' AND tx_id='pos-1'`)[0].used_by, 'S-00099');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM audit WHERE store_id='S1' AND type='قبض غير مؤكد'"), 1);
  });
});
