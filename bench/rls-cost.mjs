// PERF-5, part measured in M1.2b batch 4 PR 4.10 (docs/migration-plan.md 4.12): the cost of RLS (SEC-2) and of the store-context
// wrap ((س1): a root statement in a store context runs in a short transaction whose first statement is set_config), measured locally
// through the production PostgreSQL adapter. Outside `npm test` and `npm run test:pg`: run it by hand.
//   DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres node --disable-warning=ExperimentalWarning bench/rls-cost.mjs [iterations]
// It creates a scratch database (dropped at the end), migrates it, seeds two stores with 25,000 invoices and 5,000 items each
// (50,000 invoices in all), and times five statements three ways:
//   owner      the table owner, no RLS, no store context (the cost floor);
//   app root   dhahab_app under RLS, each statement on its own in withStore (the adapter wraps it: BEGIN, set_config, statement, COMMIT);
//   app tx     dhahab_app under RLS, the same statements inside one transaction in withStore (set_config once, as a request does).
// Prints the median and p95 per statement in ms. Local numbers only: Supabase adds a network round trip per statement, so the root
// wrap costs more there (to measure on the Supabase test project before production).
// --schema: the scratch is a schema in the database DATABASE_URL names, not a database of its own, for a server where the user may
// not CREATE DATABASE (Supabase). The migrations run there as they are, with the schema name in place of «public» in their two
// schema-bound forms («SCHEMA public» and «pg_catalog, public»); the roles are the cluster's own. Dropped at the end (DROP SCHEMA
// … CASCADE, which fires no row trigger). Every connection checks current_schema() first, so a pooler that drops the startup
// parameter fails loudly instead of measuring public.
//   DATABASE_URL=… node --disable-warning=ExperimentalWarning bench/rls-cost.mjs [iterations] [--schema]
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { migrate, MIGRATIONS_DIR } from '../lib/db/migrate.ts';
import { createPostgresClient } from '../lib/db/adapters/postgres.ts';
import { withStore } from '../lib/db/store-context.ts';

const URL_ = process.env.DATABASE_URL;
if (!URL_) { console.error('bench/rls-cost.mjs needs DATABASE_URL'); process.exit(1); }
const args = process.argv.slice(2);
const SCHEMA = args.includes('--schema');
const N = Number(args.find((a) => /^\d+$/.test(a)) || 300);
const NAME = `bench_rls_${randomBytes(3).toString('hex')}`;
const admin = postgres(URL_, { max: 1, onnotice: () => {} });
let dir; // --schema: the migrations with the scratch schema's name
if (SCHEMA) {
  await admin.unsafe(`CREATE SCHEMA ${NAME}`);
  // a migrations user that is not a superuser (Supabase): the definer functions' new owner needs CREATE on their schema, and the
  // user needs SET on dhahab_definer (docs/operations.md §11). Both go with the schema at the end.
  if ((await admin`SELECT 1 FROM pg_roles WHERE rolname = 'dhahab_definer'`).length) await admin.unsafe(`GRANT CREATE ON SCHEMA ${NAME} TO dhahab_definer`);
  dir = mkdtempSync(join(tmpdir(), 'bench-mig-'));
  for (const f of readdirSync(MIGRATIONS_DIR).filter((x) => x.endsWith('.sql'))) {
    writeFileSync(join(dir, f), readFileSync(join(MIGRATIONS_DIR, f), 'utf8').replace(/\bSCHEMA public\b/g, 'SCHEMA ' + NAME).replace(/\bpg_catalog, public\b/g, 'pg_catalog, ' + NAME).replace(/'public'::regnamespace/g, `'${NAME}'::regnamespace`));
  }
} else await admin.unsafe(`CREATE DATABASE ${NAME}`);
const where = SCHEMA ? { connection: { search_path: NAME } } : { database: NAME };
const sql = postgres(URL_, { ...where, max: 1, onnotice: () => {} });
const opts = { ...where, max: 4, onnotice: () => {} };
const owner = createPostgresClient(URL_, opts, { allowContextFree: true });
// BENCH_APP_URL: a login role that is a member of dhahab_app (dhahab_server on Supabase), where the user of DATABASE_URL may not
// SET ROLE dhahab_app (not a superuser); without it, DATABASE_URL's user with role=dhahab_app, as before
const APP_URL = process.env.BENCH_APP_URL;
const app = APP_URL ? createPostgresClient(APP_URL, { ...opts, ...(SCHEMA ? { connection: { search_path: NAME } } : {}) })
  : createPostgresClient(URL_, { ...opts, connection: { ...(SCHEMA ? { search_path: NAME } : {}), role: 'dhahab_app' } });
