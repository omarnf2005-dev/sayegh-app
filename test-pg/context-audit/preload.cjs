'use strict';
// TEST-ONLY (M1.2b batch 4, PR 4.3): loaded with NODE_OPTIONS=--require <this file> by test-pg/store-context-ratchet.test.js. Does
// nothing unless DHAHAB_CONTEXT_AUDIT names a report directory. Then every client clientOf(db) creates is wrapped (wrapNewClients)
// by the recorder of test-pg/context-audit/recorder.cjs. Each test process writes p<pid>.json.
if (process.env.DHAHAB_CONTEXT_AUDIT) install(process.env.DHAHAB_CONTEXT_AUDIT);

function install(dir) {
  const fs = require('node:fs');
  const path = require('node:path');
  Error.stackTraceLimit = 60;
  const { wrapNewClients } = require('../../lib/db/client-of.ts');
  const { createRecorder } = require('./recorder.cjs');
  const seen = new Map();
  wrapNewClients(createRecorder({ onContextFree: (file, line, sql) => { const k = file + '\u0000' + sql; if (!seen.has(k)) seen.set(k, { file, line, sql }); } }));
  const runner = process.execArgv.includes('--test');
  process.on('exit', () => {
    if (runner) return;
    try { fs.writeFileSync(path.join(dir, `p${process.pid}.json`), JSON.stringify({ file: path.basename(process.argv[1] || ''), seen: [...seen.values()] })); } catch { /* dir gone */ }
  });
}
