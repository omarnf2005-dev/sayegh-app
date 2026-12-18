'use strict';
// TEST-ONLY (M1.2b batch 2, PR E, decision 36): rewrites the SQLite-only statements that the unedited tests of
// `npm test` send through node:sqlite, so that the synchronous PostgreSQL bridge (test-pg/bridge/) can run them.
// Pure functions: no I/O except schemaObjectsOf(), which only parses the text it is given. Never imported by production.
//
// exec(sql) text is split into statements (a CREATE TRIGGER ... BEGIN ... END body stays one statement) and each one is:
// - dropped:    PRAGMA journal_mode / foreign_keys; CREATE TABLE/INDEX/TRIGGER IF NOT EXISTS of an object that db.js
//               SCHEMA creates (the template database already has it, from lib/db/migrations);
// - translated: CREATE [TEMP] TRIGGER ... BEGIN SELECT RAISE(ABORT, 'msg'); END -> a PL/pgSQL function that raises
//               P0001 'msg' plus CREATE TRIGGER ... FOR EACH ROW [WHEN (...)] EXECUTE FUNCTION; TEMP becomes a normal
//               trigger (PostgreSQL has none); DROP TRIGGER [IF EXISTS] x -> ... ON <table> (the table is remembered);
// - refused:    VACUUM INTO (SQLite file backup) throws a clear error;
// - passed through translateSql unchanged otherwise (anything not recognised as SQLite-only).
// prepare(sql) text: PRAGMA table_info(t) is emulated through information_schema.columns; VACUUM INTO is refused;
// everything else is returned unchanged (the PostgreSQL adapter translates it).

const { splitSql, translateSql } = require('../../lib/db/adapters/postgres.ts');

/** The statement without comments (strings and quoted names are kept as written). */
function stripComments(stmt) {
  return splitSql(stmt)
    .filter((s) => s.code || !(s.text.startsWith('--') || s.text.startsWith('/*')))
    .map((s) => s.text)
    .join('');
}

const TRIGGER_HEAD = /^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i;

