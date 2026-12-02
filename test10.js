'use strict';
// M0.3 golden tests: outputs of engine.js, analytics.js and prices.js are compared against golden/fixtures/*.json.
// Default run = compare only. Rewriting fixtures requires the explicit opt-in UPDATE_GOLDEN=1 (see golden/README.md).
const G = require('./golden/lib'); // first: pins TZ before any Date-dependent code runs
const { test } = require('node:test');
const assert = require('node:assert/strict');

const MODULES = [
  require('./golden/cases-engine'),
  require('./golden/cases-analytics'),
  require('./golden/cases-prices'),
];

for (const spec of MODULES) {
  test(`golden: ${spec.module} (${spec.cases.length} cases) matches fixture`, async (t) => {
    const actual = await G.collect(spec);
    if (G.UPDATE) {
      G.writeFixture(spec.module, actual);
      t.diagnostic(`UPDATE_GOLDEN=1 wrote ${G.fixturePath(spec.module)} (comparison skipped; review the diff)`);
      return;
    }
    const expected = G.readFixture(spec.module);
    const problems = G.compare(actual, expected);
    assert.deepEqual(problems, [], `golden mismatches in ${spec.module} (${problems.length}):\n  ${problems.join('\n  ')}`);
  });
}
