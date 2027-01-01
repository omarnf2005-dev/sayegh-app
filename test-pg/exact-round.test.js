'use strict';
// L9 (eng review 2027-01-01, owner's decision «3أ» 2027-01-01): weight × gram price is rounded to the nearest dinar with halves up,
// exactly. Math.round(w * p) rounded the binary float of the product, which lands just under .5 in some ties: 0.009 g at 97,500
// IQD is 877.5 and came out 877. mulRound (lib/domain/engine.ts) takes each number at its decimal form and multiplies in BigInt.
// Used by priceItem (every sale line, on the server and on the device alike) and the scrap purchase total (server and device).
// Nothing else changes: the 412 and the golden fixtures are unchanged, because none of their cases is such a tie. Separate from
// the 412; part of test:pg. The separate rounding to 250 of upgrade proration is not touched (kept by the owner 2027-01-01, 1a).
if (!process.env.DATABASE_URL) { console.error('test:pg needs DATABASE_URL'); process.exit(1); }
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mulRound, priceItem } = require('../lib/domain/engine.ts');

// the exact answer for a weight in whole milligrams and a whole-dinar price
const exact = (mg, p) => Number((2n * BigInt(mg) * BigInt(p) + 1000n) / 2000n);

test('L9: the ties that lost a dinar now round up', () => {
  for (const [w, p, was, now] of [[0.009, 97500, 877, 878], [0.018, 98250, 1768, 1769], [0.071, 97500, 6922, 6923], [0.073, 102500, 7482, 7483], [0.141, 97500, 13747, 13748]]) {
    assert.equal(Math.round(w * p), was, `the old rounding of ${w} g × ${p}`);
    assert.equal(mulRound(w, p), now);
    assert.equal(priceItem({ w }, p, 0, 0).metal, now, 'the sale line, on the server and the device');
  }
});

test('L9: 120,000 weight and price pairs match the exact answer; the old rounding missed some', () => {
  let old = 0;
  for (let mg = 1; mg <= 400; mg++) for (let p = 97400; p < 97700; p++) {
    const w = mg * 37 / 1000, m = Math.round(w * 1000), e = exact(m, p);
    assert.equal(mulRound(m / 1000, p), e, `${m / 1000} g × ${p}`);
    if (Math.round((m / 1000) * p) !== e) old++;
  }
  assert.ok(old > 0, 'the old rounding was wrong on some of these pairs');
});

test('L9: everything else is as Math.round gave it', () => {
  assert.equal(mulRound(12.345, 97500.5), 1203644, 'a fractional price, exactly (1,203,643.6725)');
  assert.equal(mulRound(2.5, 1), 3); assert.equal(mulRound(-2.5, 1), -2, 'halves up, as Math.round');
  assert.ok(Object.is(mulRound(-0.5, 1), -0), 'a small negative product is -0, as Math.round');
  assert.equal(mulRound(100000, 1e9), 1e14, 'the largest total a sale allows');
  assert.equal(mulRound(1e-7, 3), 0, 'exponent notation');
  assert.ok(Number.isNaN(mulRound(NaN, 1))); assert.equal(mulRound(Infinity, 1), Infinity);
});
