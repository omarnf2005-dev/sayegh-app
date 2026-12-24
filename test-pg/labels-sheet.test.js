'use strict';
// M3.4c.3 (docs/migration-plan.md «M3.4c: PR plan», decisions 7 and 8; the owner's explicit approval 2026-12-24): what the print page
// needs, with no screen (web/src/labels/sheet.ts). No database is needed: run with test:pg (separate from the 412). What it proves:
//  1. plan(): each piece gets the symbol fit() picks; the pieces printed as QR because Code128 does not fit or cannot write the
//     barcode are listed to be said before printing (not those where the owner chose QR), and a barcode too long for any symbol gets
//     no label at all;
//  2. place() and textBox(): the symbol is centred in its area (QR in both directions), moved by label_dx in tenths of a millimetre, and
//     starts on a whole printer dot, so moving it never changes the module width;
//  3. bars() and qrRuns() draw exactly the modules, after the quiet zone;
//  4. pageCss() sizes the page to the label with no margin, fontMm() fits three lines, and batches() splits label.printed into at most
//     500 ids, with no repeat and in order, as lib/domain/ops.ts accepts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../web/src/labels/sizes.ts');
const P = require('../web/src/labels/sheet.ts');

const set = (o = {}) => ({ on: true, size: '40x25', code: 'auto', dpi: 203, dx: 0, ...o });
const it = (id, barcode) => ({ id, name: 'قطعة ' + id, barcode, w: 5, k: 21 });
const sz = (id) => S.sizeOf(id);
const onDot = (mm, dpi) => Math.abs(mm / (25.4 / dpi) - Math.round(mm / (25.4 / dpi))) < 1e-6;

test('plan: the symbol of each piece, what is said before printing, and what gets no label', () => {
  const list = [it('a', 'GD3f2a1b9c'), it('b', '1234'), it('c', 'ذهب'), it('d', 'X'.repeat(400))];
  const p = P.plan(list, sz('40x25'), set());
  assert.deepEqual(p.print.map((x) => [x.item.id, x.fit.kind, x.fit.why ?? '']), [['a', 'qr', 'too_wide'], ['b', 'code128', ''], ['c', 'qr', 'not_ascii']]);
  assert.deepEqual(p.qr.map((x) => x.item.id), ['a', 'c'], 'said before printing');
  assert.deepEqual(p.none.map((x) => x.id), ['d'], 'no label');
  const big = P.plan(list.slice(0, 1), sz('50x30'), set());
  assert.deepEqual([big.print[0].fit.kind, big.qr.length], ['code128', 0], 'GD fits 50×30');
  const chosen = P.plan(list.slice(0, 2), sz('50x30'), set({ code: 'qr' }));
  assert.deepEqual([chosen.print.map((x) => x.fit.kind), chosen.qr.length], [['qr', 'qr'], 0], 'the owner chose QR: nothing to say');
  assert.deepEqual(P.plan([], sz('40x25'), set()), { print: [], qr: [], none: [] });
});

