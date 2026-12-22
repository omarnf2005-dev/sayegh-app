'use strict';
// M1.2b batch 4, PR 4.3: ratchet over the production call sites that send a statement on store data with no store context ((س6) in
// docs/migration-plan.md «الدفعة 4: PR plan»). It runs the 412 of `npm test` on SQLite (no PostgreSQL needed) with the recorder of
// test-pg/context-audit/ (preload.cjs + recorder.cjs): every client clientOf(db) creates is wrapped, and every statement on a store
// table sent while currentStore() is undefined is recorded with its production file (an unknown caller counts as '?').
// The closed list is lib/db/store-context-allow.json, the list the PostgreSQL adapter lets through: the comparison is exact.
// Every recorded statement must match an entry (allowedEntry: same file, starts with the entry, same store tables), and every entry
// must be matched by the run. So a new context-free site fails, and so does a fixed one that was not taken off the list. PRs 4.4
// to 4.6 take their files' entries off ('until'), and 4.8 replaces the cross-store ones with SECURITY DEFINER functions.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { CONTEXT_FREE, allowedEntry, storeTablesOf, withStore } = require('../lib/db/store-context.ts');
const { createSqliteClient } = require('../lib/db/adapters/sqlite.ts');
const { open } = require('../db');
const { createRecorder } = require('./context-audit/recorder.cjs');

const ROOT = path.join(__dirname, '..');
const TESTS = fs.readdirSync(ROOT).filter((f) => /^test\d*\.js$/.test(f)).sort((a, b) => (Number(a.slice(4, -3)) || 1) - (Number(b.slice(4, -3)) || 1));

// Counts per file and per PR after PR 4.8a (PR 4.3: 134, PR 4.4: 84, PR 4.5: 49, PR 4.6: 34); the table in the plan is written from these. A change must say why in its PR.
const COUNTS = {
  'admin.js': 13, 'billing.js': 4, 'payments.js': 7, // PR 4.8a: users.js 4, routes.js 5 and prices.js 1 left for cross() (DEFINER functions)
};
const BY_PR = { '4.8': 24 }; // PR 4.4: 134 -> 84; PR 4.5: 84 -> 49; PR 4.6: 49 -> 34; PR 4.8a: 34 -> 24 (the users.js, routes.js and prices.js paths call DEFINER functions through cross(); keyAuth's last_used stamp runs in the key's store context)

test('the closed list: well formed, one entry per (file, sql, tables), counts as written in the plan', () => {
  const keys = new Set();
  for (const e of CONTEXT_FREE) {
    assert.ok(/^(bin\/)?[a-z0-9_-]+\.js$/.test(e.file), e.file);
    assert.ok(['4.8'].includes(e.until), e.until); // PR 4.6: no 4.6 entry is left
    assert.ok(e.tables.length > 0 && e.tables.every((t) => typeof t === 'string'), e.sql);
    assert.ok(e.sql.length >= 20, `an entry names enough of its statement: ${e.sql}`);
    assert.ok(e.prefix === undefined || e.prefix === true, e.sql);
    const full = storeTablesOf(e.sql);
    assert.ok(full.every((t) => e.tables.includes(t)), `the tables of the entry text are in its tables: ${e.sql}`);
    const k = `${e.file}|${e.sql}|${e.tables}`;
    assert.ok(!keys.has(k), `duplicate entry: ${k}`);
    keys.add(k);
  }
  const files = {}, prs = {};
  for (const e of CONTEXT_FREE) { files[e.file] = (files[e.file] || 0) + 1; prs[e.until] = (prs[e.until] || 0) + 1; }
  assert.deepEqual(files, COUNTS);
  assert.deepEqual(prs, BY_PR);
});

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

test('store-context ratchet: every context-free statement on store data that the 412 reach matches the closed list, and every entry is reached', { timeout: 300000 }, () => {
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
    const problems = [];
    const outside = [...new Set(seen.filter((v) => v.file === '?' || !allowedEntry(v.file, v.sql)).map((v) => `${v.file}:${v.line} ${v.sql.replace(/\s+/g, ' ').slice(0, 120)}`))].sort();
    if (outside.length) problems.push(`statements on store data with no store context outside the closed list (set the context: withStore/withStoreTx):\n    ${outside.join('\n    ')}`);
    const reached = new Set(seen.map((v) => allowedEntry(v.file, v.sql)).filter(Boolean));
    const stale = CONTEXT_FREE.filter((e) => !reached.has(e)).map((e) => `${e.file} ${e.sql.slice(0, 100)}`);
    if (stale.length) problems.push(`entries of the closed list that the 412 no longer reach (take them off lib/db/store-context-allow.json):\n    ${stale.join('\n    ')}`);
    assert.deepEqual(problems, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
