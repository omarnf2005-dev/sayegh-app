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
//  5. the engine (M1.3.1; merged from test-pg/engine-ts.test.js in M1.4.11, its seven tests unchanged): one module by both paths with
//     the 13 exports of the old engine.js; engine.js is the shim and no production file requires it; lib/domain/engine.ts is pure (the
//     checkAml rule of CLAUDE.md: no import or require, no clock, no randomness, no process); its namespace cannot be extended and no
//     file assigns to it; Reject keeps its shape; the constants and messages are those of the old engine.js, value by value (HOLD_STATUSES
//     and MSG.EXCHANGE_REF are pinned by no test of the 412 or golden case); require(esm) needs Node 22.12 or later without a flag,
//     and the running Node, .nvmrc, package.json engines, deploy/Dockerfile and CI are on it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MODULES, ROOT, describe, snapshot, load, exportsOf } = require('./lib/domain-exports.cjs');
const { callerSite, isProductionFile, isLibInfra } = require('./lib/caller-site.cjs');
const { productionSite } = require('./lock-audit/recorder.cjs');

const FIXTURE = require('./fixtures/domain-exports.json');
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8');
const lines = (text) => text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
const moved = (root, name) => fs.existsSync(path.join(root, MODULES[name].target));

/** Production source files, repository-relative: root *.js (not test*.js), bin/**, lib/domain/**, lib/auth/** (M1.5.0). */
function productionFiles(root) {
  const out = fs.readdirSync(root).filter((f) => f.endsWith('.js') && isProductionFile(f));
  for (const d of ['bin', 'lib/domain', 'lib/auth', 'lib/api']) {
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
  } else if (name === 'admin' && fs.existsSync(path.join(root, 'lib/api/admin.ts'))) { // M1.6.8: the handler moved to lib/api/admin.ts
    const want = ["'use strict';", `const D = require('${target}');`, "module.exports = { AdminError: D.AdminError, createAdmin: D.createAdmin, handler: require('./lib/api/admin.ts').handler, makeToken: D.makeToken, readToken: D.readToken };"];
    if (JSON.stringify(lines(read(root, m.source))) !== JSON.stringify(want)) out.push(m.source + ' is not the shim of the five names');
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
    else if (name === 'admin') { // M1.6.8: five names, four from lib/domain/admin.ts and the handler from lib/api/admin.ts
      const shim = require(path.join(ROOT, m.source));
      for (const k of ['AdminError', 'createAdmin', 'makeToken', 'readToken']) assert.equal(shim[k], direct[k], `admin.${k}`);
      assert.equal(shim.handler, require(path.join(ROOT, 'lib/api/admin.ts')).handler, 'admin.handler is the handler of lib/api/admin.ts');
    }
    else assert.equal(require(path.join(ROOT, m.source)), direct, `${name}: the shim gives the same module object`);
    assert.equal(load(name), name === 'ext' ? direct.default : direct);
  }
});

