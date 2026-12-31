'use strict';
// lib/db/migrations/0022_function_acl.sql and docs/operations.md §11: every migration applied by a migrations user that is NOT a
// superuser, as on Supabase (its postgres: CREATEROLE, holds ADMIN only on the roles it created, PostgreSQL 16+), with the
// default privileges Supabase sets in public for anon and authenticated. Separate from `npm test` (the 412 stay untouched).
// Needs DATABASE_URL (a superuser: it creates two databases and a login role, all dropped at the end). What it proves:
//  1. with the two grants of §11 (SET on dhahab_definer, CREATE on public for dhahab_definer during the migrations) all apply;
//  2. every table, sequence, view and function in public, the schema and the default privileges end with the same owners and the
//     same privileges as after a superuser's run (role names of the two runners compared as one), so no REVOKE or GRANT of a
//     migration was skipped for want of ownership (0003's order left 45 definer functions open to PUBLIC before 0022);
//  3. PUBLIC executes no function in public, anon and authenticated hold no privilege on anything in it, nor on what the
//     migrations user or dhahab_definer creates there later.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const postgres = require('postgres').default;
const { migrate } = require('../lib/db/migrate.ts');

const URL_ = process.env.DATABASE_URL;
const OPTS = { max: 1, onnotice: () => {} };
const RUNNER = `t_facl_${process.pid}`;
const SU_DB = `t_facl_su_${process.pid}`, NS_DB = `t_facl_ns_${process.pid}`;
const PW = crypto.randomBytes(12).toString('hex');
const admin = postgres(URL_, OPTS);
let su, ns, nsDb, suName;

