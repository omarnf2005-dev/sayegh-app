'use strict';
// M1.3.1 (docs/migration-plan.md, M1.3): engine.js moved to lib/domain/engine.ts without a change of logic. The golden snapshots
// (golden/cases-engine.js through the engine.js shim) prove the behaviour; this guard proves the shape. No database needed.
//  1. both paths give one and the same module: the 13 exports of the old engine.js, by name, and one Reject class;
//  2. engine.js is the one-line shim and nothing else; no production file requires ./engine any more;
//  3. lib/domain/engine.ts stays pure (the checkAml rule of CLAUDE.md): no import or require, no clock, no randomness, no process;
//  4. require() of an ES module gives a module namespace object that cannot be extended or assigned to; every way the callers
//     read it (destructuring in ops.js, ext.js, users.js and server.js, property reads) works, and no file assigns to it;
//  5. Reject keeps its shape: an Error named Error, with code as its only own enumerable property, as before;
//  6. the constants and messages are those of the old engine.js, value by value (HOLD_STATUSES and MSG.EXCHANGE_REF are read only
//     by ops.js and ext.js, and no test of the 412 or golden case pins them: M1.3.1 mutation check);
//  7. require(esm) needs Node 22.12 or later without a flag: the running Node, .nvmrc, package.json engines and deploy/Dockerfile
//     are on it, and CI asks for Node 22.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const EXPORTS = ['UNAVAILABLE', 'HOLD_STATUSES', 'CARATS', 'REQUIRED_CARATS', 'BLOCKED', 'SCRAP', 'Reject', 'MSG', 'checkPayment', 'checkNoNetting', 'checkSaleItems', 'checkAml', 'priceItem'];
/** The code of a file without comments (strings kept). Good enough for these files: no comment marker inside a string. */
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, '')).join('\n');
const PROD = [
  ...fs.readdirSync(ROOT).filter((f) => f.endsWith('.js') && !/^test\d*\.js$/.test(f) && f !== 'engine.js'),
  ...fs.readdirSync(path.join(ROOT, 'bin')).filter((f) => f.endsWith('.js')).map((f) => 'bin/' + f),
  ...fs.readdirSync(path.join(ROOT, 'lib'), { recursive: true }).filter((f) => /\.(ts|js)$/.test(f)).map((f) => 'lib/' + f),
];

test('engine: one module by both paths, with the 13 exports of the old engine.js and one Reject class', () => {
  const viaShim = require('../engine');
  const direct = require('../lib/domain/engine.ts');
  assert.equal(viaShim, direct, 'the shim re-exports the module itself');
  assert.deepEqual(Object.keys(direct).sort(), [...EXPORTS].sort());
  assert.equal(viaShim.Reject, direct.Reject);
  assert.ok(new viaShim.Reject('X', 'm') instanceof direct.Reject);
});

test('engine.js is the one-line shim; no production file requires ./engine', () => {
  const lines = code(read('engine.js')).split('\n').map((l) => l.trim()).filter(Boolean);
  assert.deepEqual(lines, ["'use strict';", "module.exports = require('./lib/domain/engine.ts');"]);
  const users = PROD.filter((f) => /require\(\s*['"]\.{1,2}\/engine(?:\.js)?['"]\s*\)/.test(read(f)));
  assert.deepEqual(users, [], 'production imports lib/domain/engine.ts');
  // M1.4.4: ext.js moved to lib/domain/ext.ts, which imports the engine as an ES module (import * as E from './engine.ts')
  const direct = PROD.filter((f) => read(f).includes("require('./lib/domain/engine.ts')") || read(f).includes("from './engine.ts'")).sort();
  // M1.4.5: ops.js moved to lib/domain/ops.ts, which imports the engine the same way
  assert.deepEqual(direct, ['lib/domain/ext.ts', 'lib/domain/ops.ts', 'server.js', 'users.js']);
});

test('lib/domain/engine.ts is pure: no import or require, no clock, no randomness, no process', () => {
  const src = code(read('lib/domain/engine.ts'));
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
  const files = [...PROD, ...fs.readdirSync(ROOT).filter((f) => /^test\d*\.js$/.test(f)), ...fs.readdirSync(path.join(ROOT, 'golden')).filter((f) => f.endsWith('.js')).map((f) => 'golden/' + f)];
  const writes = files.filter((f) => /\bE\.[A-Za-z_]+\s*=(?!=)/.test(code(read(f))) || /\b(?:CARATS|HOLD_STATUSES|UNAVAILABLE)\s*=(?!=)[^>]/.test(code(read(f)).replace(/const \{[^}]*\}\s*=/g, '')));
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
  const nvm = read('.nvmrc').trim();
  assert.ok(ge(nvm, '22.12.0'), `.nvmrc ${nvm}`);
  assert.match(JSON.parse(read('package.json')).engines.node, new RegExp(`^>=${nvm.replace(/\./g, '\\.')} <23$`));
  assert.match(read('deploy/Dockerfile'), new RegExp(`^FROM node:${nvm.replace(/\./g, '\\.')}-`, 'm'));
  const ci = fs.readdirSync(path.join(ROOT, '.github', 'workflows')).filter((f) => f.endsWith('.yml')).map((f) => read('.github/workflows/' + f)).join('\n');
  const versions = [...ci.matchAll(/node-version:\s*([^\s}]+)/g)].map((m) => m[1]);
  assert.ok(versions.length > 0 && versions.every((v) => v === '22'), `CI node-version: ${versions.join(', ')} (22 resolves to the newest 22.x)`);
});
