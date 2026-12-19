// TEST-ONLY (M1.2b batch 2, PR E, decision 36): `npm run test:on-pg` runs the test files of `npm test`, unedited,
// on PostgreSQL through the synchronous bridge (test-pg/preload.cjs + test-pg/bridge/). `npm test` itself is unchanged.
// Needs DATABASE_URL (a role that may CREATE DATABASE), like test:pg.
//
// 1. Drops databases left by earlier runs (prefix dhonpg_), creates the template <run>_tpl (TEMPLATE template0, the cluster's
//    default collation, not C: PR F2), runs the migrations on it and adds the test-only sqlite_master view.
// 2. Runs `node --test` on the files of scripts.test in package.json with NODE_OPTIONS=--require test-pg/preload.cjs,
//    DHAHAB_TEST_ON_PG=1 and an explicit --test-concurrency so that processes x (cap + 1 admin connection) stays under
//    60 connections. Children spawned by the tests (test14, test17) inherit NODE_OPTIONS.
//    --test-force-exit: a test that fails before closing its server must not keep the run alive until the job timeout.
// 3. Prints the totals and the peak number of bridge connections (polled from pg_stat_activity), checks that the bridge
//    served handles and that every skip-list entry matched exactly one test, and drops every database of the run.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTemplate, dropDatabases, adminConnection } from './bridge/template.mjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { loadSkipList } = require('./bridge/skip.cjs');

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRELOAD = path.join(ROOT, 'test-pg', 'preload.cjs');
const BASE_PREFIX = 'dhonpg_';
const CONNECTION_BUDGET = 60;

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('test:on-pg needs DATABASE_URL (a role with CREATEDB), e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:on-pg');
  process.exit(1);
}
const cap = Number.parseInt(process.env.DHAHAB_PG_MAX_CONN || '12', 10);
if (!Number.isInteger(cap) || cap < 1) throw new Error('DHAHAB_PG_MAX_CONN must be a positive integer');
// Each test process: up to `cap` handle connections + 1 admin connection (CREATE DATABASE). One more process' worth is
// kept for the children that tests spawn (test17 starts `node server.js`, test14 the admin CLI).
const concurrency = Math.max(1, Math.floor(CONNECTION_BUDGET / (cap + 1)) - 1);

/** The test files and node flags of scripts.test (so this run can never drift from `npm test`). */
function testCommand() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const words = pkg.scripts.test.split(/\s+/).filter(Boolean);
  if (words[0] !== 'node' || !words.includes('--test')) throw new Error(`unexpected scripts.test: ${pkg.scripts.test}`);
  const files = words.filter((w) => w.endsWith('.js'));
  const flags = words.slice(1).filter((w) => w.startsWith('--') && w !== '--test');
  return { files, flags };
}

function summaryOf(tap) {
  const num = (k) => {
    const m = new RegExp(`^# ${k} (\\S+)$`, 'm').exec(tap);
    return m ? Number(m[1]) : NaN;
  };
  return { tests: num('tests'), pass: num('pass'), fail: num('fail'), skipped: num('skipped'), cancelled: num('cancelled'), durationMs: num('duration_ms') };
}

const run = `${BASE_PREFIX}${randomBytes(4).toString('hex')}`;
const template = `${run}_tpl`;
const reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dhonpg-'));
const tapFile = path.join(reportDir, 'run.tap');
const problems = [];
let exitCode = 1;

const stale = await dropDatabases(url, BASE_PREFIX);
if (stale) console.log(`[test:on-pg] dropped ${stale} stale database(s) of earlier runs`);
const t0 = Date.now();
await createTemplate(url, template);
console.log(`[test:on-pg] template ${template} ready in ${Date.now() - t0} ms; connection cap ${cap} per process, --test-concurrency=${concurrency}`);

