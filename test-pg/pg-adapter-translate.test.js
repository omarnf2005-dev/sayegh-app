'use strict';
// M1.2b batch 2, PR D (decision 36): the PostgreSQL adapter's pure parts, without a database.
// translateSql (? -> $n, rowid -> seq, user -> actor in audit statements; quote- and comment-aware) and bindParam.
// Part of `npm run test:pg` only; the 375 of `npm test` are unchanged.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { translateSql, splitSql, bindParam, parseInt8, parseNumeric } = require('../lib/db/adapters/postgres.ts');

const tr = (sql) => translateSql(sql).text;

test('translate: ? becomes $1..$n in order; a statement without ? is unchanged', () => {
  assert.deepEqual(translateSql('SELECT a FROM t WHERE b=? AND c IN (?,?) LIMIT ?'), {
    text: 'SELECT a FROM t WHERE b=$1 AND c IN ($2,$3) LIMIT $4', placeholders: 4, audit: false,
  });
  assert.deepEqual(translateSql('SELECT 1'), { text: 'SELECT 1', placeholders: 0, audit: false });
  assert.equal(tr('UPDATE t SET a=?,b=? WHERE id=?'), 'UPDATE t SET a=$1,b=$2 WHERE id=$3');
});

test("translate: ? inside single-quoted strings (with '' and E'\\'' escapes) is not a placeholder", () => {
  assert.deepEqual(translateSql("SELECT '?' AS q, ? AS p"), { text: "SELECT '?' AS q, $1 AS p", placeholders: 1, audit: false });
  assert.equal(tr("SELECT 'it''s ? here', ?"), "SELECT 'it''s ? here', $1");
  assert.equal(tr("SELECT '', ?, ''''"), "SELECT '', $1, ''''");
  assert.equal(tr("SELECT E'a\\'?\\\\', ?"), "SELECT E'a\\'?\\\\', $1");
  // Without the E prefix a backslash is an ordinary character (standard_conforming_strings), so the string ends at the next quote.
  assert.equal(tr("SELECT 'a\\', ?"), "SELECT 'a\\', $1");
  assert.equal(tr("SELECT name'x?', ?"), "SELECT name'x?', $1", 'an identifier ending in e/E is not an E-string prefix');
});

test('translate: ? inside double-quoted identifiers (with "" escape) is not a placeholder, and quoted words are untouched', () => {
  assert.equal(tr('SELECT "a?b", "x""?""y", ? FROM "t?"'), 'SELECT "a?b", "x""?""y", $1 FROM "t?"');
  assert.equal(tr('SELECT "user", "rowid" FROM audit WHERE user=?'), 'SELECT "user", "rowid" FROM audit WHERE actor=$1');
});

test('translate: -- line comments and nested /* */ block comments are skipped', () => {
  assert.equal(tr('SELECT ? -- what? user rowid\n, ?'), 'SELECT $1 -- what? user rowid\n, $2');
  assert.equal(tr('SELECT 1 -- trailing ?'), 'SELECT 1 -- trailing ?');
  assert.equal(tr('SELECT /* a ? /* nested ? */ still ? */ ?'), 'SELECT /* a ? /* nested ? */ still ? */ $1');
  assert.equal(tr('SELECT 5 - -?'), 'SELECT 5 - -$1', 'a single minus is not a comment');
  assert.equal(tr('SELECT 6 / ?'), 'SELECT 6 / $1', 'a single slash is not a comment');
});

test('translate: dollar-quoted strings ($$...$$ and $tag$...$tag$) are skipped; $ inside identifiers is not a quote', () => {
  assert.equal(tr('SELECT $$a ? b$$, ?'), 'SELECT $$a ? b$$, $1');
  assert.equal(tr('SELECT $fn$ ? $$ ? $fn$, ?'), 'SELECT $fn$ ? $$ ? $fn$, $1');
  assert.equal(tr('SELECT a$b, ? FROM t'), 'SELECT a$b, $1 FROM t');
  assert.equal(tr('SELECT $x$ unterminated ?'), 'SELECT $x$ unterminated ?', 'an unterminated quote runs to the end');
  assert.equal(tr("SELECT 'open ?"), "SELECT 'open ?");
});

