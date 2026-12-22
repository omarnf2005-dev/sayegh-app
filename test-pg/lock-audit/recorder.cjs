'use strict';
// TEST-ONLY (M1.2b step 3b, PR 2): records which production call sites write store-bound rows without the store lock (decision 23,
// rules L1-L4 of «3b: PR plan» in docs/migration-plan.md). Used by test-pg/lock-audit/preload.cjs over the 412 of `npm test`.
// A DbClient wrapper over the real SQLite client (bound to each new handle with bindClient): it changes nothing in the
// statements, their order or their results; it only looks.
//  - root write: run/query on the ROOT client whose SQL writes a store-bound table           -> kind 'root'
//  - unlocked tx: a ROOT tx that writes a store-bound table (in any nested scope) and whose
//    first statement is not the store lock (one `SELECT store_id FROM <t> WHERE id=?` may
//    come before it: rule L2)                                                                    -> kind 'tx'
// The site is the innermost production frame of the call (root *.js except test*.js, bin/, and lib/domain/ since M1.4.0); a call made straight from a
// test file has none and is ignored. Never imported by production code.
const fs = require('node:fs');
const path = require('node:path');
const { isProductionFile, isLibInfra } = require('../lib/caller-site.cjs');

const ROOT = path.join(__dirname, '..', '..');
const LOCK = 'SELECT id FROM stores WHERE id=?'; // LOCK_SQL.sqlite in lib/db/store-lock.ts
const LOOKUP = /^SELECT store_id FROM [a-z_]+ WHERE id=\?$/;

// Tables with a store_id column that are NOT store data: platform_audit is the platform owner's log of admin actions, whose
// store_id only names the target of the action (no per-store invariant, no hash chain).
const NOT_STORE_DATA = new Set(['platform_audit']);

/** Tables with a store_id column in lib/db/migrations/0001_baseline.sql, plus stores itself, minus NOT_STORE_DATA. */
function storeTables(root = ROOT) {
  const sql = fs.readFileSync(path.join(root, 'lib', 'db', 'migrations', '0001_baseline.sql'), 'utf8');
  const out = new Set(['stores']);
  for (const m of sql.matchAll(/CREATE TABLE ([a-z_]+)\(([\s\S]*?)\);/g)) if (/\bstore_id\b/.test(m[2]) && !NOT_STORE_DATA.has(m[1])) out.add(m[1]);
  return out;
}

/** The table a write statement changes, or null for a read. */
function writtenTable(sql) {
  const m = /^\s*(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+"?([a-z_]+)"?/i.exec(sql);
  return m ? m[1].toLowerCase() : null;
}

/** Innermost production frame "file:line" of the current stack, or null. */
function productionSite(root = ROOT, raw = new Error().stack) {
  const stack = raw.split('\n').slice(1);
  for (const line of stack) {
    const m = /\(?((?:file:\/\/)?\/[^():]+):(\d+):\d+\)?$/.exec(line.trim());
    if (!m) continue;
    const file = m[1].replace(/^file:\/\//, '');
    const rel = path.relative(root, file).split(path.sep).join('/');
    if (rel.startsWith('..') || rel.startsWith('node_modules')) continue;
    // M1.4.0: lib/domain/ is production (caller-site.cjs isLibInfra); the rest of lib/ is infrastructure, skipped
    if (isLibInfra(rel) || rel.startsWith('test-pg/') || rel.startsWith('e2e/') || rel.startsWith('golden/')) continue;
    if (/^test\d*\.js$/.test(rel)) return null; // called straight from a test: not production
    if (/\.js$/.test(rel) || isProductionFile(rel)) return `${rel}:${m[2]}`; // as before (any other *.js), plus lib/domain/*.ts
  }
  return null;
}

function createRecorder({ tables = storeTables(), siteOf = productionSite, onViolation }) {
  const bound = (sql) => { const t = writtenTable(sql); return t !== null && tables.has(t); };
  const lockedFirst = (stmts) => stmts[0] === LOCK || (LOOKUP.test(stmts[0] || '') && stmts[1] === LOCK);
  const wrapScope = (t, state) => {
    const note = (sql) => { state.stmts.push(sql); if (bound(sql)) state.writes = true; };
    return Object.assign(Object.create(t), {
      query: (s, p) => { note(s); return t.query(s, p); },
      one: (s, p) => { note(s); return t.one(s, p); },
      all: (s, p) => { note(s); return t.all(s, p); },
      run: (s, p) => { note(s); return t.run(s, p); },
      tx: (fn) => t.tx((inner) => fn(wrapScope(inner, state))),
    });
  };
  return (client) => Object.assign(Object.create(client), {
    query: (s, p) => { if (bound(s)) { const site = siteOf(); if (site) onViolation('root', site, s); } return client.query(s, p); },
    run: (s, p) => { if (bound(s)) { const site = siteOf(); if (site) onViolation('root', site, s); } return client.run(s, p); },
    tx: (fn) => {
      const site = siteOf(), state = { stmts: [], writes: false };
      const done = () => { if (site && state.writes && !lockedFirst(state.stmts)) onViolation('tx', site, state.stmts[0] || ''); };
      return client.tx((t) => fn(wrapScope(t, state))).finally(done);
    },
  });
}

/** Distinct sites per production file: { 'ops.js': 3, ... }, from a list of { kind, site }. */
function countByFile(violations) {
  const sites = new Map();
  for (const v of violations) { const f = v.site.replace(/:\d+$/, ''); if (!sites.has(f)) sites.set(f, new Set()); sites.get(f).add(v.site); }
  return Object.fromEntries([...sites].sort(([a], [b]) => a.localeCompare(b)).map(([f, s]) => [f, s.size]));
}

module.exports = { LOCK, NOT_STORE_DATA, storeTables, writtenTable, productionSite, createRecorder, countByFile };
