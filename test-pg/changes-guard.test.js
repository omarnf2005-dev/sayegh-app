'use strict';
// H6 المرحلة 1 (المراجعة الهندسية 2027-01-01): /state يترك القطع والزبائن حين لا سطر item أو customer في changes منذ مؤشّر الجهاز.
// فكل كتابة على جدول items أو customers في شيفرة الخادم يجب أن تكتب سطرها في changes (chg بالكيان نفسه) في المعالج نفسه، وإلا بقي الجهاز
// على قطعة قديمة حتى لقطته الكاملة التالية (10 دقائق). هذا الحارس يمسح lib/ فيجد كل INSERT وUPDATE وDELETE على الجدولين، ويطلب chg في
// المعالج الذي يحويها بعدها وقبل الكتابة التالية على الجدول نفسه، أو سطراً في ALLOW بسببه. ومعه اختبار يثبت أنه يمسك كتابة بلا chg. وكتابات db.js عند الإقلاع خارج lib/ وقبل الخادم.
// لا يحتاج قاعدة بيانات؛ DATABASE_URL لأن test:pg يطلبه من كل ملف.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', 'lib');
const WRITE = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(items|customers)\b/g;
const ENTITY = { items: 'item', customers: 'customer' };
// بداية معالج: async 'type'(…) في ops.ts، وH['type'] = async في ext.ts، وأي دالة مسمّاة على مستوى الملف
const START = /(^|\n)\s*(?:async\s+'[\w.]+'\s*\(|H\['[\w.]+'\]\s*=|(?:export\s+)?(?:async\s+)?function\s+\w+)/g;
const ALLOW = [
  // كل سطر: [الملف، جزء من العبارة، السبب]
  ['domain/ext.ts', 'INSERT INTO customers', 'customer.set: if (!ex) INSERT وإلا UPDATE، بديلان في سطرين متتاليين، وchg بعدهما يغطي كليهما'],
];

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : d.name.endsWith('.ts') ? [path.join(dir, d.name)] : []));
}
function regions(src) {
  const starts = [0];
  for (const m of src.matchAll(START)) starts.push(m.index);
  starts.push(src.length);
  return [...new Set(starts)].sort((a, b) => a - b);
}
function scan(file, src) {
  const out = [], cuts = regions(src);
  for (const m of src.matchAll(WRITE)) {
    // بعد الكتابة وقبل الكتابة التالية على الجدول نفسه في المعالج، أو قبل نهايته: سطر changes لكل كتابة لا لأولها وحده
    const i = cuts.findLastIndex((c) => c <= m.index), to = cuts[i + 1] ?? src.length, rest = src.slice(m.index + m[0].length, to);
    const next = rest.search(new RegExp(`\\b(?:INSERT\\s+INTO|UPDATE|DELETE\\s+FROM)\\s+${m[1]}\\b`)), body = next < 0 ? rest : rest.slice(0, next);
    const want = ENTITY[m[1]], ok = new RegExp(`chg\\([^)]*'${want}'`).test(body);
    const line = src.slice(0, m.index).split('\n').length;
    if (!ok && !ALLOW.some(([f, part]) => file.endsWith(f) && src.slice(m.index, m.index + 200).includes(part))) out.push(`${path.relative(ROOT, file)}:${line} ${m[0]} without chg(…'${want}'…)`);
  }
  return out;
}

test('every write to items or customers in lib/ writes its changes row in the same handler', () => {
  const bad = files(ROOT).flatMap((f) => scan(f, fs.readFileSync(f, 'utf8')));
  assert.deepEqual(bad, []);
});

test('the guard is not vacuous: it finds the writes, and catches one written without chg', () => {
  const all = files(ROOT).map((f) => [f, fs.readFileSync(f, 'utf8')]), n = all.reduce((s, [, src]) => s + [...src.matchAll(WRITE)].length, 0);
  assert.ok(n >= 15, 'found ' + n + ' writes');
  for (const [f, part] of ALLOW) assert.ok(all.some(([file, src]) => file.endsWith(f) && src.includes(part)), 'allowlist entry still alive: ' + f + ' ' + part);
  const fake = "H['x.one'] = async (c) => { await c.tx.run('UPDATE items SET note=? WHERE id=?', [1, 2]); };\nH['x.two'] = async (c) => { await chg(c.db, c.store, 'item', {}, c.tx); };";
  assert.equal(scan(path.join(ROOT, 'fake.ts'), fake).length, 1, 'a write whose chg is in another handler does not count');
  const good = "H['x.one'] = async (c) => { await c.tx.run('INSERT INTO customers(id) VALUES(?)', [1]); await chg(c.db, c.store, 'customer', {}, c.tx); };";
  assert.deepEqual(scan(path.join(ROOT, 'fake.ts'), good), []);
  const second = "H['x.one'] = async (c) => { await c.tx.run('INSERT INTO items(id) VALUES(?)', [1]); await chg(c.db, c.store, 'item', {}, c.tx); await c.tx.run('UPDATE items SET note=? WHERE id=?', [1, 2]); };";
  assert.equal(scan(path.join(ROOT, 'fake.ts'), second).length, 1, 'a second write after the chg needs its own');
});