test('translate: $n written by the caller is refused (the adapter numbers ? itself)', () => {
  assert.throws(() => translateSql('SELECT $1'), /write \? placeholders, not \$n/);
  assert.throws(() => translateSql('SELECT a FROM t WHERE b=$2 AND c=?'), /not \$n/);
  assert.equal(tr("SELECT '$1', a$1 FROM t"), "SELECT '$1', a$1 FROM t", '$1 inside a string or an identifier is fine');
});

test('translate: rowid -> seq as a whole-word identifier only, any case, outside quotes', () => {
  assert.equal(tr('SELECT name FROM origins WHERE store_id=? ORDER BY rowid'), 'SELECT name FROM origins WHERE store_id=$1 ORDER BY seq');
  assert.equal(tr('SELECT ROWID, t.RowId FROM t'), 'SELECT seq, t.seq FROM t');
  assert.equal(tr("SELECT rowids, my_rowid, rowid_x, last_insert_rowid(), 'rowid' FROM t"), "SELECT rowids, my_rowid, rowid_x, last_insert_rowid(), 'rowid' FROM t");
  assert.equal(tr('SELECT 1e5, x1rowid FROM t'), 'SELECT 1e5, x1rowid FROM t');
});

test('translate: user -> actor only in statements that reference the audit table, whole word, outside quotes', () => {
  const ins = translateSql('INSERT INTO audit(store_id,t,type,user,det,prev,hash) VALUES(?,?,?,?,?,?,?)');
  assert.equal(ins.text, 'INSERT INTO audit(store_id,t,type,actor,det,prev,hash) VALUES($1,$2,$3,$4,$5,$6,$7)');
  assert.equal(ins.audit, true);
  assert.equal(tr('SELECT a.seq,a.user FROM audit a WHERE a.user=? GROUP BY USER'), 'SELECT a.seq,a.actor FROM audit a WHERE a.actor=$1 GROUP BY actor');
  assert.equal(tr("SELECT t,user,det FROM audit WHERE type='user' AND det='a user'"), "SELECT t,actor,det FROM audit WHERE type='user' AND det='a user'");
  // Not an audit statement: nothing changes (and `audit` inside a string, a comment or a longer word does not count).
  for (const sql of ['SELECT user FROM t', "SELECT user FROM t WHERE x='audit'", 'SELECT user FROM platform_audit', 'SELECT user FROM t -- audit', 'SELECT user FROM "audit_x"', 'SELECT user FROM t WHERE x="audit "']) {
    const r = translateSql(sql);
    assert.equal(r.text, sql, sql);
    assert.equal(r.audit, false, sql);
  }
  assert.equal(tr('SELECT users.name, username, user_id, superuser FROM users JOIN audit ON 1=1'), 'SELECT users.name, username, user_id, superuser FROM users JOIN audit ON 1=1');
  assert.equal(translateSql('SELECT 1 FROM AUDIT').audit, true, 'the table name is matched in any case');
});

test('translate: a quoted "audit" table name is an audit statement too (user -> actor); quoted "user" stays as written', () => {
  // PR F: SQLite reads "audit" as the table name, so the statement must be translated like the unquoted form.
  const r = translateSql('SELECT t,user,det FROM "audit" WHERE user=?');
  assert.deepEqual(r, { text: 'SELECT t,actor,det FROM "audit" WHERE actor=$1', placeholders: 1, audit: true });
  assert.equal(tr('INSERT INTO "audit"(store_id,t,type,user,det,prev,hash) VALUES(?,?,?,?,?,?,?)'),
    'INSERT INTO "audit"(store_id,t,type,actor,det,prev,hash) VALUES($1,$2,$3,$4,$5,$6,$7)');
  assert.equal(translateSql('SELECT a.user FROM "AUDIT" a').audit, true, 'matched in any case, as SQLite does');
  assert.equal(translateSql('SELECT a.user FROM main."audit" a').text, 'SELECT a.actor FROM main."audit" a');
  // A quoted "user" is an explicit identifier: left alone (PostgreSQL then fails loudly with an unknown column instead
  // of returning the role name), and the rows of a quoted-audit statement get the actor -> user key rename like any other.
  assert.equal(tr('SELECT "user" FROM "audit"'), 'SELECT "user" FROM "audit"');
  // Not the audit table: a longer quoted name, a quoted name with spaces, a string literal or a comment.
  for (const sql of ['SELECT user FROM "audit_log"', 'SELECT user FROM " audit"', "SELECT user FROM t WHERE x='\"audit\"'", 'SELECT user FROM t /* "audit" */']) {
    const x = translateSql(sql);
    assert.equal(x.audit, false, sql);
    assert.equal(x.text, sql, sql);
  }
});

