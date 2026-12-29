'use strict';
// M1.2b batch 2, PR D (decision 36 item 2): scan of every SQL statement found in production code.
// After the adapter's translation no statement may keep a bare `user` (reserved in PostgreSQL, where `SELECT user`
// silently returns the role name) or `rowid` (PostgreSQL tables have `seq`). Without the translation it fails.
// Remove this file, test-pg/lib/sql-scan.js and the adapter's `user` -> `actor` translation together, mechanically,
// once SQLite is gone and the code says `actor` itself. Part of `npm run test:pg` only; no database needed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { productionStatements, productionFiles, statementsOf, literals, hasBareWord, ROOT } = require('./lib/sql-scan.js');
const { translateSql } = require('../lib/db/adapters/postgres.ts');
const path = require('node:path');

const statements = productionStatements();

// The SQL sites that touch the audit table's `user` column or `rowid`, as grep found them for this PR. The scan must find each.
const KNOWN = [
  ['lib/domain/ops.ts', 'INSERT INTO audit(store_id,t,type,user,det,prev,hash,branch_id)'], // BM.4: the branch
  ['lib/domain/ops.ts', 'SELECT * FROM audit WHERE store_id=? ORDER BY seq'],
  ['lib/domain/archive.ts', 'SELECT * FROM audit WHERE store_id=? AND t>=? AND t<?'],
  ['lib/api/routes/reports.ts', 'SELECT a.seq,a.t,a.type,a.user,a.det'],
  ['lib/api/routes/reports.ts', 'AND a.user=?'], // the fragment pushed into `w` and joined into the statement above
  ['lib/api/routes/reports.ts', 'SELECT t,user,det FROM audit'],
  ['lib/domain/analytics.ts', "SELECT user,COUNT(*) n FROM audit WHERE store_id=? AND type='محاولة منع'"], // analytics.js until M1.4.1
  ['lib/domain/analytics.ts', "SELECT user,COUNT(*) n FROM audit WHERE store_id=? AND type IN('تغيير حالة','نقل مخزون')"],
  ['lib/api/routes/sync.ts', 'SELECT name,active FROM origins WHERE store_id=? ORDER BY rowid'],
  ['lib/api/routes/sync.ts', 'SELECT id,name,active FROM branches WHERE store_id=? ORDER BY rowid'],
  ['lib/api/admin.ts', "SELECT name,email FROM users WHERE store_id=? AND role='owner' AND active=1 ORDER BY rowid LIMIT 1"],
];

test('scan: production files are found, tests and node_modules are not, and hundreds of statements are extracted', () => {
  const files = productionFiles().map((f) => path.relative(ROOT, f));
  for (const f of ['server.js', 'routes.js', 'lib/domain/ops.ts', 'lib/domain/ext.ts', 'db.js', 'lib/domain/billing.ts', 'lib/domain/payments.ts', 'lib/domain/admin.ts', 'lib/domain/users.ts', 'lib/domain/analytics.ts', 'lib/domain/prices.ts', 'lib/domain/archive.ts']) assert.ok(files.includes(f), f);
  assert.ok(!files.some((f) => /^test\d*\.js$|node_modules|^test-pg\/|^e2e\/|^golden\//.test(f)), files.join(' '));
  assert.ok(statements.length > 300, `only ${statements.length} statements found`);
});

test('scan: every known audit/user and rowid site is extracted', () => {
  for (const [file, text] of KNOWN) {
    assert.ok(statements.some((s) => s.file === file && s.sql.replace(/\s+/g, ' ').includes(text)), `${file}: ${text}`);
  }
});

test('scan: before translation the known sites do contain bare user/rowid (so the scan below is not vacuous)', () => {
  const user = statements.filter((s) => hasBareWord(s.sql, 'user')).map((s) => s.file);
  const rowid = statements.filter((s) => hasBareWord(s.sql, 'rowid')).map((s) => s.file);
  assert.ok(user.length >= 5 && user.includes('lib/domain/ops.ts') && user.includes('lib/domain/analytics.ts') && user.includes('lib/api/routes/reports.ts'), user.join(' '));
  assert.ok(rowid.length >= 3 && rowid.includes('lib/api/admin.ts'), rowid.join(' '));
});

test('scan: after translation no production statement keeps a bare user or rowid identifier', () => {
  const offenders = [];
  for (const s of statements) {
    const text = translateSql(s.sql).text;
    if (hasBareWord(text, 'user')) offenders.push(`${s.file}:${s.line} user: ${text.slice(0, 120)}`);
    if (hasBareWord(text, 'rowid')) offenders.push(`${s.file}:${s.line} rowid: ${text.slice(0, 120)}`);
  }
  assert.deepEqual(offenders, []);
});

// SELECT * or alias.* over a table that has `seq` only on PostgreSQL.
const STAR_SEQ = /SELECT\s+(?:[a-z]\.)?\*[\s\S]*?\bFROM\s+(users|origins|branches)\b|SELECT[\s\S]*?,\s*[a-z]\.\*[\s\S]*?\bFROM\s+(users|origins|branches)\b/i;

test('scan: no production statement reads SELECT * from a table that gets a seq column (users, origins, branches)', (t) => {
  // PR F (M1.2b batch 2) replaced the six SELECT * on users in users.js with explicit column lists: on PostgreSQL these
  // tables have a `seq` column (the rowid replacement) that SQLite rows do not have. test-pg/parity.test.js checks the
  // result columns of every statement on both databases; this static check keeps a new SELECT * from coming back.
  const star = statements
    .filter((s) => STAR_SEQ.test(s.sql))
    .map((s) => `${s.file}:${s.line}: ${s.sql.replace(/\s+/g, ' ').slice(0, 70)}`);
  for (const line of star) t.diagnostic(line);
  assert.deepEqual(star, []);
  // Not vacuous: the pattern matches the old forms.
  for (const sql of ['SELECT * FROM users WHERE id=?', 'SELECT u.*, s.name AS sname FROM users u JOIN stores s ON 1=1', 'SELECT x, o.* FROM origins o']) {
    assert.ok(STAR_SEQ.test(sql), sql);
  }
});

test('scan: the extractor handles regex literals, nested templates, comments and array fragments', () => {
  const src = [
    "const re = /'/g; // 'not a string",
    "/* 'neither' */ const w = ['a.user=?'];",
    "if (x) w.push('a.t>=?');",
    "db.exec(`VACUUM INTO '${f.replace(/'/g, \"''\")}'`);",
    "db.prepare(`SELECT a.user FROM audit a WHERE ${w.join(' AND ')} AND b=${y ? 'c' : 'd'}`).all();",
    "const z = 'UPDATE t SET v=? WHERE id=?';",
  ].join('\n');
  const lits = literals(src).map((l) => l.text);
  assert.ok(!lits.includes('not a string') && !lits.includes('neither'));
  const st = statementsOf(path.join(ROOT, 'x.js'), src);
  assert.deepEqual(st.map((s) => s.sql.replace(/\s+/g, ' ').trim()), [
    'SELECT a.user FROM audit a WHERE a.user=? AND a.t>=? AND b= c d',
    'UPDATE t SET v=? WHERE id=?',
  ]);
  assert.deepEqual(st.map((s) => s.line), [5, 6]);
});
