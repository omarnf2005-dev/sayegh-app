'use strict';
// M1.2b batch 4, PR 4.7: lib/db/migrations/0002_roles_rls.sql (roles, grants, row-level security; (س2) and (س3) in
// docs/migration-plan.md «الدفعة 4: PR plan», SEC-2 and PERF-1), on a real PostgreSQL 16 server. Separate from `npm test` (the 412
// stay untouched). Needs DATABASE_URL (a superuser: the tests create databases and connect with role=dhahab_app). What it proves:
//  1. the catalogue: the tables under RLS are exactly STORE_TABLES of lib/db/store-context.ts, each with ENABLE and FORCE and the
//     two policies; no other table has RLS; every table with a store_id column is a store table except platform_audit;
//  2. the roles: dhahab_app, dhahab_migrator and dhahab_definer exist, NOLOGIN, NOSUPERUSER, NOBYPASSRLS; the application owns no
//     table, cannot create in public, has SELECT/INSERT/UPDATE/DELETE on every table but schema_migrations and USAGE on sequences;
//  3. as dhahab_app, statements WITHOUT a store_id condition see and change only the rows of the store set in app.store_id; a row
//     of another store cannot be inserted or moved there (42501); without a context nothing is seen (fail closed); stores and
//     payment_submissions follow their own policies;
//  4. production code through the PostgreSQL adapter, connected as dhahab_app: an authenticated request reads its store and a
//     sync push writes it, under RLS;
//  5. anon and authenticated (Supabase) keep no privilege on our tables, sequences or functions, also by default for later tables;
//  6. EXPLAIN (PERF-1): every policy is served by an index whose leading column is the store (id for stores).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const postgres = require('postgres').default;
const { STORE_TABLES } = require('../lib/db/store-context.ts');
const { migrate } = require('../lib/db/migrate.ts');
const { bindClient } = require('../lib/db/client-of.ts');
const { withStore } = require('../lib/db/store-context.ts');
const U = require('../users');
const { URL_, withDb } = require('./lib/ops-pg.js');

let savedEnv;
before(() => { savedEnv = process.env.JWT_SECRET; process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = savedEnv; });
const { createApp } = require('../server');

const APP = 'dhahab_app';
const TABLES = [...STORE_TABLES].sort();
const PLAIN = TABLES.filter((t) => t !== 'stores' && t !== 'payment_submissions');
// P5-S1.1 (0006): platform data with a store_id under RLS, with no policy and no privilege for the application; its functions alone
const PLATFORM_RLS = ['store_daily_snapshots'];
const NO_UPDATE = new Set(['platform_audit', 'audit', 'invoices', 'invoice_lines', 'receipts', 'subscription_events', 'message_deliveries', 'message_reads', 'user_names', 'sale_returns', 'sale_return_lines']); // INV.4: the sale returns // P4-S.1: the message tables; BM.2: user_names
const NO_DELETE = new Set(['store_logos', 'plans', 'plan_prices', 'platform_settings', 'platform_admins', 'legal_documents', 'payment_methods', 'receipt_counters', 'platform_messages', 'doc_counters']); // INV.2: a counter row is never deleted
// C.1 review (0026): the application reads the coupons and the reservations and writes neither (the functions of dhahab_definer do)
const READ_ONLY = new Set(['coupons', 'coupon_redemptions']);
const asApp = (name) => postgres(URL_, { database: name, max: 1, connection: { role: APP }, onnotice: () => {} });
// One transaction as dhahab_app in the context of `store` (or none), always rolled back.
const ROLLBACK = new Error('rollback');
async function inStore(conn, store, fn) {
  let out;
  await conn.begin(async (tx) => {
    if (store) await tx`SELECT set_config('app.store_id', ${store}, true)`;
    out = await fn(tx);
    throw ROLLBACK;
  }).catch((e) => { if (e !== ROLLBACK) throw e; });
  return out;
}
const caught = async (p) => { try { await p; return null; } catch (e) { return e; } };
const ident = (t) => `"${t.replace(/"/g, '""')}"`;

