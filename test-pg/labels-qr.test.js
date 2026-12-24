'use strict';
// M3.4c.1b (docs/migration-plan.md «M3.4c: PR plan»; the owner's explicit approval 2026-12-24 of the package qrcode-generator 2.0.4):
// QR codes in web/src/labels/qr.ts, and their place on the labels in fit() (web/src/labels/sizes.ts). No database is needed: run with
// test:pg (separate from the 412). What it proves:
//  1. the package is the one approved: 2.0.4 exactly in package.json, and in package-lock.json with the registry's integrity and MIT;
//  2. six matrices equal those of an independent implementation (python qrcode 8.3.1 with the mask the package chose, written here as
//     fixtures once): the same version, error correction M, byte mode in UTF-8 (an Arabic text too), the same modules; and the format
//     information of every matrix says level M;
//  3. an empty text and a text longer than the largest version give null;
//  4. fit(): QR in a square of the code area, its module a whole number of printer dots of at least 0.25 mm (at most 6 dots) with a
//     4-module quiet zone: a GD barcode fits the rat-tail and 40×25 on 203 and 300 dots per inch; a barcode too long for the rat-tail
//     gives no symbol ('none', too_long) rather than an unreadable one, and the same barcode still fits 50×30.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Q = require('../web/src/labels/qr.ts');
const S = require('../web/src/labels/sizes.ts');
const ROOT = path.join(__dirname, '..');

// python qrcode 8.3.1: QRCode(version=None, error_correction=M, border=0, mask_pattern=<the package's>), QRData(utf-8 bytes, 8-bit)
const PYTHON_QRCODE = [
  ["GD3f2a1b9c", 7, 1, [
    '111111100101001111111',
    '100000100110101000001',
    '101110100010001011101',
    '101110100111101011101',
    '101110100001101011101',
    '100000101100001000001',
    '111111101010101111111',
    '000000000100000000000',
    '100101101011110100000',
    '111100010011010110010',
    '011010111101010100101',
    '110001011010111000000',
    '001110101101010011011',
    '000000001000001001000',
    '111111100111110010010',
    '100000101110000000011',
    '101110100100110000010',
    '101110101100011111011',
    '101110100001010110001',
    '100000100001100101000',
    '111111101100000010010',
  ]],
  ["KS1a2b3c", 2, 1, [
    '111111100110001111111',
    '100000100100001000001',
    '101110101000101011101',
    '101110101001101011101',
    '101110101111101011101',
    '100000101010101000001',
    '111111101010101111111',
    '000000001001100000000',
    '101111100000101111100',
    '011010001010100110110',
    '000001100111011001010',
    '101010010000000010111',
    '100101111101000101001',
    '000000001101111010100',
    '111111100010101101110',
    '100000101101111111100',
    '101110101100100100001',
    '101110101000100110100',
    '101110101101010001100',
    '100000100110000110100',
    '111111101101010101010',
  ]],
  ["AM9f8e7d", 6, 1, [
    '111111101011101111111',
    '100000101101101000001',
    '101110101101101011101',
    '101110100101101011101',
    '101110101110101011101',
    '100000100001101000001',
    '111111101010101111111',
    '000000000101100000000',
    '100111111100110010111',
    '001011010000111001001',
    '101011101010001000111',
    '110010011101000101110',
    '101110100100011010011',
    '000000001101100110011',
    '111111101010111111100',
    '100000101111110111101',
    '101110101101101001000',
    '101110101001100000100',
    '101110100110001011011',
    '100000100000011000111',
    '111111101111000101000',
  ]],
  ["x", 4, 1, [
    '111111101000001111111',
    '100000100101001000001',
    '101110100101101011101',
    '101110101011001011101',
    '101110101110101011101',
    '100000101111001000001',
    '111111101010101111111',
    '000000001101100000000',
    '100010111001011111001',
    '111100000001100101011',
    '100000111101001111100',
    '111000010100011010100',
    '110110111000111000110',
    '000000001000111000100',
    '111111101000110000010',
    '100000100101100101010',
    '101110101011001111111',
    '101110100001100101011',
    '101110100101001111100',
    '100000100110011010100',
    '111111101010111000101',
  ]],
  ["خاتم ذهب 21", 3, 2, [
    '1111111011000010001111111',
    '1000001010001010001000001',
    '1011101001110111101011101',
    '1011101010101001101011101',
    '1011101001001111001011101',
    '1000001001110010101000001',
    '1111111010101010101111111',
    '0000000010000110000000000',
    '1011011100100110101001011',
    '0101100001000000011111111',
    '0111011010110010011010001',
    '1001000000101110100100001',
    '1101101100110000000011110',
    '0001000011110101001011011',
    '0101111001101011100001001',
    '1000000011001101001100101',
    '0011111111010001111111011',
    '0000000010001101100010010',
    '1111111011011001101011010',
    '1000001010001001100010111',
    '1011101000111101111110000',
    '1011101010001110110001111',
    '1011101011011101000000110',
    '1000001000100000101001000',
    '1111111011001011111010011',
  ]],
  ["GD-1234567890-abcdefghij", 6, 2, [
    '1111111011000110001111111',
    '1000001010110100101000001',
    '1011101011111100101011101',
    '1011101001001100101011101',
    '1011101011010010101011101',
    '1000001000101010101000001',
    '1111111010101010101111111',
    '0000000000011101000000000',
    '1001111110111011110010111',
    '0001000000101011010011000',
    '1101101010100101101000011',
    '0010100011101000100100111',
    '0000101110000001111000001',
    '1001110011101111110110001',
    '1100011110100011000000111',
    '1011110111001000001110110',
    '1011001000111100111110101',
    '0000000011110100100010111',
    '1111111010001110101011001',
    '1000001011110110100010001',
    '1011101010111011111110000',
    '1011101011101110101100111',
    '1011101000011011000010111',
    '1000001001101011010000111',
    '1111111011101001101010001',
  ]]
];

