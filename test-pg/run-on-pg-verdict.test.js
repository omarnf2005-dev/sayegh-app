'use strict';
// M1.2b batch 2, PR G: the verdict of `npm run test:on-pg` (test-pg/bridge/verdict.cjs) is what makes the CI job a gate, so
// each way a run can be bad is tested here with synthetic input. No database is needed. A failing check that is NOT here would
// let a broken run pass: every rule below has a test that fails when the rule is negated or deleted (PR G description).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseTapSummary, aggregateReports, skipMatches, buildProblems } = require('./bridge/verdict.cjs');
const { loadSkipList } = require('./bridge/skip.cjs');

// ---- fixtures -----------------------------------------------------------------------------------------------------------

/** The tail of a real `node --test --test-reporter=tap` run (Node 22) of a good PostgreSQL run: 375 tests, 23 skipped. */
const GOOD_TAP = `TAP version 13
# Subtest: users: scrypt hash
ok 1 - users: scrypt hash
  ---
  duration_ms: 12.104042
  type: 'test'
  ...
# Subtest: ترحيل قاعدة قديمة (بلا 22/14/9) دون فقد بيانات
ok 2 - ترحيل قاعدة قديمة (بلا 22/14/9) دون فقد بيانات # SKIP PostgreSQL run: legacy
  ---
  duration_ms: 0.5
  type: 'test'
  ...
1..2
# tests 375
# suites 0
# pass 352
# fail 0
# cancelled 0
# skipped 23
# todo 0
# duration_ms 15296.443
`;

const entry = (file, name) => ({ file, name, group: 'g', reason: 'r' });
const SKIP = [entry('a.js', 'one'), entry('a.js', 'two'), entry('b.js', 'one')];
// One report per test process; each skipped test appears once, in the process of its own file.
const report = (over = {}) => ({ pid: 1, file: 'a.js', handles: 5, calls: 100, peak: 3, evictions: 0, overCap: 0, asApp: 60, asDefiner: 10, asOwner: 30, skipped: {}, problems: [], ...over });
const GOOD_REPORTS = () => [report({ pid: 1, file: 'a.js', skipped: { one: 1, two: 1 } }), report({ pid: 2, file: 'b.js', skipped: { one: 1 } })];
const GOOD_TOTALS = () => ({ tests: 10, pass: 7, fail: 0, skipped: 3, cancelled: 0, durationMs: 1234.5 });
const good = (over = {}) => ({ totals: GOOD_TOTALS(), reports: GOOD_REPORTS(), skipList: SKIP, exitCode: 0, ...over });

// ---- the good run ---------------------------------------------------------------------------------------------------------

test('verdict: a good run has no problem', () => {
  assert.deepEqual(buildProblems(good()), []);
});

test('verdict: the real skip list and a report per entry make a good run (the shape run-on-pg.mjs feeds in)', () => {
  const list = loadSkipList();
  assert.equal(list.length, 23);
  const byFile = new Map();
  for (const e of list) byFile.set(e.file, { ...(byFile.get(e.file) || {}), [e.name]: 1 });
  const reports = [...byFile].map(([file, skipped], i) => report({ pid: 100 + i, file, skipped }));
  assert.deepEqual(buildProblems({ totals: parseTapSummary(GOOD_TAP), reports, skipList: list, exitCode: 0 }), []);
});

// ---- the TAP parser ---------------------------------------------------------------------------------------------------------

test('tap: the summary block of a real run is parsed, duration_ms included', () => {
  assert.deepEqual(parseTapSummary(GOOD_TAP), { tests: 375, pass: 352, fail: 0, skipped: 23, cancelled: 0, durationMs: 15296.443 });
});

test('tap: counters are read from the final block only at line starts (a "# pass" inside a test title or YAML does not count)', () => {
  const tap = `TAP version 13\n# Subtest: x\nok 1 - x # pass 999\n  ---\n  note: '# fail 7'\n  ...\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# duration_ms 5\n`;
  assert.deepEqual(parseTapSummary(tap), { tests: 1, pass: 1, fail: 0, skipped: 0, cancelled: 0, durationMs: 5 });
});

