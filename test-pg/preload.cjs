'use strict';
// TEST-ONLY (M1.2b batch 2, PR E, decision 36): runs the unedited tests of `npm test` on PostgreSQL.
// Loaded with NODE_OPTIONS=--require <this file> by test-pg/run-on-pg.mjs (`npm run test:on-pg`). It does nothing
// at all unless DHAHAB_TEST_ON_PG=1. When active, CommonJS `require('node:sqlite')` returns a copy of the module whose
// DatabaseSync and StatementSync are the synchronous PostgreSQL bridge (test-pg/bridge/), and `require('node:test')`
// returns node:test with the tests of test-pg/skip-list.json reported as skipped. The hook is Module._load, so an
// ESM `import ... from 'node:sqlite'` would bypass it: test-pg/bridge-scan.test.js forbids that in production code.
// Never imported by production code.
//
// Environment (set by run-on-pg.mjs): DATABASE_URL, DHAHAB_PG_TEMPLATE, DHAHAB_PG_PREFIX, DHAHAB_PG_MAX_CONN (12),
// DHAHAB_PG_LOCK_TIMEOUT_MS (5000), DHAHAB_PG_STATEMENT_TIMEOUT_MS (30000), DHAHAB_PG_REPORT_DIR (per-process
// report for the run summary), DHAHAB_PG_SKIP_LIST (default test-pg/skip-list.json).
if (process.env.DHAHAB_TEST_ON_PG === '1') install();

function install() {
  const Module = require('node:module');
  const fs = require('node:fs');
  const path = require('node:path');
  const { createBridge } = require('./bridge/client.cjs');
  const { whoOf } = require('./bridge/who.cjs');
  const { loadSkipList, createSkipper } = require('./bridge/skip.cjs');
  const env = process.env;
  if (env.DHAHAB_PG_AS_OWNER !== '1') Error.stackTraceLimit = Math.max(Error.stackTraceLimit, 60); // callerSite reads the stack
  const int = (v, d) => (v === undefined || v === '' ? d : Number.parseInt(v, 10));

  const bridge = createBridge({
    // PR 4.9: production code as dhahab_app under RLS (or dhahab_definer in a cross-store path), the tests' own statements as the
    // owner (test-pg/bridge/who.cjs). DHAHAB_PG_AS_OWNER=1 runs everything as the connecting role, as before 4.9 (diagnosis only).
    whoOf: env.DHAHAB_PG_AS_OWNER === '1' ? undefined : whoOf,
    url: env.DATABASE_URL,
    template: env.DHAHAB_PG_TEMPLATE,
    prefix: env.DHAHAB_PG_PREFIX,
    maxConnections: int(env.DHAHAB_PG_MAX_CONN, 12),
    lockTimeoutMs: int(env.DHAHAB_PG_LOCK_TIMEOUT_MS, 5000),
    statementTimeoutMs: int(env.DHAHAB_PG_STATEMENT_TIMEOUT_MS, 30000),
  });
  const realSqlite = require('node:sqlite');
  const sqlite = Object.freeze({ ...realSqlite, DatabaseSync: bridge.DatabaseSync, StatementSync: bridge.StatementSync });

  // The node:test runner process itself (`node --test files...`) only spawns the test files; it defines no tests.
  const runner = process.execArgv.includes('--test');
  const file = path.basename(process.argv[1] || '');
  const skipper = createSkipper(runner ? [] : loadSkipList(env.DHAHAB_PG_SKIP_LIST || undefined), file);
  const realTest = require('node:test');
  const test = skipper.wrap(realTest);

  const load = Module._load;
  Module._load = function (request) {
    if (request === 'node:sqlite') return sqlite;
    if (request === 'node:test' || request === 'test') return test;
    return load.apply(this, arguments);
  };

  process.on('exit', () => {
    const problems = skipper.problems();
    for (const p of problems) console.error(`[test:on-pg] ${p}`);
    if (problems.length) process.exitCode = 1;
    if (env.DHAHAB_PG_REPORT_DIR && !runner) {
      const s = bridge.stats();
      const report = { pid: process.pid, file, ...s, skipped: Object.fromEntries(skipper.counts), problems };
      try {
        fs.writeFileSync(path.join(env.DHAHAB_PG_REPORT_DIR, `p${process.pid}.json`), JSON.stringify(report));
      } catch {
        /* the report directory is gone (the run was cancelled) */
      }
    }
  });
}
