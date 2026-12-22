'use strict';
// M1.2b step 3b, PR 2: ratchet over the production call sites that WRITE store data without the per-store lock (decision 23,
// rules L1-L4 of «3b: PR plan» in docs/migration-plan.md). It runs the 412 of `npm test` on SQLite (no PostgreSQL needed) with
// the recorder of test-pg/lock-audit/ (preload.cjs + recorder.cjs): every client clientOf(db) creates is wrapped, and two kinds
// of site are counted, as distinct "file:line" per production file:
//   'root'  a write on a store-bound table straight on the root client (outside any transaction);
//   'tx'    a root transaction that writes a store-bound table and whose first statement is not the store lock
//           (one `SELECT store_id FROM <t> WHERE id=?` may come first: rule L2).
// A site is the innermost production frame of the call, so a helper that writes (audit() in ops.js, logEvent() in billing.js)
// counts once at its own line, whoever calls it. Only sites that the 412 reach are seen: the inventory in the plan is the
// complete list; this table keeps the count honest while 3b PRs 3 to 11 lock the paths.
// Like prepare-ratchet.test.js the comparison is exact equality: a new unlocked site fails, and so does a fixed one that was not
// written down here. Every 3b PR LOWERS its file's row. PR 12 (close-out) leaves only the closed list of rule L8:
//   routes.js  keyAuth: one UPDATE of api_keys.last_used, one row, no multi-row invariant        (L8-a)
//   (L8-b, the global expireOrders sweep, is no longer needed since 3b PR 6: it runs one locked transaction per store)
//   users.js   createStore: the new store row is invisible to others before commit               (L8-c)
//   billing.js bootstrap at start-up, before the server listens                                   (L8-d)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { open } = require('../db');
const { createSqliteClient } = require('../lib/db/adapters/sqlite.ts');
const { LOCK_SQL } = require('../lib/db/store-lock.ts');
const { LOCK, NOT_STORE_DATA, storeTables, writtenTable, createRecorder, countByFile } = require('./lock-audit/recorder.cjs');

const ROOT = path.join(__dirname, '..');

// Distinct unlocked write sites per production file at main 2cce034 + this PR (no path changed yet). Lower a row when you lock
// a path; a file that reaches 0 leaves the table.
const EXPECTED = {
  // admin.js: 0 since 3b PR 11 (/subscribers/:id/meta and the subscription changes run in one locked transaction with their before)
  'billing.js': 1, //  bootstrap (L8-d); every other writer locks since 3b PR 5, and preview runs inside the locked quote since PR 6
  // legal.js: 0 since 3b PR 10 (every caller of record passes its locked tx: users.js since PR 7, POST /legal/accept since PR 10)
  // ops.js: 0 since 3b PR 3 (applyOp and audit() without tx lock the store first)
  // payments.js: 0 since 3b PR 6 (each order, submission, approval and refund path locks its store; the global expiry sweep runs one locked tx per store)
  // prices.js: 0 since 3b PR 8 (both syncStore blocks, testConnection and applyPending are locked transactions; withStoreLock removed)
  'routes.js': 1, //   keyAuth's last_used stamp (L8-a, a single root UPDATE); /prices/source, /apikeys (2), the POS webhook and the workshop portal lock since 3b PR 9
  // server.js: 0 since 3b PR 10 (/legal/accept and /conflicts/resolve are locked transactions; the submit audit is written in submitProof's)
  'users.js': 1, //    createStore (L8-c); every account operation locks since 3b PR 7
};

const TESTS = fs.readdirSync(ROOT).filter((f) => /^test\d*\.js$/.test(f)).sort((a, b) => (Number(a.slice(4, -3)) || 1) - (Number(b.slice(4, -3)) || 1));

test('recorder: which tables are store data, and which statements write them', () => {
  const t = storeTables();
  for (const name of ['stores', 'items', 'invoices', 'audit', 'changes', 'ops', 'subscriptions', 'payment_orders', 'users', 'api_keys']) assert.ok(t.has(name), name);
  for (const name of ['plans', 'plan_prices', 'platform_settings', 'legal_documents', 'receipt_counters', 'platform_admins', ...NOT_STORE_DATA]) assert.ok(!t.has(name), name);
  assert.equal(writtenTable('INSERT INTO items(id) VALUES(?)'), 'items');
  assert.equal(writtenTable("UPDATE stores SET seq=seq+1 WHERE id=?"), 'stores');
  assert.equal(writtenTable('DELETE FROM wa_queue WHERE id=?'), 'wa_queue');
  assert.equal(writtenTable('INSERT OR IGNORE INTO ops(x) VALUES(?)'), 'ops');
  assert.equal(writtenTable('SELECT * FROM items'), null);
  assert.equal(LOCK, LOCK_SQL.sqlite, 'the recorder looks for the lock statement of lib/db/store-lock.ts');
});

