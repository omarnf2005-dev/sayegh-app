'use strict';
// M1.4.0 (docs/migration-plan.md, M1.4): the guard for moving the domain modules from the root CommonJS files to lib/domain/*.ts
// (M1.4.1 to M1.4.9), set up before any of them moves. No database needed.
//  1. every domain module exports what the CommonJS module of main exported at 28fbc97 (test-pg/fixtures/domain-exports.json): the
//     same names, and each name the same kind of thing (a class, the inStore wrapper or a plain function with its arity, a constant
//     with its value);
//  2. once a module has moved, its old root file is the one-line shim and nothing else, no production file requires the shim, both
//     paths give one and the same module object, and that object cannot be extended (require() of an ES module); the archive moves
//     out of routes.js, which keeps re-exporting the same three functions;
//  3. the four guards that read stacks or scan statements (test-pg/lib/caller-site.cjs, test-pg/lock-audit/recorder.cjs,
//     test-pg/parity.test.js, test-pg/order-by-guard.test.js) count lib/domain/ as production code: before M1.4.0 they skipped all of
//     lib/, so a moved module would have dropped out of them without a failure;
//  4. no test assigns to a domain module object (a module namespace is read-only: test-pg/lock-close.test.js did, rewritten here).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MODULES, ROOT, describe, snapshot, load } = require('./lib/domain-exports.cjs');
const { callerSite, isProductionFile, isLibInfra } = require('./lib/caller-site.cjs');
const { productionSite } = require('./lock-audit/recorder.cjs');

const FIXTURE = require('./fixtures/domain-exports.json');
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8');
const lines = (text) => text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
const moved = (root, name) => fs.existsSync(path.join(root, MODULES[name].target));

/** Production source files, repository-relative: root *.js (not test*.js), bin/**, lib/domain/**. */
function productionFiles(root) {
  const out = fs.readdirSync(root).filter((f) => f.endsWith('.js') && isProductionFile(f));
  for (const d of ['bin', 'lib/domain']) {
    if (!fs.existsSync(path.join(root, d))) continue;
    for (const f of fs.readdirSync(path.join(root, d), { recursive: true })) if (/\.(ts|js)$/.test(f)) out.push(d + '/' + f.split(path.sep).join('/'));
  }
  return out.sort();
}

/** What is wrong with the move of one module in a tree (files only, nothing loaded): [] when it has not moved or moved as planned. */
function shimProblems(root, name) {
  const m = MODULES[name], out = [];
  if (!fs.existsSync(path.join(root, m.target))) return out;
  const target = './' + m.target;
  if (name === 'archive') { // routes.js stays CommonJS until M1.6 and re-exports the three functions from lib/domain/archive.ts
    if (!read(root, 'routes.js').includes(`require('${target}')`)) out.push('routes.js does not take the archive from ' + target);
  } else if (fs.existsSync(path.join(root, m.source))) {
    const want = ["'use strict';", `module.exports = require('${target}');`];
    if (JSON.stringify(lines(read(root, m.source))) !== JSON.stringify(want)) out.push(m.source + ' is not the one-line shim');
  }
  const shim = name === 'archive' ? null : m.source.replace(/\.js$/, '');
  if (shim) {
    const re = new RegExp(`require\\(\\s*'(?:\\./|\\.\\./)+${shim}(?:\\.js)?'\\s*\\)|from\\s+'(?:\\./|\\.\\./)+${shim}(?:\\.js)?'`);
    for (const f of productionFiles(root)) if (f !== m.source && re.test(read(root, f))) out.push(f + ' requires the shim ' + m.source);
  }
  return out;
}

/** Compares a described export with the fixture; a function the fixture records with no name ('') may get one as an ES module. */
function sameShape(live, want) {
  if (want && want.type === 'function' && want.name === '' && live && live.type === 'function') return live.length === want.length && !live.inStore === !want.inStore;
  if (want && typeof want === 'object' && live && typeof live === 'object') {
    const keys = new Set([...Object.keys(want), ...Object.keys(live)]);
    return [...keys].every((k) => sameShape(live[k], want[k]));
  }
  return live === want;
}

