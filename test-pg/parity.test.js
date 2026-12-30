'use strict';
// M1.2b batch 2, PR F: SQLite/PostgreSQL parity of the production SQL, for the differences the 375 tests of `npm test`
// do not catch when they run on PostgreSQL through the bridge (PR E). Separate from `npm test`; needs DATABASE_URL.
// - result columns: every production statement (test-pg/lib/sql-scan.js) is prepared on SQLite (db.js schema) and
//   described on PostgreSQL (lib/db/migrations, through the adapter's translateSql) without running it, and the column
//   names must match. The only accepted difference is an unnamed `SELECT 1` (`1` on SQLite, `?column?` on PostgreSQL),
//   whose readers only test that a row exists. A `seq` key that only PostgreSQL returns fails here.
// - NULL ordering: SQLite sorts NULL first ascending and last descending, PostgreSQL the opposite; an ORDER BY on a
//   nullable column must say NULLS FIRST/LAST.
// - a non-integer bound to a BIGINT amount column fails closed on PostgreSQL (22P02); nothing is rounded (decision 36(8)).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const postgres = require('postgres').default;
const { migrate } = require('../lib/db/migrate.ts');
const { createPostgresClient, translateSql } = require('../lib/db/adapters/postgres.ts');
const dbjs = require('../db.js');
const { productionStatements } = require('./lib/sql-scan.js');

const URL_ = process.env.DATABASE_URL;
const NAME = `t_parity_${process.pid}`;
let admin;
let raw;
let client;
let lite;

