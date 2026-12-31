'use strict';
// M1.2b step 3b, PR 2: the per-store write lock (decision 23) and its helpers (lib/db/store-lock.ts), on a real PostgreSQL 16
// server with the migrated baseline. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL.
// What it proves:
//  1. SELECT ... FOR NO KEY UPDATE on the store row serializes writers of the SAME store (the second waits, then goes on: no
//     skipping) and leaves other stores alone;
//  2. it does NOT block inserting child rows whose foreign key points at that store (items, users, invoice_lines,
//     subscriptions), while plain FOR UPDATE does (the control that shows the test can see blocking);
//  3. a wait longer than lock_timeout ends in 55P03, a technical error (dbErrorKind 'other'), never a business rejection;
//  4. withStoreTx makes the lock the first statement of a root tx, nests as a savepoint under a parent that locked the same
//     store, and refuses (before any statement) a parent that locked nothing or another store;
//  5. the same helpers run on SQLite (dialect 'sqlite', the lock statement without FOR);
//  6. the test seams bindClient and wrapNewClients are never called by production code, except the one bindClient in lib/db/open.ts (PG.1).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const postgres = require('postgres').default;
const { migrate } = require('../lib/db/migrate.ts');
const { dbErrorKind } = require('../lib/db/errors.ts');
const { createPostgresClient } = require('../lib/db/adapters/postgres.ts');
const { bindClient, clientOf } = require('../lib/db/client-of.ts');
const { LOCK_SQL, lockStore, lockedStore, withStoreTx } = require('../lib/db/store-lock.ts');
const { open } = require('../db');
const { productionFiles, ROOT } = require('./lib/sql-scan.js');

const URL_ = process.env.DATABASE_URL;
const admin = postgres(URL_, { max: 1, onnotice: () => {} });
let seqNo = 0;
after(async () => { await admin.end({ timeout: 5 }); });

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const gate = () => { let open_; const p = new Promise((r) => { open_ = r; }); return { p, open: open_ }; };
const noHang = (p, ms = 4000) => {
  let timer;
  const hang = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`did not settle within ${ms} ms`)), ms); });
  return Promise.race([p, hang]).finally(() => clearTimeout(timer));
};
// settles → 'settled'; still pending after ms → 'pending' (the promise keeps running)
const pendingAfter = async (p, ms) => Promise.race([p.then(() => 'settled', () => 'settled'), delay(ms).then(() => 'pending')]);
const caught = async (p) => { try { await p; } catch (e) { return e; } assert.fail('expected a rejection'); };

// A scratch database with the baseline, two stores and a plan. `a` and `b` are two adapter clients (like two server
// processes); `raw(lockTimeoutMs)` opens an independent Postgres.js connection with that lock_timeout.
async function withDb(fn) {
  const name = `t_lock_${process.pid}_${++seqNo}`;
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const opts = { database: name, max: 4, onnotice: () => {} };
  const a = createPostgresClient(URL_, opts);
  const b = createPostgresClient(URL_, opts);
  const raws = [];
  const raw = (lockTimeoutMs = 0) => {
    const r = postgres(URL_, { database: name, max: 1, onnotice: () => {}, connection: { lock_timeout: String(lockTimeoutMs) } });
    raws.push(r);
    return r;
  };
  try {
    const setup = raw();
    await migrate(setup);
    await setup`INSERT INTO stores (id, name, created_at) VALUES ('S1', 'محل 1', 1), ('S2', 'محل 2', 1)`;
    await setup`INSERT INTO plans (id, code, name, created_at) VALUES ('P1', 'basic', 'أساسية', 1)`;
    await setup`INSERT INTO invoices (id, store_id, no, type, t, by, lines, total, pay, received) VALUES ('inv-1', 'S1', 'S-00001', 'sale', 1, 'م', '[]', 0, 'cash', 1)`;
    return await fn({ a, b, raw, name });
  } finally {
    await a.end({ timeout: 5 });
    await b.end({ timeout: 5 });
    for (const r of raws) await r.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
  }
}

// A root tx on `client` that locks `store` (lockStore), reports `locked`, then holds until `release` opens.
function holder(client, store, { locked, release, log, label }) {
  return client.tx(async (t0) => {
    const { tx, exists } = await lockStore(t0, store);
    log && log.push(label + ':locked');
    locked && locked.open(exists);
    await release.p;
    await tx.run('UPDATE stores SET seq=seq+1 WHERE id=?', [store]);
    log && log.push(label + ':end');
    return exists;
  });
}