// M1.6.8 (decision of the technical lead under the owner's delegation, 2026-12-23): lib/domain/admin.ts no longer exports the handler
// (lib/api/ imports lib/domain/ and never the reverse); admin.js, which the 412, test-pg/ and e2e/ require, keeps the export surface
// it had at M1.4.9 exactly: the five names with the shapes of the fixture of main at 28fbc97 (handler included).
const ADMIN_JS_SURFACE = {
  AdminError: { type: 'class', name: 'AdminError', length: 4 }, createAdmin: { type: 'function', name: 'createAdmin', length: 2 },
  handler: { type: 'function', name: 'handler', length: 1 }, makeToken: { type: 'function', name: 'makeToken', length: 1 },
  readToken: { type: 'function', name: 'readToken', length: 1 },
};
test('admin.js keeps its export surface: the same five names and shapes, the handler from lib/api/admin.ts', () => {
  const shim = require(path.join(ROOT, 'admin.js'));
  assert.deepEqual(exportsOf(shim), ADMIN_JS_SURFACE);
  assert.equal('handler' in require(path.join(ROOT, 'lib/domain/admin.ts')), false, 'lib/domain/admin.ts does not export the handler');
  const code = (f) => read(ROOT, f).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n'), api = code('lib/api/admin.ts'), domain = code('lib/domain/admin.ts');
  assert.match(api, /from '\.\.\/domain\/admin\.ts'/, 'lib/api/admin.ts imports the domain module');
  const imports = domain.split('\n').filter((l) => /^import\b|require\(/.test(l)).map((l) => l.replace(/\/\/.*$/, ''));
  assert.ok(imports.length >= 10 && !imports.some((l) => /\/api\//.test(l)), 'lib/domain/admin.ts imports nothing from lib/api/ (no cycle): ' + imports.join(' | '));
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
  // M1.5.0: lib/auth/ is production like lib/domain/, before google.js, the TOTP and password code and the session token move there
  assert.ok(isProductionFile('lib/auth/totp.ts') && isProductionFile('lib/auth/google.ts') && !isLibInfra('lib/auth/token.ts'));
  assert.deepEqual(callerSite(stack(['lib/db/client-of.ts', 1], ['lib/auth/google.ts', 9], ['server.js', 99])), { kind: 'production', file: 'lib/auth/google.ts', line: 9 });
  assert.equal(productionSite(ROOT, stack(['lib/db/adapters/sqlite.ts', 1], ['lib/auth/token.ts', 4], ['test.js', 3])), 'lib/auth/token.ts:4');
  // M1.6.0: lib/api/ is production too, before the routes, the public handler and the console handler move there
  assert.ok(isProductionFile('lib/api/router.ts') && isProductionFile('lib/api/routes/sync.ts') && !isLibInfra('lib/api/http.ts'));
  assert.deepEqual(callerSite(stack(['lib/db/store-lock.ts', 1], ['lib/api/routes/sync.ts', 12], ['lib/api/router.ts', 40], ['server.js', 99])), { kind: 'production', file: 'lib/api/routes/sync.ts', line: 12 });
  assert.equal(productionSite(ROOT, stack(['lib/db/adapters/sqlite.ts', 1], ['lib/api/public.ts', 8], ['test9.js', 3])), 'lib/api/public.ts:8');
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

// ---- the engine (M1.3.1), merged from test-pg/engine-ts.test.js in M1.4.11 ----
const readE = (f) => read(ROOT, f);
const ENGINE_EXPORTS = ['UNAVAILABLE', 'HOLD_STATUSES', 'CARATS', 'REQUIRED_CARATS', 'BLOCKED', 'SCRAP', 'Reject', 'MSG', 'checkPayment', 'checkNoNetting', 'checkSaleItems', 'checkAml', 'priceItem', 'mulRound']; // mulRound: L9 (2027-01-01), the exact weight × price rounding
/** The code of a file without comments (strings kept). Good enough for these files: no comment marker inside a string. */
const codeOf = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, '')).join('\n');
const ENGINE_PROD = [
  ...fs.readdirSync(ROOT).filter((f) => f.endsWith('.js') && !/^test\d*\.js$/.test(f) && f !== 'engine.js'),
  ...fs.readdirSync(path.join(ROOT, 'bin')).filter((f) => f.endsWith('.js')).map((f) => 'bin/' + f),
  ...fs.readdirSync(path.join(ROOT, 'lib'), { recursive: true }).filter((f) => /\.(ts|js)$/.test(f)).map((f) => 'lib/' + f),
];

test('engine: one module by both paths, with the 13 exports of the old engine.js, mulRound (L9) and one Reject class', () => {
  const viaShim = require('../engine');
  const direct = require('../lib/domain/engine.ts');
  assert.equal(viaShim, direct, 'the shim re-exports the module itself');
  assert.deepEqual(Object.keys(direct).sort(), [...ENGINE_EXPORTS].sort());
  assert.equal(viaShim.Reject, direct.Reject);
  assert.ok(new viaShim.Reject('X', 'm') instanceof direct.Reject);
});

test('engine.js is the one-line shim; no production file requires ./engine', () => {
  const lines = codeOf(readE('engine.js')).split('\n').map((l) => l.trim()).filter(Boolean);
  assert.deepEqual(lines, ["'use strict';", "module.exports = require('./lib/domain/engine.ts');"]);
  const users = ENGINE_PROD.filter((f) => /require\(\s*['"]\.{1,2}\/engine(?:\.js)?['"]\s*\)/.test(readE(f)));
  assert.deepEqual(users, [], 'production imports lib/domain/engine.ts');
  // M1.4.4: ext.js moved to lib/domain/ext.ts, which imports the engine as an ES module (import * as E from './engine.ts')
  const direct = ENGINE_PROD.filter((f) => readE(f).includes("require('./lib/domain/engine.ts')") || readE(f).includes("from './engine.ts'")).sort();
  // M1.4.5: ops.js moved to lib/domain/ops.ts, which imports the engine the same way
  // M1.5.2: users.js moved to lib/domain/users.ts, which imports the engine the same way
  assert.deepEqual(direct, ['lib/domain/ext.ts', 'lib/domain/ops.ts', 'lib/domain/users.ts', 'server.js']);
});

test('lib/domain/engine.ts is pure: no import or require, no clock, no randomness, no process', () => {
  const src = codeOf(readE('lib/domain/engine.ts'));
  for (const [what, re] of [['import', /\bimport\b/], ['require', /\brequire\s*\(/], ['Date', /\bDate\b/], ['Math.random', /Math\.random/],
    ['process', /\bprocess\b/], ['database', /clientOf|prepare\(|\.query\(/]]) {
    assert.ok(!re.test(src), `engine.ts uses ${what}`);
  }
});

test('the module namespace cannot be extended or assigned to; destructuring and property reads work; no file assigns to it', () => {
  'use strict';
  const E = require('../lib/domain/engine.ts');
  assert.equal(Object.isExtensible(E), false);
  assert.throws(() => { E.priceItem = () => 0; }, TypeError);
  assert.throws(() => { E.extra = 1; }, TypeError);
  const { CARATS, Reject, priceItem, checkAml } = E; // the shapes ops.js, ext.js, users.js and server.js use
  assert.deepEqual([...CARATS], [9, 14, 18, 21, 22, 24]);
  assert.equal(typeof Reject, 'function');
  assert.deepEqual(priceItem({ w: 2, origin: 'عراقي' }, 100000, 15000, 1000), { metal: 200000, wage: 6000, stamp: 1000, total: 207000 });
  assert.deepEqual(checkAml(1, { amlUsd: 10000, usdRate: 1500, enforce: true }, null), { flagged: false, reason: null });
  assert.ok(E.HOLD_STATUSES.includes('جديد'));
  // no file of the repository (production, tests, golden) assigns to the engine object or to one of its exports
  const files = [...ENGINE_PROD, ...fs.readdirSync(ROOT).filter((f) => /^test\d*\.js$/.test(f)), ...fs.readdirSync(path.join(ROOT, 'golden')).filter((f) => f.endsWith('.js')).map((f) => 'golden/' + f)];
  const writes = files.filter((f) => /\bE\.[A-Za-z_]+\s*=(?!=)/.test(codeOf(readE(f))) || /\b(?:CARATS|HOLD_STATUSES|UNAVAILABLE)\s*=(?!=)[^>]/.test(codeOf(readE(f)).replace(/const \{[^}]*\}\s*=/g, '')));
  assert.deepEqual(writes, []);
});

test('Reject keeps its shape: an Error named Error, code its only own enumerable property', () => {
  const { Reject } = require('../lib/domain/engine.ts');
  const e = new Reject('NOT_FOUND', 'غير موجود');
  assert.ok(e instanceof Error);
  assert.equal(e.name, 'Error');
  assert.equal(e.message, 'غير موجود');
  assert.equal(e.code, 'NOT_FOUND');
  assert.deepEqual(Object.keys(e), ['code']);
});

test('the constants and messages are those of the old engine.js, value by value', () => {
  const E = require('../lib/domain/engine.ts');
  assert.deepEqual([...E.CARATS], [9, 14, 18, 21, 22, 24]);
  assert.deepEqual([...E.REQUIRED_CARATS], [18, 21, 24]);
  assert.deepEqual([...E.BLOCKED], ['أمانة', 'محجوزة', 'عند الورشة']);
  assert.equal(E.SCRAP, 'كسر');
  assert.deepEqual([...E.UNAVAILABLE], ['أمانة', 'محجوزة', 'عند الورشة', 'مُسلَّمة']);
  assert.deepEqual([...E.HOLD_STATUSES], ['جديد', 'محجوزة', 'عند الورشة']);
  assert.deepEqual({ ...E.MSG }, {
    DEFERRED: 'لا يجوز شرعاً بيع الذهب إلا بالتقابض في المجلس. هذا الخيار معطّل.',
    NOT_RECEIVED: 'لا تُعتمد الفاتورة إلا بعد تأكيد قبض كامل المبلغ.',
    CARD_REF: 'الدفع بالبطاقة يتطلب رقم عملية الجهاز البنكي.',
    UNAVAILABLE: 'هذه القطعة غير متاحة للبيع',
    MIXED: 'لا يجوز مقايضة الذهب بالذهب مع فرق نقدي. أتمم عمليتين منفصلتين.',
    NETTING: 'لا يُسمح بحقل «الفرق» في الاستبدال: العقدان منفصلان مالياً ومحاسبياً.',
    EXCHANGE_REF: 'فاتورة شراء الكسر المرتبطة غير موجودة أو غير مكتملة القبض.',
    AML: 'تجاوزت العملية الحد القانوني: اسم الزبون ورقم هويته إلزاميان.',
    TOTAL: 'قيمة العملية غير صالحة: لا يمكن التحقق من الحد القانوني.',
    THRESHOLD: 'إعداد الحد القانوني غير صالح: لا يمكن التحقق من هوية الزبون. راجع حد الدولار وسعر الصرف في الإعدادات.',
    PRICE: 'سعر الغرام لهذا العيار غير مُدخل.',
  });
});

test('require(esm) without a flag needs Node 22.12+: the running Node, .nvmrc, engines and the Dockerfile are on it, CI asks for 22', () => {
  const ge = (v, min) => { const a = v.split('.').map(Number), b = min.split('.').map(Number); return a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && (a[2] || 0) >= (b[2] || 0)))); };
  assert.ok(ge(process.versions.node, '22.12.0'), `running Node ${process.versions.node}`);
  const nvm = readE('.nvmrc').trim();
  assert.ok(ge(nvm, '22.12.0'), `.nvmrc ${nvm}`);
  assert.match(JSON.parse(readE('package.json')).engines.node, new RegExp(`^>=${nvm.replace(/\./g, '\\.')} <23$`));
  assert.match(readE('deploy/Dockerfile'), new RegExp(`^FROM node:${nvm.replace(/\./g, '\\.')}-`, 'm'));
  const ci = fs.readdirSync(path.join(ROOT, '.github', 'workflows')).filter((f) => f.endsWith('.yml')).map((f) => readE('.github/workflows/' + f)).join('\n');
  const versions = [...ci.matchAll(/node-version:\s*([^\s}]+)/g)].map((m) => m[1]);
  assert.ok(versions.length > 0 && versions.every((v) => v === '22'), `CI node-version: ${versions.join(', ')} (22 resolves to the newest 22.x)`);
});
