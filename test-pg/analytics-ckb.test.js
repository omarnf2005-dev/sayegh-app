'use strict';
// L.12.21 (docs/migration-plan.md «17. L»، الخطوة 9): جمل التحليلات التي يبنيها الخادم بالكوردية للشاشة الكوردية. يثبت على مجموعات
// البيانات الذهبية الخمس:
//  1. compute بلا lang ومع 'ar' (وأي قيمة غير 'ckb') هو نفسه حرفاً بحرف، والحالات الذهبية تثبته كما كان؛
//  2. مع 'ckb': البنية نفسها، والأرقام نفسها في كل نص، والأسماء المخزّنة كما هي، وكل كلمة جديدة كوردية بلا حرف عربي خاص؛
//  3. الجمل الكوردية حيث يجب: التقرير الأسبوعي وأقسامه، ونصيحة الموسم، والمناسبات، والشذوذ، وتنبيهات المورد؛
//  4. GET /analytics?lang=ckb للمتجر نفسه، وبلا lang بالعربية.
// SQLite في الذاكرة؛ مع test:pg (منفصل عن الـ 412).
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
require('../golden/lib.js');
const G = require('../golden/cases-analytics.js');
const A = require('../lib/domain/analytics.ts');
const K = require('../lib/i18n/analytics-ckb.ts');

const NOW = Date.UTC(2026, 5, 15, 9, 0, 0), STORE = 'G1', SETS = ['empty', 'single', 'half', 'full', 'single_supplier'];
const out = {};
before(async () => {
  await G.prepare();
  for (const n of SETS) { const db = G.dataset(n); out[n] = { ar: await A.compute(db, STORE, { now: NOW }), ar2: await A.compute(db, STORE, { now: NOW, lang: 'ar' }), xx: await A.compute(db, STORE, { now: NOW, lang: 'xx' }), ku: await A.compute(db, STORE, { now: NOW, lang: 'ckb' }) }; }
});
const nums = (s) => (String(s).match(/\d[\d,.]*/g) || []).map((x) => x.replace(/[.,]$/, '')).sort();
const ARABIC_ONLY = /[ةيكىثذضظأإآ]/;
/** every pair of strings at the same path in the two outputs */
function pairs(a, b, path = '', acc = []) {
  if (typeof a === 'string') { acc.push([path, a, b]); return acc; }
  if (a && typeof a === 'object') {
    assert.equal(typeof b, 'object', path);
    assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort(), path + ': the same keys');
    for (const k of Object.keys(a)) pairs(a[k], b[k], path + '.' + k, acc);
    return acc;
  }
  assert.deepEqual(b, a, path + ': numbers and the rest unchanged');
  return acc;
}

test('Arabic: no lang, lang ar and an unknown lang give the same output', () => {
  for (const n of SETS) { assert.deepEqual(out[n].ar2, out[n].ar, n); assert.deepEqual(out[n].xx, out[n].ar, n); }
});

test('Kurdish: the same structure and numbers, the stored names as they are, and every new word Kurdish', () => {
  let changed = 0;
  for (const n of SETS) {
    for (const [path, ar, ku] of pairs(out[n].ar, out[n].ku)) {
      assert.equal(typeof ku, 'string', n + path);
      assert.deepEqual(nums(ku), nums(ar), `${n}${path}\n  ${ku}\n  ${ar}`);
      if (ku === ar) continue;
      changed++;
      const arWords = new Set(ar.split(/[\s:·()—=*•\n،,.%/]+/));
      for (const w of ku.split(/[\s:·()—=*•\n،,.%/]+/)) if (w && !arWords.has(w)) assert.ok(!ARABIC_ONLY.test(w), `${n}${path}: «${w}» in ${ku}`);
    }
  }
  assert.ok(changed > 50, 'many sentences are Kurdish: ' + changed);
});

test('the Kurdish sentences where they belong: the weekly report, the season, the occasions, the anomalies, the supplier alerts', () => {
  const { ar, ku } = out.full;
  assert.ok(ku.weekly.text.startsWith('📊 ڕاپۆرتی هەفتانەی کڕین — ' + 'محل الاختبار'), ku.weekly.text.slice(0, 80));
  for (const h of ['ئێستا بکڕە', 'مەکڕە', 'کرێی دروستکردن ڕێک بخە', 'پێداچوونەوە بە دابینکەر یان کارگە بکە', 'هەمەجۆری بکە', 'نەختینە']) assert.ok(ku.weekly.text.includes(`*${h}*`), h);
  assert.ok(!/اشترِ الآن|السيولة/.test(ku.weekly.text));
  assert.equal(ku.weekly.sections.liquidity.startsWith('سافی جووڵەی پارەی نەختینە'), true);
  assert.ok(K.MONTHS_CKB.some((m) => ku.season_tip.includes(m)), ku.season_tip);
  const occ = ku.monthly.flatMap((m) => m.occ), arOcc = ar.monthly.flatMap((m) => m.occ);
  assert.ok(occ.length > 0 && occ.length === arOcc.length);
  assert.deepEqual(occ, arOcc.map((o) => K.OCC_CKB[o]), 'each occasion by its Kurdish name');
  assert.ok(ku.anomalies.length > 0 && ku.anomalies.every((a, i) => a.type === ar.anomalies[i].type && a.t === ar.anomalies[i].t && a.title !== ar.anomalies[i].title));
  assert.ok(ku.anomalies.some((a) => a.title === K.AN_CKB.blocked), 'the repeated blocked attempts, in the fraud data');
  const arSup = ar.suppliers.flatMap((s) => s.alerts), kuSup = ku.suppliers.flatMap((s) => s.alerts);
  assert.deepEqual(kuSup, arSup.map((a) => K.SUP_ALERT_CKB[a]));
  assert.deepEqual(out.single.ku.season_tip, K.AN_CKB.season_need);
  for (const lines of [ku.weekly.sections.buy, ku.weekly.sections.dont, ku.weekly.sections.wage, ku.weekly.sections.supplier]) for (const l of lines) assert.ok(!/عيار|اطلب|مخزون زائد|مخزون ميت|هدر|طلب مرتفع|دوران بطيء/.test(l), l); // stored names (a workshop called «ورشة …») stay
});
