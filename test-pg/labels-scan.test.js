'use strict';
// M3.4c.4 (docs/migration-plan.md «M3.4c: PR plan», decision 9; the owner's explicit approval 2026-12-24): a scan that does not match a
// barcode as typed is matched again after normalising (web/src/labels/scan.ts). No database is needed: run with test:pg (separate from
// the 412). What it proves:
//  1. onArabic101() is what a keyboard-wedge scanner types on the Windows Arabic 101 layout, key by key, unshifted and shifted, and the
//     usual piece barcode (GD and eight hex characters) comes out as the layout writes it;
//  2. latinDigits() turns Arabic-Indic and Persian digits into Latin ones, and nothing else;
//  3. findByBarcode(): an exact match first, always (even when a normalised form would also match another piece); else the barcode typed
//     on the Arabic layout, with Arabic-Indic digits, or in another letter case; never a pick when two pieces match; and nothing for an
//     empty or unknown code.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const N = require('../web/src/labels/scan.ts');

test('onArabic101: the keys of the Arabic 101 layout', () => {
  assert.equal(N.onArabic101('qwertyuiop[]'), 'ضصثقفغعهخحجد');
  assert.equal(N.onArabic101("asdfghjkl;'"), 'شسيبلاتنمكط');
  assert.equal(N.onArabic101('zxcvbnm,./`'), 'ئءؤرلاىةوزظذ');
  assert.equal(N.onArabic101('QWERTYUIOP{}'), '\u064E\u064B\u064F\u064Cلإإ\u2018÷×؛<>');
  assert.equal(N.onArabic101('ASDFGHJKL'), '\u0650\u064D][لأأـ،/');
  assert.equal(N.onArabic101('ZXCVBNM<>?~()'), '~\u0652}{لآآ\u2019,.؟\u0651)(');
  assert.equal(N.onArabic101('0123456789-=!@#$%^&*_+\\|:"'), '0123456789-=!@#$%^&*_+\\|:"', 'unchanged by the layout');
  assert.equal(N.onArabic101('GD3f2a1b9c'), 'لأ]3ب2ش1لا9ؤ', 'the usual piece barcode');
  assert.equal(N.onArabic101(''), '');
});

test('latinDigits: Arabic-Indic and Persian digits only', () => {
  assert.equal(N.latinDigits('٠١٢٣٤٥٦٧٨٩'), '0123456789');
  assert.equal(N.latinDigits('۰۱۲۳۴۵۶۷۸۹'), '0123456789');
  assert.equal(N.latinDigits('GD٣f٢a'), 'GD3f2a');
  assert.equal(N.latinDigits('ذهب 12'), 'ذهب 12');
});

test('findByBarcode: exact first, then normalised when only one piece matches', () => {
  const A = { id: 'a', barcode: 'GD3f2a1b9c' }, B = { id: 'b', barcode: '123456' }, C = { id: 'c', barcode: 'ذهب' };
  const D = { id: 'd', barcode: 'ab' }, E = { id: 'e', barcode: 'AB' }, F = { id: 'f', barcode: 'gd3f2a1b9c-x' };
  const list = [A, B, C, D, E, F];
  assert.equal(N.findByBarcode(list, 'GD3f2a1b9c'), A, 'exact');
  assert.equal(N.findByBarcode(list, 'ذهب'), C, 'exact, not Latin');
  assert.equal(N.findByBarcode(list, 'لأ]3ب2ش1لا9ؤ'), A, 'typed on the Arabic layout');
  assert.equal(N.findByBarcode(list, 'لي3ب2ش1لا9ؤ'), A, 'the Arabic layout with Caps Lock on: lower case');
  assert.equal(N.findByBarcode(list, 'لأ]3[2\u06501لآ9}'), A, 'the Arabic layout, all upper case');
  assert.equal(N.findByBarcode(list, '١٢٣٤٥٦'), B, 'Arabic-Indic digits');
  assert.equal(N.findByBarcode(list, '۱۲۳۴۵۶'), B, 'Persian digits');
  assert.equal(N.findByBarcode(list, 'gd3f2a1b9c'), A, 'another letter case');
  assert.equal(N.findByBarcode(list, 'GD٣f٢a١b٩c'), A, 'Arabic-Indic digits inside');
  assert.equal(N.findByBarcode(list, 'ab'), D, 'exact wins over the other case');
  assert.equal(N.findByBarcode(list, 'aB'), undefined, 'two pieces match: no pick');
  assert.equal(N.findByBarcode(list, 'شلا'), undefined, 'the Arabic layout of ab, and of AB in lower case: no pick');
  assert.equal(N.findByBarcode([D], 'شلا'), D, 'the Arabic layout, one piece');
  assert.equal(N.findByBarcode(list, 'GD3f2a1b9'), undefined, 'not a part of a barcode');
  assert.equal(N.findByBarcode(list, ''), undefined);
  assert.equal(N.findByBarcode([], 'GD3f2a1b9c'), undefined);
  assert.equal(N.findByBarcode([{ id: 'n', barcode: null }], 'x'), undefined, 'a piece with no barcode');
  assert.equal(N.findByBarcode([{ id: 'n', barcode: null }], 'null'), undefined, 'no barcode is not the text null');
  assert.equal(N.findByBarcode([{ id: 'e', barcode: '' }], ''), undefined, 'an empty scan finds nothing, not an empty barcode');
});
