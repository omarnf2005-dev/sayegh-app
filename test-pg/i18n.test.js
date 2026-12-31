'use strict';
// L.1 (docs/migration-plan.md «17. L»): the Arabic text catalogue (web/src/i18n/ar.ts) and t(). What it pins:
//  1. t() returns the catalogue text, fills {name} slots, and leaves a slot without a value as it is;
//  2. every key is used somewhere in web/src, as a literal, and every literal t('…') key is in the catalogue;
//  3. the ratchet: the Arabic text lines (comments aside) in each web/src file outside i18n/ are exactly the counts in
//     test-pg/fixtures/i18n-ratchet.json. A count that grows, or a new file with Arabic text, fails; a count that falls after an
//     extraction fails too until the fixture is lowered (`node test-pg/lib/i18n-count.cjs --write`), so every move is seen in review.
// Needs DATABASE_URL only because test:pg asks it of every file (this one reads files only).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { counts, arabicLines, files, FIXTURE, ROOT } = require('./lib/i18n-count.cjs');
const { ar } = require('../web/src/i18n/ar.ts');
const { t, partT } = require('../web/src/i18n/t.ts');
// L.7: the part catalogues web/src/i18n/ar-<part>.ts of the screens loaded on demand, and every catalogue together
const I18N = path.join(ROOT, 'web', 'src', 'i18n');
const parts = fs.readdirSync(I18N).filter((f) => /^ar-[\w-]+\.ts$/.test(f)).map((f) => [f, require(path.join(I18N, f)).ar]);
const all = [['ar.ts', ar], ...parts];

test('t(): the catalogue text, its slots filled, a slot without a value left as it is', () => {
  assert.equal(t('net.online'), 'متصل · كل شيء محفوظ');
  assert.equal(t('net.pending', { n: 3 }), '3 بانتظار الإرسال');
  assert.equal(t('net.pending', { n: 0 }), '0 بانتظار الإرسال');
  assert.equal(t('net.pending'), '{n} بانتظار الإرسال', 'no vars: the text as stored');
  assert.equal(t('net.pending', { m: 1 }), '{n} بانتظار الإرسال', 'a missing value shows, it is not hidden');
  for (const [f, cat] of all) for (const [k, v] of Object.entries(cat)) assert.ok(typeof v === 'string' && v.length > 0 && v === v.trim(), f + ' ' + k + ': a trimmed, non-empty text');
});

test('a part catalogue: its own texts first, then the common catalogue; no key in two catalogues', () => {
  const pt = partT({ 'x.one': 'نص {n}' });
  assert.equal(pt('x.one', { n: 2 }), 'نص 2');
  assert.equal(pt('net.online'), 'متصل · كل شيء محفوظ', 'falls back to the common catalogue');
  const seen = new Map();
  for (const [f, cat] of all) for (const k of Object.keys(cat)) { assert.ok(!seen.has(k), k + ' is in ' + seen.get(k) + ' and ' + f); seen.set(k, f); }
});