test('splitSql: code and non-code segments reassemble to the input, and only code segments are code', () => {
  const sql = "SELECT 'a?' , \"b?\" -- c?\n/* d? /* e? */ */ $t$f?$t$ ?";
  const parts = splitSql(sql);
  assert.equal(parts.map((p) => p.text).join(''), sql);
  assert.deepEqual(parts.filter((p) => !p.code).map((p) => p.text), ["'a?'", '"b?"', '-- c?', '/* d? /* e? */ */', '$t$f?$t$']);
});

test('bindParam: mirrors node:sqlite positional binding (undefined/boolean/symbol/objects refused, NaN -> null, bigint range)', () => {
  for (const v of [undefined, true, false, Symbol('s'), new Date(0), { a: 1 }, {}, [1], () => 1, new ArrayBuffer(2), new String('x')]) {
    assert.throws(() => bindParam(v, 3), (e) => e instanceof TypeError && e.code === 'ERR_INVALID_ARG_TYPE' && /parameter 3\.$/.test(e.message), String(v));
  }
  assert.equal(bindParam(Number.NaN, 1), null);
  assert.equal(bindParam(2n ** 63n - 1n, 1), 2n ** 63n - 1n);
  assert.equal(bindParam(-(2n ** 63n), 1), -(2n ** 63n));
  assert.throws(() => bindParam(2n ** 63n, 1), (e) => e instanceof TypeError && e.code === 'ERR_INVALID_ARG_VALUE');
  assert.throws(() => bindParam(-(2n ** 63n) - 1n, 1), (e) => e instanceof TypeError && e.code === 'ERR_INVALID_ARG_VALUE');
  assert.equal(bindParam('x', 1), 'x');
  assert.equal(bindParam(null, 1), null);
});

test('bindParam: an integer number outside the safe range throws; the boundary and floats pass unchanged', () => {
  assert.equal(bindParam(Number.MAX_SAFE_INTEGER, 1), Number.MAX_SAFE_INTEGER);
  assert.equal(bindParam(-Number.MAX_SAFE_INTEGER, 1), -Number.MAX_SAFE_INTEGER);
  assert.throws(() => bindParam(Number.MAX_SAFE_INTEGER + 1, 2), (e) => e instanceof RangeError && /parameter 2/.test(e.message));
  assert.throws(() => bindParam(-(2 ** 60), 1), RangeError);
  assert.equal(bindParam(1.5, 1), 1.5, 'no rounding');
  assert.equal(bindParam(Infinity, 1), Infinity);
});

test('bindParam: Uint8Array and other ArrayBuffer views become a Buffer over the same bytes', () => {
  const u8 = new Uint8Array([0, 255, 16]);
  const b = bindParam(u8, 1);
  assert.ok(Buffer.isBuffer(b));
  assert.deepEqual([...b], [0, 255, 16]);
  const view = new Uint8Array([9, 8, 7, 6]).subarray(1, 3);
  assert.deepEqual([...bindParam(view, 1)], [8, 7], 'offset and length of a view are kept');
  assert.deepEqual([...bindParam(new Int16Array([1]), 1)], [1, 0], 'like node:sqlite: the raw bytes of the view');
  assert.ok(Buffer.isBuffer(bindParam(new DataView(new ArrayBuffer(2)), 1)));
});

test('parseInt8 / parseNumeric: exact inside the safe range, throw outside it, fractions become floats', () => {
  assert.equal(parseInt8('9007199254740991'), 9007199254740991);
  assert.equal(parseInt8('-9007199254740991'), -9007199254740991);
  assert.throws(() => parseInt8('9007199254740992'), /outside the safe integer range/);
  assert.throws(() => parseInt8('-9007199254740992'), /outside the safe integer range/);
  assert.throws(() => parseInt8('9223372036854775807'), RangeError);
  assert.equal(parseNumeric('2.5000000000000000'), 2.5);
  assert.equal(parseNumeric('-9007199254740991'), -9007199254740991);
  assert.throws(() => parseNumeric('9007199254740992'), /numeric value 9007199254740992 is outside the safe range/);
  assert.throws(() => parseNumeric('9007199254740991.5'), RangeError);
  assert.throws(() => parseNumeric('NaN'), RangeError);
  assert.throws(() => parseNumeric('Infinity'), RangeError);
});
