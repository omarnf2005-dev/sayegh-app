'use strict';
// TEST-ONLY (M1.2b batch 2, PR G): the verdict of `npm run test:on-pg`, as pure functions. test-pg/run-on-pg.mjs does the
// I/O (database setup, spawning, polling, printing, cleanup) and asks this module what the run means; no file, process or
// database is touched here, so test-pg/run-on-pg-verdict.test.js can feed it synthetic input.
//
// A per-process report (written by test-pg/preload.cjs as p<pid>.json) looks like
//   { pid, file, handles, calls, peak, evictions, overCap, asApp, asDefiner, asOwner, skipped: { "<test name>": <times it was skipped> }, problems }
// (asApp, asDefiner, asOwner: statements sent as dhahab_app, as dhahab_definer and as the owner, PR 4.9)
// and a skip-list entry is { file, name, group, reason } (test-pg/bridge/skip.cjs).

/** The counters of the final `# key value` block of node:test's TAP reporter; NaN for a line that is missing or not a number. */
const SUMMARY_KEYS = [
  ['tests', 'tests'],
  ['pass', 'pass'],
  ['fail', 'fail'],
  ['skipped', 'skipped'],
  ['cancelled', 'cancelled'],
  ['duration_ms', 'durationMs'],
];

function parseTapSummary(tap) {
  const text = typeof tap === 'string' ? tap : '';
  const out = {};
  for (const [key, field] of SUMMARY_KEYS) {
    const m = new RegExp(`^# ${key} (\\S+)$`, 'm').exec(text);
    out[field] = m ? Number(m[1]) : NaN;
  }
  return out;
}

/** The sums and maxima the run prints (a report counts as zero for a counter it lacks, never as NaN). */
function aggregateReports(reports) {
  const sum = (k) => reports.reduce((a, r) => a + (r[k] || 0), 0);
  return {
    handles: sum('handles'),
    calls: sum('calls'),
    peakPerProcess: reports.reduce((a, r) => Math.max(a, r.peak || 0), 0),
    evictions: sum('evictions'),
    overCap: sum('overCap'),
    asApp: sum('asApp'),
    asDefiner: sum('asDefiner'),
    asOwner: sum('asOwner'),
  };
}

/** For every skip-list entry, how many tests of its file the processes reported as skipped under that name (summed). */
function skipMatches(skipList, reports) {
  return skipList.map((entry) => ({
    entry,
    n: reports.reduce((a, r) => a + (r.file === entry.file ? (r.skipped && r.skipped[entry.name]) || 0 : 0), 0),
  }));
}

/**
 * Every reason the run is not good, as text; an empty array means a good run.
 * totals: parseTapSummary(...), reports: the per-process reports, skipList: loadSkipList(...), exitCode: that of `node --test`.
 */
function buildProblems({ totals, reports, skipList, exitCode }) {
  const problems = [];
  const missing = SUMMARY_KEYS.map(([, f]) => f).filter((f) => !Number.isFinite(totals[f]));
  if (missing.length) problems.push(`the TAP summary is missing or not parseable (no number for: ${missing.join(', ')})`);
  // The counter rules below compare numbers; a NaN would make every comparison silently false, which is what `missing` reports.
  if (totals.fail > 0) problems.push(`${totals.fail} tests failed`);
  if (totals.cancelled > 0) problems.push(`${totals.cancelled} tests were cancelled`);
  if (Number.isFinite(totals.tests) && Number.isFinite(totals.pass) && Number.isFinite(totals.skipped) && totals.pass + totals.skipped !== totals.tests) {
    problems.push(`pass (${totals.pass}) + skipped (${totals.skipped}) is not tests (${totals.tests})`);
  }
  for (const { entry, n } of skipMatches(skipList, reports)) {
    if (n !== 1) problems.push(`skip list entry ${entry.file}: "${entry.name}" matched ${n} tests (expected exactly 1)`);
  }
  if (Number.isFinite(totals.skipped) && totals.skipped !== skipList.length) {
    problems.push(`${totals.skipped} tests were skipped, the skip list has ${skipList.length}`);
  }
  const agg = aggregateReports(reports);
  if (agg.handles === 0) problems.push('the bridge served no database handle: the preload was not active');
  // PR 4.9: the gate runs production code as dhahab_app under RLS, and the cross-store paths as dhahab_definer
  else {
    if (agg.asApp === 0) problems.push('no statement ran as dhahab_app: the roles of PR 4.9 were not applied');
    if (agg.asDefiner === 0) problems.push('no statement ran as dhahab_definer: the cross-store paths were not recognised');
  }
  if (exitCode !== 0) problems.push(`node --test exited with code ${exitCode}`);
  return problems;
}

module.exports = { parseTapSummary, aggregateReports, skipMatches, buildProblems };
