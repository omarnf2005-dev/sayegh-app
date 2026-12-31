'use strict';
// L.12.20 (docs/migration-plan.md «17. L»، الخطوة 8): أسئلة المساعد الذكي بالكوردية. يثبت على بيانات الحالات الذهبية نفسها:
//  1. كل سؤال كوردي يجيب بالكوردية بالأرقام نفسها التي يعطيها السؤال العربي المقابل (المدد والمنشأ والعيار وكل نية)؛
//  2. لغة الجواب: حرف سوراني خاص يجعله كوردياً، و lang 'ckb' لسؤال بلا لغة ظاهرة، والسؤال العربي عربي حرفاً بحرف مع lang 'ckb'؛
//  3. الأرقام الهندية والفارسية في السؤال الكوردي وحده، والسؤال العربي بها كما كان؛ وغير المفهوم بالكوردية.
// SQLite في الذاكرة؛ مع test:pg (منفصل عن الـ 412، والذهبية بلا تغيير).
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
require('../golden/lib.js');
const G = require('../golden/cases-analytics.js');
const A = require('../lib/domain/analytics.ts');
const K = require('../lib/i18n/assistant-ckb.ts');

const NOW = Date.UTC(2026, 5, 15, 9, 0, 0), STORE = 'G1';
let db;
before(async () => { await G.prepare(); db = G.dataset('full'); });
const ask = async (q, lang) => (await A.answer(db, STORE, q, NOW, null, lang)).text;
const nums = (s) => String(s).match(/\d[\d,.]*/g) || [];
const kurdish = (s) => /[ەڕڵێۆ]/.test(s) || /گرام|کۆگا|پسوولە/.test(s);

const PAIRS = [
  ['كم بعت من الإماراتي هذا الشهر؟', 'چەندم لە ئیماراتی فرۆشت ئەم مانگە؟'],
  ['كم يكفي مخزون عيار 21؟', 'کۆگای عەیار 21 بەشی چەند ڕۆژ دەکات؟'],
  ['كم أمانة مفتوحة؟', 'چەند ئەمانەتی کراوە هەیە؟'],
  ['ما هامش الربح؟', 'پەراوێزی قازانج چەندە؟'],
  ['كم بعت اليوم', 'ئەمڕۆ چەندم فرۆشت؟'],
  ['كم بعت امس', 'دوێنێ چەندم فرۆشت؟'],
  ['فواتير الأسبوع الماضي', 'پسوولەکانی هەفتەی ڕابردوو'],
  ['فواتير الشهر الماضي', 'پسوولەکانی مانگی ڕابردوو'],
  ['فواتير هذه السنة', 'پسوولەکانی ئەمساڵ'],
  ['كم زبون عندي؟', 'چەند کڕیارم هەیە؟'],
  ['ما سعر الذهب؟', 'نرخی زێڕ چەندە؟'],
  ['سعر عيار 18', 'نرخی عەیار 18'],
  ['كم اشتريت كسر الشهر', 'چەند زێڕی شکاوم کڕی ئەم مانگە'],
  ['مخزوني من التركي عيار 22', 'کۆگام لە تورکی عەیار 22'],
  ['بعت السعودي', 'سعوودییەکەم فرۆشت'],
  ['مبيعات عيار 24 السنة', 'فرۆشتنی عەیار 24 ئەمساڵ'],
  ['كم امانات مستحقة', 'ئەمانەتە کاتهاتووەکان'],
  ['كم بعت الاسبوع', 'ئەم هەفتەیە چەندم فرۆشت'],
  ['كم عندي من عيار 14؟', 'چەندم لە عەیار 14 ماوە؟'],
  // the review's collisions: فرۆشگا (the store), ماوەی (during), بەشی (part of)
  ['كم بعت اليوم', 'ئەمڕۆ لە فرۆشگاکەم چەندم فرۆشت؟'],
  ['كم بعت الاسبوع الماضي', 'چەندم فرۆشت لە ماوەی هەفتەی ڕابردوو'],
  ['كم بعت اليوم', 'بەشی زۆری فرۆشتنەکانم ئەمڕۆ چەند بوو؟'],
  ['كم يكفي مخزون عيار 21؟', 'کۆگای عەیار 21 بەش دەکات بۆ چەند ڕۆژ؟'],
];

