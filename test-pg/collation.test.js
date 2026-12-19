'use strict';
// M1.2b batch 2, PR F2: decision 36(5), `COLLATE "C"` on every text column (column level), so PostgreSQL compares, sorts and
// enforces uniqueness like SQLite's default BINARY collation (UTF-8 byte order) even when the database default is another
// collation (a real Supabase database is en_US.UTF-8). Separate from `npm test`; needs DATABASE_URL.
//
// (a) schema: every collatable column of schema public has collation "C". The only exceptions are listed below with a reason;
//     an exception whose column is gone, or is already "C", fails (the list cannot rot). Foreign-key columns carry the same
//     collation as the column they reference.
// (b) behavior, on a database whose default collation is NOT C: ORDER BY, the comparison operators, range predicates and
//     UNIQUE give the same result on PostgreSQL, on SQLite (db.js) and in JavaScript byte order (Buffer.compare).
//     If the cluster default is C, the database is created with another locale (see pickLocale); if the container has no
//     such locale at all, this file FAILS (it never skips), because it would then prove nothing.
// (c) the two checkers are themselves tested: a copy of 0001 with one COLLATE "C" removed must make (a) report exactly that
//     column, and a copy with every COLLATE "C" removed must make (b) report an ordering difference.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const postgres = require('postgres').default;
const { migrate } = require('../lib/db/migrate.ts');
const dbjs = require('../db.js');

const URL_ = process.env.DATABASE_URL;
const MIGRATIONS_DIR = path.join(__dirname, '..', 'lib', 'db', 'migrations');
const noop = () => {};
let admin;
let seq = 0;
const created = [];
const tmpDirs = [];
let localeSql; // the LC_COLLATE / LC_CTYPE clause used for every database of this file ('' = the cluster default)

// Columns that may stay on the database default, with the reason. Nothing else.
const EXCEPTIONS = {
  'schema_migrations.name': 'created by the migration runner (lib/db/migrate.ts), not by 0001; never ordered or compared as text',
  'schema_migrations.checksum': 'created by the migration runner (lib/db/migrate.ts), not by 0001; compared by equality only',
};

const isCLike = (c) => /^(C|POSIX|C\.utf-?8)$/i.test(c);
const CANDIDATE_LOCALES = ['en_US.utf8', 'en_US.UTF-8', 'de_DE.utf8', 'fr_FR.utf8', 'tr_TR.utf8'];

/** The database default of this cluster, and the clause that gives every test database a non-C collation. */
async function pickLocale() {
  const [{ datcollate }] = await admin`SELECT datcollate FROM pg_database WHERE datname = 'template0'`;
  if (!isCLike(datcollate)) return { clause: '', collate: datcollate };
  const tried = [];
  for (const loc of CANDIDATE_LOCALES) {
    const probe = `t_coll_probe_${process.pid}`;
    try {
      await admin.unsafe(`CREATE DATABASE ${probe} TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE '${loc}' LC_CTYPE '${loc}'`);
      await admin.unsafe(`DROP DATABASE ${probe} WITH (FORCE)`);
      return { clause: `LC_COLLATE '${loc}' LC_CTYPE '${loc}'`, collate: loc };
    } catch (e) {
      tried.push(`${loc} (${e.code})`);
    }
  }
  throw new Error(`collation.test.js needs a database with a non-C collation, but the cluster default is ${datcollate} and none of ` +
    `${tried.join(', ')} can be created. Generate one (e.g. localedef -i en_US -f UTF-8 en_US.UTF-8) and re-run; this file must not skip.`);
}

async function createDb() {
  const name = `t_coll_${process.pid}_${++seq}`;
  await admin.unsafe(`CREATE DATABASE ${name} TEMPLATE template0 ENCODING 'UTF8' ${localeSql}`);
  created.push(name);
  return name;
}
const connect = (db) => postgres(URL_, { database: db, max: 1, onnotice: noop });