test('catalogue: RLS (ENABLE and FORCE) with the app and migrator policies on exactly the store tables, and nowhere else', async () => {
  await withDb(async ({ sql }) => {
    const rls = await sql`SELECT relname, relrowsecurity r, relforcerowsecurity f FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' ORDER BY relname`;
    assert.deepEqual(rls.filter((x) => x.r).map((x) => x.relname).sort(), [...TABLES, ...PLATFORM_RLS].sort(), 'the tables under RLS are STORE_TABLES and the platform\'s snapshots');
    for (const x of rls) assert.equal(x.f, x.r, `${x.relname}: FORCE goes with ENABLE`);
    const pol = await sql`SELECT tablename, policyname, roles::text[] roles, cmd, permissive FROM pg_policies WHERE schemaname='public' ORDER BY tablename, policyname`;
    // PR 4.8 (0003 and 0004): the owner of the DEFINER functions reads the tables they read, through a SELECT policy of its own, and
    // inserts for the start-up partner assignment alone (definer_bootstrap)
    const DEFINER_READS = new Set(['api_keys', 'audit', 'branches', 'conflicts', 'coupon_redemptions', 'customers', 'invoices', 'items', 'message_deliveries', 'message_reads', 'payment_orders', 'payment_submissions', 'receipts',
      'refund_requests', 'sale_returns', 'store_meta', 'stores', 'subscription_events', 'subscriptions', 'users', 'workshops']); // P4-S.1: the message counts (dhahab_msg_stats); L.13.3: sale_returns (0024, dhahab_receipt_by_token)
    const DEFINER_INSERTS = new Set(['subscription_events', 'subscriptions']);
    for (const t of TABLES) {
      const want = [['app_store', [APP], 'ALL', 'PERMISSIVE']];
      if (DEFINER_INSERTS.has(t)) want.push(['definer_bootstrap', ['dhahab_definer'], 'INSERT', 'PERMISSIVE']);
      if (t === 'coupon_redemptions') want.push(['definer_coupon_add', ['dhahab_definer'], 'INSERT', 'PERMISSIVE'], ['definer_coupon_move', ['dhahab_definer'], 'UPDATE', 'PERMISSIVE']); // C.1 review (0026)
      if (DEFINER_READS.has(t)) want.push(['definer_read', ['dhahab_definer'], 'SELECT', 'PERMISSIVE']);
      want.push(['migrator_all', ['dhahab_migrator'], 'ALL', 'PERMISSIVE']);
      assert.deepEqual(pol.filter((p) => p.tablename === t).map((p) => [p.policyname, p.roles, p.cmd, p.permissive]), want, t);
    }
    assert.deepEqual(pol.filter((p) => p.tablename === 'store_daily_snapshots').map((p) => [p.policyname, p.roles, p.cmd, p.permissive]),
      [['definer_read', ['dhahab_definer'], 'SELECT', 'PERMISSIVE'], ['definer_snapshot', ['dhahab_definer'], 'INSERT', 'PERMISSIVE'], ['migrator_all', ['dhahab_migrator'], 'ALL', 'PERMISSIVE']],
      'store_daily_snapshots: no policy for the application');
    assert.equal(pol.length, TABLES.length * 2 + DEFINER_READS.size + DEFINER_INSERTS.size + 2 + 3, 'no other policy'); // + 2: the coupon moves (C.1)
    const withStoreId = await sql`SELECT DISTINCT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='store_id' ORDER BY table_name`;
    assert.deepEqual(withStoreId.map((r) => r.table_name).filter((t) => t !== 'platform_audit' && !PLATFORM_RLS.includes(t)).sort(), PLAIN, 'every store_id table but the platform\'s is under a store policy');
  });
});

