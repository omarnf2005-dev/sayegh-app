'use strict';
// P8a.7: سكربت الحمل scripts/load/run.mjs يعمل ويطبع أسطره الأربعة بأحجام صغيرة، فلا يتعطّل بصمت بين قياس وآخر،
// ويرفض حجماً غير صالح. القياس الحقيقي يدوي، وأرقامه في docs/migration-plan.md («P8a.7 كما نُفّذ»). بلا DATABASE_URL (SQLite).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const script = path.join(__dirname, '..', 'scripts', 'load', 'run.mjs');
const run = (args) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script, ...args], { encoding: 'utf8', timeout: 120000 });

test('scripts/load/run.mjs: login, sync in batches of 200, and analytics, with small sizes', () => {
  const r = run(['--logins', '3', '--concurrency', '2', '--ops', '250', '--analytics', '2']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^login {6}n=3 {2}median [\d.]+ ms {2}p95 [\d.]+ ms/m);
  assert.match(r.stdout, /^sync\/200 {3}n=2 /m, 'two batches for 250 ops');
  assert.match(r.stdout, /^sync total 250 ops in [\d.]+ ms = [\d.]+ ops\/s$/m);
  assert.match(r.stdout, /^analytics {2}n=2 /m);
});

test('scripts/load/run.mjs refuses a size that is not a positive integer', () => {
  for (const [k, v] of [['--logins', '0'], ['--ops', '1.5'], ['--concurrency', 'x']]) {
    const r = run([k, v]);
    assert.notEqual(r.status, 0, k + ' ' + v);
    assert.match(r.stderr, new RegExp(k + ' must be a positive integer'));
  }
});