test('place and textBox: centred, moved by label_dx, on whole printer dots', () => {
  for (const dpi of [203, 300]) {
    for (const dx of [0, 7, -15, 30]) {
      const z = sz('50x30'), f = S.fit('GD3f2a1b9c', z, dpi, 'auto');
      assert.equal(f.kind, 'code128');
      const b = P.place(f, z, dpi, dx);
      const want = z.code.x + (z.code.w - f.widthMm) / 2 + dx / 10;
      assert.ok(onDot(b.x, dpi) && onDot(b.y, dpi), 'starts on a dot');
      assert.ok(Math.abs(b.x - want) <= 25.4 / dpi / 2 + 1e-9, `centred and moved (${dpi}, ${dx}): ${b.x} vs ${want}`);
      assert.deepEqual([b.w, b.h, b.y], [f.widthMm, z.code.h, P.snap(z.code.y, dpi)], 'the bars fill the area height; the width is the symbol width');
      const t = P.textBox(z, dpi, dx);
      assert.ok(onDot(t.x, dpi) && Math.abs(t.x - (z.text.x + dx / 10)) <= 25.4 / dpi / 2 + 1e-9);
      assert.deepEqual([t.y, t.w, t.h], [z.text.y, z.text.w, z.text.h]);
      const q = S.fit('GD3f2a1b9c', sz('72x10'), dpi, 'auto'), qb = P.place(q, sz('72x10'), dpi, dx), a = sz('72x10').code;
      assert.equal(q.kind, 'qr');
      assert.deepEqual([qb.w, qb.h], [q.sideMm, q.sideMm]);
      assert.ok(Math.abs(qb.y - (a.y + (a.h - q.sideMm) / 2)) <= 25.4 / dpi / 2 + 1e-9 && onDot(qb.y, dpi), 'QR centred vertically too');
      assert.ok(Math.abs(qb.x - (a.x + (a.w - q.sideMm) / 2 + dx / 10)) <= 25.4 / dpi / 2 + 1e-9);
    }
  }
  assert.equal(P.snap(1, 203), Math.round(1 / (25.4 / 203)) * (25.4 / 203));
});

test('bars and qrRuns draw exactly the modules after the quiet zone', () => {
  for (const t of ['GD3f2a1b9c', '1234567890', 'A', 'Hello, World!']) {
    const m = require('../web/src/labels/code128.ts').code128Modules(t), b = P.bars(m);
    const back = Array(m.length).fill('0');
    for (const r of b) { assert.ok(r.x >= S.QUIET && r.w >= 1); for (let i = 0; i < r.w; i++) back[r.x - S.QUIET + i] = '1'; }
    assert.equal(back.join(''), m, t);
    assert.equal(b[0].x, S.QUIET, 'starts with a bar after the quiet zone');
    for (let i = 1; i < b.length; i++) assert.ok(b[i].x > b[i - 1].x + b[i - 1].w, 'bars do not touch: each run is one bar');
  }
  assert.deepEqual(P.bars('110100'), [{ x: S.QUIET, w: 2 }, { x: S.QUIET + 3, w: 1 }]);
  const mx = require('../web/src/labels/qr.ts').qrMatrix('GD3f2a1b9c'), r = P.qrRuns(mx);
  const back = mx.map((row) => row.map(() => false));
  for (const x of r) for (let i = 0; i < x.w; i++) back[x.y - S.QR_QUIET][x.x - S.QR_QUIET + i] = true;
  assert.deepEqual(back, mx);
  assert.deepEqual(P.qrRuns([[true, true, false, true], [false, false, false, false]]), [{ x: S.QR_QUIET, y: S.QR_QUIET, w: 2 }, { x: S.QR_QUIET + 3, y: S.QR_QUIET, w: 1 }]);
});

test('page size, font size, and label.printed batches', () => {
  assert.equal(P.pageCss(sz('72x10')), '@page { size: 72mm 10mm; margin: 0; }');
  assert.equal(P.pageCss(sz('50x30')), '@page { size: 50mm 30mm; margin: 0; }');
  assert.deepEqual(S.SIZES.map((z) => P.fontMm(z)), [2.6, 2.4, 2.6]);
  for (const z of S.SIZES) assert.ok(P.fontMm(z) * 1.15 * 3 <= z.text.h + 1e-9 && P.fontMm(z) <= 3);
  assert.deepEqual(P.batches([]), []);
  assert.deepEqual(P.batches(['a', 'b', 'a', 'c']), [['a', 'b', 'c']]);
  const ids = Array.from({ length: 1001 }, (_, i) => 'i' + i);
  const b = P.batches([...ids, 'i0']);
  assert.deepEqual(b.map((x) => x.length), [500, 500, 1]);
  assert.deepEqual(b.flat(), ids);
  assert.equal(P.MAX_IDS, 500);
  assert.deepEqual([P.SAMPLE.id, P.SAMPLE.barcode], ['', 'GD3f2a1b9c'], 'the sample is the usual barcode, and records nothing');
});