try {
  if (SCHEMA) {
    const [{ s }] = await sql`SELECT current_schema() AS s`;
    if (s !== NAME) throw new Error('the scratch schema is not the search_path (a pooler dropped the startup parameter?)');
  }
  await migrate(sql, dir ? { dir } : {});
  if (SCHEMA) for (const c of [owner, app]) {
    const [{ s }] = await withStore('B1', () => c.all('SELECT current_schema() AS s', []));
    if (s !== NAME) throw new Error('a pooled connection is not in the scratch schema');
  }
  const DAY = 86_400_000, T0 = Date.UTC(2026, 0, 1);
  for (const s of ['B1', 'B2']) {
    await sql`INSERT INTO stores (id, name, created_at) VALUES (${s}, ${'محل ' + s}, 1)`;
    await sql.unsafe(`INSERT INTO items (id, store_id, name, w, k, origin, status, updated_at)
      SELECT 'it' || g, '${s}', 'قطعة ' || g, 2 + (g % 7), 21, 'عراقي', CASE WHEN g % 5 = 0 THEN 'مباع' ELSE 'جديد' END, 1 FROM generate_series(1, 5000) g`);
    await sql.unsafe(`INSERT INTO invoices (id, store_id, no, type, t, by, lines, total, pay, received)
      SELECT 'inv' || g, '${s}', 'S-' || g, 'sale', ${T0} + (g::bigint * 3600000), 'م', '[]', 100000 + g, 'cash', 1 FROM generate_series(1, 25000) g`);
  }
  await sql`ANALYZE`;
  const day = T0 + 400 * DAY;
  const CASES = [
    ['item by id', 'SELECT * FROM items WHERE store_id=? AND id=?', () => ['B1', 'it' + (1 + Math.floor(Math.random() * 5000))]],
    ['items in stock (/state)', "SELECT * FROM items WHERE store_id=? AND status IN ('جديد','كسر') ORDER BY added_at NULLS FIRST, id", () => ['B1']],
    ['invoices of a day', 'SELECT * FROM invoices WHERE store_id=? AND t>=? AND t<? ORDER BY t, id', () => ['B1', day, day + DAY]],
    ['invoice count', 'SELECT COUNT(*) n FROM invoices WHERE store_id=?', () => ['B1']],
    ['price insert', "INSERT INTO price_history (store_id, t, k, price, by) VALUES (?, ?, 21, 100000, 'م')", () => ['B1', Date.now()]],
  ];
  const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
  const time = async (run) => { const out = []; for (let i = 0; i < N; i++) { const t = process.hrtime.bigint(); await run(); out.push(Number(process.hrtime.bigint() - t) / 1e6); } return out; };
  const rows = [];
  for (const [label, text, args] of CASES) {
    const how = text.startsWith('INSERT') ? 'run' : 'all';
    await owner[how](text, args()); // warm up
    const o = await time(() => owner[how](text, args()));
    const r = await time(() => withStore('B1', () => app[how](text, args())));
    const tx = await withStore('B1', () => app.tx(async (t) => time(() => t[how](text, args()))));
    rows.push({ label, owner: o, root: r, tx });
  }
  const f = (x) => x.toFixed(3).padStart(8);
  console.log(`PERF-5 RLS cost, ${SCHEMA ? 'scratch schema' : 'scratch database'}, ${N} iterations each, 2 stores x 25,000 invoices and 5,000 items; ms median / p95`);
  console.log(`${'statement'.padEnd(26)} ${'owner'.padStart(17)} ${'app root (wrap)'.padStart(19)} ${'app in one tx'.padStart(19)}`);
  for (const { label, owner: o, root: r, tx } of rows) {
    console.log(`${label.padEnd(26)} ${f(pct(o, 0.5))}/${f(pct(o, 0.95))} ${f(pct(r, 0.5))}/${f(pct(r, 0.95))} ${f(pct(tx, 0.5))}/${f(pct(tx, 0.95))}`);
  }
} finally {
  await owner.end({ timeout: 5 }); await app.end({ timeout: 5 }); await sql.end({ timeout: 5 });
  if (SCHEMA) { await admin.unsafe(`DROP SCHEMA ${NAME} CASCADE`); rmSync(dir, { recursive: true, force: true }); }
  else await admin.unsafe(`DROP DATABASE ${NAME} WITH (FORCE)`);
  await admin.end({ timeout: 5 });
}