// Inserts one child row per FK-to-stores table for `store`, on `r`; the ids are unique per call.
let childNo = 0;
async function insertChildren(r, store) {
  const n = ++childNo;
  await r`INSERT INTO items (id, store_id, name, w, k, origin, updated_at) VALUES (${'it' + n}, ${store}, 'خاتم', 1, 21, 'عراقي محلي', 1)`;
  await r`INSERT INTO users (id, store_id, name, role, salt, hash) VALUES (${'u' + n}, ${store}, ${'بائع' + n}, 'seller', 's', 'h')`;
  await r`INSERT INTO invoice_lines (invoice_id, line_no, store_id, metal, wage, stamp, total) VALUES ('inv-1', ${n}, ${store}, 0, 0, 0, 0)`;
  await r`INSERT INTO subscriptions (store_id, plan_id, kind, started_at, updated_at) VALUES (${store}, 'P1', 'trial', 1, 1)`;
}

test('dialect: every client says which database it runs on, and LOCK_SQL picks the lock statement from it', async () => {
  assert.deepEqual({ ...LOCK_SQL }, { postgres: 'SELECT id FROM stores WHERE id=? FOR NO KEY UPDATE', sqlite: 'SELECT id FROM stores WHERE id=?' });
  await withDb(async ({ a }) => {
    assert.equal(a.dialect, 'postgres');
    await a.tx(async (tx) => { assert.equal(tx.dialect, 'postgres'); await tx.tx(async (inner) => { assert.equal(inner.dialect, 'postgres'); }); });
  });
  const db = await open(':memory:');
  const c = clientOf(db);
  assert.equal(c.dialect, 'sqlite');
  await c.tx(async (tx) => { assert.equal(tx.dialect, 'sqlite'); await tx.tx(async (inner) => { assert.equal(inner.dialect, 'sqlite'); }); });
});