test('recorder: locked, lookup-then-locked and read-only transactions pass; an unlocked tx, a root write and nested writes are reported; calls with no production frame are ignored', async () => {
  const db = await open(':memory:');
  db.prepare("INSERT INTO stores(id,name,created_at) VALUES('R1','محل',1)").run();
  const seen = [];
  let site = 'x.js:1';
  const client = createRecorder({ siteOf: () => site, onViolation: (kind, s) => seen.push(kind + ' ' + s) })(createSqliteClient(db));
  const write = 'UPDATE stores SET seq=seq+1 WHERE id=?';
  await client.tx(async (tx) => { await tx.one(LOCK, ['R1']); await tx.run(write, ['R1']); });
  await client.tx(async (tx) => { await tx.one('SELECT store_id FROM items WHERE id=?', ['i']); await tx.one(LOCK, ['R1']); await tx.run(write, ['R1']); });
  await client.tx(async (tx) => { await tx.one('SELECT * FROM stores WHERE id=?', ['R1']); await tx.run('INSERT INTO plans(id,code,name,created_at) VALUES(?,?,?,?)', ['p', 'p', 'p', 1]); });
  assert.deepEqual(seen, [], 'locked first, one lookup then the lock, and a tx that writes no store data');
  site = 'a.js:2';
  await client.tx(async (tx) => { await tx.one('SELECT * FROM stores WHERE id=?', ['R1']); await tx.one(LOCK, ['R1']); await tx.run(write, ['R1']); });
  site = 'b.js:3';
  await client.tx(async (tx) => { await tx.one(LOCK, ['R1']).then(() => null); }).then(() => client.tx(async (tx) => tx.tx(async (inner) => inner.run(write, ['R1']))));
  site = 'c.js:4';
  await client.run(write, ['R1']);
  await client.one('SELECT * FROM stores', []);
  site = null;
  await client.run(write, ['R1']);
  await client.tx(async (tx) => tx.run(write, ['R1']));
  assert.deepEqual(seen, ['tx a.js:2', 'tx b.js:3', 'root c.js:4'], 'a read before the lock, a write in a nested scope, and a root write');
  assert.equal(db.prepare("SELECT seq FROM stores WHERE id='R1'").get().seq, 7, 'the recorder changed nothing: every write ran');
  assert.deepEqual(countByFile([{ site: 'x.js:1' }, { site: 'x.js:1' }, { site: 'x.js:9' }, { site: 'y.js:1' }]), { 'x.js': 2, 'y.js': 1 });
});

test('store-lock ratchet: unlocked store-data write sites per production file, over the 412, equal the written table', { timeout: 300000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-audit-'));
  try {
    const env = { ...process.env, DHAHAB_LOCK_AUDIT: dir, NODE_OPTIONS: `--require ${path.join(__dirname, 'lock-audit', 'preload.cjs')}` };
    delete env.DHAHAB_TEST_ON_PG;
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
    // test17.js also starts `node server.js`, which inherits NODE_OPTIONS and reports too (file server.js): counted like the rest.
    const seen = reports.flatMap((x) => x.seen);
    const got = countByFile(seen);
    const problems = [];
    for (const f of new Set([...Object.keys(EXPECTED), ...Object.keys(got)])) {
      const want = EXPECTED[f] || 0, have = got[f] || 0;
      if (want !== have) {
        const sites = [...new Set(seen.filter((v) => v.site.replace(/:\d+$/, '') === f).map((v) => `${v.kind} ${v.site} ${v.sql.slice(0, 60)}`))].sort();
        problems.push(`${f}: ${have} unlocked site(s), table says ${want}${have > want ? ' (a new unlocked write: take the store lock first, rule L2)' : ' (lower the table: a path was locked)'}\n    ${sites.join('\n    ')}`);
      }
    }
    assert.deepEqual(problems, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
