'use strict';
// Golden cases for engine.js (pure functions). Inputs are fixed literals; nothing random or time-dependent.
const E = require('../engine');

const { inspect } = require('node:util');
// Case ids must be unique: inspect() keeps undefined/NaN distinct, unlike JSON.stringify().
const s = (x) => inspect(x, { breakLength: Infinity, compact: true });
const cases = [];
const add = (id, input, exec) => cases.push({ id, input, exec });
const accepted = () => 'accepted';

// ---- checkPayment: pay x received x card (5 x 5 x 4 = 100)
for (const pay of ['cash', 'card', 'deferred', '', 'CASH'])
  for (const received of [true, false, 1, 'true', undefined])
    for (const card of ['', ' ', ' 9921 ', undefined]) {
      const input = { pay, received, card };
      add(`checkPayment/pay=${s(pay)}/received=${s(received)}/card=${s(card)}`, input, () => { E.checkPayment(input); return accepted(); });
    }

// ---- checkNoNetting: any top-level key from the netting list rejects, even when its value is undefined
const netPayloads = [
  {}, { amount: 1 }, { diff: 0 }, { difference: 1 }, { net: null }, { balance: undefined }, { 'الفرق': 0 },
  { Diff: 1 }, { net_pay: 1 }, { nested: { diff: 1 } }, { diff: undefined }, { balance: 0, extra: 1 },
];
for (const p of netPayloads) add(`checkNoNetting/${s(p)}`, p, () => { E.checkNoNetting(p); return accepted(); });

// ---- checkSaleItems
const saleSets = [
  [], [{ status: 'جديد' }], [{ status: 'مباع' }], [{ status: 'أمانة', note: 'ابن العم' }], [{ status: 'أمانة' }],
  [{ status: 'محجوزة' }], [{ status: 'عند الورشة' }], [{ status: 'مُسلَّمة' }], [{ status: 'كسر' }],
  [{ status: 'جديد', origin: 'كسر' }], [{ status: 'جديد', origin: 'الإماراتي' }],
  [{ status: 'جديد' }, { status: 'محجوزة', note: 'x' }], [{ status: 'جديد' }, { status: 'مباع' }],
  [null], [{ status: undefined }],
];
for (const items of saleSets) add(`checkSaleItems/${s(items)}`, items, () => { E.checkSaleItems(items); return accepted(); });
add('checkSaleItems/undefined-list', undefined, () => { E.checkSaleItems(undefined); return accepted(); });

// ---- checkAml: threshold = amlUsd * usdRate (default 4000 * 1310 = 5,240,000 IQD)
const AML = { amlUsd: 4000, usdRate: 1310 };
const totals = [0, 5239999, 5240000, 5240001, 1e12, NaN, '5240000'];
const custs = [undefined, null, {}, { name: 'أحمد' }, { id_no: '123' }, { name: 'أحمد', id_no: '123' }, { name: ' ', id_no: '1' }];
for (const total of totals)
  for (const customer of custs) {
    const input = { total, customer };
    add(`checkAml/total=${s(total)}/customer=${s(customer)}`, input, () => { E.checkAml(total, { ...AML, enforce: true }, customer); return accepted(); });
  }
add('checkAml/threshold-zero/total=0/no-customer', { total: 0, amlUsd: 0, usdRate: 1310 }, () => { E.checkAml(0, { amlUsd: 0, usdRate: 1310, enforce: true }, undefined); return accepted(); });
add('checkAml/threshold-zero/total=1/no-customer', { total: 1, amlUsd: 0, usdRate: 1310 }, () => { E.checkAml(1, { amlUsd: 0, usdRate: 1310, enforce: true }, undefined); return accepted(); });
add('checkAml/custom-threshold/total=1000/no-customer', { total: 1000, amlUsd: 1, usdRate: 1000 }, () => { E.checkAml(1000, { amlUsd: 1, usdRate: 1000, enforce: true }, undefined); return accepted(); });
add('checkAml/custom-threshold/total=999/no-customer', { total: 999, amlUsd: 1, usdRate: 1000 }, () => { E.checkAml(999, { amlUsd: 1, usdRate: 1000, enforce: true }, undefined); return accepted(); });
// Invalid threshold/rate: must reject (fail closed), never skip the ID requirement silently.
const BAD_SETTINGS = [
  ['amlUsd=NaN', { amlUsd: NaN, usdRate: 1310 }], ['usdRate=NaN', { amlUsd: 4000, usdRate: NaN }],
  ['amlUsd=undefined', { amlUsd: undefined, usdRate: 1310 }], ['usdRate=undefined', { amlUsd: 4000, usdRate: undefined }],
  ['amlUsd=null', { amlUsd: null, usdRate: 1310 }], ['usdRate=null', { amlUsd: 4000, usdRate: null }],
  ['amlUsd=-4000', { amlUsd: -4000, usdRate: 1310 }], ['usdRate=-1310', { amlUsd: 4000, usdRate: -1310 }],
  ['both-negative', { amlUsd: -4000, usdRate: -1310 }], ['amlUsd=abc', { amlUsd: 'abc', usdRate: 1310 }],
  ['usdRate=abc', { amlUsd: 4000, usdRate: 'abc' }], ['amlUsd=Infinity', { amlUsd: Infinity, usdRate: 1310 }],
  ['usdRate=1e400', { amlUsd: 4000, usdRate: '1e400' }],
];
for (const [label, thr] of BAD_SETTINGS)
  for (const [total, customer] of [[5240000, undefined], [0, undefined], [5240000, { name: 'أحمد', id_no: '123' }]]) {
    const input = { total, ...thr, customer };
    add(`checkAml/invalid-threshold/${label}/total=${s(total)}/customer=${s(customer)}`, input, () => { E.checkAml(total, { ...thr, enforce: true }, customer); return accepted(); });
  }
