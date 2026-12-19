'use strict';
// M1.2b batch 2, PR E: the TEST-ONLY rewriter of the PostgreSQL bridge (test-pg/bridge/rewrite.cjs). No database needed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { splitStatements, rewriteExec, rewriteQuery, txState, schemaObjectsOf, TABLE_INFO_SQL } = require('./bridge/rewrite.cjs');
const { SCHEMA } = require('../db');

const ROOT = path.join(__dirname, '..');
const known = schemaObjectsOf(fs.readFileSync(path.join(ROOT, 'db.js'), 'utf8'));

// The fault-injection triggers, read from the unedited test files (so a change there shows up here).
function triggersInTests() {
  const out = [];
  for (const f of ['test5.js', 'test6.js', 'test12.js', 'test17.js']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const re = /["`](CREATE (?:TEMP )?TRIGGER [^"`]*?END)["`]/g;
    let m;
    while ((m = re.exec(src))) out.push({ file: f, sql: m[1].replace(/\$\{[^}]+\}/g, 'store-x') });
  }
  return out;
}

test('schemaObjectsOf: the tables, indexes and triggers of db.js (with IF NOT EXISTS), lower case', () => {
  for (const n of ['stores', 'items', 'audit', 'ix_items_store', 'ux_cust_token', 'audit_no_update', 'legal_immutable', 'ix_users_gsub']) assert.ok(known.has(n), n);
  assert.ok(!known.has('t_fail_tick') && !known.has('fail_branch'));
});

test('db.js SCHEMA exec is ignored entirely (the template already has the schema)', () => {
  const r = rewriteExec(SCHEMA, { known });
  assert.equal(r.sql, null);
  assert.ok(r.kinds.length > 60 && r.kinds.every((k) => k === 'schema-ignored'), r.kinds.join(','));
  assert.equal(rewriteExec('CREATE INDEX IF NOT EXISTS ix_users_gsub ON users(google_sub)', { known }).sql, null);
});