/** The format information next to the top-left finder: [error correction bits, mask]. */
function format(m) {
  const bits = [0, 1, 2, 3, 4, 5, 7, 8].map((c) => m[8][c]).concat([7, 5, 4, 3, 2, 1, 0].map((r) => m[r][8]));
  const v = parseInt(bits.map((b) => (b ? 1 : 0)).join(''), 2) ^ 0b101010000010010;
  return [v >> 13, (v >> 10) & 7];
}

test('the package is the one approved: 2.0.4 exactly, with the registry integrity, MIT', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies['qrcode-generator'], '2.0.4', 'pinned exactly, no ^ or ~');
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')).packages['node_modules/qrcode-generator'];
  assert.deepEqual(lock, { version: '2.0.4', resolved: 'https://registry.npmjs.org/qrcode-generator/-/qrcode-generator-2.0.4.tgz',
    integrity: 'sha512-mZSiP6RnbHl4xL2Ap5HfkjLnmxfKcPWpWe/c+5XxCuetEenqmNFf1FH/ftXPCtFG5/TDobjsjz6sSNL0Sr8Z9g==', license: 'MIT' });
  const own = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'qrcode-generator', 'package.json'), 'utf8'));
  assert.deepEqual([own.version, own.license, own.dependencies], ['2.0.4', 'MIT', undefined], 'no dependency of its own');
});

test('six matrices equal an independent implementation; error correction M in every format information', () => {
  for (const [t, mask, version, rows] of PYTHON_QRCODE) {
    const m = Q.qrMatrix(t);
    assert.equal(m.length, 17 + 4 * version, t + ': the smallest version that holds it');
    assert.deepEqual(m.map((r) => r.map((x) => (x ? '1' : '0')).join('')), rows, t);
    assert.deepEqual(format(m), [0, mask], t + ': level M (00) and the mask');
  }
  assert.equal(Q.utf8Binary('خ').length, 2, 'one Arabic letter is two UTF-8 bytes');
  assert.deepEqual([...Q.utf8Binary('GD1')].map((c) => c.charCodeAt(0)), [71, 68, 49]);
});

test('an empty text, and one longer than the largest version, give null', () => {
  assert.equal(Q.qrMatrix(''), null);
  assert.equal(Q.qrMatrix('x'.repeat(2332)), null, 'version 40 at level M holds 2331 bytes, not more');
  assert.equal(Q.qrMatrix('x'.repeat(2331)).length, 177);
});

test('fit(): QR in a square of whole printer dots, at least 0.25 mm, with a quiet zone of 4; none where it cannot fit', () => {
  const of = (id) => S.sizeOf(id), gd = 'GD3f2a1b9c';
  assert.deepEqual([S.QR_MIN_MM, S.QR_QUIET, S.QR_MAX_DOTS], [0.25, 4, 6], 'the smallest module, the quiet zone and the widest module');
  for (const dpi of [203, 300]) {
    for (const id of ['72x10', '40x25']) {
      const f = S.fit(gd, of(id), dpi, 'auto'), side = Math.min(of(id).code.w, of(id).code.h);
      assert.deepEqual([f.kind, f.why, f.matrix.length], ['qr', 'too_wide', 21], id + ' at ' + dpi);
      assert.ok(f.moduleMm >= S.QR_MIN_MM && f.sideMm <= side, id + ': the module and the square');
      assert.ok(Math.abs(f.sideMm - (21 + 8) * f.dots * 25.4 / dpi) < 1e-9, 'the symbol and both quiet zones');
      assert.ok((21 + 8) * (f.dots + 1) * 25.4 / dpi > side || f.dots === S.QR_MAX_DOTS, id + ': the widest module that fits');
    }
    const q = S.fit(gd, of('50x30'), dpi, 'qr');
    assert.deepEqual([q.kind, q.why, q.dots], ['qr', 'chosen', dpi === 203 ? 4 : 6], '50x30, QR chosen: the widest module in a 16 mm square, 6 dots at most');
    assert.deepEqual([S.fit('خاتم-1', of('72x10'), dpi, 'auto').kind, S.fit('خاتم-1', of('72x10'), dpi, 'auto').why], ['qr', 'not_ascii']);
  }
  assert.deepEqual(S.fit(gd, of('72x10'), 203, 'auto').dots, 2);
  assert.deepEqual(S.fit(gd, of('72x10'), 300, 'auto').dots, 3);
  // the boundary on the rat-tail at 203 dpi: the longest barcode whose QR fits, and one character more
  let t = 'GD'; while (S.fit(t + 'x', of('72x10'), 203, 'auto').kind === 'qr') t += 'x';
  const at = S.fit(t, of('72x10'), 203, 'auto'), over = S.fit(t + 'x', of('72x10'), 203, 'auto');
  assert.ok(at.kind === 'qr' && at.sideMm <= 9 && at.dots === 2, 'the last barcode that fits the rat-tail');
  assert.deepEqual(over, { kind: 'none', why: 'too_long' }, 'one more: no symbol, rather than an unreadable one');
  assert.equal(S.fit(t + 'x', of('50x30'), 203, 'auto').kind, 'qr', 'the same barcode fits 50×30');
  assert.deepEqual(S.fit('x'.repeat(3000), of('50x30'), 203, 'qr'), { kind: 'none', why: 'too_long' });
  assert.equal(S.WHY.too_long, 'الباركود أطول من أن يتّسع رمزه في هذا المقاس، فلا يُطبع له ملصق. اختر مقاساً أكبر');
});
