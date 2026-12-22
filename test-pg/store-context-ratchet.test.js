'use strict';
// M1.2b batch 4, PR 4.3: ratchet over the production call sites that send a statement on store data with no store context ((س6) in
// docs/migration-plan.md «الدفعة 4: PR plan»). It runs the 412 of `npm test` on SQLite (no PostgreSQL needed) with the recorder of
// test-pg/context-audit/ (preload.cjs + recorder.cjs): every client clientOf(db) creates is wrapped, and every statement on a store
// table sent while currentStore() is undefined is recorded with its production file (an unknown caller counts as '?').
// Since PR 4.10 there is no closed list (it reached zero in 4.8b and was deleted, with the PostgreSQL adapter's stack capture): the run
// must record no site at all. A statement inside a registered cross-store path (lib/db/cross-store.ts) is not a context-free site.
// History: 134 sites in 4.3, 84 after 4.4, 49 after 4.5, 34 after 4.6, 24 after 4.8a, 0 after 4.8b.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { withStore } = require('../lib/db/store-context.ts');
const { createSqliteClient } = require('../lib/db/adapters/sqlite.ts');
const { open } = require('../db');
const { createRecorder } = require('./context-audit/recorder.cjs');

const ROOT = path.join(__dirname, '..');
const TESTS = fs.readdirSync(ROOT).filter((f) => /^test\d*\.js$/.test(f)).sort((a, b) => (Number(a.slice(4, -3)) || 1) - (Number(b.slice(4, -3)) || 1));

test('recorder: a context-free statement on store data is reported with its site; in a context, on platform data or from a test, it is not', async () => {
  const db = await open(':memory:');
  db.prepare("INSERT INTO stores(id,name,created_at) VALUES('R1','محل',1)").run();
  const seen = [];
  let site = { kind: 'production', file: 'x.js', line: 3 };
  const client = createRecorder({ siteOf: () => site, onContextFree: (file, line, sql) => seen.push(`${file}:${line} ${sql}`) })(createSqliteClient(db));
  await client.one('SELECT * FROM stores WHERE id=?', ['R1']);
  await client.tx(async (t) => t.run('UPDATE stores SET seq=seq+1 WHERE id=?', ['R1']));
  await withStore('R1', () => client.one('SELECT * FROM stores WHERE id=?', ['R1']));
  await client.one('SELECT * FROM plans LIMIT 1');
  site = { kind: 'test' };
  await client.one('SELECT * FROM stores WHERE id=?', ['R1']);
  site = { kind: 'unknown' };
  await client.one('SELECT seq FROM stores WHERE id=?', ['R1']);
  assert.deepEqual(seen, ['x.js:3 SELECT * FROM stores WHERE id=?', 'x.js:3 UPDATE stores SET seq=seq+1 WHERE id=?', '?:0 SELECT seq FROM stores WHERE id=?']);
  assert.equal(db.prepare("SELECT seq FROM stores WHERE id='R1'").get().seq, 1, 'the recorder changed nothing: every statement ran');
});

test('store-context ratchet: the 412 send no statement on store data without a store context, from any production site (no closed list, PR 4.10)', { timeout: 300000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-audit-'));
  try {
    const env = { ...process.env, DHAHAB_CONTEXT_AUDIT: dir, NODE_OPTIONS: `--require ${path.join(__dirname, 'context-audit', 'preload.cjs')}` };
    delete env.DHAHAB_TEST_ON_PG;
    delete env.DHAHAB_LOCK_AUDIT;
    delete env.NODE_TEST_CONTEXT; // set by the runner of this file; the child must run its own files, not report into ours
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', ...TESTS], { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const out = r.stdout + r.stderr;
    assert.equal(TESTS.length, 18, 'the 18 files of npm test');
    assert.match(out, /^# tests 412$/m, 'the 412 ran');
    assert.match(out, /^# fail 0$/m, 'and passed with the recorder in place');
    assert.equal(r.status, 0);
    const reports = fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
    const files = new Set(reports.map((x) => x.file));
    for (const f of TESTS) assert.ok(files.has(f), `a report from ${f}: the preload was active in every test process`);
    const seen = reports.flatMap((x) => x.seen);
    const sites = [...new Set(seen.map((v) => `${v.file}:${v.line} ${v.sql.replace(/\s+/g, ' ').slice(0, 120)}`))].sort();
    assert.deepEqual(sites, [], 'statements on store data with no store context (set it: withStore/withStoreTx, or a registered cross-store path)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
