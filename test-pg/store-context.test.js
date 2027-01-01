'use strict';
// M1.2b batch 4, PR 4.3: the store context ((س1) and (س6) in docs/migration-plan.md «الدفعة 4: PR plan»), on a real PostgreSQL 16
// server with the migrated baseline. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL. What it proves:
//  1. STORE_TABLES is exactly the store data of the migrations (every table with store_id but platform_audit, plus stores and
//     payment_submissions), and storeTablesOf finds the tables of a statement (FROM, JOIN, comma lists, INSERT, UPDATE), not a
//     function call, a string or a column;
//  2. missingContext (PR 4.10): any statement on store data with no context is refused, whoever calls; there is no closed list and
//     no stack capture left in production, and no production file opens a client with allowContextFree; the test-only callerSite
//     (test-pg/lib/caller-site.cjs, used by the recorder and the bridge) still tells production from tests; withStore and
//     withoutStore nest as documented;
//  3. the adapter sets app.store_id (local to the transaction) before the first statement of a root transaction opened in a store
//     context, wraps a root statement in a context in a short transaction that sets it, and leaves no value behind;
//  4. a statement on a store table with no context is refused before it is sent (STORE_CONTEXT_MISSING), at the root and inside a
//     transaction, from a test file as from production; a statement on a platform table passes; a client opened with
//     allowContextFree (tests only) sends it;
//  5. a transaction that gets its store late (lockStore after a lookup) sets it then and keeps it; a statement in another store's
//     context inside it is refused; a savepoint that set it and rolled back leaves no store behind;
//  6. withStoreTx runs fn in the store's context and refuses a store other than a context already set, before any statement.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../lib/db/store-context.ts');
const { withStoreTx, lockStore } = require('../lib/db/store-lock.ts');
const { caught, withDb } = require('./lib/ops-pg.js');

const ROOT = path.join(__dirname, '..');
const SETTING = "SELECT current_setting('app.store_id', true) AS v";
const setting = async (c) => (await c.one(SETTING)).v || null; // NULL or '' when not set

test('STORE_TABLES is the store data of the migrations: tables with store_id but the platform\'s (platform_audit, store_daily_snapshots), plus stores and payment_submissions', () => {
  // the baseline, and every later migration that creates a table (M3.4c.0: item_labels in 0005_labels.sql)
  const dir = path.join(ROOT, 'lib', 'db', 'migrations');
  const sql = fs.readdirSync(dir).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort().map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  const withStoreId = [...sql.matchAll(/CREATE TABLE ([a-z_]+)\(([\s\S]*?)\);/g)].filter((m) => /\bstore_id\b/.test(m[2])).map((m) => m[1]);
  const want = new Set([...withStoreId.filter((t) => t !== 'platform_audit' && t !== 'store_daily_snapshots'), 'stores', 'payment_submissions']);
  assert.equal(want.size, 44); // L.1: store_logos (0027); C.1: coupon_redemptions (0026); P4-S.1: message_deliveries and message_reads (0007_messages.sql); BM.2: user_names (0014); INV.2: doc_counters (0016); INV.4: sale_returns and sale_return_lines (0017)
  assert.deepEqual([...C.STORE_TABLES].sort(), [...want].sort());
});