test('decision 23: a second writer of the same store waits for the first to commit, then goes on (no skipping); another store does not wait', { timeout: 15000 }, async () => {
  await withDb(async ({ a, b, raw }) => {
    const log = [];
    const release = gate();
    const locked = gate();
    const A = holder(a, 'S1', { locked, release, log, label: 'A' });
    assert.equal(await noHang(locked.p), true, 'the lock found the store row');
    const B = b.tx(async (t0) => { const { exists } = await lockStore(t0, 'S1'); log.push('B:locked'); return exists; });
    assert.equal(await pendingAfter(B, 300), 'pending', 'B waits on the store row');
    const C = b.tx(async (t0) => { await lockStore(t0, 'S2'); log.push('C:locked'); });
    await noHang(C, 2000);
    assert.deepEqual(log, ['A:locked', 'C:locked'], 'S2 did not wait for S1');
    const waiting = await raw()`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    assert.equal(waiting[0].n, 1, 'exactly one backend waits on a lock (B)');
    release.open();
    assert.equal(await noHang(A), true);
    assert.equal(await noHang(B), true, 'B went on after A committed and saw the row');
    assert.deepEqual(log, ['A:locked', 'C:locked', 'A:end', 'B:locked']);
    assert.equal((await raw()`SELECT seq::int AS seq FROM stores WHERE id='S1'`)[0].seq, 1, 'A\'s write committed');
  });
});

test('decision 23: FOR NO KEY UPDATE does not block inserting child rows with a foreign key to the locked store (items, users, invoice_lines, subscriptions)', { timeout: 15000 }, async () => {
  await withDb(async ({ a, raw }) => {
    const release = gate();
    const locked = gate();
    const A = holder(a, 'S1', { locked, release });
    await noHang(locked.p);
    const r = raw(700); // a blocked insert would end in 55P03 after 0.7 s instead of hanging
    await noHang(insertChildren(r, 'S1'), 3000);
    const n = await r`SELECT (SELECT count(*) FROM items WHERE store_id='S1')::int AS items, (SELECT count(*) FROM users WHERE store_id='S1')::int AS users, (SELECT count(*) FROM invoice_lines WHERE store_id='S1')::int AS lines, (SELECT count(*) FROM subscriptions WHERE store_id='S1')::int AS subs`;
    assert.deepEqual({ ...n[0] }, { items: 1, users: 1, lines: 1, subs: 1 });
    release.open();
    await noHang(A);
  });
});

test('control: under plain FOR UPDATE the same child insert IS blocked (55P03 after lock_timeout), so the test above can see blocking', { timeout: 15000 }, async () => {
  await withDb(async ({ raw }) => {
    const locker = raw();
    const release = gate();
    const locked = gate();
    const A = locker.begin(async (sql) => { await sql`SELECT id FROM stores WHERE id='S1' FOR UPDATE`; locked.open(); await release.p; });
    await noHang(locked.p);
    const r = raw(500);
    const e = await caught(r`INSERT INTO items (id, store_id, name, w, k, origin, updated_at) VALUES ('blocked', 'S1', 'خاتم', 1, 21, 'عراقي محلي', 1)`);
    assert.equal(e.code, '55P03', 'lock_not_available');
    release.open();
    await noHang(A);
  });
});

test('L7: a wait longer than lock_timeout ends in 55P03, a technical error (dbErrorKind "other"); the holder is unaffected', { timeout: 15000 }, async () => {
  await withDb(async ({ a, name }) => {
    const release = gate();
    const locked = gate();
    const A = holder(a, 'S1', { locked, release });
    await noHang(locked.p);
    const impatient = createPostgresClient(URL_, { database: name, max: 1, onnotice: () => {}, connection: { lock_timeout: '300' } });
    try {
      const e = await caught(noHang(impatient.tx(async (t0) => { await lockStore(t0, 'S1'); return 'never'; })));
      assert.equal(e.code, '55P03');
      assert.equal(dbErrorKind(e), 'other', 'not unique/fk/check/...: callers must not turn it into a business rejection');
    } finally {
      await impatient.end({ timeout: 5 });
    }
    release.open();
    assert.equal(await noHang(A), true, 'the holder commits');
  });
});

test('lockStore: exists is false for a store that is not there (no row, no lock) and true otherwise; lockedStore reads the mark', async () => {
  await withDb(async ({ a }) => {
    await a.tx(async (t0) => {
      assert.equal(lockedStore(t0), undefined);
      const { tx, exists } = await lockStore(t0, 'NOPE');
      assert.equal(exists, false);
      assert.equal(lockedStore(tx), 'NOPE');
    });
    await a.tx(async (t0) => { assert.equal((await lockStore(t0, 'S1')).exists, true); });
  });
});

// A DbClient over `inner` that logs every statement of each root tx (nested scopes included), to check what runs first.
function recording(inner) {
  const txs = [];
  const wrapTx = (t, log) => ({ dialect: t.dialect,
    query: (s, p) => { log.push(s); return t.query(s, p); }, one: (s, p) => { log.push(s); return t.one(s, p); },
    all: (s, p) => { log.push(s); return t.all(s, p); }, run: (s, p) => { log.push(s); return t.run(s, p); },
    tx: (fn) => t.tx((x) => fn(wrapTx(x, log))) });
  return { txs, client: { dialect: inner.dialect, query: inner.query, one: inner.one, all: inner.all, run: inner.run,
    tx: (fn) => { const log = []; txs.push(log); return inner.tx((t) => fn(wrapTx(t, log))); } } };
}

test('withStoreTx: without a parent it opens a root tx whose FIRST statement is the lock (L2), and commits or rolls back as tx() does', async () => {
  await withDb(async ({ a, raw }) => {
    const handle = {};
    const rec = recording(a);
    bindClient(handle, rec.client);
    assert.equal(clientOf(handle), rec.client, 'production code calling clientOf(handle) gets the bound client');
    const v = await withStoreTx(handle, 'S1', null, async (tx) => {
      assert.equal(lockedStore(tx), 'S1');
      await tx.run('UPDATE stores SET seq=seq+1 WHERE id=?', ['S1']);
      return 'ok';
    });
    assert.equal(v, 'ok');
    assert.deepEqual(rec.txs[0], [LOCK_SQL.postgres, 'UPDATE stores SET seq=seq+1 WHERE id=?']);
    await assert.rejects(withStoreTx(handle, 'S1', null, async (tx) => { await tx.run('UPDATE stores SET seq=seq+10 WHERE id=?', ['S1']); throw new Error('boom'); }), /boom/);
    assert.equal(rec.txs[1][0], LOCK_SQL.postgres);
    assert.equal((await raw()`SELECT seq::int AS seq FROM stores WHERE id='S1'`)[0].seq, 1, 'the failed tx rolled back');
    assert.throws(() => bindClient(handle, a), /للمقبض عميل آخر/, 'a handle keeps its client');
  });
});

test('withStoreTx: with a parent that locked the same store it nests as a savepoint (at any depth, no new lock); another store or an unlocked parent is refused before any statement', async () => {
  await withDb(async ({ a, raw }) => {
    const handle = {};
    const rec = recording(a);
    bindClient(handle, rec.client);
    await withStoreTx(handle, 'S1', null, async (tx) => {
      await tx.run("UPDATE stores SET name='أ' WHERE id=?", ['S1']);
      await assert.rejects(withStoreTx(handle, 'S1', tx, async (inner) => { await inner.run("UPDATE stores SET name='ب' WHERE id=?", ['S1']); throw new Error('inner'); }), /inner/);
      await tx.tx(async (plain) => { // a nested scope opened with tx() inherits the mark
        assert.equal(lockedStore(plain), 'S1');
        await withStoreTx(handle, 'S1', plain, async (deep) => { await deep.run("UPDATE stores SET manager_wa='1' WHERE id=?", ['S1']); });
      });
      const e1 = await caught(withStoreTx(handle, 'S2', tx, async () => 'never'));
      assert.match(e1.message, /قفل المتجر مفقود: المعاملة الأب قفلت المتجر S1 لا S2/);
    });
    assert.equal(rec.txs[0].filter((s) => s === LOCK_SQL.postgres).length, 1, 'one lock, first, for the whole tree');
    assert.equal(rec.txs[0][0], LOCK_SQL.postgres);
    const row = (await raw()`SELECT name, manager_wa FROM stores WHERE id='S1'`)[0];
    assert.deepEqual({ ...row }, { name: 'أ', manager_wa: '1' }, 'the failed savepoint rolled back alone');
    const n = rec.txs.length;
    await rec.client.tx(async (unlocked) => {
      const e2 = await caught(withStoreTx(handle, 'S1', unlocked, async () => 'never'));
      assert.match(e2.message, /قفل المتجر مفقود: المعاملة الأب لم تقفل المتجر S1/);
    });
    assert.deepEqual(rec.txs[n], [], 'nothing ran for the refused call');
  });
});

test('SQLite: withStoreTx runs on the SQLite adapter with the lock statement without FOR; commit and rollback as before', async () => {
  const db = await open(':memory:');
  db.prepare("INSERT INTO stores(id,name,created_at) VALUES('L1','محل',1)").run();
  const seen = [];
  const prep = db.prepare.bind(db);
  db.prepare = (s) => { seen.push(s); return prep(s); };
  await withStoreTx(db, 'L1', null, async (tx) => { await tx.run('UPDATE stores SET seq=seq+1 WHERE id=?', ['L1']); });
  await assert.rejects(withStoreTx(db, 'L1', null, async (tx) => { await tx.run('UPDATE stores SET seq=seq+5 WHERE id=?', ['L1']); throw new Error('x'); }), /x/);
  db.prepare = prep;
  assert.equal(db.prepare("SELECT seq FROM stores WHERE id='L1'").get().seq, 1);
  assert.equal(seen.filter((s) => s === LOCK_SQL.sqlite).length, 2, 'each root tx locked first');
  assert.equal(seen[0], LOCK_SQL.sqlite);
});

test('bindClient and wrapNewClients are test seams: no production file calls them (only lib/db/client-of.ts defines them), but lib/db/open.ts binds the PostgreSQL client once (PG.1)', () => {
  const offenders = [];
  for (const f of productionFiles(ROOT)) {
    const rel = path.relative(ROOT, f), src = fs.readFileSync(f, 'utf8');
    if (rel === path.join('lib', 'db', 'client-of.ts')) continue;
    if (rel === path.join('lib', 'db', 'open.ts')) { // PG.1: the one production seam, the server's own handle on PostgreSQL
      assert.equal((src.match(/\bbindClient\(/g) || []).length, 1, 'open.ts binds exactly once');
      assert.doesNotMatch(src, /\bwrapNewClients\b/);
      continue;
    }
    if (/\b(bindClient|wrapNewClients)\b/.test(src)) offenders.push(rel);
  }
  assert.ok(productionFiles(ROOT).length > 20, 'the scan saw the production files');
  assert.deepEqual(offenders, []);
});
