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
const { t } = require('../web/src/i18n/t.ts');

test('t(): the catalogue text, its slots filled, a slot without a value left as it is', () => {
  assert.equal(t('net.online'), 'متصل · كل شيء محفوظ');
  assert.equal(t('net.pending', { n: 3 }), '3 بانتظار الإرسال');
  assert.equal(t('net.pending', { n: 0 }), '0 بانتظار الإرسال');
  assert.equal(t('net.pending'), '{n} بانتظار الإرسال', 'no vars: the text as stored');
  assert.equal(t('net.pending', { m: 1 }), '{n} بانتظار الإرسال', 'a missing value shows, it is not hidden');
  for (const [k, v] of Object.entries(ar)) assert.ok(typeof v === 'string' && v.length > 0 && v === v.trim(), k + ': a trimmed, non-empty text');
});

test('every key is used, and every literal t() key is in the catalogue', () => {
  const src = files().map((p) => fs.readFileSync(p, 'utf8')).join('\n');
  for (const k of Object.keys(ar)) assert.ok(src.includes(`'${k}'`), k + ' is used in web/src');
  const used = [...src.matchAll(/\bt\('([\w.]+)'/g)].map((m) => m[1]);
  for (const k of used) assert.ok(Object.hasOwn(ar, k), k + ' is a catalogue key');
});

test('the ratchet: Arabic text lines outside web/src/i18n/ are the fixture\'s counts, file by file', () => {
  const want = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')), got = counts();
  const grew = Object.keys(got).filter((f) => got[f] > (want[f] || 0)).map((f) => `${f}: ${want[f] || 0} → ${got[f]}`);
  assert.deepEqual(grew, [], 'Arabic text outside the catalogue grew (put new texts in web/src/i18n/ar.ts)');
  const fell = Object.keys(want).filter((f) => (got[f] || 0) < want[f]).map((f) => `${f}: ${want[f]} → ${got[f] || 0}`);
  assert.deepEqual(fell, [], 'texts moved to the catalogue: lower the fixture (node test-pg/lib/i18n-count.cjs --write)');
  assert.ok(!fs.existsSync(path.join(ROOT, 'web', 'src', 'i18n', 'ckb.ts')), 'no Kurdish catalogue before the owner\'s answers (L.12)');
});

test('the counter ignores comments and keeps code', () => {
  assert.equal(arabicLines("// تعليق\nconst a = 'نص';\n/* تعليق\n طويل */\nconst b = 1; // تعليق\nconst u = 'https://x' + 'نص';"), 2);
});