test('roles: three NOLOGIN roles without BYPASSRLS; the application owns nothing, creates nothing, and has DML on every table but schema_migrations and the snapshots', async () => {
  await withDb(async ({ sql }) => {
    const roles = await sql`SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname LIKE 'dhahab\\_%' ORDER BY rolname`;
    assert.deepEqual(roles.map((r) => r.rolname), ['dhahab_app', 'dhahab_definer', 'dhahab_migrator']);
    for (const r of roles) assert.deepEqual([r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb], [false, false, false, false, false], r.rolname);
    assert.equal((await sql`SELECT COUNT(*)::int n FROM pg_class WHERE relnamespace='public'::regnamespace AND pg_get_userbyid(relowner) LIKE 'dhahab\\_%'`)[0].n, 0, 'no dhahab_ role owns a relation here (the migrating role does)');
    assert.equal((await sql`SELECT has_schema_privilege(${APP}, 'public', 'CREATE') c`)[0].c, false);
    const tables = (await sql`SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' ORDER BY relname`).map((r) => r.relname);
    for (const t of tables) {
      const p = (await sql`SELECT has_table_privilege(${APP}, ${'public.' + t}, 'SELECT') s, has_table_privilege(${APP}, ${'public.' + t}, 'INSERT') i,
        has_table_privilege(${APP}, ${'public.' + t}, 'UPDATE') u, has_table_privilege(${APP}, ${'public.' + t}, 'DELETE') d,
        has_table_privilege(${APP}, ${'public.' + t}, 'TRUNCATE') tr, has_table_privilege(${APP}, ${'public.' + t}, 'REFERENCES') rf`)[0];
      // PR 4.8b (0004, least privilege): no DELETE on the platform tables, and no UPDATE or DELETE on platform_audit or on the
      // append-only store tables; nothing at all on schema_migrations
      const want = t !== 'schema_migrations' && !PLATFORM_RLS.includes(t), u = want && !NO_UPDATE.has(t) && !READ_ONLY.has(t), d = u && !NO_DELETE.has(t); // P5-S1.1: nothing on the snapshots either
      assert.deepEqual([p.s, p.i, p.u, p.d, p.tr, p.rf], [want, want && !READ_ONLY.has(t), u, d, false, false], t);
    }
    for (const { relname } of await sql`SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='S'`) {
      assert.equal((await sql`SELECT has_sequence_privilege(${APP}, ${'public.' + relname}, 'USAGE') u`)[0].u, true, relname);
    }
    const app = asApp(sql.options.database);
    try {
      assert.equal((await caught(app`CREATE TABLE nope(a int)`))?.code, '42501');
      assert.equal((await caught(app`SELECT * FROM schema_migrations`))?.code, '42501');
      assert.equal((await caught(app`ALTER TABLE items ADD COLUMN x int`))?.code, '42501', 'not the owner');
    } finally { await app.end({ timeout: 5 }); }
  });
});