/** A migrated database with a non-C collation. `mutate(text)` may rewrite 0001 first (used by the checker self-tests). */
async function migratedDb(mutate) {
  let dir = MIGRATIONS_DIR;
  if (mutate) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coll-'));
    tmpDirs.push(dir);
    for (const f of fs.readdirSync(MIGRATIONS_DIR)) {
      const text = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
      fs.writeFileSync(path.join(dir, f), f === '0001_baseline.sql' ? mutate(text) : text);
    }
  }
  const name = await createDb();
  const sql = connect(name);
  await migrate(sql, { dir });
  return { sql, name };
}

before(async () => {
  admin = postgres(URL_, { max: 1, onnotice: noop });
  localeSql = (await pickLocale()).clause;
});
after(async () => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
  if (admin) {
    for (const n of created) await admin.unsafe(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`);
    await admin.end({ timeout: 5 });
  }
});

// ------------------------------------------------------------------------------------------------ (a) schema checker

/**
 * Every collatable column of schema public (text, varchar, bpchar, name, domains and arrays over them: typcollation <> 0)
 * whose collation is not "C", minus the listed exceptions; plus the stale exceptions and the foreign-key columns whose
 * collation differs from the referenced column's.
 */
async function checkSchema(sql) {
  const cols = await sql`
    SELECT c.relname AS tbl, a.attname AS col, co.collname AS coll, n2.nspname AS coll_schema
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid AND c.relkind IN ('r','p')
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    JOIN pg_type t ON t.oid = a.atttypid AND t.typcollation <> 0
    JOIN pg_collation co ON co.oid = a.attcollation
    JOIN pg_namespace n2 ON n2.oid = co.collnamespace
    WHERE a.attnum > 0 AND NOT a.attisdropped
    ORDER BY c.relname, a.attnum`;
  const key = (r) => `${r.tbl}.${r.col}`;
  const isC = (r) => r.coll === 'C' && r.coll_schema === 'pg_catalog';
  const offenders = cols.filter((r) => !isC(r) && !(key(r) in EXCEPTIONS)).map((r) => `${key(r)} (${r.coll_schema}.${r.coll})`);
  const staleExceptions = Object.keys(EXCEPTIONS).filter((k) => {
    const r = cols.find((x) => key(x) === k);
    return !r || isC(r);
  });
  const fk = await sql`
    SELECT c.conname, s.relname AS stbl, sa.attname AS scol, sa.attcollation AS scoll, r.relname AS rtbl, ra.attname AS rcol, ra.attcollation AS rcoll
    FROM pg_constraint c
    JOIN pg_class s ON s.oid = c.conrelid
    JOIN pg_class r ON r.oid = c.confrelid
    JOIN pg_namespace n ON n.oid = s.relnamespace AND n.nspname = 'public'
    JOIN LATERAL unnest(c.conkey, c.confkey) AS k(sk, rk) ON true
    JOIN pg_attribute sa ON sa.attrelid = c.conrelid AND sa.attnum = k.sk
    JOIN pg_attribute ra ON ra.attrelid = c.confrelid AND ra.attnum = k.rk
    WHERE c.contype = 'f'`;
  const fkMismatch = fk.filter((r) => r.scoll !== r.rcoll).map((r) => `${r.stbl}.${r.scol} -> ${r.rtbl}.${r.rcol}`);
  const fkPairs = fk.length;
  return { total: cols.length, offenders, staleExceptions, fkMismatch, fkPairs };
}

test('(a) every text column in schema public has collation "C" (listed exceptions only; none stale)', async () => {
  const { sql } = await migratedDb();
  try {
    const r = await checkSchema(sql);
    assert.ok(r.total >= 250, `expected the ~265 text columns of the baseline, saw ${r.total}`);
    assert.deepEqual(r.offenders, [], 'text columns left on the database default collation');
    assert.deepEqual(r.staleExceptions, [], 'an exception no longer exists (or is already "C"): remove it from EXCEPTIONS');
  } finally {
    await sql.end({ timeout: 5 });
  }
});

test('(a) foreign-key columns have the same collation as the column they reference', async () => {
  const { sql } = await migratedDb();
  try {
    const r = await checkSchema(sql);
    assert.ok(r.fkPairs >= 20, `expected the baseline's foreign-key column pairs, saw ${r.fkPairs}`);
    assert.deepEqual(r.fkMismatch, []);
  } finally {
    await sql.end({ timeout: 5 });
  }
});

