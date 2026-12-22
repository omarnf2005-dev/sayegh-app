'use strict';
// TEST-ONLY (M1.2b step 3b, PR 2): loaded with NODE_OPTIONS=--require <this file> by test-pg/store-lock-ratchet.test.js. Does
// nothing unless DHAHAB_LOCK_AUDIT names a report directory. Then every client clientOf(db) creates is wrapped (wrapNewClients)
// by the recorder of test-pg/lock-audit/recorder.cjs, so production code reached through clientOf(db) is observed; the database
// itself is the real SQLite and nothing it does changes. Each test process writes p<pid>.json.
if (process.env.DHAHAB_LOCK_AUDIT) install(process.env.DHAHAB_LOCK_AUDIT);

function install(dir) {
  const fs = require('node:fs');
  const path = require('node:path');
  Error.stackTraceLimit = 60;
  const { wrapNewClients } = require('../../lib/db/client-of.ts');
  const { createRecorder } = require('./recorder.cjs');
  const seen = [];
  wrapNewClients(createRecorder({ onViolation: (kind, site, sql) => seen.push({ kind, site, sql: sql.slice(0, 120) }) }));
  const runner = process.execArgv.includes('--test');
  process.on('exit', () => {
    if (runner) return;
    try { fs.writeFileSync(path.join(dir, `p${process.pid}.json`), JSON.stringify({ file: path.basename(process.argv[1] || ''), seen })); } catch { /* dir gone */ }
  });
}