test('domain exports: every module exports the names and kinds of the CommonJS module of main (fixture)', () => {
  const live = snapshot();
  assert.deepEqual(Object.keys(live).sort(), Object.keys(FIXTURE).sort());
  for (const name of Object.keys(FIXTURE)) {
    assert.deepEqual(Object.keys(live[name]).sort(), Object.keys(FIXTURE[name]).sort(), `${name}: export names`);
    for (const k of Object.keys(FIXTURE[name])) assert.ok(sameShape(live[name][k], FIXTURE[name][k]), `${name}.${k}: ${JSON.stringify(live[name][k])} is not ${JSON.stringify(FIXTURE[name][k])}`);
  }
  // the fixture is not empty where it matters: the inStore wrappers of analytics.js and billing.js, and the classes
  assert.ok(Object.values(FIXTURE.billing).filter((d) => d.inStore).length >= 10 && Object.values(FIXTURE.analytics).some((d) => d.inStore));
  assert.deepEqual(['AdminError', 'BillingError', 'PayError'].filter((c) => (FIXTURE.admin[c] || FIXTURE.billing[c] || FIXTURE.payments[c]).type === 'class'), ['AdminError', 'BillingError', 'PayError']);
});

test('domain exports: the description tells a wrapper from the function, a class from a function, and a changed constant', () => {
  const withStore = (s, f) => f(s); // a stand-in named like the real one, so the wrapper text matches
  const inStore = (fn) => (db, store, ...rest) => withStore(store, () => fn(db, store, ...rest));
  async function getSubscription(db, store) { return [db, store]; }
  assert.deepEqual(describe(inStore(getSubscription)), { type: 'function', inStore: true, length: 2 });
  assert.deepEqual(describe(getSubscription), { type: 'function', name: 'getSubscription', length: 2 });
  assert.equal(describe(class X extends Error {}).type, 'class');
  assert.ok(!sameShape(describe({ grace_days: 6 }), describe({ grace_days: 7 })), 'a changed constant is a different shape');
  assert.ok(!sameShape(describe(getSubscription), describe(inStore(getSubscription))), 'unwrapping an export is a different shape');
  assert.ok(sameShape(describe(function register(A) { return A; }), { type: 'function', name: '', length: 1 }), 'an anonymous export may get a name');
  assert.deepEqual(describe(new Set(['b', 'a'])), { type: 'Set', values: ['a', 'b'] });
});

test('moved modules: the shim and nothing else, no production file requires it, one module object that cannot be extended', () => {
  const done = Object.keys(MODULES).filter((n) => moved(ROOT, n));
  for (const name of Object.keys(MODULES)) assert.deepEqual(shimProblems(ROOT, name), [], name);
  for (const name of done) {
    const m = MODULES[name], direct = require(path.join(ROOT, m.target));
    assert.equal(Object.isExtensible(direct), false, `${name}: a module namespace object`);
    if (name === 'archive') { const R = require(path.join(ROOT, 'routes.js')); for (const k of m.names) assert.equal(R[k], direct[k], `routes.${k}`); }
    else assert.equal(require(path.join(ROOT, m.source)), direct, `${name}: the shim gives the same module object`);
    assert.equal(load(name), name === 'ext' ? direct.default : direct);
  }
});