test('every key is used, and every literal t() key is in the catalogue', () => {
  const src = files().map((p) => fs.readFileSync(p, 'utf8')).join('\n');
  // L.11.6: the val.* keys are reached through vlabel(), by the stored value they name
  for (const [f, cat] of all) for (const k of Object.keys(cat)) if (!k.startsWith('val.')) assert.ok(src.includes(`'${k}'`), f + ' ' + k + ' is used in web/src');
  const used = [...src.matchAll(/\bt\('([\w.]+)'/g)].map((m) => m[1]);
  for (const k of used) assert.ok(all.some(([, cat]) => Object.hasOwn(cat, k)), k + ' is a catalogue key');
});

test('the ratchet: Arabic text lines outside web/src/i18n/ are the fixture\'s counts, file by file', () => {
  const want = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')), got = counts();
  const grew = Object.keys(got).filter((f) => got[f] > (want[f] || 0)).map((f) => `${f}: ${want[f] || 0} → ${got[f]}`);
  assert.deepEqual(grew, [], 'Arabic text outside the catalogue grew (put new texts in web/src/i18n/ar.ts)');
  const fell = Object.keys(want).filter((f) => (got[f] || 0) < want[f]).map((f) => `${f}: ${want[f]} → ${got[f] || 0}`);
  assert.deepEqual(fell, [], 'texts moved to the catalogue: lower the fixture (node test-pg/lib/i18n-count.cjs --write)');
});

test('the counter ignores comments and keeps code', () => {
  assert.equal(arabicLines("// تعليق\nconst a = 'نص';\n/* تعليق\n طويل */\nconst b = 1; // تعليق\nconst u = 'https://x' + 'نص';"), 2);
});

test('L.11.6 stored values: every item status and every audit type the server writes has its val.* label, equal to the value, and vlabel() gives it', () => {
  const { ar } = require('../web/src/i18n/ar.ts');
  const { vlabel } = require('../web/src/i18n/values.ts');
  const vals = new Set(Object.entries(ar).filter(([k]) => k.startsWith('val.')).map(([, v]) => v));
  const E = require('../lib/domain/engine.ts');
  const statuses = [...E.UNAVAILABLE, 'جديد', 'كسر', 'مباع'];
  for (const st of statuses) assert.ok(vals.has(st), 'item status ' + st);
  // the audit types: the fourth argument of every audit(…) call in the server code, a literal or the two sides of a ternary
  const root = path.join(__dirname, '..');
  const srcFiles = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|js)$/.test(e.name)) srcFiles.push(p); } };
  walk(path.join(root, 'lib'));
  const types = new Set();
  for (const f of srcFiles) {
    const text = fs.readFileSync(f, 'utf8');
    for (const m of text.matchAll(/(?<!\bc\.)\baudit\((?:[^,()]|\([^()]*\))*,(?:[^,()]|\([^()]*\))*,(?:[^,()]|\([^()]*\))*,\s*((?:[^,()]|\([^()]*\))*)/g)) {
      for (const lit of m[1].matchAll(/'([^']*[\u0600-\u06FF][^']*)'/g)) types.add(lit[1]);
    }
  }
  assert.ok(types.size >= 40, 'audit types found: ' + types.size);
  for (const ty of types) assert.ok(vals.has(ty), 'audit type ' + ty + ' has a val.* label');
  for (const v of vals) assert.equal(vlabel(v), v, 'in Arabic the label is the value');
  assert.equal(vlabel('منشأ سمّاه المحل'), 'منشأ سمّاه المحل', 'a value outside the table shows as it is');
  assert.equal(vlabel(null), '');
});