const nsUrl = () => { const u = new URL(URL_); u.username = RUNNER; u.password = PW; u.pathname = '/' + NS_DB; return u.toString(); };
// what Supabase does in public before our migrations run (anon and authenticated stand in for its roles)
const supabaseDefaults = async (sql) => {
  for (const k of ['TABLES', 'SEQUENCES', 'FUNCTIONS']) await sql.unsafe(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ${k} TO anon, authenticated`);
  await sql.unsafe('GRANT USAGE ON SCHEMA public TO anon, authenticated');
};

before(async () => {
  for (const r of ['anon', 'authenticated']) {
    await admin.unsafe(`DO $$ BEGIN CREATE ROLE ${r} NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`);
  }
  // the superuser's run: the reference, and it makes sure the cluster-wide roles of 0002 exist
  await admin.unsafe(`CREATE DATABASE ${SU_DB}`);
  su = postgres(URL_, { ...OPTS, database: SU_DB });
  suName = (await su`SELECT current_user AS u`)[0].u;
  await supabaseDefaults(su);
  await migrate(su);
  // the runner as Supabase's postgres is: not a superuser, CREATEROLE, owner of its database (so of public), and, as the creator
  // of the three roles, ADMIN on each without SET or INHERIT
  await admin.unsafe(`CREATE ROLE ${RUNNER} LOGIN PASSWORD '${PW}' NOSUPERUSER CREATEROLE NOCREATEDB NOBYPASSRLS`);
  for (const r of ['dhahab_migrator', 'dhahab_app', 'dhahab_definer']) await admin.unsafe(`GRANT ${r} TO ${RUNNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  await admin.unsafe(`CREATE DATABASE ${NS_DB} OWNER ${RUNNER}`);
  nsDb = postgres(URL_, { ...OPTS, database: NS_DB }); // a superuser in the runner's database, for the checks only
  ns = postgres(nsUrl(), OPTS);
  await supabaseDefaults(ns);
  // docs/operations.md §11, as scripts/supabase-test-run.mjs runs it
  await ns.unsafe('GRANT dhahab_definer TO CURRENT_USER WITH INHERIT FALSE, SET TRUE');
  await ns.unsafe('GRANT CREATE ON SCHEMA public TO dhahab_definer');
  try { await migrate(ns); } finally { await ns.unsafe('REVOKE CREATE ON SCHEMA public FROM dhahab_definer'); }
});

after(async () => {
  for (const c of [su, ns, nsDb]) if (c) await c.end({ timeout: 5 });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${SU_DB} WITH (FORCE)`);
  await admin.unsafe(`DROP DATABASE IF EXISTS ${NS_DB} WITH (FORCE)`);
  await admin.unsafe(`DROP ROLE IF EXISTS ${RUNNER}`);
  await admin.end({ timeout: 5 });
});

// owners and privileges of everything in public, one row per object and privilege, the runner's name as RUNNER
async function acls(sql, runner) {
  const rows = await sql`
    WITH o AS (
      SELECT 'rel ' || c.relkind::text || ' ' || c.relname AS obj, c.relowner AS owner,
             coalesce(c.relacl, acldefault((CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END)::"char", c.relowner)) AS acl
        FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'S', 'v', 'm')
      UNION ALL
      SELECT 'fn ' || p.oid::regprocedure::text, p.proowner, coalesce(p.proacl, acldefault('f'::"char", p.proowner))
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      UNION ALL
      SELECT 'schema public', n.nspowner, coalesce(n.nspacl, acldefault('n'::"char", n.nspowner)) FROM pg_namespace n WHERE n.nspname = 'public'
      UNION ALL
      SELECT 'default ' || d.defaclobjtype::text || ' ' || coalesce(d.defaclnamespace::regnamespace::text, '*'), d.defaclrole, d.defaclacl
        FROM pg_default_acl d)
    SELECT o.obj, pg_get_userbyid(o.owner) AS owner, pg_get_userbyid(a.grantor) AS grantor,
           CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee, a.privilege_type AS priv, a.is_grantable AS g
      FROM o LEFT JOIN LATERAL aclexplode(o.acl) a ON true`;
  const name = (x) => (x === runner ? 'RUNNER' : x);
  return rows.map((r) => [r.obj, name(r.owner), name(r.grantor), name(r.grantee), r.priv, r.g].join(' | ')).sort();
}

test('a migrations user that is not a superuser ends with the owners and privileges of a superuser\'s run', async () => {
  const want = await acls(su, suName), got = await acls(nsDb, RUNNER);
  assert.ok(want.some((l) => l.startsWith('fn dhahab_login_stores(text) | dhahab_definer')), 'the definer functions are compared');
  assert.deepEqual(got.filter((l) => !want.includes(l)), [], 'nothing beyond the superuser\'s run');
  assert.deepEqual(want.filter((l) => !got.includes(l)), [], 'nothing missing');
});

for (const [who, db] of [['the non-superuser\'s', () => nsDb], ['the superuser\'s', () => su]]) {
  test(`${who} database: PUBLIC executes no function in public; anon and authenticated hold nothing there, now or later`, async () => {
    const sql = db();
    const pub = await sql`SELECT p.oid::regprocedure::text AS f FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND has_function_privilege('public', p.oid, 'EXECUTE')`;
    assert.deepEqual(pub.map((r) => r.f), [], 'PUBLIC');
    const rel = await sql`SELECT c.relname, r.rolname FROM pg_class c CROSS JOIN (VALUES ('anon'), ('authenticated')) r(rolname)
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'S', 'v', 'm')
        AND (CASE c.relkind WHEN 'S' THEN has_sequence_privilege(r.rolname, c.oid, 'USAGE,SELECT,UPDATE')
             ELSE has_table_privilege(r.rolname, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') END)`;
    assert.deepEqual([...rel], [], 'tables and sequences');
    const fns = await sql`SELECT p.oid::regprocedure::text AS f, r.rolname FROM pg_proc p CROSS JOIN (VALUES ('anon'), ('authenticated')) r(rolname)
      WHERE p.pronamespace = 'public'::regnamespace AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')`;
    assert.deepEqual([...fns], [], 'functions');
  });
}

test('later objects in public: nothing for anon or authenticated from the migrations user, nothing for anyone from dhahab_definer', async () => {
  const ROLLBACK = new Error('rollback');
  await assert.rejects(nsDb.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL ROLE ${RUNNER}`);
    await tx.unsafe('CREATE TABLE later_t(a serial)');
    await tx.unsafe('CREATE FUNCTION later_f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$');
    await tx.unsafe('GRANT CREATE ON SCHEMA public TO dhahab_definer');
    await tx.unsafe('SET LOCAL ROLE dhahab_definer');
    await tx.unsafe('CREATE FUNCTION later_d() RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$');
    await tx.unsafe('RESET ROLE');
    const [r] = await tx`SELECT has_table_privilege('anon', 'public.later_t', 'SELECT') t,
      has_sequence_privilege('authenticated', 'public.later_t_a_seq', 'USAGE') s,
      has_function_privilege('anon', 'public.later_f()', 'EXECUTE') = has_function_privilege('public', 'public.later_f()', 'EXECUTE') f,
      has_function_privilege('anon', 'public.later_d()', 'EXECUTE') d, has_function_privilege('public', 'public.later_d()', 'EXECUTE') dp`;
    // a function of the migrations user still gets PUBLIC's EXECUTE (PostgreSQL's default, global): each migration revokes it,
    // and the first test of this file catches one that does not
    assert.deepEqual({ ...r }, { t: false, s: false, f: true, d: false, dp: false });
    throw ROLLBACK;
  }), (e) => e === ROLLBACK);
});
