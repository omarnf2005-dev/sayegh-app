'use strict';
// TEST-ONLY (M1.2b batch 4, PR 4.9; docs/migration-plan.md «الدفعة 4: PR plan»): who runs a statement that the bridge sends to
// PostgreSQL, decided on the calling thread where the store context and the caller are known. Used by test-pg/preload.cjs for
// `npm run test:on-pg`, and tested by test-pg/bridge-roles.test.js. Never imported by production code.
//   { as: 'definer' }        inside a registered cross-store path (lib/db/cross-store.ts crossSite()): what its SECURITY DEFINER
//                            function runs as on PostgreSQL (definer.test.js compares each function with the statement);
//   { as: 'owner' }          the tests' own statements (callerSite: a test file) and db.js start-up work (the schema and repair
//                            statements that the migrations job owns on PostgreSQL): the connecting role, which owns the tables;
//   { as: 'app', store }     everything else, production code: dhahab_app under RLS with app.store_id = the store context of the call,
//                            or '' without one (RLS then shows and accepts no store row: fail closed).
const { currentStore } = require('../../lib/db/store-context.ts');
const { callerSite } = require('../lib/caller-site.cjs');
const { crossSite } = require('../../lib/db/cross-store.ts');

const OWN = ['/test-pg/bridge/', '/test-pg/preload.cjs'];

/** The caller's stack without the bridge's own frames (they are under test-pg/, which callerSite counts as a test file). */
const stackNow = () => new Error().stack.split('\n').filter((l) => !OWN.some((o) => l.includes(o))).join('\n');

function whoOf(stack = stackNow) {
  if (crossSite() !== undefined) return { as: 'definer' };
  const site = callerSite(stack());
  if (site.kind === 'test' || (site.kind === 'production' && site.file === 'db.js')) return { as: 'owner' };
  return { as: 'app', store: currentStore() ?? '' };
}

module.exports = { whoOf, stackNow };