test('storeTablesOf: FROM, JOIN, comma lists, INSERT and UPDATE; not a function call, a string or a column', () => {
  const t = C.storeTablesOf;
  assert.deepEqual(t('SELECT * FROM items WHERE id=?'), ['items']);
  assert.deepEqual(t('select a.x from audit a left join reviews r on r.seq=a.seq'), ['audit', 'reviews']);
  assert.deepEqual(t('SELECT 1 FROM invoices x, items i, plans p WHERE x.id=?'), ['invoices', 'items']);
  assert.deepEqual(t('SELECT 1 FROM invoices WHERE id IN (SELECT invoice_id FROM invoice_lines)'), ['invoice_lines', 'invoices']);
  assert.deepEqual(t('INSERT INTO ops(store_id,op_id,result) VALUES(?,?,?)'), ['ops']);
  assert.deepEqual(t('UPDATE "stores" SET seq=seq+1 WHERE id=?'), ['stores']);
  assert.deepEqual(t('DELETE FROM wa_queue WHERE id=?'), ['wa_queue']);
  assert.deepEqual(t('SELECT * FROM login_store(?)'), [], 'a function call is not a table');
  assert.deepEqual(t("SELECT 'from items' AS x FROM plans -- join users"), [], 'strings and comments are not read');
  assert.deepEqual(t('SELECT items, users FROM plans'), [], 'a column named like a table is not a table');
  assert.deepEqual(t("SELECT set_config('app.store_id', ?, true)"), []);
  assert.deepEqual(t('SELECT * FROM platform_audit'), [], 'platform_audit is platform data');
});

test('missingContext (PR 4.10): any statement on store data without a context is refused, whoever calls; no closed list, no stack capture in production', () => {
  const q = 'SELECT * FROM subscriptions WHERE store_id=?';
  const e = C.missingContext(q);
  assert.equal(e.code, 'STORE_CONTEXT_MISSING');
  assert.match(e.message, /^سياق المتجر مفقود: subscriptions · SELECT \* FROM subscriptions/);
  assert.equal(C.missingContext('SELECT * FROM subscriptions s JOIN stores x ON x.id=s.store_id')?.code, 'STORE_CONTEXT_MISSING');
  assert.equal(C.missingContext('SELECT * FROM dhahab_order(?)'), null, 'a DEFINER function call touches no store table');
  assert.equal(C.missingContext('SELECT * FROM plans'), null, 'platform tables need no context');
  // the closed list and the caller exemption are gone from production (the condition of the review of 4.3)
  assert.equal(C.callerSite, undefined);
  assert.equal(C.CONTEXT_FREE, undefined);
  assert.equal(C.allowedEntry, undefined);
  assert.equal(fs.existsSync(path.join(ROOT, 'lib', 'db', 'store-context-allow.json')), false);
  const prodFiles = [
    ...fs.readdirSync(ROOT).filter((f) => f.endsWith('.js')).map((f) => path.join(ROOT, f)),
    ...fs.readdirSync(path.join(ROOT, 'bin')).filter((f) => f.endsWith('.js')).map((f) => path.join(ROOT, 'bin', f)),
    // M1.5.0: the whole of lib/ (lib/db, and lib/domain and lib/auth, production since M1.4.0 and M1.5.0); before, lib/db only
    ...fs.readdirSync(path.join(ROOT, 'lib'), { recursive: true }).filter((f) => /\.(ts|js)$/.test(f)).map((f) => path.join(ROOT, 'lib', f)),
  ];
  const adapter = path.join(ROOT, 'lib', 'db', 'adapters', 'postgres.ts');
  const offenders = prodFiles.filter((f) => f !== adapter && fs.readFileSync(f, 'utf8').includes('allowContextFree')).map((f) => path.relative(ROOT, f));
  assert.deepEqual(offenders, [], 'no production file opens a client that sends store data without a context');
  const src = fs.readFileSync(adapter, 'utf8');
  assert.ok(!/new Error\(\)\.stack/.test(src) && !/callerSite/.test(src), 'the adapter reads no stack');
  assert.ok(!/callerSite|CONTEXT_FREE|store-context-allow/.test(fs.readFileSync(path.join(ROOT, 'lib', 'db', 'store-context.ts'), 'utf8')));
});