// Valid settings given as numeric strings still work (coerced exactly as before).
add('checkAml/string-threshold-valid/total=5239999', { total: 5239999, amlUsd: '4000', usdRate: '1310' }, () => { E.checkAml(5239999, { amlUsd: '4000', usdRate: '1310', enforce: true }, undefined); return accepted(); });
add('checkAml/string-threshold-valid/total=5240000', { total: 5240000, amlUsd: '4000', usdRate: '1310' }, () => { E.checkAml(5240000, { amlUsd: '4000', usdRate: '1310', enforce: true }, undefined); return accepted(); });

// ---- checkAml with aml_enforce OFF (enforce:false): never rejects; returns {flagged, reason} for the invoice flag.
const OFF_TOTALS = [0, 5239999, 5240000, 1e12, NaN, '5240000'];
const OFF_CUSTS = [undefined, { name: 'أحمد' }, { id_no: '123' }, { name: 'أحمد', id_no: '123' }];
for (const total of OFF_TOTALS)
  for (const customer of OFF_CUSTS) {
    const input = { total, customer, enforce: false };
    add(`checkAml/off/total=${s(total)}/customer=${s(customer)}`, input, () => E.checkAml(total, { ...AML, enforce: false }, customer));
  }
for (const [label, thr] of BAD_SETTINGS)
  for (const [total, customer] of [[5240000, undefined], [0, undefined], [5240000, { name: 'أحمد', id_no: '123' }]]) {
    const input = { total, ...thr, customer, enforce: false };
    add(`checkAml/off/invalid-threshold/${label}/total=${s(total)}/customer=${s(customer)}`, input, () => E.checkAml(total, { ...thr, enforce: false }, customer));
  }

// ---- priceItem(item, gramPrice, wagePerMithqal, stampFee, mithqal = 5)
const normal = (w) => ({ name: 'خاتم', w, k: 21, origin: 'الإماراتي' });
const scrap = (w) => ({ name: 'كسر', w, k: 21, origin: 'كسر' });
for (const gp of [0, -1, NaN, '', '100', 100, 1e-9, 1e12])
  add(`priceItem/gramPrice=${s(gp)}`, { w: 5, gp }, () => E.priceItem(normal(5), gp, 50000, 2000));
for (const w of [0, 0.001, 0.5, 1, 1.5, 2.5, 5, 7.5, 12.345, -0.5, 1e6])
  add(`priceItem/weight=${s(w)}`, { w }, () => E.priceItem(normal(w), 120000, 50000, 2000));
for (const w of [0.5, 5])
  add(`priceItem/scrap/weight=${s(w)}`, { w }, () => E.priceItem(scrap(w), 120000, 50000, 2000));
add('priceItem/scrap/no-wage-no-stamp-even-if-given', {}, () => E.priceItem(scrap(3), 100000, 99999, 9999));
add('priceItem/mithqal-undefined-uses-5', {}, () => E.priceItem(normal(5), 100000, 50000, 2000, undefined));
add('priceItem/mithqal-zero-falls-back-to-5', { mithqal: 0 }, () => E.priceItem(normal(5), 100000, 50000, 2000, 0));
add('priceItem/mithqal-null-falls-back-to-5', { mithqal: null }, () => E.priceItem(normal(5), 100000, 50000, 2000, null));
add('priceItem/mithqal-3.3', { mithqal: 3.3 }, () => E.priceItem(normal(5), 100000, 50000, 2000, 3.3));
add('priceItem/wage-undefined', {}, () => E.priceItem(normal(5), 100000, undefined, 2000));
add('priceItem/wage-null', {}, () => E.priceItem(normal(5), 100000, null, 2000));
add('priceItem/stamp-undefined-gives-NaN-total', {}, () => E.priceItem(normal(5), 100000, 50000, undefined));
add('priceItem/stamp-zero', {}, () => E.priceItem(normal(5), 100000, 50000, 0));
add('priceItem/rounding-half-up/w=0.5-gp=1', {}, () => E.priceItem(normal(0.5), 1, 0, 0));
add('priceItem/rounding-half-up/w=1.5-gp=1', {}, () => E.priceItem(normal(1.5), 1, 0, 0));
add('priceItem/rounding-half-up/w=2.5-gp=1', {}, () => E.priceItem(normal(2.5), 1, 0, 0));
add('priceItem/rounding-negative-half/w=-0.5-gp=1', {}, () => E.priceItem(normal(-0.5), 1, 0, 0));
add('priceItem/wage-rounding/w=0.1-wage=1', {}, () => E.priceItem(normal(0.1), 1, 1, 0));
add('priceItem/wage-rounding/w=0.5-wage=3', {}, () => E.priceItem(normal(0.5), 1, 3, 0));
add('priceItem/wage-rounding/w=1.3-wage=1000', {}, () => E.priceItem(normal(1.3), 1, 1000, 0));
add('priceItem/large/gp=1e12-w=1e6', {}, () => E.priceItem(normal(1e6), 1e12, 0, 0));
add('priceItem/large/gp=120000-w=1e7', {}, () => E.priceItem(normal(1e7), 120000, 50000, 2000));
add('priceItem/fractional-gram-price', {}, () => E.priceItem(normal(3), 120000.6, 0, 0));
add('priceItem/item-without-origin', {}, () => E.priceItem({ w: 2 }, 100000, 50000, 2000));

module.exports = {
  module: 'engine',
  source: 'engine.js',
  cases,
};