test('as dhahab_app, statements without a store_id condition see and change only the store in the context; nothing without one', async () => {
  await withDb(async ({ sql, name }) => {
    const app = asApp(name);
    try {
      for (const t of PLAIN) {
        const [{ n }] = await sql.unsafe(`SELECT COUNT(DISTINCT store_id)::int n FROM ${ident(t)}`);
        const own = await inStore(app, 'S1', (tx) => tx.unsafe(`SELECT DISTINCT store_id FROM ${ident(t)}`));
        assert.ok(own.every((r) => r.store_id === 'S1'), `${t}: only S1 rows`);
        if (n === 2) assert.equal(own.length, 1, `${t} has rows of both stores, and S1 sees its own`);
        assert.equal((await inStore(app, null, (tx) => tx.unsafe(`SELECT COUNT(*)::int n FROM ${ident(t)}`)))[0].n, 0, `${t}: no context, no row`);
        assert.equal((await inStore(app, '', (tx) => tx.unsafe(`SELECT COUNT(*)::int n FROM ${ident(t)}`)))[0].n, 0, `${t}: an empty context, no row`);
      }
      assert.equal(PLAIN.length, 42); // L.1: store_logos (0027); C.1: coupon_redemptions (0026); M3.4c.0: item_labels (0005_labels.sql); P4-S.1: message_deliveries and message_reads (0007); BM.2: user_names (0014); INV.2: doc_counters (0016); INV.4: sale_returns and sale_return_lines (0017)
      // with data in both stores (withDb): items, branches, workshops, suppliers, origins, price_history, subscriptions
      for (const t of ['items', 'branches', 'workshops', 'suppliers', 'origins', 'price_history', 'subscriptions']) {
        assert.equal((await sql.unsafe(`SELECT COUNT(DISTINCT store_id)::int n FROM ${ident(t)}`))[0].n, 2, `${t} has rows of both stores`);
      }
      const s1Items = Number((await sql`SELECT COUNT(*) n FROM items WHERE store_id='S1'`)[0].n);
      assert.equal((await inStore(app, 'S1', (tx) => tx`UPDATE items SET name = name`)).count, s1Items, 'an UPDATE without WHERE touches S1 rows only');
      const s1Prices = Number((await sql`SELECT COUNT(*) n FROM price_history WHERE store_id='S1'`)[0].n);
      assert.equal((await inStore(app, 'S1', (tx) => tx`DELETE FROM price_history`)).count, s1Prices, 'a DELETE without WHERE touches S1 rows only');
      assert.equal(Number((await sql`SELECT COUNT(*) n FROM price_history WHERE store_id='S2'`)[0].n) > 0, true);
      const ins = await caught(inStore(app, 'S1', (tx) => tx`INSERT INTO origins (store_id, name) VALUES ('S2', 'مدسوس')`));
      assert.equal(ins?.code, '42501', 'a row of another store cannot be inserted');
      assert.match(ins.message, /row-level security/);
      assert.equal((await caught(inStore(app, 'S1', (tx) => tx`UPDATE suppliers SET store_id = 'S2'`)))?.code, '42501', 'nor moved to another store');
      assert.equal((await caught(inStore(app, null, (tx) => tx`INSERT INTO origins (store_id, name) VALUES ('S1', 'بلا سياق')`)))?.code, '42501', 'nor written without a context');
      assert.equal((await inStore(app, 'S1', (tx) => tx`INSERT INTO origins (store_id, name) VALUES ('S1', 'جديد') RETURNING store_id`))[0].store_id, 'S1', 'its own store can be written');
      // stores: the store itself
      assert.deepEqual((await inStore(app, 'S2', (tx) => tx`SELECT id FROM stores`)).map((r) => r.id), ['S2']);
      assert.equal((await inStore(app, 'S2', (tx) => tx`UPDATE stores SET name = name`)).count, 1);
      // payment_submissions: through its order
      for (const [o, s] of [['po-1', 'S1'], ['po-2', 'S2']]) {
        await sql`INSERT INTO payment_orders (id, store_id, kind, plan_id, period, amount_iqd, status, created_at, expires_at) VALUES (${o}, ${s}, 'subscribe', 'P0', 'month', 1, 'submitted', 1, 2)`;
        await sql`INSERT INTO payment_submissions (order_id, method, reference_no, paid_at, amount_claimed, proof_path, proof_mime, proof_hash, submitted_at) VALUES (${o}, 'card', ${'R-' + o}, 1, 1, 'p', 'image/png', ${'h-' + o}, 1)`;
      }
      assert.deepEqual((await inStore(app, 'S1', (tx) => tx`SELECT order_id FROM payment_submissions`)).map((r) => r.order_id), ['po-1']);
      assert.equal((await caught(inStore(app, 'S1', (tx) => tx`INSERT INTO payment_submissions (order_id, method, reference_no, paid_at, amount_claimed, proof_path, proof_mime, proof_hash, submitted_at) VALUES ('po-2', 'card', 'R-x', 1, 1, 'p', 'image/png', 'h-x', 1)`)))?.code, '42501', 'a submission for another store\'s order');
      // append-only stays: since 4.8b the application has no UPDATE or DELETE on these tables at all (42501); the triggers stay below
      await sql`INSERT INTO invoices (id, store_id, no, type, t, by, lines, total, pay, received) VALUES ('inv-1', 'S1', 'N1', 'sale', 1, 'م', '[]', 10, 'cash', 1)`;
      await sql`INSERT INTO invoice_lines (invoice_id, line_no, store_id, metal, wage, stamp, total) VALUES ('inv-1', 1, 'S1', 5, 3, 2, 10)`;
      for (const q of ['UPDATE invoice_lines SET total = 11', 'DELETE FROM invoice_lines', 'UPDATE invoices SET total = 11']) {
        assert.equal((await caught(inStore(app, 'S1', (tx) => tx.unsafe(q))))?.code, '42501', q);
      }
    } finally { await app.end({ timeout: 5 }); }
  });
});

