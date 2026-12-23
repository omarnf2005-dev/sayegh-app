'use strict';
// TEST-ONLY (M1.4.0, docs/migration-plan.md M1.4): the shape of what each domain module exports, so that moving a module from the root
// CommonJS file to lib/domain/<name>.ts (M1.4.1 to M1.4.9) keeps every export: the same names, and each name the same kind of thing
// (a class, the inStore wrapper or a plain function with its arity, a constant with its value). test-pg/domain-ts.test.js compares
// the live modules with test-pg/fixtures/domain-exports.json, which was written once from the CommonJS modules of main at 28fbc97:
//   node -e "require('fs').writeFileSync('test-pg/fixtures/domain-exports.json', JSON.stringify(require('./test-pg/lib/domain-exports.cjs').snapshot(), null, 2) + '\n')"
// A change to the fixture is a change of a module's interface and needs its own reason in the PR. Never imported by production code.
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');

// module -> its root CommonJS file before the move, its file after, and (for the archive) the names taken out of routes.js
const MODULES = {
  analytics: { source: 'analytics.js', target: 'lib/domain/analytics.ts' },
  billing: { source: 'billing.js', target: 'lib/domain/billing.ts' },
  legal: { source: 'legal.js', target: 'lib/domain/legal.ts' },
  ext: { source: 'ext.js', target: 'lib/domain/ext.ts' },
  ops: { source: 'ops.js', target: 'lib/domain/ops.ts' },
  prices: { source: 'prices.js', target: 'lib/domain/prices.ts' },
  payments: { source: 'payments.js', target: 'lib/domain/payments.ts' },
  archive: { source: 'routes.js', target: 'lib/domain/archive.ts', names: ['archiveMonths', 'listArchives', 'readArchive'] },
  admin: { source: 'admin.js', target: 'lib/domain/admin.ts' },
  // M1.5.0 (docs/migration-plan.md, M1.5): written from the CommonJS modules of main at 75a082a, before M1.5.1 and M1.5.2
  users: { source: 'users.js', target: 'lib/domain/users.ts' },
  google: { source: 'google.js', target: 'lib/auth/google.ts' },
};

// the inStore wrapper of analytics.js and billing.js: (db, store, ...rest) => withStore(store, () => fn(db, store, ...rest)), read with
// all whitespace removed: in a .ts module the source text of a function keeps blanks where its type annotations were (M1.4.1)
const IN_STORE = /^\(db,store,\.\.\.rest\)=>withStore\(store,\(\)=>fn\(db,store,\.\.\.rest\)\)$/;
const isClass = (f) => /^class[\s{]/.test(Function.prototype.toString.call(f));

function describe(v, depth = 0) {
  if (typeof v === 'function') {
    if (isClass(v)) return { type: 'class', name: v.name, length: v.length };
    if (IN_STORE.test(Function.prototype.toString.call(v).replace(/\s+/g, ''))) return { type: 'function', inStore: true, length: v.length };
    return { type: 'function', name: v.name, length: v.length };
  }
  if (v === null || typeof v !== 'object') return { type: typeof v, value: typeof v === 'number' && !Number.isFinite(v) ? String(v) : v };
  if (v instanceof Set) return { type: 'Set', values: [...v].map(String).sort() };
  if (v instanceof Map) return { type: 'Map', keys: [...v.keys()].map(String).sort() };
  if (v instanceof RegExp) return { type: 'RegExp', source: v.source, flags: v.flags };
  if (Array.isArray(v)) return { type: 'array', items: v.map((x) => describe(x, depth + 1)) };
  const keys = Object.keys(v).sort();
  if (depth >= 2) return { type: 'object', keys };
  return { type: 'object', entries: Object.fromEntries(keys.map((k) => [k, describe(v[k], depth + 1)])) };
}

/** The exports of one loaded module (or, for the archive, of the names it takes out of routes.js). */
function exportsOf(mod, names) {
  const keys = (names || Object.keys(mod)).filter((k) => k !== 'default' || typeof mod.default !== 'undefined');
  return Object.fromEntries(keys.sort().map((k) => [k, describe(mod[k])]));
}

/** The module as production loads it: lib/domain/<name>.ts when it has moved there, otherwise the root CommonJS file. */
function load(name, root = ROOT) {
  const m = MODULES[name], fs = require('node:fs');
  const moved = fs.existsSync(path.join(root, m.target));
  const mod = require(path.join(root, moved ? m.target : m.source));
  // ext exports one function; as an ES module it is the default export (the plan, M1.4.4), so compare the function itself
  return name === 'ext' && moved ? mod.default : mod;
}

function snapshot(root = ROOT) {
  return Object.fromEntries(Object.keys(MODULES).map((n) => {
    const mod = load(n, root);
    return [n, typeof mod === 'function' ? { self: describe(mod) } : exportsOf(mod, MODULES[n].names)];
  }));
}

module.exports = { MODULES, ROOT, describe, exportsOf, load, snapshot };