/** Splits exec text into statements on `;` outside strings and comments, keeping a trigger body (BEGIN ... END) whole. */
function splitStatements(sql) {
  const out = [];
  let cur = '';
  const insideTriggerBody = () => {
    const code = stripComments(cur);
    return TRIGGER_HEAD.test(code) && /\bBEGIN\b/i.test(code) && !/\bEND\s*$/i.test(code);
  };
  for (const seg of splitSql(sql)) {
    if (!seg.code) {
      cur += seg.text;
      continue;
    }
    for (const ch of seg.text) {
      if (ch === ';' && !insideTriggerBody()) {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
  }
  out.push(cur);
  return out.filter((s) => stripComments(s).trim() !== '');
}

const IF_NOT_EXISTS = /^\s*CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|TRIGGER)\s+IF\s+NOT\s+EXISTS\s+"?(\w+)"?/i;
const PRAGMA_IGNORED = /^\s*PRAGMA\s+(?:journal_mode|foreign_keys)\b/i;
const RAISE_TRIGGER = new RegExp(
  '^\\s*CREATE\\s+(?:TEMP(?:ORARY)?\\s+)?TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(\\w+)\\s+(BEFORE|AFTER)\\s+' +
    '(INSERT|DELETE|UPDATE(?:\\s+OF\\s+\\w+(?:\\s*,\\s*\\w+)*)?)\\s+ON\\s+(\\w+)(?:\\s+FOR\\s+EACH\\s+ROW)?' +
    "(?:\\s+WHEN\\s+([\\s\\S]+?))?\\s+BEGIN\\s+SELECT\\s+RAISE\\s*\\(\\s*ABORT\\s*,\\s*'((?:[^']|'')*)'\\s*\\)\\s*;\\s*END\\s*$",
  'i',
);
const DROP_TRIGGER = /^\s*DROP\s+TRIGGER\s+(IF\s+EXISTS\s+)?"?(\w+)"?\s*$/i;
const VACUUM_INTO = /^\s*VACUUM\b[\s\S]*\bINTO\b/i;
const PRAGMA_TABLE_INFO = /^\s*PRAGMA\s+table_info\s*\(\s*(["'`]?)(\w+)\1\s*\)\s*;?\s*$/i;

const fnName = (trigger) => `bridge_trg_${trigger.toLowerCase()}`;

function vacuumError() {
  return Object.assign(
    new Error('VACUUM INTO (SQLite file backup) is not supported by the PostgreSQL test bridge; back up PostgreSQL with pg_dump'),
    { code: 'ERR_BRIDGE_UNSUPPORTED' },
  );
}

/** One translated fault-injection trigger: a PL/pgSQL function that raises P0001 with the SQLite message, plus the trigger. */
function translateTrigger(m) {
  const [, name, timing, event, table, when, msg] = m;
  const fn = fnName(name);
  return {
    name,
    table,
    sql:
      `CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $bridge$ BEGIN ` +
      `RAISE EXCEPTION '%', '${msg}' USING ERRCODE = 'P0001'; END $bridge$;\n` +
      `CREATE TRIGGER ${name} ${timing.toUpperCase()} ${event.replace(/\s+/g, ' ')} ON ${table} FOR EACH ROW` +
      `${when ? ` WHEN (${when.trim()})` : ''} EXECUTE FUNCTION ${fn}()`,
  };
}

/**
 * Rewrites exec() text. `triggers` (Map trigger name -> table) is the per-database memory of translated triggers;
 * `known` (Set of lower-case names) are the objects db.js SCHEMA creates. Returns { sql } (null: nothing to run)
 * and `kinds` (what happened to each statement, for tests and diagnostics).
 */
function rewriteExec(sql, { triggers = new Map(), known = new Set() } = {}) {
  const out = [];
  const kinds = [];
  for (const stmt of splitStatements(sql)) {
    const code = stripComments(stmt).trim();
    let m;
    if (PRAGMA_IGNORED.test(code)) {
      kinds.push('pragma-ignored');
    } else if ((m = IF_NOT_EXISTS.exec(code)) && known.has(m[1].toLowerCase())) {
      kinds.push('schema-ignored');
    } else if ((m = RAISE_TRIGGER.exec(code))) {
      const t = translateTrigger(m);
      triggers.set(t.name, t.table);
      out.push(t.sql);
      kinds.push('trigger');
    } else if ((m = DROP_TRIGGER.exec(code))) {
      const [, ifExists, name] = m;
      if (triggers.has(name)) {
        out.push(`DROP TRIGGER IF EXISTS ${name} ON ${triggers.get(name)};\nDROP FUNCTION IF EXISTS ${fnName(name)}()`);
        triggers.delete(name);
        kinds.push('drop-trigger');
      } else if (ifExists) {
        kinds.push('drop-trigger-noop'); // SQLite: IF EXISTS on an unknown trigger does nothing
      } else {
        out.push(translateSql(stmt.trim()).text);
        kinds.push('passthrough');
      }
    } else if (VACUUM_INTO.test(code)) {
      throw vacuumError();
    } else {
      out.push(translateSql(stmt.trim()).text);
      kinds.push('passthrough');
    }
  }
  return { sql: out.length ? out.join(';\n') : null, kinds };
}

const TABLE_INFO_SQL = (table) =>
  'SELECT c.ordinal_position - 1 AS cid, c.column_name::text AS name, upper(c.data_type)::text AS type, ' +
  "(c.is_nullable = 'NO')::int AS notnull, c.column_default::text AS dflt_value, " +
  'COALESCE((SELECT k.ordinal_position FROM information_schema.table_constraints tc ' +
  'JOIN information_schema.key_column_usage k ON k.constraint_name = tc.constraint_name ' +
  'AND k.table_schema = tc.table_schema AND k.table_name = tc.table_name ' +
  "WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = 'public' AND tc.table_name = c.table_name " +
  'AND k.column_name = c.column_name), 0)::int AS pk ' +
  `FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = '${table}' ORDER BY c.ordinal_position`;

/** Rewrites prepare() text: PRAGMA table_info(t) is emulated, VACUUM INTO refused, anything else unchanged. */
function rewriteQuery(sql) {
  const m = PRAGMA_TABLE_INFO.exec(sql);
  if (m) return TABLE_INFO_SQL(m[2]);
  if (VACUUM_INTO.test(stripComments(sql))) throw vacuumError();
  return sql;
}

const BEGIN = /^\s*(?:BEGIN|START\s+TRANSACTION)\b/i;
const SAVEPOINT = /^\s*SAVEPOINT\b/i;
const END_TX = /^\s*(?:COMMIT|END)\b/i;
const ROLLBACK_ALL = /^\s*ROLLBACK\b(?!\s+(?:TRANSACTION\s+)?TO\b)/i;

/**
 * Whether the connection is inside a transaction after `sql` ran, given that it was `inTx` before.
 * `ok` false (the statement failed): only COMMIT/ROLLBACK still end the transaction (PostgreSQL ends it either way).
 */
function txState(sql, inTx, ok = true) {
  let state = inTx;
  for (const stmt of splitStatements(sql)) {
    const code = stripComments(stmt);
    if (END_TX.test(code) || ROLLBACK_ALL.test(code)) state = false;
    else if (ok && (BEGIN.test(code) || SAVEPOINT.test(code))) state = true;
  }
  return state;
}

/** Lower-case names of the tables, indexes and triggers that a SQLite schema text creates with IF NOT EXISTS. */
function schemaObjectsOf(text) {
  const out = new Set();
  const re = /CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|TRIGGER)\s+IF\s+NOT\s+EXISTS\s+"?(\w+)"?/gi;
  let m;
  while ((m = re.exec(text))) out.add(m[1].toLowerCase());
  return out;
}

module.exports = { splitStatements, stripComments, rewriteExec, rewriteQuery, txState, schemaObjectsOf, fnName, TABLE_INFO_SQL };