test('tap: a missing summary (empty file, no file, a run killed before the reporter finished) gives NaN for every field', () => {
  for (const tap of ['', undefined, null, 'TAP version 13\n# Subtest: x\nok 1 - x\n']) {
    const t = parseTapSummary(tap);
    for (const k of ['tests', 'pass', 'fail', 'skipped', 'cancelled', 'durationMs']) assert.ok(Number.isNaN(t[k]), `${JSON.stringify(tap)}: ${k} is NaN`);
  }
});

test('tap: a summary missing one line, or with a value that is not a number, gives NaN for that field only', () => {
  const noCancelled = GOOD_TAP.replace('# cancelled 0\n', '');
  const t = parseTapSummary(noCancelled);
  assert.ok(Number.isNaN(t.cancelled));
  assert.equal(t.tests, 375);
  assert.equal(t.fail, 0);
  const junk = parseTapSummary(GOOD_TAP.replace('# fail 0', '# fail many'));
  assert.ok(Number.isNaN(junk.fail));
  assert.equal(junk.pass, 352);
});

test('tap: the parser reads what the installed node:test reporter really writes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dhverdict-'));
  try {
    const f = path.join(dir, 'sample.test.js');
    fs.writeFileSync(f, "const t = require('node:test');\nt('p1', () => {});\nt('p2', () => {});\nt('s1', { skip: 'because' }, () => {});\nt('f1', () => { throw new Error('boom'); });\n");
    const env = { ...process.env };
    for (const k of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS']) delete env[k]; // a nested run must not think it is a child of this one
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', f], { encoding: 'utf8', env, timeout: 60000 });
    assert.equal(r.status, 1, 'the sample has a failing test');
    const t = parseTapSummary(r.stdout);
    assert.equal(t.tests, 4);
    assert.equal(t.pass, 2);
    assert.equal(t.fail, 1);
    assert.equal(t.skipped, 1);
    assert.equal(t.cancelled, 0);
    assert.ok(Number.isFinite(t.durationMs) && t.durationMs > 0);
    // ... and the verdict reads that run as bad, in the two ways a real failing run is bad.
    const problems = buildProblems({ totals: t, reports: [report({ file: 'sample.test.js', skipped: { s1: 1 } })], skipList: [entry('sample.test.js', 's1')], exitCode: r.status });
    assert.deepEqual(problems, ['1 tests failed', 'pass (2) + skipped (1) is not tests (4)', 'node --test exited with code 1']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- every way a run is bad -----------------------------------------------------------------------------------------------

test('verdict: no TAP summary at all is a problem that names the missing fields (not a silent pass of every comparison)', () => {
  const none = buildProblems(good({ totals: parseTapSummary('') }));
  assert.equal(none.length, 1, `only the summary problem, no "NaN tests" noise: ${JSON.stringify(none)}`);
  assert.match(none[0], /^the TAP summary is missing or not parseable \(no number for: tests, pass, fail, skipped, cancelled, durationMs\)$/);
});

test('verdict: one unparseable counter is a problem, whichever it is', () => {
  for (const k of ['tests', 'pass', 'fail', 'skipped', 'cancelled', 'durationMs']) {
    const totals = { ...GOOD_TOTALS(), [k]: NaN };
    const p = buildProblems(good({ totals }));
    assert.ok(p.some((m) => m.startsWith('the TAP summary is missing or not parseable') && m.includes(k)), `${k}: ${JSON.stringify(p)}`);
  }
});

test('verdict: a failed test is a problem (fail > 0), and fail = 0 is not', () => {
  const p = buildProblems(good({ totals: { ...GOOD_TOTALS(), fail: 1 } }));
  assert.deepEqual(p, ['1 tests failed']);
  assert.deepEqual(buildProblems(good({ totals: { ...GOOD_TOTALS(), fail: 0 } })), []);
});

test('verdict: a cancelled test is a problem (cancelled > 0), and cancelled = 0 is not', () => {
  const p = buildProblems(good({ totals: { ...GOOD_TOTALS(), cancelled: 2 } }));
  assert.deepEqual(p, ['2 tests were cancelled']);
});

test('verdict: pass + skipped must be tests, in either direction', () => {
  assert.deepEqual(buildProblems(good({ totals: { ...GOOD_TOTALS(), tests: 11 } })), ['pass (7) + skipped (3) is not tests (11)']);
  assert.deepEqual(buildProblems(good({ totals: { ...GOOD_TOTALS(), tests: 9 } })), ['pass (7) + skipped (3) is not tests (9)']);
  assert.deepEqual(buildProblems(good({ totals: { ...GOOD_TOTALS(), pass: 8 } })), ['pass (8) + skipped (3) is not tests (10)']);
});

test('verdict: the skipped count must be the skip-list length, in either direction', () => {
  // Keep pass + skipped = tests so that only this rule speaks.
  const more = buildProblems(good({ totals: { tests: 10, pass: 6, fail: 0, skipped: 4, cancelled: 0, durationMs: 1 } }));
  assert.deepEqual(more, ['4 tests were skipped, the skip list has 3']);
  const fewer = buildProblems(good({ totals: { tests: 10, pass: 8, fail: 0, skipped: 2, cancelled: 0, durationMs: 1 } }));
  assert.deepEqual(fewer, ['2 tests were skipped, the skip list has 3']);
});

test('verdict: a skip-list entry matched by no test is a problem (the exact text of the in-process check)', () => {
  const reports = [report({ pid: 1, file: 'a.js', skipped: { one: 1 } }), report({ pid: 2, file: 'b.js', skipped: { one: 1 } })];
  assert.deepEqual(buildProblems(good({ reports })), ['skip list entry a.js: "two" matched 0 tests (expected exactly 1)']);
});

test('verdict: a skip-list entry matched twice is a problem, inside one process or across two', () => {
  const inOne = [report({ pid: 1, file: 'a.js', skipped: { one: 2, two: 1 } }), report({ pid: 2, file: 'b.js', skipped: { one: 1 } })];
  assert.deepEqual(buildProblems(good({ reports: inOne })), ['skip list entry a.js: "one" matched 2 tests (expected exactly 1)']);
  const acrossTwo = [...GOOD_REPORTS(), report({ pid: 3, file: 'a.js', skipped: { two: 1 } })];
  assert.deepEqual(buildProblems(good({ reports: acrossTwo })), ['skip list entry a.js: "two" matched 2 tests (expected exactly 1)']);
});

test('verdict: a skip-list match counts only in the file of the entry (same name in another file does not)', () => {
  // b.js reports "two", which is only listed for a.js; a.js reports nothing for "two".
  const reports = [report({ pid: 1, file: 'a.js', skipped: { one: 1 } }), report({ pid: 2, file: 'b.js', skipped: { one: 1, two: 1 } })];
  assert.deepEqual(buildProblems(good({ reports })), ['skip list entry a.js: "two" matched 0 tests (expected exactly 1)']);
  assert.deepEqual(skipMatches(SKIP, reports).map((m) => m.n), [1, 0, 1]);
});

test('verdict: no database handle served by the bridge is a problem (no report at all, or reports with zero handles)', () => {
  const msg = 'the bridge served no database handle: the preload was not active';
  // With no report every skip-list entry is unmatched too; the handle problem is among them.
  assert.ok(buildProblems(good({ reports: [] })).includes(msg));
  const zero = GOOD_REPORTS().map((r) => ({ ...r, handles: 0 }));
  assert.deepEqual(buildProblems(good({ reports: zero })), [msg]);
  // One handle in one process is enough.
  const one = GOOD_REPORTS().map((r, i) => ({ ...r, handles: i === 0 ? 1 : 0 }));
  assert.deepEqual(buildProblems(good({ reports: one })), []);
});

test('verdict (PR 4.9): a run where no statement ran as dhahab_app, or none as dhahab_definer, is a problem; one of each is enough', () => {
  const app = 'no statement ran as dhahab_app: the roles of PR 4.9 were not applied';
  const def = 'no statement ran as dhahab_definer: the cross-store paths were not recognised';
  const set = (o) => GOOD_REPORTS().map((r) => ({ ...r, ...o }));
  assert.deepEqual(buildProblems(good({ reports: set({ asApp: 0 }) })), [app]);
  assert.deepEqual(buildProblems(good({ reports: set({ asDefiner: 0 }) })), [def]);
  assert.deepEqual(buildProblems(good({ reports: set({ asApp: 0, asDefiner: 0 }) })), [app, def]);
  assert.deepEqual(buildProblems(good({ reports: GOOD_REPORTS().map((r, i) => ({ ...r, asApp: i === 0 ? 1 : 0, asDefiner: i === 1 ? 1 : 0 })) })), []);
  // reports written before PR 4.9 (no role counters) are a problem too: the gate never passes without the roles
  assert.deepEqual(buildProblems(good({ reports: GOOD_REPORTS().map(({ asApp, asDefiner, asOwner, ...r }) => r) })), [app, def]);
});

test('verdict: a child exit code other than 0 is a problem, with the code in the text', () => {
  assert.deepEqual(buildProblems(good({ exitCode: 1 })), ['node --test exited with code 1']);
  assert.deepEqual(buildProblems(good({ exitCode: 7 })), ['node --test exited with code 7']);
  assert.deepEqual(buildProblems(good({ exitCode: 0 })), []);
});

test('verdict: problems add up, one message per broken rule, in a stable order', () => {
  const p = buildProblems({
    totals: { tests: 10, pass: 5, fail: 2, skipped: 1, cancelled: 1, durationMs: 1 },
    reports: [report({ pid: 1, file: 'a.js', handles: 0, skipped: { one: 1 } })],
    skipList: SKIP,
    exitCode: 1,
  });
  assert.deepEqual(p, [
    '2 tests failed',
    '1 tests were cancelled',
    'pass (5) + skipped (1) is not tests (10)',
    'skip list entry a.js: "two" matched 0 tests (expected exactly 1)',
    'skip list entry b.js: "one" matched 0 tests (expected exactly 1)',
    '1 tests were skipped, the skip list has 3',
    'the bridge served no database handle: the preload was not active',
    'node --test exited with code 1',
  ]);
});

// ---- the aggregation of the per-process reports ---------------------------------------------------------------------------------

test('aggregate: handles, calls, evictions and overCap are summed; peak is the maximum, not the sum', () => {
  const a = aggregateReports([
    report({ pid: 1, handles: 5, calls: 100, peak: 12, evictions: 3, overCap: 0 }),
    report({ pid: 2, handles: 7, calls: 250, peak: 4, evictions: 1, overCap: 2 }),
    report({ pid: 3, handles: 0, calls: 0, peak: 9, evictions: 0, overCap: 1 }),
  ]);
  assert.deepEqual(a, { handles: 12, calls: 350, peakPerProcess: 12, evictions: 4, overCap: 3, asApp: 180, asDefiner: 30, asOwner: 90 });
});

test('aggregate: no report gives zeros, and a report without a counter counts it as zero (never NaN)', () => {
  const zero = { asApp: 0, asDefiner: 0, asOwner: 0 };
  assert.deepEqual(aggregateReports([]), { handles: 0, calls: 0, peakPerProcess: 0, evictions: 0, overCap: 0, ...zero });
  assert.deepEqual(aggregateReports([{ file: 'a.js', handles: 2 }]), { handles: 2, calls: 0, peakPerProcess: 0, evictions: 0, overCap: 0, ...zero });
});

test('aggregate: skip counts of the processes of one file are added before an entry is judged', () => {
  // a test file can be run by more than one process (a child spawned by a test inherits the preload): 1 + 0 is one match.
  const reports = [report({ pid: 1, file: 'a.js', skipped: { one: 1 } }), report({ pid: 2, file: 'a.js', skipped: {} }), report({ pid: 3, file: 'a.js', skipped: { two: 1 } }), report({ pid: 4, file: 'b.js', skipped: { one: 1 } })];
  assert.deepEqual(skipMatches(SKIP, reports).map((m) => m.n), [1, 1, 1]);
  assert.deepEqual(buildProblems(good({ reports })), []);
});