// ---------------------------------------------------------------------------------------------- (b) behavior checker

// Fixed set: mixed ASCII case, digits, Arabic (with and without diacritics), accented Latin, case-only differences,
// spaces and punctuation, the empty string, a few characters whose default-locale position is far from byte order.
const STRINGS = [
  'a', 'A', 'b', 'B', 'z', 'Z', 'ab', 'aB', 'Ab', 'AB', 'a b', 'a-b', 'a_b', 'a.b', 'ab ', '_a', '-a', ' a', '~', '',
  '1', '10', '2', '9', '09', 'Z1', 'z1', 'e', 'E', 'é', 'è', 'f', 'ä', 'ß', 'i', 'I', 'İ',
  'Ahmad', 'ahmad', 'ا', 'ب', 'آ', 'أ', 'ء', 'ي', 'احمد', 'محمد', 'محمّد',
];
const byBytes = (a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
const ORACLE_ORDER = [...STRINGS].sort(byBytes);
const norm = (v) => (typeof v === 'boolean' ? Number(v) : v);

/** Runs the same statements on `sql` (PostgreSQL, a migrated database) and on a fresh SQLite database; returns the differences. */
async function behavior(sql) {
  const lite = await dbjs.open(':memory:');
  const diffs = [];
  const pg = async (text, ...params) => (await sql.unsafe(text, params)).map((r) => ({ ...r }));
  const sl = async (text, ...params) => lite.prepare(text).all(...params).map((r) => ({ ...r }));
  const compare = (what, a, b) => { try { assert.deepEqual(a, b); } catch { diffs.push(`${what}: PostgreSQL ${JSON.stringify(a)} != SQLite ${JSON.stringify(b)}`); } };
  try {
    STRINGS.forEach((s, i) => {
      lite.prepare('INSERT INTO platform_settings(key,value,updated_at) VALUES(?,?,?)').run(s, 'v', 1);
      lite.prepare('INSERT INTO customers(id,store_id,name,token,created_at) VALUES(?,?,?,?,?)').run(`c${i}`, 's1', s, `tok${i}`, 1);
    });
    for (const [i, s] of STRINGS.entries()) {
      await sql.unsafe('INSERT INTO platform_settings(key,value,updated_at) VALUES($1,$2,$3)', [s, 'v', 1]);
      await sql.unsafe('INSERT INTO customers(id,store_id,name,token,created_at) VALUES($1,$2,$3,$4,$5)', [`c${i}`, 's1', s, `tok${i}`, 1]);
    }

    // ORDER BY on a text primary key and on a plain text column (customers.name; ties broken by the numeric part of id)
    const orderKey = 'SELECT key FROM platform_settings ORDER BY key';
    const pgKeys = (await pg(orderKey)).map((r) => r.key);
    compare('ORDER BY platform_settings.key', pgKeys, (await sl(orderKey)).map((r) => r.key));
    compare('ORDER BY platform_settings.key vs UTF-8 byte order', pgKeys, ORACLE_ORDER);
    const orderName = 'SELECT name FROM customers ORDER BY name DESC';
    const pgNames = (await pg(orderName)).map((r) => r.name);
    compare('ORDER BY customers.name DESC', pgNames, (await sl(orderName)).map((r) => r.name));
    compare('ORDER BY customers.name DESC vs UTF-8 byte order', pgNames, [...ORACLE_ORDER].reverse());

    // <, >, = between two columns of every pair
    const cmp = 'SELECT a.key AS a, b.key AS b, a.key < b.key AS lt, a.key > b.key AS gt, a.key = b.key AS eq FROM platform_settings a CROSS JOIN platform_settings b';
    const sortPairs = (rows) => rows.map((r) => ({ a: r.a, b: r.b, lt: norm(r.lt), gt: norm(r.gt), eq: norm(r.eq) }))
      .sort((x, y) => byBytes(x.a, y.a) || byBytes(x.b, y.b));
    const pgCmp = sortPairs(await pg(cmp));
    compare('comparison matrix (<, >, =)', pgCmp, sortPairs(await sl(cmp)));
    const oracleCmp = [];
    for (const a of ORACLE_ORDER) for (const b of ORACLE_ORDER) oracleCmp.push({ a, b, lt: Number(byBytes(a, b) < 0), gt: Number(byBytes(a, b) > 0), eq: Number(a === b) });
    compare('comparison matrix vs UTF-8 byte order', pgCmp, oracleCmp);

    // range predicates against a literal and a bound parameter
    for (const [lo, hi] of [['B', 'a'], ['Z', 'a'], ['9', 'A'], ['ا', 'ي'], ['a', 'a b'], ['E', 'é']]) {
      const pgRange = (await pg('SELECT key FROM platform_settings WHERE key >= $1 AND key < $2 ORDER BY key', lo, hi)).map((r) => r.key);
      const liteRange = (await sl('SELECT key FROM platform_settings WHERE key >= ? AND key < ? ORDER BY key', lo, hi)).map((r) => r.key);
      compare(`range [${lo}, ${hi})`, pgRange, liteRange);
      compare(`range [${lo}, ${hi}) vs UTF-8 byte order`, pgRange, ORACLE_ORDER.filter((s) => byBytes(s, lo) >= 0 && byBytes(s, hi) < 0));
    }
    const between = "SELECT key FROM platform_settings WHERE key BETWEEN 'A' AND 'a' ORDER BY key";
    compare('BETWEEN', (await pg(between)).map((r) => r.key), (await sl(between)).map((r) => r.key));
    const mx = 'SELECT max(key) AS mx, min(key) AS mn FROM platform_settings';
    compare('max/min', await pg(mx), await sl(mx));

    // UNIQUE (primary key, unique index, composite primary key): strings differing only by case are different keys, a repeat is rejected
    const dup = async (label, pgStmt, pgParams, liteStmt, liteParams) => {
      let pgCode = null;
      try { await sql.unsafe(pgStmt, pgParams); } catch (e) { pgCode = e.code; }
      let liteRejected = false;
      try { lite.prepare(liteStmt).run(...liteParams); } catch (e) { liteRejected = /UNIQUE constraint failed/.test(e.message); }
      if (pgCode !== '23505' || !liteRejected) diffs.push(`${label}: PostgreSQL code ${pgCode}, SQLite rejected ${liteRejected}`);
    };
    await dup('UNIQUE repeat of key "a"', 'INSERT INTO platform_settings(key,value,updated_at) VALUES($1,$2,$3)', ['a', 'v', 1],
      'INSERT INTO platform_settings(key,value,updated_at) VALUES(?,?,?)', ['a', 'v', 1]);
    await dup('UNIQUE repeat of token "tok1"', 'INSERT INTO customers(id,store_id,name,token,created_at) VALUES($1,$2,$3,$4,$5)', ['cx', 's1', 'n', 'tok1', 1],
      'INSERT INTO customers(id,store_id,name,token,created_at) VALUES(?,?,?,?,?)', ['cx', 's1', 'n', 'tok1', 1]);
    const caseOnly = [['k', 'K'], ['tok', 'TOK'], ['é', 'É']];
    for (const [lo, up] of caseOnly) {
      for (const v of [lo, up]) {
        await sql.unsafe('INSERT INTO customers(id,store_id,name,token,created_at) VALUES($1,$2,$3,$4,$5)', [`id-${v}`, 's2', 'n', `u-${v}`, 1]).catch((e) => diffs.push(`case-only token ${v}: PostgreSQL ${e.code}`));
        try { lite.prepare('INSERT INTO customers(id,store_id,name,token,created_at) VALUES(?,?,?,?,?)').run(`id-${v}`, 's2', 'n', `u-${v}`, 1); } catch (e) { diffs.push(`case-only token ${v}: SQLite ${e.message}`); }
      }
    }
    for (const v of ['Z', 'z']) { // the second one differs by case only and must be accepted
      await sql.unsafe('INSERT INTO origins(store_id,name) VALUES($1,$2)', ['s1', v]).catch((e) => diffs.push(`origins ${v}: PostgreSQL ${e.code}`));
      try { lite.prepare('INSERT INTO origins(store_id,name) VALUES(?,?)').run('s1', v); } catch (e) { diffs.push(`origins ${v}: SQLite ${e.message}`); }
    }
    await dup('UNIQUE repeat of composite primary key origins(store_id, name)', 'INSERT INTO origins(store_id,name) VALUES($1,$2)', ['s1', 'Z'],
      'INSERT INTO origins(store_id,name) VALUES(?,?)', ['s1', 'Z']);
  } finally {
    // the in-memory SQLite database has nothing to close (db.js has no close)
  }
  return diffs;
}

test('(b) on a non-C database: ORDER BY, <, >, =, ranges and UNIQUE agree on PostgreSQL, SQLite and UTF-8 byte order', async () => {
  const { sql, name } = await migratedDb();
  try {
    const [{ datcollate }] = await sql`SELECT datcollate FROM pg_database WHERE datname = ${name}`;
    assert.ok(!isCLike(datcollate), `the test database must not have a C collation (it has ${datcollate})`);
    // The set must discriminate: the database default really orders it differently from "C".
    const [{ d, c }] = await sql`SELECT (SELECT array_agg(x ORDER BY x COLLATE "default") FROM unnest(${STRINGS}::text[]) x) AS d,
                                        (SELECT array_agg(x ORDER BY x COLLATE "C") FROM unnest(${STRINGS}::text[]) x) AS c`;
    assert.notDeepEqual(d, c, `collation ${datcollate} must order the fixed set differently from C, or this test proves nothing`);
    assert.deepEqual(c, ORACLE_ORDER, 'COLLATE "C" is the UTF-8 byte order');
    assert.deepEqual(await behavior(sql), []);
  } finally {
    await sql.end({ timeout: 5 });
  }
});

// ------------------------------------------------------------------------------------------- (c) the checkers can fail

test('(c) mutation: 0001 with COLLATE "C" removed from customers.name makes the schema check report exactly that column', async () => {
  const mutate = (text) => {
    const start = text.indexOf('CREATE TABLE customers(');
    const end = text.indexOf(');', start);
    const block = text.slice(start, end);
    const changed = block.replace('name TEXT COLLATE "C"', 'name TEXT');
    assert.notEqual(changed, block, 'the mutation must change the file');
    return text.slice(0, start) + changed + text.slice(end);
  };
  const { sql } = await migratedDb(mutate);
  try {
    const r = await checkSchema(sql);
    assert.equal(r.offenders.length, 1);
    assert.match(r.offenders[0], /^customers\.name /);
  } finally {
    await sql.end({ timeout: 5 });
  }
});

test('(c) mutation: 0001 with a foreign-key column left on the default collation is reported by the foreign-key check', async () => {
  const mutate = (text) => {
    const start = text.indexOf('CREATE TABLE wa_queue(');
    const end = text.indexOf(');', start);
    const block = text.slice(start, end);
    const changed = block.replace('cust_id TEXT COLLATE "C"', 'cust_id TEXT');
    assert.notEqual(changed, block, 'the mutation must change the file');
    return text.slice(0, start) + changed + text.slice(end);
  };
  const { sql } = await migratedDb(mutate);
  try {
    const r = await checkSchema(sql);
    assert.deepEqual(r.fkMismatch, ['wa_queue.cust_id -> customers.id']);
    assert.deepEqual(r.offenders.map((o) => o.split(' ')[0]), ['wa_queue.cust_id']);
  } finally {
    await sql.end({ timeout: 5 });
  }
});

test('(c) mutation: 0001 with no column-level collation (the database default only) makes the behavior check report ordering and comparison differences', async () => {
  const { sql } = await migratedDb((text) => {
    const changed = text.replaceAll(' COLLATE "C"', '');
    assert.ok(changed.length < text.length - 1000, 'the mutation must strip every column collation');
    return changed;
  });
  try {
    const diffs = await behavior(sql);
    assert.ok(diffs.some((d) => d.startsWith('ORDER BY platform_settings.key:')), diffs.join('\n').slice(0, 600));
    assert.ok(diffs.some((d) => d.startsWith('comparison matrix (<, >, =):')), 'the < and > operators must differ too');
    assert.ok(diffs.some((d) => d.startsWith('ORDER BY customers.name DESC')));
  } finally {
    await sql.end({ timeout: 5 });
  }
});