test('moved modules: the check catches a module moved without its shim, and a production file that still requires the shim', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dhahab-domain-'));
  try {
    fs.mkdirSync(path.join(root, 'lib', 'domain'), { recursive: true });
    fs.writeFileSync(path.join(root, 'routes.js'), "'use strict';\n");
    fs.writeFileSync(path.join(root, 'lib', 'domain', 'billing.ts'), 'export const DAY = 1;\n');
    fs.writeFileSync(path.join(root, 'billing.js'), "'use strict';\nconst x = 1;\nmodule.exports = { x };\n");
    assert.deepEqual(shimProblems(root, 'billing'), ['billing.js is not the one-line shim']);
    fs.writeFileSync(path.join(root, 'billing.js'), "'use strict';\n// shim\nmodule.exports = require('./lib/domain/billing.ts');\n");
    fs.writeFileSync(path.join(root, 'legal.js'), "'use strict';\nconst billing = require('./billing');\n");
    fs.writeFileSync(path.join(root, 'lib', 'domain', 'payments.ts'), "import billing from '../../billing.js';\n");
    assert.deepEqual(shimProblems(root, 'billing'), ['legal.js requires the shim billing.js', 'lib/domain/payments.ts requires the shim billing.js']);
    fs.writeFileSync(path.join(root, 'legal.js'), "'use strict';\nconst billing = require('./lib/domain/billing.ts');\n");
    fs.rmSync(path.join(root, 'lib', 'domain', 'payments.ts'));
    assert.deepEqual(shimProblems(root, 'billing'), []);
    fs.writeFileSync(path.join(root, 'lib', 'domain', 'archive.ts'), 'export {};\n');
    assert.deepEqual(shimProblems(root, 'archive'), ['routes.js does not take the archive from ./lib/domain/archive.ts']);
    assert.deepEqual(shimProblems(root, 'ops'), [], 'a module that has not moved has nothing to check');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('stack guards: a frame in lib/domain/ is production, lib/db/ stays transparent infrastructure (caller-site and lock recorder)', () => {
  const stack = (...files) => 'Error\n' + files.map(([f, l]) => `    at f (${path.join(ROOT, f)}:${l}:1)`).join('\n');
  // the bridge (who.cjs) and the context recorder: a statement of a moved module called straight from a test is production
  assert.deepEqual(callerSite(stack(['lib/db/adapters/postgres.ts', 1], ['lib/domain/analytics.ts', 30], ['golden/cases-analytics.js', 9])), { kind: 'production', file: 'lib/domain/analytics.ts', line: 30 });
  assert.deepEqual(callerSite(stack(['lib/db/store-lock.ts', 1], ['lib/domain/billing.ts', 7], ['server.js', 99])), { kind: 'production', file: 'lib/domain/billing.ts', line: 7 }, 'the innermost production frame');
  assert.deepEqual(callerSite(stack(['lib/db/client-of.ts', 1], ['test7.js', 4])), { kind: 'test' }, 'lib/db/ is skipped, then the test');
  // the lock recorder: the same frames, as "file:line"
  assert.equal(productionSite(ROOT, stack(['lib/db/adapters/sqlite.ts', 1], ['lib/domain/ops.ts', 12], ['test.js', 3])), 'lib/domain/ops.ts:12');
  assert.equal(productionSite(ROOT, stack(['lib/db/adapters/sqlite.ts', 1], ['test.js', 3])), null);
  assert.equal(productionSite(ROOT, stack(['lib/db/store-lock.ts', 1], ['ops.js', 5])), 'ops.js:5');
  assert.ok(isProductionFile('lib/domain/engine.ts') && isProductionFile('ops.js') && isProductionFile('bin/admin-create.js'));
  assert.ok(!isProductionFile('test12.js') && !isProductionFile('lib/db/migrate.ts') && isLibInfra('lib/db/migrate.ts') && !isLibInfra('lib/domain/ops.ts'));
});

test('statement guards: parity and ORDER BY keep lib/domain/ statements and leave out lib/db/ only', () => {
  for (const f of ['test-pg/parity.test.js', 'test-pg/order-by-guard.test.js']) {
    const src = read(ROOT, f);
    assert.match(src, /isLibInfra\(/, `${f} leaves out lib/ infrastructure through isLibInfra`);
    assert.doesNotMatch(src, /startsWith\(\s*'lib(?:\/|' \+ path\.sep)/, `${f} no longer leaves out the whole of lib/`);
  }
  assert.doesNotMatch(read(ROOT, 'test-pg/order-by-guard.test.js'), /basename\(file\) === 'analytics\.js'/, 'the q() wrapper is told by repository path');
  assert.doesNotMatch(read(ROOT, 'test-pg/lock-audit/recorder.cjs'), /rel\.startsWith\('lib' \+ path\.sep\)/);
});

test('no test assigns to a domain module object (a module namespace is read-only once the module is an ES module)', () => {
  const files = [
    ...fs.readdirSync(ROOT).filter((f) => /^test\d*\.js$/.test(f)),
    ...['test-pg', 'golden', 'e2e'].flatMap((d) => fs.readdirSync(path.join(ROOT, d), { recursive: true }).filter((f) => /\.(c|m)?js$/.test(f) && !String(f).startsWith('fixtures')).map((f) => d + '/' + f)),
  ];
  const mods = Object.keys(MODULES).filter((n) => n !== 'archive').map((n) => MODULES[n].source.replace(/\.js$/, '')).concat(['routes']);
  const bad = [];
  for (const f of files) {
    const src = read(ROOT, f);
    // names the file binds to a whole domain module: const B = require('../billing')
    const re = new RegExp(`(?:const|let|var)\\s+(\\w+)\\s*=\\s*require\\(\\s*'(?:\\./|\\.\\./)+(?:${mods.join('|')})(?:\\.js)?'\\s*\\)`, 'g');
    for (const [, v] of src.matchAll(re)) if (new RegExp(`(?:^|[^\\w.])${v}\\.\\w+\\s*=[^=]`).test(src)) bad.push(`${f}: ${v}.x =`);
  }
  assert.deepEqual(bad, []);
});