// Peak of the bridge's connections across all processes (handle and admin connections).
const poller = adminConnection(url, 'dhahab-test-on-pg-poller');
let peakOverall = 0;
let polling = false;
const timer = setInterval(async () => {
  if (polling) return;
  polling = true;
  try {
    const [r] = await poller`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name LIKE 'dhahab-test-bridge%'`;
    if (r.n > peakOverall) peakOverall = r.n;
  } catch {
    /* polling is best effort */
  } finally {
    polling = false;
  }
}, 100);

try {
  const { files, flags } = testCommand();
  const args = [
    ...flags,
    '--test',
    `--test-concurrency=${concurrency}`,
    // A test that fails before it closes its HTTP server leaves the file's process alive; end it once its tests are done.
    '--test-force-exit',
    '--test-reporter=spec', '--test-reporter-destination=stdout',
    '--test-reporter=tap', `--test-reporter-destination=${tapFile}`,
    ...files,
  ];
  const env = {
    ...process.env,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${JSON.stringify(PRELOAD)}`.trim(),
    DHAHAB_TEST_ON_PG: '1',
    DHAHAB_PG_TEMPLATE: template,
    DHAHAB_PG_PREFIX: run,
    DHAHAB_PG_MAX_CONN: String(cap),
    DHAHAB_PG_REPORT_DIR: reportDir,
  };
  const started = Date.now();
  const code = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (c, sig) => resolve(sig ? 1 : c));
  });
  const wallMs = Date.now() - started;

  const totals = summaryOf(fs.existsSync(tapFile) ? fs.readFileSync(tapFile, 'utf8') : '');
  const reports = fs.readdirSync(reportDir).filter((f) => /^p\d+\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(reportDir, f), 'utf8')));
  const handles = reports.reduce((a, r) => a + r.handles, 0);
  const calls = reports.reduce((a, r) => a + r.calls, 0);
  const peakPerProcess = reports.reduce((a, r) => Math.max(a, r.peak), 0);
  const evictions = reports.reduce((a, r) => a + r.evictions, 0);
  const overCap = reports.reduce((a, r) => a + r.overCap, 0);

  const list = loadSkipList(process.env.DHAHAB_PG_SKIP_LIST || undefined);
  for (const e of list) {
    const n = reports.reduce((a, r) => a + (r.file === e.file ? r.skipped[e.name] || 0 : 0), 0);
    if (n !== 1) problems.push(`skip list entry ${e.file}: "${e.name}" matched ${n} tests (expected exactly 1)`);
  }
  if (totals.skipped !== list.length) problems.push(`${totals.skipped} tests were skipped, the skip list has ${list.length}`);
  if (handles === 0) problems.push('the bridge served no database handle: the preload was not active');
  if (code !== 0) problems.push(`node --test exited with code ${code}`);

  const lines = [
    `tests ${totals.tests} | pass ${totals.pass} | skipped ${totals.skipped} | fail ${totals.fail} | cancelled ${totals.cancelled} | duration ${(totals.durationMs / 1000).toFixed(1)} s (wall ${(wallMs / 1000).toFixed(1)} s)`,
    `bridge: ${handles} handles, ${calls} calls in ${reports.length} processes; peak connections ${peakOverall} overall (pg_stat_activity, budget ${CONNECTION_BUDGET}), ${peakPerProcess} per process (cap ${cap}); evictions ${evictions}, over cap ${overCap}`,
  ];
  console.log('');
  for (const l of lines) console.log(`[test:on-pg] ${l}`);
  for (const p of problems) console.error(`[test:on-pg] FAIL: ${p}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### test:on-pg (report only)\n\n${lines.map((l) => `- ${l}`).join('\n')}\n${problems.map((p) => `- FAIL: ${p}`).join('\n')}\n`);
  }
  exitCode = problems.length ? 1 : 0;
} finally {
  clearInterval(timer);
  await poller.end({ timeout: 5 });
  const dropped = await dropDatabases(url, run);
  console.log(`[test:on-pg] dropped ${dropped} database(s) of this run`);
  fs.rmSync(reportDir, { recursive: true, force: true });
}
process.exit(exitCode);