before(async () => {
  admin = postgres(URL_, { max: 1, onnotice: () => {} });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE ${NAME}`);
  raw = postgres(URL_, { database: NAME, max: 1, onnotice: () => {} });
  await migrate(raw);
  client = createPostgresClient(URL_, { database: NAME, max: 1, onnotice: () => {} }, { allowContextFree: true }); // the test sends SQL text itself (PR 4.10)
  lite = await dbjs.open(':memory:');
});
after(async () => {
  if (client) await client.end({ timeout: 5 });
  if (raw) await raw.end({ timeout: 5 });
  if (admin) {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
    await admin.end({ timeout: 5 });
  }
});

const flat = (sql) => sql.replace(/\s+/g, ' ').trim();
// Application statements only: lib/ infrastructure (lib/db: the adapters and the migration runner, each written for one database) is
// left out; lib/domain/ is application code (M1.4.0: the domain modules move there from the root), so its statements are in.
const { isLibInfra } = require('./lib/caller-site.cjs');
const appStatements = () => productionStatements().filter((s) => !isLibInfra(s.file));

/** Result column names of one statement on both databases; the PostgreSQL names as the adapter returns them. */
async function columnsOf(sql) {
  const sqlite = lite.prepare(sql).columns().map((c) => c.name);
  const tr = translateSql(sql);
  const described = await raw.unsafe(tr.text).describe();
  const pg = (described.columns || []).map((c) => (tr.audit && c.name === 'actor' ? 'user' : c.name)); // the adapter's key rename
  return { sqlite, pg };
}

// Statements the scanner cannot rebuild into valid SQL (a template fragment it does not see) or that exist for one
// database only. Their columns were checked by reading the code (PR F audit): none returns `seq`.
const NOT_DESCRIBED = [
  ['lib/api/admin.ts', 'SELECT id,t,admin_name,role,action,store_id,target,before,after,reason,ip FROM platform_audit'], // WHERE built from `where`
  ['db.js', "SELECT sql FROM sqlite_master WHERE type='table' AND name='items'"], // SQLite-only legacy migration
  ['db.js', 'INSERT INTO items('], // legacy migration, column list built at run time
  ['db.js', "SELECT sql FROM sqlite_master WHERE type='table' AND name='users'"], // BM.2: SQLite-only rebuild of users (widenRoles)
  ['lib/domain/backups.ts', "SELECT type,name,tbl_name,sql FROM sqlite_master"], // BK.3: SQLite-only schema of a backup before a restore (the restore is SQLite-only)
  ['db.js', 'INSERT INTO users_new('], // BM.2: the same rebuild, column list built at run time
  ['lib/api/routes/customers.ts', 'SELECT id,name,phone FROM customers WHERE store_id=? AND active=1 AND id IN('], // IN list built at run time
  ['lib/api/routes/customers.ts', 'SELECT COUNT(*) n FROM customers WHERE store_id=? AND active=1 AND id IN('], // M1.6.12: the same IN list; one column n
  ['lib/api/public.ts', 'SELECT * FROM items WHERE store_id=? AND status'], // items has no seq column
  ['lib/api/routes/sync.ts', 'SELECT id,name,phone,id_no,notes,active,created_at,(id_image IS NOT NULL) AS has_img'], // `,token` joined at run time
  ['lib/domain/export.ts', 'SELECT 0 FROM 0 WHERE 0 0 ORDER BY 0 0'], // P3-S.3: table, columns and order from SPEC; each table's columns on both databases in export-data(-pg).test.js
];
// P3-S.3: statements built from a table of specs, whose ORDER BY is all placeholders. Checked by hand: export-data-pg.test.js proves on
// PostgreSQL that every column of each table's key or order is NOT NULL, so no NULLS clause is needed.
const DYNAMIC_ORDER = (s) => s.file === 'lib/domain/export.ts' && flat(s.sql).startsWith('SELECT 0 FROM 0 WHERE 0 0 ORDER BY 0 0');

test('parity: every production statement returns the same column names on SQLite and PostgreSQL (no extra seq key)', async (t) => {
  const selectOne = [];
  const mismatch = [];
  const failed = [];
  const statements = appStatements();
  for (const s of statements) {
    let cols;
    try {
      cols = await columnsOf(s.sql);
    } catch (e) {
      failed.push({ file: s.file, sql: flat(s.sql), why: `${s.file}:${s.line}: ${flat(s.sql).slice(0, 90)} (${e.code || ''} ${e.message.slice(0, 60)})` });
      continue;
    }
    if (JSON.stringify(cols.sqlite) === JSON.stringify(cols.pg)) continue;
    if (/^SELECT 1 FROM\b/i.test(flat(s.sql)) && cols.sqlite.join() === '1' && cols.pg.join() === '?column?') {
      selectOne.push(`${s.file}:${s.line}`);
      continue;
    }
    mismatch.push(`${s.file}:${s.line}: SQLite ${JSON.stringify(cols.sqlite)} PostgreSQL ${JSON.stringify(cols.pg)}`);
  }
  t.diagnostic(`${statements.length} statements, ${selectOne.length} unnamed SELECT 1 (existence checks)`);
  assert.deepEqual(mismatch, []);
  const notDescribed = failed.filter((f) => !NOT_DESCRIBED.some(([file, start]) => f.file === file && f.sql.startsWith(start))).map((f) => f.why);
  assert.deepEqual(notDescribed, [], 'a statement that cannot be described on both databases must be checked by hand and listed');
  assert.equal(failed.length, NOT_DESCRIBED.length, `every NOT_DESCRIBED entry still exists:\n${failed.map((f) => f.why).join('\n')}`);
  assert.ok(statements.length - failed.length > 300 && selectOne.length > 0, 'not vacuous');
});

test('parity: the column check is not vacuous: SELECT * on users would add seq, an audit statement maps actor back to user', async () => {
  assert.deepEqual(await columnsOf('SELECT * FROM users WHERE id=?').then((c) => c.pg.filter((n) => !c.sqlite.includes(n))), ['seq']);
  const audit = await columnsOf('SELECT t,user,det FROM audit WHERE store_id=?');
  assert.deepEqual(audit, { sqlite: ['t', 'user', 'det'], pg: ['t', 'user', 'det'] });
});

test('parity: a quoted "audit" reads and writes actor on PostgreSQL and returns the user key, as on SQLite', async () => {
  await client.run("INSERT INTO stores(id,name,created_at) VALUES('s_q','q',1)");
  await client.run('INSERT INTO "audit"(store_id,t,type,user,det,prev,hash) VALUES(?,?,?,?,?,?,?)', ['s_q', 1, 'x', 'أحمد', 'd', 'p', 'h']);
  assert.deepEqual((await client.all('SELECT t,user,det FROM "audit" WHERE store_id=? AND user=?', ['s_q', 'أحمد'])).map((r) => ({ ...r })), [{ t: 1, user: 'أحمد', det: 'd' }]);
  lite.prepare("INSERT INTO stores(id,name,created_at) VALUES('s_q','q',1)").run();
  lite.prepare('INSERT INTO "audit"(store_id,t,type,user,det,prev,hash) VALUES(?,?,?,?,?,?,?)').run('s_q', 1, 'x', 'أحمد', 'd', 'p', 'h');
  assert.deepEqual(lite.prepare('SELECT t,user,det FROM "audit" WHERE store_id=? AND user=?').all('s_q', 'أحمد').map((r) => ({ ...r })), [{ t: 1, user: 'أحمد', det: 'd' }]);
});

// ---------------------------------------------------------------- ORDER BY and NULL

const NULLABLE_SQL = `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND is_nullable = 'YES'`;
const KEYWORDS = new Set(['where', 'on', 'join', 'left', 'inner', 'order', 'group', 'limit', 'and', 'using', 'set', 'values']);

/** Simple ORDER BY terms of a statement: { table|null, alias|null, column, dir, nulls|null }, or { expr } when not a plain column. */
function orderTerms(sql) {
  const text = translateSql(sql).text;
  const at = text.search(/\bORDER BY\b/i);
  if (at === -1) return [];
  const clause = text.slice(at + 8).split(/\b(?:LIMIT|OFFSET)\b/i)[0];
  const aliases = new Map();
  const tables = [];
  for (const m of text.matchAll(/\b(?:FROM|JOIN)\s+([a-z_]+)(?:\s+(?:AS\s+)?([a-z_]+))?/gi)) {
    tables.push(m[1].toLowerCase());
    if (m[2] && !KEYWORDS.has(m[2].toLowerCase())) aliases.set(m[2].toLowerCase(), m[1].toLowerCase());
  }
  return clause.split(',').map((term) => {
    const m = /^\s*(?:([a-z_]+)\.)?([a-z_]+)(?:\s+(ASC|DESC))?(?:\s+NULLS\s+(FIRST|LAST))?\s*$/i.exec(term);
    if (!m) return { expr: term.trim() };
    const alias = m[1] ? m[1].toLowerCase() : null;
    return { tables: alias ? [aliases.get(alias) || alias] : tables, column: m[2].toLowerCase(), dir: (m[3] || 'ASC').toUpperCase(), nulls: m[4] ? m[4].toUpperCase() : null };
  });
}

test('parity: every production ORDER BY on a nullable column says NULLS FIRST (ascending) or NULLS LAST (descending)', async (t) => {
  const nullable = new Set((await raw.unsafe(NULLABLE_SQL)).map((r) => `${r.table_name}.${r.column_name}`));
  const offenders = [];
  const odd = [];
  const covered = [];
  for (const s of appStatements().filter((x) => !DYNAMIC_ORDER(x))) {
    for (const term of orderTerms(s.sql)) {
      if (term.expr) { odd.push(`${s.file}:${s.line}: ${term.expr}`); continue; }
      const hit = term.tables.filter((tb) => nullable.has(`${tb}.${term.column}`));
      if (!hit.length) continue;
      const want = term.dir === 'ASC' ? 'FIRST' : 'LAST'; // where SQLite puts NULL
      if (term.nulls !== want) offenders.push(`${s.file}:${s.line}: ${hit[0]}.${term.column} ${term.dir} ${term.nulls ? 'NULLS ' + term.nulls : '(no NULLS)'}`);
      else covered.push(`${s.file}:${s.line}: ${hit[0]}.${term.column} ${term.dir} NULLS ${term.nulls}`);
    }
  }
  for (const c of covered) t.diagnostic(c);
  assert.deepEqual(odd, [], 'an ORDER BY term that is not a plain column must be checked by hand');
  assert.deepEqual(offenders, []);
  assert.ok(covered.some((c) => c.split(':')[0] === 'lib/api/public.ts' && c.includes('items.added_at DESC NULLS LAST')), 'not vacuous');
});

test('parity: the public catalogue (routes.js, items by added_at DESC) returns the SQLite order on PostgreSQL with NULL and tied rows', async () => {
  const sql = appStatements().find((s) => s.file === 'lib/api/public.ts' && /FROM items WHERE store_id=\? AND pub=1/.test(flat(s.sql))).sql;
  const added = [null, 5, 9, null, 5, 1];
  await client.run("INSERT INTO stores(id,name,created_at) VALUES('s_ord','ord',1)");
  lite.prepare("INSERT INTO stores(id,name,created_at) VALUES('s_ord','ord',1)").run();
  for (const [i, a] of added.entries()) {
    const row = [`it${i}`, 's_ord', `n${i}`, 1, 21, 'تركي', 1, a];
    const ins = "INSERT INTO items(id,store_id,name,w,k,origin,status,pub,updated_at,added_at) VALUES(?,?,?,?,?,?,'جديد',1,?,?)";
    await client.run(ins, row);
    lite.prepare(ins).run(...row);
  }
  const onPg = (await client.all(sql, ['s_ord'])).map((r) => r.added_at);
  const onSqlite = lite.prepare(sql).all('s_ord').map((r) => r.added_at);
  assert.deepEqual(onSqlite, [9, 5, 5, 1, null, null], 'SQLite: NULL last when descending');
  assert.deepEqual(onPg, onSqlite);
});

// ---------------------------------------------------------------- non-integer into BIGINT

test('parity: a non-integer amount bound to a BIGINT column fails closed on PostgreSQL (22P02); nothing is stored or rounded', async () => {
  const sql = appStatements().find((s) => s.file === 'lib/domain/ext.ts' && flat(s.sql).startsWith('INSERT INTO supplier_payments(')).sql;
  await client.run("INSERT INTO stores(id,name,created_at) VALUES('s_amt','amt',1)");
  await client.run("INSERT INTO suppliers(id,store_id,name) VALUES('sp1','s_amt','مورد')");
  const err = await client.run(sql, ['p1', 's_amt', 'sp1', 1, 1500.5, '', 'u']).then(() => null, (e) => e);
  assert.ok(err, 'expected a rejection');
  assert.equal(err.code, '22P02', err.message);
  assert.deepEqual([...(await raw`SELECT id FROM supplier_payments WHERE store_id='s_amt'`)], []);
  await client.run(sql, ['p2', 's_amt', 'sp1', 1, 1500, '', 'u']); // the integer boundary next to it is stored as is
  assert.deepEqual((await raw`SELECT amount::text AS a FROM supplier_payments WHERE store_id='s_amt'`).map((r) => r.a), ['1500']);
  // SQLite keeps the fraction (a REAL in an INTEGER column): the reason the difference is pinned, not hidden.
  lite.prepare("INSERT INTO stores(id,name,created_at) VALUES('s_amt','amt',1)").run();
  lite.prepare("INSERT INTO suppliers(id,store_id,name) VALUES('sp1','s_amt','مورد')").run();
  lite.prepare(sql).run('p1', 's_amt', 'sp1', 1, 1500.5, '', 'u');
  assert.equal(lite.prepare("SELECT amount FROM supplier_payments WHERE id='p1'").get().amount, 1500.5);
});

test('parity: a non-integer bound to a BIGINT comparison or LIMIT fails on PostgreSQL too (read paths, recorded not fixed)', async () => {
  const sql = appStatements().find((s) => s.file === 'lib/api/routes/sync.ts' && flat(s.sql).startsWith('SELECT cursor,entity,data FROM changes')).sql;
  const err = await client.all(sql, ['s_amt', 1.5]).then(() => null, (e) => e);
  assert.equal(err && err.code, '22P02', err && err.message);
  const lim = await client.all('SELECT id FROM suppliers LIMIT ?', [2.5]).then(() => null, (e) => e);
  assert.equal(lim && lim.code, '22P02', lim && lim.message);
  assert.deepEqual(lite.prepare(sql).all('s_amt', 1.5), [], 'SQLite compares the REAL and returns rows');
});