test('callerSite (test-only, test-pg/lib/caller-site.cjs): production, test or unknown, with the test wrappers transparent', () => {
  const { callerSite } = require('./lib/caller-site.cjs');
  const at = (file) => `Error\n    at f (${path.join(ROOT, 'lib', 'db', 'adapters', 'postgres.ts')}:1:1)\n    at g (${path.join(ROOT, file)}:12:3)`;
  assert.deepEqual(callerSite(at('billing.js')), { kind: 'production', file: 'billing.js', line: 12 });
  assert.deepEqual(callerSite(at('bin/admin-create.js')), { kind: 'production', file: 'bin/admin-create.js', line: 12 });
  assert.deepEqual(callerSite(at('test7.js')), { kind: 'test' });
  assert.deepEqual(callerSite(at('test-pg/ops-lock.test.js')), { kind: 'test' });
  assert.deepEqual(callerSite(`${at('test-pg/lib/ops-pg.js')}\n    at h (${path.join(ROOT, 'ops.js')}:5:1)`), { kind: 'production', file: 'ops.js', line: 5 }, 'test wrappers around the client are transparent');
  assert.deepEqual(callerSite(at('docs/x.js')), { kind: 'unknown' });
  assert.deepEqual(callerSite('Error\n    at node:internal/x (node:internal/process:1:1)'), { kind: 'unknown' });
});

test('withStore and withoutStore: the same store nests, another store is refused before fn, withoutStore clears', () => {
  assert.equal(C.currentStore(), undefined);
  C.withStore('S1', () => {
    assert.equal(C.currentStore(), 'S1');
    assert.equal(C.withStore('S1', () => C.currentStore()), 'S1');
    let ran = false;
    assert.throws(() => C.withStore('S2', () => { ran = true; }), /سياق المتجر يخالف: السياق المضبوط S1 والمطلوب S2/);
    assert.equal(ran, false);
    assert.equal(C.withoutStore(() => C.currentStore()), undefined);
  });
  assert.throws(() => C.withStore('', () => 0), /معرّف المتجر فارغ/);
});

test('adapter: a root transaction in a store context sets app.store_id before its first statement, a root statement is wrapped, nothing is left behind', async () => {
  await withDb(async ({ a }) => {
    assert.equal(await C.withStore('S1', () => a.tx(async (t) => setting(t))), 'S1', 'the first statement already sees the store');
    assert.equal(await C.withStore('S2', () => setting(a)), 'S2', 'a root statement in a context runs in a short transaction that sets it');
    for (let i = 0; i < 8; i++) assert.equal(await setting(a), null, 'set_config is local to the transaction: no pooled connection keeps it');
    assert.equal(await a.tx(async (t) => setting(t)), null);
    const n = await C.withStore('S1', () => a.tx(async (t) => (await t.one("SELECT COUNT(*) n FROM items WHERE store_id='S1'")).n));
    assert.equal(n, 4);
  });
});

test('adapter: a statement on store data with no context is refused before it is sent, from a test file too; a platform read passes; allowContextFree sends it', async () => {
  await withDb(async ({ a, client, sql }) => {
    const e1 = await caught(a.run("UPDATE stores SET seq=99 WHERE id='S1'"));
    assert.equal(e1.code, 'STORE_CONTEXT_MISSING', 'no exemption for a test file any more (PR 4.10)');
    assert.match(e1.message, /سياق المتجر مفقود: stores · UPDATE stores SET seq=99/);
    assert.equal((await sql`SELECT seq FROM stores WHERE id='S1'`)[0].seq, '0', 'refused before it was sent');
    await a.tx(async (t) => {
      const e2 = await caught(t.run("UPDATE stores SET seq=98 WHERE id='S1'"));
      assert.equal(e2.code, 'STORE_CONTEXT_MISSING');
      assert.equal((await t.one('SELECT COUNT(*) n FROM plans')).n, 1, 'the transaction goes on: nothing was sent, nothing aborted');
    });
    assert.equal((await sql`SELECT seq FROM stores WHERE id='S1'`)[0].seq, '0');
    assert.equal((await C.withStore('S1', () => a.run("UPDATE stores SET seq=7 WHERE id='S1'"))).changes, 1, 'the same write in a context is sent');
    const free = client({}, { allowContextFree: true });
    assert.equal((await free.run("UPDATE stores SET seq=8 WHERE id='S1'")).changes, 1, 'a test client opened with allowContextFree sends it');
    assert.equal((await free.tx((t) => t.run("UPDATE stores SET seq=9 WHERE id='S1'"))).changes, 1, 'inside a transaction too');
  });
});

