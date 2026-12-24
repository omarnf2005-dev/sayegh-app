'use strict';
// M3.4c.1 (docs/migration-plan.md «M3.4c: PR plan»; the owner's explicit approval 2026-12-24): Code128 written in the app with no
// package (web/src/labels/code128.ts), and the label sizes with the choice of symbol (web/src/labels/sizes.ts). No database is needed:
// run with test:pg (separate from the 412). What it proves:
//  1. the width table: 106 symbols of 11 modules and a stop of 13, three bars each with an even sum, all different;
//  2. the modules of ten barcodes equal those of an independent implementation (python-barcode 0.16.1, written here as fixtures once);
//  3. any printable ASCII text decodes back to itself, with a valid check symbol, through a decoder written in this file; a text with
//     a character outside printable ASCII is refused (null), and an empty text;
//  4. the sizes are the values labels.set accepts (LABEL_SIZES and LABEL_CODES in lib/domain/ops.ts), and fit() picks Code128 at the
//     widest module of whole printer dots (at least 0.19 mm, at most 4 dots) with a 10-module quiet zone, else QR with its reason:
//     a GD barcode fits 50×30 but not 40×25 nor the rat-tail, on 203 and on 300 dots per inch.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../web/src/labels/code128.ts');
const S = require('../web/src/labels/sizes.ts');

// python-barcode 0.16.1 (Code128(t).build()[0]): an implementation that is not this one; the same symbols for these ten texts
const PYTHON_BARCODE = [
  ["GD3f2a1b9c", '1101001000011010001000101100010001100101110010110000100110011100101001011000010011100110100100001101110010110010000101100111101011101100011101011'],
  ["GD00000004", '1101001000011010001000101100010001011101111011011001100110110011001101100110010010001100111001011001100011101011'],
  ["KS1a2b3c", '110100100001011000111011011101000100111001101001011000011001110010100100001101100101110010000101100100001011001100011101011'],
  ["AM9f8e7d", '110100100001010001100010111011000111001011001011000010011101001100101100100001110110111010000100110101100001001100011101011'],
  ["PJJ123C", '1101001000011101110110101101110001011011100010011100110110011100101100101110010001000110111010001101100011101011'],
  ["12345678", '1101001110010110011100100010110001110001011011000010100100011101101100011101011'],
  ["1234AB", '110100111001011001110010001011000101111011101010001100010001011000100100001101100011101011'],
  ["AB1234", '110100100001010001100010001011000101110111101011001110010001011000111101011101100011101011'],
  ["x", '1101001000011110010010110110111101100011101011'],
  ["GD12345678", '1101001000011010001000101100010001011101111010110011100100010110001110001011011000010100100001011001100011101011']
];

const kw = (f) => [f.kind, f.why]; // M3.4c.1b: a QR fit carries its matrix and module too (labels-qr.test.js)
const mod = (w) => [...w].map((d, k) => (k % 2 ? '0' : '1').repeat(Number(d))).join('');
/** An independent decoder: modules to symbol values, the check symbol, then the text by code sets B and C. */
function decode(m) {
  const byMod = new Map(C.WIDTHS.map((w, i) => [mod(w), i]));
  const vals = [];
  for (let i = 0; i < m.length;) { const L = m.startsWith(mod(C.WIDTHS[106]), i) ? 13 : 11; const v = byMod.get(m.slice(i, i + L)); assert.ok(v !== undefined, 'a known symbol at ' + i); vals.push(v); i += L; }
  assert.equal(vals.at(-1), 106, 'ends with the stop');
  const data = vals.slice(1, -2), sum = vals[0] + data.reduce((a, v, k) => a + v * (k + 1), 0);
  assert.equal(sum % 103, vals.at(-2), 'a valid check symbol');
  let set = { 104: 'B', 105: 'C' }[vals[0]], t = '';
  assert.ok(set, 'starts with B or C');
  for (const v of data) {
    if (set === 'C' && v === 100) { set = 'B'; continue; }
    if (set === 'B' && v === 99) { set = 'C'; continue; }
    t += set === 'C' ? String(v).padStart(2, '0') : String.fromCharCode(v + 32);
  }
  return t;
}

test('the width table: 106 symbols of 11 modules and a stop of 13, three bars of even sum each, all different', () => {
  assert.equal(C.WIDTHS.length, 107);
  for (let i = 0; i < 106; i++) {
    const w = [...C.WIDTHS[i]].map(Number);
    assert.equal(w.length, 6, String(i)); assert.equal(w.reduce((a, b) => a + b, 0), 11, String(i));
    assert.equal((w[0] + w[2] + w[4]) % 2, 0, i + ': the bars of a symbol add up to an even number');
  }
  assert.equal(C.WIDTHS[106], '2331112');
  assert.equal(new Set(C.WIDTHS).size, 107);
});