test('production code through the PostgreSQL adapter as dhahab_app: an authenticated request reads its store and a sync push writes it, under RLS', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rls-app-'));
  try {
    await withDb(async ({ ha, client, sql }) => {
      await withStore('S1', () => U.mkUser(ha, 'S1', 'المالك', 'owner', 'owner-pass-1')); // set up as the superuser
      const call = async (app, method, p, { token, body } = {}) => {
        const raw = body === undefined ? '' : JSON.stringify(body);
        const req = { method, url: p, headers: token ? { authorization: 'Bearer ' + token } : {}, async *[Symbol.asyncIterator]() { if (raw) yield raw; } };
        let status, out;
        await new Promise((resolve) => { app(req, { writeHead(s) { status = s; }, end(b) { out = b; resolve(); } }); });
        return { status, body: JSON.parse(out) };
      };
      // the login's store lookup is cross-store (a SECURITY DEFINER function in PR 4.8): sign in through the superuser handle
      const lg = await call(createApp(ha, { uploadDir: dir, archiveDir: dir, googleClientId: '' }), 'POST', '/auth/login', { body: { store_id: 'S1', name: 'المالك', password: 'owner-pass-1' } });
      assert.equal(lg.status, 200, JSON.stringify(lg.body));
      const hApp = {}, appClient = client({ connection: { role: APP } });
      bindClient(hApp, appClient);
      assert.equal((await appClient.one('SELECT current_user AS u')).u, APP, 'the adapter really connects as dhahab_app');
      const app = createApp(hApp, { uploadDir: dir, archiveDir: dir, googleClientId: '' });
      const st = await call(app, 'GET', '/state', { token: lg.body.token });
      assert.equal(st.status, 200, JSON.stringify(st.body));
      assert.ok(st.body.items.length > 0 && st.body.items.every((i) => !i.store_id || i.store_id === 'S1'), 'the items of S1');
      const push = await call(app, 'POST', '/sync/push', { token: lg.body.token, body: { device: 'd', ops: [{ op_id: 'op-rls-1', type: 'origin.set', t: Date.now(), payload: { name: 'عراقي', active: false } }] } });
      assert.equal(push.status, 200, JSON.stringify(push.body));
      assert.equal(push.body.results[0].status, 'applied', JSON.stringify(push.body.results[0]));
      assert.deepEqual((await sql`SELECT store_id FROM ops WHERE op_id='op-rls-1'`).map((r) => r.store_id), ['S1']);
      assert.equal((await sql`SELECT active FROM origins WHERE store_id='S2' AND name='عراقي'`)[0].active, 1, 'S2 untouched');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('anon and authenticated (Supabase) keep no privilege on our tables, sequences or functions, also by default for later tables', async () => {
  const admin = postgres(URL_, { max: 1, onnotice: () => {} });
  const name = `t_rls_anon_${process.pid}`;
  try {
    for (const r of ['anon', 'authenticated']) {
      await admin.unsafe(`DO $$ BEGIN CREATE ROLE ${r} NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`);
    }
    await admin.unsafe(`CREATE DATABASE ${name}`);
    const sql = postgres(URL_, { database: name, max: 1, onnotice: () => {} });
    try {
      // what Supabase does for the public schema, before our migrations run
      for (const k of ['TABLES', 'SEQUENCES', 'FUNCTIONS']) await sql.unsafe(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ${k} TO anon, authenticated`);
      await sql.unsafe('GRANT USAGE ON SCHEMA public TO anon, authenticated');
      await migrate(sql);
      const leaks = await sql`
        SELECT c.relname, r.rolname FROM pg_class c CROSS JOIN (VALUES ('anon'), ('authenticated')) r(rolname)
        WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r', 'S')
          AND (CASE c.relkind WHEN 'r' THEN has_table_privilege(r.rolname, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               ELSE has_sequence_privilege(r.rolname, c.oid, 'USAGE,SELECT,UPDATE') END)`;
      assert.deepEqual([...leaks], [], 'no privilege on any table or sequence');
      const fns = await sql`SELECT p.proname, r.rolname FROM pg_proc p CROSS JOIN (VALUES ('anon'), ('authenticated')) r(rolname)
        WHERE p.pronamespace='public'::regnamespace AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')
          AND NOT has_function_privilege('public', p.oid, 'EXECUTE')`;
      assert.deepEqual([...fns], [], 'no EXECUTE granted to them beyond PUBLIC');
      await sql`CREATE TABLE later_table(a int)`;
      assert.equal((await sql`SELECT has_table_privilege('anon', 'public.later_table', 'SELECT') s`)[0].s, false, 'nor on a table the migration role creates later');
    } finally { await sql.end({ timeout: 5 }); }
  } finally {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end({ timeout: 5 });
  }
});

test('EXPLAIN (PERF-1): every store policy is served by an index led by the store column', async () => {
  await withDb(async ({ name }) => {
    const app = asApp(name);
    try {
      for (const t of TABLES) {
        const plan = await inStore(app, 'S1', async (tx) => {
          await tx.unsafe('SET LOCAL enable_seqscan = off');
          const q = t === 'payment_submissions' ? "SELECT * FROM payment_submissions WHERE order_id = 'po-1'" : `SELECT * FROM ${ident(t)}`;
          return (await tx.unsafe(`EXPLAIN ${q}`)).map((r) => r['QUERY PLAN']).join('\n');
        });
        assert.doesNotMatch(plan, /Seq Scan/, `${t}:\n${plan}`);
        const col = t === 'stores' ? 'id' : t === 'payment_submissions' ? 'order_id' : 'store_id';
        assert.match(plan, new RegExp(`Index Cond: \\(${col} = `), `${t}:\n${plan}`);
        if (t === 'payment_submissions') assert.match(plan, /Index Scan using \w+ on payment_orders o/, `the policy's order lookup uses an index:\n${plan}`);
      }
    } finally { await app.end({ timeout: 5 }); }
  });
});