test('adapter: a transaction gets its store late (lockStore after a lookup) and keeps it; another store is refused; a rolled-back savepoint forgets it', async () => {
  await withDb(async ({ a }) => {
    await a.tx(async (t0) => {
      assert.equal(await setting(t0), null);
      await t0.one('SELECT COUNT(*) n FROM plans');
      const { tx } = await lockStore(t0, 'S1');
      assert.equal(await setting(tx), 'S1', 'the lock statement ran in the store context and set it first');
      assert.equal((await t0.one("SELECT COUNT(*) n FROM items WHERE store_id='S1'")).n, 4, 'later statements of the transaction need no context of their own');
      const e = await caught(C.withStore('S2', () => t0.one('SELECT 1 AS x')));
      assert.match(e.message, /سياق المتجر يخالف المعاملة: ضُبطت على S1 والعبارة في سياق S2/);
    });
    await a.tx(async (t0) => {
      const boom = new Error('boom');
      const e = await caught(t0.tx(async (sp) => { assert.equal(await C.withStore('S1', () => setting(sp)), 'S1'); throw boom; }));
      assert.equal(e, boom);
      assert.equal(await setting(t0), null, 'the rollback to the savepoint undid set_config');
      assert.equal((await caught(t0.one("SELECT COUNT(*) n FROM items WHERE store_id='S1'"))).code, 'STORE_CONTEXT_MISSING', 'and the adapter forgot the store');
      assert.equal(await C.withStore('S2', () => setting(t0)), 'S2', 'another store may now be set: no stale mismatch');
    });
  });
});

test('withStoreTx: fn runs in the store context; another store context already set is refused before any statement', async () => {
  await withDb(async ({ a, ha }) => {
    assert.deepEqual(await withStoreTx(ha, 'S1', null, async (t) => [C.currentStore(), await setting(t)]), ['S1', 'S1']);
    let ran = false;
    const e = await caught(C.withStore('S2', () => withStoreTx(ha, 'S1', null, async () => { ran = true; })));
    assert.match(e.message, /سياق المتجر يخالف: السياق المضبوط S2 والمطلوب S1/);
    assert.equal(ran, false);
    await withStoreTx(ha, 'S1', null, async (t) => {
      assert.deepEqual(await withStoreTx(ha, 'S1', t, async (inner) => [C.currentStore(), await setting(inner)]), ['S1', 'S1']);
    });
    void a;
  });
});

test('SQLite: withStoreTx sets the context too, and the SQLite adapter sends no set_config', async () => {
  const db = await require('../db.js').open(':memory:');
  db.prepare("INSERT INTO stores(id,name,created_at) VALUES('L1','محل',1)").run();
  const seen = [];
  const { bindClient } = require('../lib/db/client-of.ts');
  const { createSqliteClient } = require('../lib/db/adapters/sqlite.ts');
  const inner = createSqliteClient(db);
  const h = {};
  const watch = (c) => Object.assign(Object.create(c), { one: (s, p) => { seen.push(s); return c.one(s, p); }, tx: (fn) => c.tx((t) => fn(watch(t))) });
  bindClient(h, watch(inner));
  // the handle `h` has no prepare/exec, so only the bound client is used
  assert.equal(await withStoreTx(h, 'L1', null, async (t) => { await t.one('SELECT 1 AS x'); return C.currentStore(); }), 'L1');
  assert.deepEqual(seen, ['SELECT id FROM stores WHERE id=?', 'SELECT 1 AS x']);
});
