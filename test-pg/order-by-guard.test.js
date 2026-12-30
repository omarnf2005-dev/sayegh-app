'use strict';
// M1.2b-H2: deterministic ORDER BY on every multi-row production SELECT.
// SQLite returns rows in implicit rowid order; PostgreSQL gives no order at all (heap order changes after an UPDATE), so a list
// statement without ORDER BY can reorder on PostgreSQL. This guard reuses the statement enumeration of parity.test.js
// (test-pg/lib/sql-scan.js) and fails when a production SELECT that returns many rows has no top-level ORDER BY and is not in
// the written allowlist below. Separate from `npm test`; needs DATABASE_URL (nullability comes from the migrated schema).
// Statements assembled by `+` concatenation are read as one expression (the later string pieces are joined to the first).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// the file whose local q() wrapper reads with .all, by repository path (M1.4.0; lib/domain/analytics.ts after M1.4.1)
const ANALYTICS = new Set(['analytics.js', 'lib/domain/analytics.ts']);
const postgres = require('postgres').default;
const { migrate } = require('../lib/db/migrate.ts');
const { createPostgresClient, translateSql } = require('../lib/db/adapters/postgres.ts');
const dbjs = require('../db.js');
const { productionFiles, literals, ROOT } = require('./lib/sql-scan.js');
const { mask } = require('./lib/raw-call-scan.js');

const URL_ = process.env.DATABASE_URL;
const NAME = `t_orderguard_${process.pid}`;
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
const DML_START = /^\s*(SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE)\b/i;
const SELECT_START = /^\s*(SELECT|WITH)\b/i;

/** True when the SQL text has an ORDER BY outside every parenthesis and string. */
function hasTopLevelOrderBy(sql) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"') quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && /^ORDER\s+BY\b/i.test(sql.slice(i)) && (i === 0 || /\W/.test(sql[i - 1]))) return true;
  }
  return false;
}

/**
 * End (exclusive) of the expression that starts at `from` in `code` (the source masked by raw-call-scan.js mask(): comments,
 * strings, template text and regex literals are blanks, the code inside `${...}` is kept): the first `,` or `;` outside every
 * bracket pair, or the first closing bracket with no opener after `from`. A `;` inside a string no longer cuts a statement either.
 */
function exprEnd(code, from) {
  let depth = 0;
  for (let i = from; i < code.length; i++) {
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return i; depth--; }
    else if ((c === ',' || c === ';') && depth === 0) return i;
  }
  return code.length;
}

/**
 * Every SELECT/WITH string of one source file with: kind (how its rows are read: 'all' many rows, 'one' a single row or a write,
 * 'unknown' no call found next to it, i.e. a constant used elsewhere) and the SQL text assembled across `+` concatenation
 * (the later string pieces up to the call, never another statement, and never past the end of the expression the string is
 * written in: a later argument of the same call, such as the role list ['owner'] of R(...), is not SQL; 3a PR 9).
 */