// L.12.0: the Kurdish (Sorani) catalogues web/src/i18n/ckb.ts and ckb-<part>.ts, filled screen by screen (owner's answers 2026-12-31)
test('L.12.0 Kurdish catalogue: every key is an Arabic key with the same {slots}, and t() falls back to Arabic', async () => {
  const slots = (v) => [...String(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const kfiles = fs.readdirSync(I18N).filter((f) => /^ckb(-[\w-]+)?\.ts$/.test(f));
  assert.ok(kfiles.includes('ckb.ts'), 'the main Kurdish catalogue exists');
  for (const f of kfiles) {
    const cat = require(path.join(I18N, f)).ckb;
    const base = (all.find(([n]) => n === f.replace(/^ckb/, 'ar')) || [f, {}])[1]; // ckb-<part>.ts goes with ar-<part>.ts
    for (const [k, v] of Object.entries(cat)) {
      assert.ok(Object.hasOwn(base, k), f + ' ' + k + ' is a key of its Arabic catalogue');
      assert.ok(typeof v === 'string' && v.length > 0 && v === v.trim(), f + ' ' + k + ': a trimmed, non-empty text');
      assert.equal(slots(v), slots(base[k]), f + ' ' + k + ': the same {slots} as the Arabic');
    }
  }
  const L = require('../web/src/i18n/lang.ts');
  assert.equal(L.langOf({ getItem: () => null }), 'ar');
  assert.equal(L.langOf({ getItem: () => 'ckb' }), 'ckb');
  assert.equal(L.langOf({ getItem: () => 'en' }), 'ar', 'an unknown language is Arabic');
  assert.equal(L.langOf({ getItem: () => { throw new Error('blocked'); } }), 'ar');
  await L.useLang('ckb');
  try {
    assert.equal(L.lang(), 'ckb');
    assert.equal(t('net.pending', { n: 3 }), require('../web/src/i18n/ckb.ts').ckb['net.pending']?.replace('{n}', '3') ?? '3 بانتظار الإرسال', 'Kurdish if the key has a text, else Arabic');
    const pt = partT({ 'x.one': 'نص {n}' }, { 'x.one': 'دەق {n}' });
    assert.equal(pt('x.one', { n: 2 }), 'دەق 2', 'a part\'s Kurdish text');
    assert.equal(partT({ 'x.one': 'نص {n}' }, {})('x.one', { n: 2 }), 'نص 2', 'no Kurdish text: the Arabic');
  } finally { await L.useLang('ar'); }
  assert.equal(t('net.online'), 'متصل · كل شيء محفوظ', 'back in Arabic');
  assert.equal(partT({ 'x.one': 'نص' }, { 'x.one': 'دەق' })('x.one'), 'نص', 'in Arabic the Kurdish part text is not used');
});

test('L.12.5 the entry sets the language before any module that reads a text at load', () => {
  const main = fs.readFileSync(path.join(ROOT, 'web', 'src', 'main.tsx'), 'utf8');
  const imports = [...main.matchAll(/^import\s+(?:[^'"]+from\s+)?['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['./index.css', './i18n/lang.ts'], 'main.tsx imports only the styles and the language module');
  assert.match(main, /startLang\(\)\.then\(\(\) => import\('\.\/boot\.tsx'\)\)/, 'the interface loads after startLang()');
  const lang = fs.readFileSync(path.join(I18N, 'lang.ts'), 'utf8');
  const limps = [...lang.matchAll(/^import\s+(type\s+)?[^'"]*from\s+['"]([^'"]+)['"]/gm)];
  assert.ok(limps.every((m) => m[1]), 'lang.ts imports types only, so nothing reads a text before the language is set');
});

test('L.12.8 the import reader takes the Kurdish yes that the Kurdish file example shows', () => {
  const M = require('../web/src/app/import.ts');
  for (const v of ['بەڵێ', ' مۆرکراو ', 'نعم', 'yes']) assert.equal(M.yes(v), true, v);
  for (const v of ['نەخێر', 'لا', '']) assert.equal(M.yes(v), false, v);
  const { ckb } = require('../web/src/i18n/ckb.ts');
  assert.equal(M.yes(ckb['import_m.3'].split(',')[4]), true, 'the stamp cell of the Kurdish example row reads as stamped');
});

test('L.12.11 every Kurdish part catalogue is loaded with the main one, and a part text shows in Kurdish', async () => {
  const lang = fs.readFileSync(path.join(I18N, 'lang.ts'), 'utf8');
  for (const f of fs.readdirSync(I18N).filter((x) => /^ckb-[\w-]+\.ts$/.test(x))) assert.ok(lang.includes(`import('./${f}')`), f + ' is in CKB_PARTS');
  const L = require('../web/src/i18n/lang.ts');
  const W = require('../web/src/i18n/ar-workshop.ts'), K = require('../web/src/i18n/ckb-workshop.ts').ckb;
  await L.useLang('ckb');
  const P = require('../web/src/i18n/ar-reports.ts'), KR = require('../web/src/i18n/ckb-reports.ts').ckb;
  try { assert.equal(W.t('workshop.2'), K['workshop.2'], 'a workshop text in Kurdish'); assert.equal(P.t('reports.46'), KR['reports.46'], 'a reports text in Kurdish'); assert.equal(require('../web/src/i18n/ar-analytics.ts').t('analytics.161'), require('../web/src/i18n/ckb-analytics.ts').ckb['analytics.161'], 'an analytics text in Kurdish'); assert.equal(require('../web/src/i18n/ar-admin.ts').t('adm_adminhome.7'), require('../web/src/i18n/ckb-admin.ts').ckb['adm_adminhome.7'], 'a platform text in Kurdish'); assert.equal(require('../web/src/i18n/ar-admin.ts').t('adm_messages.43'), require('../web/src/i18n/ckb-admin.ts').ckb['adm_messages.43'], 'a platform messages text in Kurdish'); } finally { await L.useLang('ar'); }
  assert.equal(W.t('workshop.2'), W.ar['workshop.2'], 'back in Arabic');
});

test('L.12.16 every Kurdish part catalogue has a text for every key of its Arabic part', () => {
  for (const f of fs.readdirSync(I18N).filter((x) => /^ckb-[\w-]+\.ts$/.test(x))) {
    const ar = require(path.join(I18N, f.replace(/^ckb-/, 'ar-'))).ar, ck = require(path.join(I18N, f)).ckb;
    assert.deepEqual(Object.keys(ar).filter((k) => !(k in ck)), [], f + ' covers ' + f.replace(/^ckb-/, 'ar-'));
  }
});


test('L.12.17 the Kurdish server messages: one text for every server key, with the same slots', () => {
  const { SRV } = require('../lib/i18n/srv-ar.ts'), { ckb } = require('../web/src/i18n/srv-ckb.ts');
  assert.deepEqual(Object.keys(ckb).sort(), Object.keys(SRV).sort(), 'srv-ckb.ts has exactly the keys of lib/i18n/srv-ar.ts');
  const slots = (s) => (s.match(/\{\w+\}/g) || []).sort();
  for (const k of Object.keys(SRV)) {
    assert.deepEqual(slots(ckb[k]), slots(SRV[k]), k + ': the same {slots}');
    assert.ok(ckb[k] === ckb[k].trim() && ckb[k].length > 0, k + ': trimmed and not empty');
  }
  assert.match(fs.readFileSync(path.join(I18N, 'lang.ts'), 'utf8'), /import\('\.\/srv-ckb\.ts'\)/, 'lang.ts loads it with Kurdish');
});

test('L.12.17 a server message shows in Kurdish by its key, with stored values labelled, and stays Arabic otherwise', async () => {
  const L = require('../web/src/i18n/lang.ts'), { srvText } = require('../web/src/i18n/srv.ts'), { ckb } = require('../web/src/i18n/srv-ckb.ts');
  const { createApi, ApiError } = require('../web/src/client/api.ts');
  const msg = 'هذه القطعة غير متاحة للبيع: مباع';
  const fail = (body) => createApi(async () => ({ ok: false, status: 409, headers: { get: () => null }, json: async () => body }), () => null);
  const err = async (api) => { try { await api('POST', '/x'); } catch (e) { return e; } assert.fail('no error'); };
  assert.equal(srvText(msg, 'engine.item_unavailable', { status: 'مباع' }), msg, 'Arabic: the message as it came');
  await L.useLang('ckb');
  try {
    const sold = require('../web/src/i18n/values.ts').vlabel('مباع');
    assert.notEqual(sold, 'مباع', 'the status has a Kurdish label');
    assert.equal(srvText(msg, 'engine.item_unavailable', { status: 'مباع' }), ckb['engine.item_unavailable'].replace('{status}', sold), 'Kurdish text, status by its label');
    assert.equal(srvText('رسالة بلا رمز'), 'رسالة بلا رمز', 'no key: Arabic');
    assert.equal(srvText('نص', 'no.such_key'), 'نص', 'unknown key: Arabic');
    const e = await err(fail({ error: 'X', message: 'غير موجود', key: 'http.not_found' }));
    assert.ok(e instanceof ApiError);
    assert.equal(e.message, ckb['http.not_found'], 'a store API error in Kurdish');
    assert.equal(e.key, 'http.not_found');
    assert.equal((await err(fail({ error: 'X', message: 'غير موجود' }))).message, 'غير موجود', 'no key from the server: Arabic');
  } finally { await L.useLang('ar'); }
  assert.equal((await err(fail({ error: 'X', message: 'غير موجود', key: 'http.not_found' }))).message, 'غير موجود', 'back in Arabic');
});