test('every Kurdish question gets a Kurdish answer with the numbers of the Arabic question', async () => {
  for (const [ar, ku] of PAIRS) {
    const a = await ask(ar), k = await ask(ku);
    assert.ok(!kurdish(a), ar + ': the Arabic answer stays Arabic');
    assert.ok(kurdish(k), ku + ': ' + k);
    assert.deepEqual(nums(k), nums(a), ku + '\n  ' + k + '\n  ' + a);
    assert.ok(nums(a).length > 0, ar + ': the pair checks real numbers');
  }
});

test('the answers read as written: the period, the origin as the store wrote it, the karat', async () => {
  assert.equal(await ask('ئەمڕۆ چەندم فرۆشت؟'), (await ask('كم بعت اليوم')).replace(/^اليوم: بعت (.+) غرام \((\d+) قطعة\) بقيمة (.+) د\.ع\.$/, (m, g, n, v) => K.ck('sales', { label: 'ئەمڕۆ', tag: '', g, n, total: v, cur: 'د.ع' })));
  assert.match(await ask('چەندم لە ئیماراتی فرۆشت ئەم مانگە؟'), /^ئەم مانگە — الإماراتي: .+ گرامت فرۆشت \(\d+ پارچە\)/);
  assert.match(await ask('کۆگام لە تورکی عەیار 22'), /^کۆگا التركي عەیار 22: \d+ پارچە بە کێشی [\d.]+ گرام\.$/);
  assert.equal(await ask('چەند کڕیارم هەیە؟'), K.ck('customers', { n: nums(await ask('كم زبون عندي؟'))[0] }));
});

test('the language of the answer: Sorani letters, lang ckb for a question with no language, and Arabic stays Arabic', async () => {
  const ar21 = await ask('21');
  assert.equal(await ask('21', 'ar'), ar21, 'lang ar is today\'s answer');
  assert.ok(!kurdish(ar21), 'no lang: Arabic, as today');
  const k21 = await ask('21', 'ckb');
  assert.ok(kurdish(k21) && k21.startsWith('ئەم مانگە — عەیار 21:'), k21);
  assert.deepEqual(nums(k21), nums(ar21));
  for (const [ar] of PAIRS) assert.equal(await ask(ar, 'ckb'), await ask(ar), ar + ': an Arabic question from the Kurdish screen gets the same Arabic answer');
  assert.equal(await ask('نرخ', 'ckb'), await ask('نرخی زێڕ'), 'Kurdish typed with no Sorani letter, from the Kurdish screen');
  assert.equal(await ask('نرخ'), await ask('مرحبا'), 'the same words from the Arabic screen: Arabic, as today');
  assert.equal(await ask('سڵاو'), K.ck('unknown'));
  assert.equal(await ask('سڵاو بۆ فرۆشگاکەم'), K.ck('unknown'), 'the store (فرۆشگا) is not a sales question');
  assert.equal(await ask('لە ماوەی ئەم مانگەدا'), K.ck('unknown'), 'during (ماوەی) is not a stock question');
  assert.equal(await ask('مرحبا', 'xx'), await ask('مرحبا'), 'an unknown lang is ignored');
});

test('Arabic-Indic and Persian digits in a Kurdish question; an Arabic question with them is answered as before', async () => {
  const want = await ask('نرخی عەیار 21');
  assert.equal(await ask('نرخی عەیار ٢١'), want);
  assert.equal(await ask('نرخی عەیار ۲۱'), want);
  assert.ok(!kurdish(await ask('سعر عيار ٢١')), 'Arabic stays Arabic');
  assert.notEqual(await ask('سعر عيار ٢١'), await ask('سعر عيار 21'), 'and is not folded: today\'s answer (all karats)');
  assert.equal(K.foldCkb('ئەمڕۆ کۆگا ٢١'), 'اهمرو كوگا 21');
});

test('the stock answer counts the pieces at the workshop, as their status is stored (عند الورشة)', async () => {
  const want = await db.prepare("SELECT COUNT(*) n, SUM(w) w FROM items WHERE store_id=? AND status IN('جديد','كسر','محجوزة','عند الورشة')").get(STORE);
  assert.ok((await db.prepare("SELECT COUNT(*) n FROM items WHERE store_id=? AND status='عند الورشة'").get(STORE)).n > 0, 'the data has a piece at the workshop');
  assert.equal(await ask('كم مخزوني'), `المخزون: ${want.n} قطعة بوزن ${Math.round(want.w * 10) / 10} غرام.`);
  assert.equal(await ask('کۆگام'), K.ck('stock', { tag: '', n: want.n, g: Math.round(want.w * 10) / 10 }));
});