test('PRAGMA journal_mode / foreign_keys are dropped; other PRAGMA and unknown IF NOT EXISTS DDL pass through', () => {
  assert.equal(rewriteExec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;', { known }).sql, null);
  assert.equal(rewriteExec('PRAGMA user_version = 3').sql, 'PRAGMA user_version = 3');
  const r = rewriteExec('CREATE TABLE IF NOT EXISTS scratch_t (id TEXT)', { known });
  assert.deepEqual(r, { sql: 'CREATE TABLE IF NOT EXISTS scratch_t (id TEXT)', kinds: ['passthrough'] });
});

test('passthrough statements go through translateSql (rowid -> seq, audit user -> actor) and keep their order', () => {
  const r = rewriteExec("INSERT INTO audit(store_id,t,type,user,det,prev,hash) VALUES('s',1,'x','u','d','p','h'); SELECT name FROM origins ORDER BY rowid");
  assert.equal(r.sql, "INSERT INTO audit(store_id,t,type,actor,det,prev,hash) VALUES('s',1,'x','u','d','p','h');\nSELECT name FROM origins ORDER BY seq");
  assert.deepEqual(r.kinds, ['passthrough', 'passthrough']);
  assert.equal(rewriteExec('BEGIN').sql, 'BEGIN');
  assert.equal(rewriteExec('ROLLBACK TO sp0; RELEASE sp0').sql, 'ROLLBACK TO sp0;\nRELEASE sp0');
});

test('splitStatements: ; inside strings, quoted names and comments does not split; a trigger body stays one statement', () => {
  const parts = splitStatements("INSERT INTO t VALUES('a;b'); -- c;d\nSELECT \"x;y\" FROM t; CREATE TRIGGER tr BEFORE INSERT ON t BEGIN SELECT RAISE(ABORT,'m;n'); END; SELECT 1");
  assert.equal(parts.length, 4, JSON.stringify(parts));
  assert.match(parts[2], /^ CREATE TRIGGER tr .* END$/);
});

test('the 8 trigger definitions of the tests (7 fault-injection triggers in test5, test6 and test12, plus test17 block_legal) are all translated', () => {
  const found = triggersInTests();
  assert.deepEqual(found.map((t) => t.file), ['test5.js', 'test6.js', 'test6.js', 'test6.js', 'test6.js', 'test6.js', 'test12.js', 'test17.js']);
  for (const t of found) {
    const triggers = new Map();
    const r = rewriteExec(t.sql, { triggers, known });
    assert.deepEqual(r.kinds, ['trigger'], t.sql);
    const [name, table] = [...triggers][0];
    assert.match(r.sql, new RegExp(`^CREATE OR REPLACE FUNCTION bridge_trg_${name.toLowerCase()}\\(\\) RETURNS trigger LANGUAGE plpgsql`));
    assert.match(r.sql, /RAISE EXCEPTION '%', '[^']+' USING ERRCODE = 'P0001'/);
    assert.match(r.sql, new RegExp(`CREATE TRIGGER ${name} (BEFORE|AFTER) .* ON ${table} FOR EACH ROW`));
    assert.ok(!/TEMP/.test(r.sql), 'TEMP becomes a normal trigger');
  }
});

test('trigger translation: exact text, WHEN and UPDATE OF kept, quotes in the message kept', () => {
  const triggers = new Map();
  const r = rewriteExec("CREATE TEMP TRIGGER t_x BEFORE UPDATE OF title, body ON legal_documents WHEN NEW.status = 'published' AND OLD.status = 'draft' BEGIN SELECT RAISE(ABORT,'it''s blocked'); END", { triggers });
  assert.equal(r.sql,
    "CREATE OR REPLACE FUNCTION bridge_trg_t_x() RETURNS trigger LANGUAGE plpgsql AS $bridge$ BEGIN RAISE EXCEPTION '%', 'it''s blocked' USING ERRCODE = 'P0001'; END $bridge$;\n" +
    "CREATE TRIGGER t_x BEFORE UPDATE OF title, body ON legal_documents FOR EACH ROW WHEN (NEW.status = 'published' AND OLD.status = 'draft') EXECUTE FUNCTION bridge_trg_t_x()");
  assert.equal(triggers.get('t_x'), 'legal_documents');
});

test('DROP TRIGGER [IF EXISTS] x: ON <table> for a translated trigger, no-op for an unknown one with IF EXISTS', () => {
  const triggers = new Map();
  rewriteExec("CREATE TEMP TRIGGER fail_branch BEFORE INSERT ON branches BEGIN SELECT RAISE(ABORT, 'x'); END", { triggers });
  assert.deepEqual(rewriteExec('DROP TRIGGER IF EXISTS fail_branch', { triggers }),
    { sql: 'DROP TRIGGER IF EXISTS fail_branch ON branches;\nDROP FUNCTION IF EXISTS bridge_trg_fail_branch()', kinds: ['drop-trigger'] });
  assert.equal(triggers.size, 0);
  assert.deepEqual(rewriteExec('DROP TRIGGER IF EXISTS fail_branch', { triggers }), { sql: null, kinds: ['drop-trigger-noop'] });
  assert.equal(rewriteExec('DROP TRIGGER nope', { triggers }).kinds[0], 'passthrough');
});

test('VACUUM INTO is refused with a clear error, in exec and in prepare', () => {
  const check = (e) => e.code === 'ERR_BRIDGE_UNSUPPORTED' && /VACUUM INTO/.test(e.message) && /pg_dump/.test(e.message);
  assert.throws(() => rewriteExec("VACUUM INTO '/tmp/x.db'"), check);
  assert.throws(() => rewriteQuery("VACUUM INTO '/tmp/x.db'"), check);
  assert.equal(rewriteExec('VACUUM').sql, 'VACUUM');
});

test('rewriteQuery: PRAGMA table_info(t) / ("t") is emulated; anything else is returned unchanged', () => {
  assert.equal(rewriteQuery('PRAGMA table_info(items)'), TABLE_INFO_SQL('items'));
  assert.equal(rewriteQuery('PRAGMA table_info("api_keys")'), TABLE_INFO_SQL('api_keys'));
  assert.match(TABLE_INFO_SQL('items'), /information_schema\.columns c WHERE c\.table_schema = 'public' AND c\.table_name = 'items'/);
  for (const s of ['SELECT * FROM items WHERE id=?', "SELECT name FROM sqlite_master WHERE type='table'", 'PRAGMA user_version']) assert.equal(rewriteQuery(s), s);
});

test('txState: BEGIN/SAVEPOINT open, COMMIT/END/ROLLBACK close, ROLLBACK TO and RELEASE keep; a failure only closes', () => {
  assert.equal(txState('BEGIN', false), true);
  assert.equal(txState('SAVEPOINT sp0', false), true);
  assert.equal(txState('ROLLBACK TO sp0; RELEASE sp0', true), true);
  assert.equal(txState('RELEASE sp1', true), true);
  assert.equal(txState('COMMIT', true), false);
  assert.equal(txState('END', true), false);
  assert.equal(txState('ROLLBACK', true), false);
  assert.equal(txState('ROLLBACK TRANSACTION TO SAVEPOINT a', true), true);
  assert.equal(txState('SELECT 1', true), true);
  assert.equal(txState('BEGIN', false, false), false, 'a failed BEGIN opens nothing');
  assert.equal(txState('COMMIT', true, false), false, 'PostgreSQL ends the transaction even when COMMIT fails');
});