test('ten barcodes give the modules of an independent implementation', () => {
  for (const [t, m] of PYTHON_BARCODE) assert.equal(C.code128Modules(t), m, t);
  assert.deepEqual(C.code128Values('PJJ123C'), [104, 48, 42, 42, 17, 18, 19, 35, 55, 106], 'start B, the data, check 55 (879 mod 103), stop');
  assert.deepEqual(C.code128Values('12345678'), [105, 12, 34, 56, 78, 47, 106], 'start C for an even run of digits');
  assert.deepEqual(C.code128Values('AB123456CD').slice(0, 9), [104, 33, 34, 99, 12, 34, 56, 100, 35], 'to C for six digits in the middle, back to B');
  // the choice of code set, which sets the width of the symbol: C only where it is shorter
  const data = (t) => C.code128Values(t).slice(0, -2);
  assert.deepEqual(data('123'), [104, 17, 18, 19], 'an odd run of three digits alone: B');
  assert.deepEqual(data('12'), [105, 12], 'two digits alone: C');
  assert.deepEqual(data('123A'), [104, 17, 18, 19, 33], 'three digits first: B');
  assert.deepEqual(data('1234A'), [105, 12, 34, 100, 33], 'four digits first: C');
  assert.deepEqual(data('1234567'), [104, 17, 99, 23, 45, 67], 'an odd run first: one digit in B, then C');
  assert.deepEqual(data('A1234B'), [104, 33, 17, 18, 19, 20, 34], 'four digits in the middle stay in B');
  assert.deepEqual(data('A12345B'), [104, 33, 17, 18, 19, 20, 21, 34], 'five in the middle too');
  assert.deepEqual(data('A1234'), [104, 33, 99, 12, 34], 'four digits at the end: C');
  assert.deepEqual(data('A12345'), [104, 33, 17, 99, 23, 45], 'five at the end: one in B, then C');
});

test('any printable ASCII text decodes back to itself; anything else, and an empty text, is refused', () => {
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const ascii = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');
  const texts = ['GD3f2a1b9c', ascii, '0', '00', '000', '0000', '9967', '99', '1234567', 'A1234567', '12345A', 'A123456B', 'GD1234567890'];
  for (let i = 0; i < 400; i++) texts.push(Array.from({ length: 1 + rnd(30) }, () => (rnd(3) ? '0123456789'[rnd(10)] : ascii[rnd(95)])).join(''));
  for (const t of texts) assert.equal(decode(C.code128Modules(t)), t, JSON.stringify(t));
  for (const t of ['', 'خاتم', 'GD3f٣', 'a\tb', 'é', 'GD\n1', '\u007f', '\u001f']) {
    assert.equal(C.encodable(t), false, JSON.stringify(t)); assert.equal(C.code128Values(t), null); assert.equal(C.code128Modules(t), null);
  }
});

test('the sizes and symbols are those labels.set accepts, and fit() picks Code128 where it fits, else QR with its reason', () => {
  const ops = fs.readFileSync(path.join(__dirname, '..', 'lib', 'domain', 'ops.ts'), 'utf8');
  const list = (name) => JSON.parse(ops.match(new RegExp(name + " = (\\[[^\\]]*\\])"))[1].replace(/'/g, '"'));
  assert.deepEqual(S.SIZES.map((s) => s.id), list('LABEL_SIZES'));
  assert.deepEqual([...S.CODES], list('LABEL_CODES'));
  for (const s of S.SIZES) for (const a of [s.code, s.text]) assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= s.w && a.y + a.h <= s.h, s.id + ': the areas lie on the label');
  const gd = 'GD3f2a1b9c', of = (id) => S.sizeOf(id);
  for (const dpi of [203, 300]) {
    const f = S.fit(gd, of('50x30'), dpi, 'auto');
    assert.equal(f.kind, 'code128', '50x30 at ' + dpi);
    assert.equal(f.dots, dpi === 203 ? 2 : 3);
    assert.ok(f.moduleMm >= S.X_MIN_MM && f.widthMm <= of('50x30').code.w);
    assert.ok(Math.abs(f.widthMm - (145 + 20) * f.dots * 25.4 / dpi) < 1e-9, 'the symbol and both quiet zones');
    for (const id of ['40x25', '72x10']) assert.deepEqual(kw(S.fit(gd, of(id), dpi, 'auto')), ['qr', 'too_wide'], id + ' at ' + dpi);
    assert.deepEqual(kw(S.fit(gd, of('40x25'), dpi, 'code128')), ['qr', 'too_wide'], 'Code128 asked, and it does not fit: QR');
    assert.deepEqual(kw(S.fit(gd, of('50x30'), dpi, 'qr')), ['qr', 'chosen']);
    assert.deepEqual(kw(S.fit('خاتم-1', of('50x30'), dpi, 'auto')), ['qr', 'not_ascii']);
  }
  assert.equal(S.fit('12', of('50x30'), 203, 'code128').dots, 4, 'a short code gets the widest module, 4 dots at most');
  // the boundary: the widest text that fits 50×30 at 203 dpi with 2 dots, and one more character
  let t = 'GD'; while (S.fit(t + 'x', of('50x30'), 203, 'auto').kind === 'code128') t += 'x';
  const at = S.fit(t, of('50x30'), 203, 'auto'), over = S.fit(t + 'x', of('50x30'), 203, 'auto');
  assert.ok(at.kind === 'code128' && at.widthMm <= 46 && at.widthMm + 11 * 2 * 25.4 / 203 > 46, 'the last text that fits');
  assert.deepEqual(kw(over), ['qr', 'too_wide']);
  assert.equal(S.WHY.too_wide, 'Code128 لا يتّسع لهذا الباركود في هذا المقاس، فيُطبع QR');
});