function selectsOf(file, src = fs.readFileSync(file, 'utf8')) {
  const out = [];
  const lits = literals(src);
  const code = mask(src).masked;
  for (const lit of lits) {
    if (!SELECT_START.test(lit.text)) continue;
    const before = src.slice(Math.max(0, lit.start - 60), lit.start);
    const clientCall = /\.(all|one|get|run)\(\s*$/.exec(before);
    let end = src.length;
    const semi = code.indexOf(';', lit.start); // masked: a ; inside a string or a comment is not the end of the statement
    if (semi !== -1) end = Math.min(end, semi);
    const tail = src.slice(lit.start, end);
    const chain = /\)\s*\.(all|get|run|iterate)\(/.exec(tail);
    let kind = 'unknown';
    // analytics.js loads through a local `q(sql, ...args)` wrapper over `.all` and ops.js `priceRow` through one over `.one`
    // (by repository path, M1.4.0: analytics.js today, lib/domain/analytics.ts after M1.4.1)
    const wrapper = /\bq\(\s*$/.test(before) ? (ANALYTICS.has(relOf(file)) ? 'all' : 'one') : null;
    // lockRows(tx, sql, params) (lib/db/store-lock.ts, 3b PR 11) reads with `.all` and locks the rows it returns
    const lockCall = /\blockRows\(\s*\w+\s*,\s*$/.test(before);
    // cross / scopedOrCross(c, 'one'|'all', 'dhahab_fn', [args], sql, params) (lib/db/cross-store.ts, PR 4.8): the SQLite statement, read as its how
    const crossCall = /\b(?:cross|scopedOrCross)\(\s*[^,'"()]*(?:\([^()]*\))?\s*,\s*'(one|all)'\s*,\s*'dhahab_\w+'\s*,\s*\[(?:[^\[\]]|\[[^\]]*\])*\]\s*,\s*$/.exec(src.slice(Math.max(0, lit.start - 200), lit.start));
    if (wrapper) kind = wrapper;
    else if (lockCall) kind = 'all';
    else if (crossCall) kind = crossCall[1];
    else if (clientCall) kind = clientCall[1] === 'all' ? 'all' : 'one';
    else if (chain) kind = chain[1] === 'all' || chain[1] === 'iterate' ? 'all' : 'one';
    const head = src.slice(lit.start, exprEnd(code, lit.start));
    const pieces = [];
    for (const l of literals(head)) {
      if (pieces.length && DML_START.test(l.text)) break;
      pieces.push(l.text);
    }
    out.push({ file: path.relative(ROOT, file), line: lit.line, kind, sql: pieces.join(' '), pieces });
  }
  return out;
}
const x_piece = (s) => s.pieces.find((p) => hasTopLevelOrderBy(p)) || s.sql;
// lib/ infrastructure (lib/db) is left out; lib/domain/ is application code (M1.4.0), so its statements are in
const { isLibInfra } = require('./lib/caller-site.cjs');
const relOf = (f) => path.relative(ROOT, f).split(path.sep).join('/');
const allSelects = () => productionFiles().filter((f) => !isLibInfra(relOf(f))).flatMap((f) => selectsOf(f));

// Multi-row SELECTs that need no ORDER BY, or that the scanner cannot classify. Every entry needs a written reason.
const ALLOW = [
  ['lib/domain/health.ts', 'SELECT store_id k, MAX(last_login_at) c FROM users', 'P5-S2.3: one row per store, read only into a Map keyed by store_id (lookup, order unused); passed through a local helper, so the scanner finds no call'],
  ['lib/domain/health.ts', 'SELECT store_id k, COUNT(*) c FROM items', 'P5-S2.3: one row per store, read only into a Map keyed by store_id (lookup, order unused); passed through a local helper, so the scanner finds no call'],
  ['lib/domain/health.ts', 'SELECT store_id k, COUNT(*) c FROM conflicts', 'P5-S2.3: one row per store, read only into a Map keyed by store_id (lookup, order unused); passed through a local helper, so the scanner finds no call'],
  ['lib/domain/actions.ts', 'SELECT o.*, s.name store_name, p.code plan_code', 'P5-S2.4: ORDER BY o.created_at, o.id (o.id unique) in the text, held in a constant passed to cross(), so the scanner finds no call; the lists are sorted again in JS'],
  ['lib/domain/admin.ts', 'SELECT store_id k, COUNT(*) c FROM branches', 'one row per store, read only into a Map keyed by store_id (lookup, order unused)'],
  ['lib/domain/admin.ts', 'SELECT store_id k, COUNT(*) c FROM users', 'one row per store, read only into a Map keyed by store_id (lookup, order unused)'],
  ['lib/domain/admin.ts', 'SELECT store_id k, COUNT(*) c FROM invoices', 'one row per store, read only into a Map keyed by store_id (lookup, order unused)'],
  ['lib/domain/admin.ts', 'SELECT store_id k, MAX(t) c FROM audit', 'one row per store, read only into a Map keyed by store_id (lookup, order unused)'],
  ['lib/domain/admin.ts', 'SELECT * FROM store_meta', 'read only into a Map keyed by store_id (lookup, order unused)'],
  ['lib/api/admin.ts', 'SELECT status, COUNT(*) c FROM payment_orders GROUP BY status', 'folded into an object keyed by status (lookup, order unused)'],
  ['lib/api/admin.ts', 'SELECT o.*, s.name store_name, p.code plan_code', 'constant PAY_SQL: every use appends either WHERE o.id=? (one row) or an ORDER BY at the call'],
  ['lib/domain/analytics.ts', 'SELECT * FROM items WHERE store_id=? AND status IN(\'جديد\',\'كسر\')', 'analytics.js:50 load() (lib/domain/analytics.ts since M1.4.1): the rows are summed as floats (a.g += it.w, scrapStock) and rounded to 0.1 g, so the row order moves stock_g by 0.1 g (88.1 to 88.2, 24.9 to 24.8) in 4 golden/fixtures/analytics.json cases (compute/half, compute/full, compute/full/branch=main, answer/full/كم تغطية المخزون؟); ordering needs a golden update with owner approval (docs/migration-plan.md M1.2b-H2)'],
  ['lib/domain/analytics.ts', 'SELECT cat,AVG(accepted) a,COUNT(*) n FROM rec_feedback', 'folded into an object keyed by cat (lookup, order unused)'],
  ['lib/domain/billing.ts', 'SELECT key,value FROM platform_settings', 'folded into an object keyed by key (lookup, order unused)'],
  ['lib/domain/snapshots.ts', 'SELECT * FROM subscriptions', 'P5-S1.2 takeDailySnapshots: the same registered statement as billing tick (dhahab_subscriptions_all), read into a map by store_id; the rows written follow subscriberRows (ordered), not this one'],
  ['lib/domain/messages.ts', 'SELECT * FROM subscriptions', 'P4-S.3 lifecycleTick: the same registered statement as billing tick (dhahab_subscriptions_all); each subscription gives its own messages, keyed by lifecycle_key with ON CONFLICT DO NOTHING, so nothing follows the row order'],
  ['lib/domain/billing.ts', 'SELECT * FROM subscriptions', 'billing.js:375 tick() (lib/domain/billing.ts since M1.4.2): each subscription is computed and updated independently (computeStatus, UPDATE by store_id); only the returned list and subscription_events ids follow the row order, and test5.js:170 (fails mid-way, expects the store before the failing one committed) relies on creation order while subscriptions has no seq and its PK store_id is random; docs/migration-plan.md M1.2b-H2'],
  ['lib/domain/archive.ts', 'SELECT t FROM invoices WHERE store_id=?', 'only the distinct months are used (a Set)'],
  ['lib/domain/latest-price.ts', 'SELECT p.k,p.price,p.t FROM price_history p WHERE p.store_id=? AND p.id IN (SELECT (SELECT', 'constant LATEST_SQL (PERF-3, M1.4.10), run with .all in latestPrices: it ends with a top-level ORDER BY p.k and has one row per carat, so the order is total; the rows are folded into an object keyed by k'],
  ['lib/domain/latest-price.ts', 'SELECT p.k,p.price,p.t FROM price_history p WHERE p.store_id=? AND p.id IN (SELECT COALESCE(', 'constant AT_SQL (PERF-3, M1.4.10), run with .all in pricesAt: it ends with a top-level ORDER BY p.k and has one row per carat, so the order is total; the rows are folded into an object keyed by k'],
  ['lib/api/routes/reports.ts', 'SELECT invoice_no,status,ref FROM goaml', 'folded into an object keyed by invoice_no (lookup, order unused)'],
  ['lib/api/public.ts', 'SELECT total,lines FROM invoices WHERE store_id=?', 'daily API report: only sums and per-carat totals (order unused)'],
  ['lib/domain/backups.ts', 'SELECT type,name,tbl_name,sql FROM sqlite_master', 'BK.3: SQLite only (no such table on PostgreSQL, so no nullability to read); ORDER BY type,name in the text, and (type,name) is unique in sqlite_master'],
];

const allowed = (s) => ALLOW.find(([file, prefix]) => s.file === file && flat(s.sql).startsWith(flat(prefix)));

test('order-by guard: every multi-row production SELECT has a top-level ORDER BY or a written allowlist entry', () => {
  const sels = allSelects();
  const many = sels.filter((s) => s.kind === 'all');
  const missing = [];
  for (const s of sels.filter((x) => x.kind !== 'one')) {
    if (s.kind === 'all' && hasTopLevelOrderBy(s.sql)) continue;
    if (allowed(s)) continue;
    missing.push(`${s.file}:${s.line} (${s.kind}): ${flat(s.sql).slice(0, 100)}`);
  }
  assert.deepEqual(missing, [], 'add an ORDER BY ending in a unique key, or an allowlist entry with a reason');
  assert.ok(many.length > 60 && many.filter((s) => hasTopLevelOrderBy(s.sql)).length > 40, `not vacuous (${many.length} multi-row SELECTs)`);
});

test('order-by guard: every allowlist entry is alive (matches a statement that would otherwise fail) and carries a written reason', () => {
  const sels = allSelects();
  const needing = sels.filter((s) => s.kind === 'unknown' || (s.kind === 'all' && !hasTopLevelOrderBy(s.sql)));
  const stale = ALLOW.filter(([file, prefix, reason]) => !needing.some((s) => s.file === file && flat(s.sql).startsWith(flat(prefix))) || typeof reason !== 'string' || reason.trim().length < 20);
  assert.deepEqual(stale.map((e) => e[1]), []);
  assert.equal(new Set(ALLOW.map((e) => e[0] + e[1])).size, ALLOW.length, 'no duplicate entries');
});

test('order-by guard: the classifier itself (many-row call without ORDER BY is caught; ORDER BY, a single-row call and a subquery ORDER BY are read correctly)', () => {
  const k = (code) => selectsOf('x.js', code)[0];
  assert.equal(k("const r = db.prepare('SELECT a FROM t WHERE s=?').all(s);").kind, 'all');
  assert.equal(hasTopLevelOrderBy(k("db.prepare('SELECT a FROM t').all();").sql), false);
  assert.equal(hasTopLevelOrderBy(k("db.prepare('SELECT a FROM t ORDER BY a, id').all();").sql), true);
  assert.equal(hasTopLevelOrderBy(k("db.prepare('SELECT a FROM t WHERE a=(SELECT b FROM u ORDER BY c LIMIT 1)').all();").sql), false, 'a subquery ORDER BY is not the outer order');
  assert.equal(k("db.prepare('SELECT a FROM t WHERE id=?').get(1);").kind, 'one');
  assert.equal(k("for (const r of await c.tx.all('SELECT a FROM t', [1])) f(r);").kind, 'all');
  const cat = k("db.prepare('SELECT a FROM t' + (x ? ' WHERE b=?' : '') + ' ORDER BY a, id').all();");
  assert.equal(cat.kind, 'all'); assert.equal(hasTopLevelOrderBy(cat.sql), true, 'ORDER BY in a later concatenated string counts');
  assert.equal(k('const Q = `SELECT a FROM t`;').kind, 'unknown');
});

test('order-by guard: a statement ends with the expression it is written in (a later argument of the call is not SQL; a ; inside the SQL string does not cut it)', () => {
  const k = (code) => selectsOf('x.js', code)[0];
  // the shape 3a PR 8 had to avoid in server.js: an expression-bodied handler whose role list follows the statement in R(...)
  const r = k("R('GET', '/x', async (q, b, a) => ({ rows: await clientOf(db).all('SELECT a FROM t WHERE s=? ORDER BY a, id', [a.store_id]) }), ['owner', 'accountant']);");
  assert.equal(r.kind, 'all');
  assert.deepEqual(r.pieces, ['SELECT a FROM t WHERE s=? ORDER BY a, id'], 'the role list of R(...) is not part of the statement');
  const cat = k("const r = await c.all('SELECT a FROM t' + (x ? ' WHERE b=?' : '') + ' ORDER BY a, id', [y], 'z');");
  assert.deepEqual(cat.pieces, ['SELECT a FROM t', ' WHERE b=?', '', ' ORDER BY a, id'], 'concatenated pieces are read up to the end of the first argument');
  const semi = k("const r = db.prepare(\"SELECT a FROM t WHERE c=';' ORDER BY a, id\").all(); f('SELECT 1');");
  assert.equal(semi.kind, 'all');
  assert.equal(semi.sql, "SELECT a FROM t WHERE c=';' ORDER BY a, id", 'a ; inside the SQL string does not cut the statement');
});

const NULLABLE_SQL = `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND is_nullable = 'YES'`;
const KEYWORDS = new Set(['where', 'on', 'join', 'left', 'inner', 'order', 'group', 'limit', 'and', 'using', 'set', 'values']);

test('order-by guard: every ORDER BY term on a nullable column (also in concatenated statements parity.test.js reads in pieces) says NULLS FIRST (ASC) or NULLS LAST (DESC)', async (t) => {
  const nullable = new Set((await raw.unsafe(NULLABLE_SQL)).map((r) => `${r.table_name}.${r.column_name}`));
  const offenders = [];
  const odd = [];
  let checked = 0;
  // P3-S.3: the export's statement takes its table, columns and ORDER BY from SPEC (all placeholders here); export-data-pg.test.js
  // proves that every column of each table's key or order is NOT NULL on PostgreSQL
  const dynamic = (x) => x.file === 'lib/domain/export.ts' && flat(x.sql).startsWith('SELECT \u0001');
  for (const s of allSelects().filter((x) => x.kind !== 'one' && hasTopLevelOrderBy(x.sql) && !dynamic(x))) {
    const text = flat(s.sql);
    const at = text.search(/\bORDER BY\b/i);
    // the clause is written inside one string piece; later pieces are optional WHERE parts or placeholders
    const piece = flat(x_piece(s));
    const clause = piece.slice(piece.search(/\bORDER BY\b/i) + 8).split(/\b(?:LIMIT|OFFSET)\b/i)[0];
    const aliases = new Map();
    const tables = [];
    for (const m of text.slice(0, at).matchAll(/\b(?:FROM|JOIN)\s+([a-z_]+)(?:\s+(?:AS\s+)?([a-z_]+))?/gi)) {
      tables.push(m[1].toLowerCase());
      if (m[2] && !KEYWORDS.has(m[2].toLowerCase())) aliases.set(m[2].toLowerCase(), m[1].toLowerCase());
    }
    for (const term of clause.split(',')) {
      const m = /^\s*(?:([a-z_]+)\.)?([a-z_]+)(?:\s+(ASC|DESC))?(?:\s+NULLS\s+(FIRST|LAST))?\s*$/i.exec(term);
      if (!m) { odd.push(`${s.file}:${s.line}: ${term.trim()}`); continue; }
      const col = m[2].toLowerCase();
      const tbs = m[1] ? [aliases.get(m[1].toLowerCase()) || m[1].toLowerCase()] : tables;
      checked++;
      if (!tbs.some((tb) => nullable.has(`${tb}.${col}`))) continue;
      const dir = (m[3] || 'ASC').toUpperCase();
      if ((m[4] || '').toUpperCase() !== (dir === 'ASC' ? 'FIRST' : 'LAST')) offenders.push(`${s.file}:${s.line}: ${col} ${dir} ${m[4] ? 'NULLS ' + m[4] : '(no NULLS)'}`);
    }
  }
  t.diagnostic(`${checked} ORDER BY terms checked`);
  assert.deepEqual(odd.filter((o) => !/\(/.test(o)), [], 'an ORDER BY term that is not a plain column must be checked by hand');
  assert.deepEqual(offenders, []);
  assert.ok(checked > 60, 'not vacuous');
});

test('order-by guard: the new list orders agree on SQLite and PostgreSQL with NULL and tied keys (items by added_at NULLS FIRST, id; users by rowid; suppliers by name, id)', async () => {
  // M1.6.12 (PERF-6): the list statements carry an optional cursor clause (`AND (... >? ...)`, kept in the scanned text); the first page
  // is the statement without it, so every such balanced group is cut out here
  const firstPage = (sql) => {
    let out = sql, i;
    while ((i = out.search(/\s+AND \(/)) >= 0) {
      const open = out.indexOf('(', i); let d = 0, j = open;
      for (; j < out.length; j++) { if (out[j] === '(') d++; else if (out[j] === ')' && --d === 0) break; }
      const group = out.slice(open, j + 1);
      if (!/>\?/.test(group)) { out = out.slice(0, j + 1) + '\u0002' + out.slice(j + 1); continue; } // not a cursor clause: keep it
      out = out.slice(0, i) + out.slice(j + 1);
    }
    return out.replace(/\u0002/g, '').replace(/ AND branch_id=\?/g, ''); // BM.4: the branch clause (a non-owner) is optional too: the owner's statement
  };
  const find = (file, re) => firstPage(allSelects().find((s) => s.file === file && re.test(flat(s.sql))).sql.replace(/\u0001\d+\u0001/g, ''));
  const sqlItems = find('lib/api/routes/reports.ts', /^SELECT \* FROM items WHERE store_id=\? AND stamped=0/), sqlUsers = find('lib/domain/users.ts', /^SELECT id,name,role,active,branch_id,totp_on FROM users/); // M1.5.2: from users.js
  const sqlSup = find('lib/api/routes/ops.ts', /^SELECT id,name,phone,notes,active FROM suppliers/);
  for (const sid of ['s_h2']) {
    await client.run("INSERT INTO stores(id,name,created_at) VALUES(?,?,1)", [sid, 'h2']);
    lite.prepare("INSERT INTO stores(id,name,created_at) VALUES(?,?,1)").run(sid, 'h2');
  }
  const added = [null, 5, 3, null, 5, 1], ids = ['it-e', 'it-b', 'it-z', 'it-a', 'it-c', 'it-d'];
  const insItem = "INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,updated_at,added_at) VALUES(?,?,?,?,?,?,'جديد',0,1,?)";
  for (const [i, a] of added.entries()) { const row = [ids[i], 's_h2', 'n', 1, 21, 'تركي', a]; await client.run(insItem, row); lite.prepare(insItem).run(...row); }
  // users inserted out of id order, so the order below can only come from seq/rowid; suppliers with equal names break the tie by id
  const insUser = "INSERT INTO users(id,store_id,name,role,salt,hash) VALUES(?,?,?,?,'s','h')";
  for (const [i, u] of ['u-9', 'u-3', 'u-5'].entries()) { const row = [u, 's_h2', 'name' + i, 'seller']; await client.run(insUser, row); lite.prepare(insUser).run(...row); }
  const insSup = "INSERT INTO suppliers(id,store_id,name,phone) VALUES(?,?,?,'')";
  for (const [i, sId] of ['sp-2', 'sp-1', 'sp-3'].entries()) { const row = [sId, 's_h2', i === 2 ? 'ب' : 'أ']; await client.run(insSup, row); lite.prepare(insSup).run(...row); }
  const both = async (sql, col) => ({ sqlite: lite.prepare(sql).all('s_h2').map((r) => r[col]), pg: (await client.all(sql, ['s_h2'])).map((r) => r[col]) });
  const items = await both(sqlItems, 'id'), users = await both(sqlUsers, 'id'), sup = await both(sqlSup, 'id');
  assert.deepEqual(items.sqlite, ['it-a', 'it-e', 'it-d', 'it-z', 'it-b', 'it-c'], 'NULL first, then added_at, ties by id');
  assert.deepEqual(items.pg, items.sqlite);
  assert.deepEqual(users.sqlite, ['u-9', 'u-3', 'u-5'], 'creation order');
  assert.deepEqual(users.pg, users.sqlite);
  assert.deepEqual(sup.sqlite, ['sp-1', 'sp-2', 'sp-3']);
  assert.deepEqual(sup.pg, sup.sqlite);
  assert.ok(translateSql(sqlUsers).text.includes('seq'), 'rowid is translated to seq on PostgreSQL');
});
