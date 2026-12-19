'use strict';
// M1.2b batch 2, PR E: the TEST-ONLY preload (test-pg/preload.cjs) and the skip list (test-pg/skip-list.json).
// No database needed: the bridge starts its worker only when a database is opened, and none is here.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadSkipList } = require('./bridge/skip.cjs');

const ROOT = path.join(__dirname, '..');
const PRELOAD = path.join(__dirname, 'preload.cjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dhbp-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const baseEnv = () => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('DHAHAB_') || k === 'NODE_TEST_CONTEXT' || k === 'NODE_OPTIONS') delete env[k];
  return env;
};
const node = (args, env, cwd = ROOT) =>
  spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', ...args], { cwd, env, encoding: 'utf8', timeout: 60000 });

const PROBE = `
const s = require('node:sqlite'), t = require('node:test');
const real = !s.DatabaseSync.isPostgresBridge;
let version = null;
if (real) version = new s.DatabaseSync(':memory:').prepare('SELECT sqlite_version() AS v').get().v;
console.log(JSON.stringify({ real, version, testName: t.name }));`;

test('preload: without DHAHAB_TEST_ON_PG=1 it changes nothing (node:sqlite and node:test are the real modules)', () => {
  for (const flag of [undefined, '0', 'true', '']) {
    const env = baseEnv();
    if (flag !== undefined) env.DHAHAB_TEST_ON_PG = flag;
    const r = node(['--require', PRELOAD, '-e', PROBE], env);
    assert.equal(r.status, 0, r.stderr);
    const o = JSON.parse(r.stdout);
    assert.equal(o.real, true, `DHAHAB_TEST_ON_PG=${flag}`);
    assert.match(o.version, /^3\./);
    assert.equal(o.testName, 'test');
  }
});

test('preload: with DHAHAB_TEST_ON_PG=1, require("node:sqlite") gives the bridge and require("node:test") the wrapped runner', () => {
  const r = node(['--require', PRELOAD, '-e', PROBE], { ...baseEnv(), DHAHAB_TEST_ON_PG: '1' });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.equal(o.real, false);
  assert.notEqual(o.testName, 'test');
});

// A scratch test file and skip list: node --test with the preload active, no database involved.
function runSkip(entries, body) {
  const dir = fs.mkdtempSync(path.join(tmp, 'case-'));
  fs.writeFileSync(path.join(dir, 'a.test.js'), body);
  const list = path.join(dir, 'skip.json');
  fs.writeFileSync(list, JSON.stringify({ tests: entries.map((name) => ({ file: 'a.test.js', name, group: 'g', reason: 'because' })) }));
  const env = { ...baseEnv(), DHAHAB_TEST_ON_PG: '1', DHAHAB_PG_SKIP_LIST: list, NODE_OPTIONS: `--require ${JSON.stringify(PRELOAD)}` };
  return node(['--test', '--test-reporter=tap', 'a.test.js'], env, dir);
}
const BODY = "const test = require('node:test');\ntest('one', () => {});\ntest('two', () => { throw new Error('must be skipped'); });\ntest('dup', () => {});\ntest('dup', () => {});\n";

test('skip list: a listed test is reported as skipped with its reason, and still counted', () => {
  const r = runSkip(['two'], BODY);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ok 2 - two # SKIP PostgreSQL run: because$/m);
  assert.match(r.stdout, /^# tests 4$/m);
  assert.match(r.stdout, /^# skipped 1$/m);
});

test('skip list: an entry that matches no test, or more than one, fails the run', () => {
  const none = runSkip(['two', 'no such test'], BODY);
  assert.notEqual(none.status, 0);
  assert.match(none.stdout + none.stderr, /"no such test" matched 0 tests \(expected exactly 1\)/);
  const twice = runSkip(['dup'], BODY);
  assert.notEqual(twice.status, 0);
  assert.match(twice.stdout + twice.stderr, /"dup" matched 2 tests \(expected exactly 1\)/);
});

test('skip-list.json: 23 exact names (4 legacy SQLite, 6 typed columns, 13 SQLite adapter), each defined once in its file', () => {
  const list = loadSkipList();
  assert.equal(list.length, 23);
  const groups = {};
  for (const t of list) groups[t.group] = (groups[t.group] || 0) + 1;
  assert.deepEqual(groups, { 'legacy-sqlite': 4, 'typed-columns': 6, 'sqlite-adapter': 13 });
  const t13 = fs.readFileSync(path.join(ROOT, 'test13.js'), 'utf8').match(/^test\('/gm).length;
  assert.equal(list.filter((t) => t.file === 'test13.js').length, t13, 'every test of test13.js');
  for (const t of list) {
    const src = fs.readFileSync(path.join(ROOT, t.file), 'utf8');
    assert.equal(src.split(`test('${t.name}'`).length - 1, 1, `${t.file}: ${t.name}`);
    assert.ok(t.reason.length > 40, t.name);
  }
  const files = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts.test.split(/\s+/);
  for (const t of list) assert.ok(files.includes(t.file), `${t.file} is in scripts.test`);
});
