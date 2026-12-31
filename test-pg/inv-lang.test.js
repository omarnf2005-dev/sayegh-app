// L.13.1 (docs/migration-plan.md «17. L»؛ اختيار المالك 2026-12-31 «كردية وعربية معاً في الفاتورة نفسها، والكوردية أولاً»): لغة الفاتورة
// المطبوعة ومستند المرتجع (web/src/invoice/lang.ts). يثبت: المربع مطفأ فالمطبوع اليوم حرفاً بحرف، ومشغّل فكل نص مطبوع بالكوردية أولاً ثم
// العربية، وإعداد المتجر هو الحكم لا لغة الشاشة، وما في الشاشة وحدها (الأزرار ووصف الختم) يتبع لغة الشاشة كأي نص.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const WEB = path.join(__dirname, '..', 'web', 'src');
const I = require('../web/src/invoice/lang.ts');
const { ar } = require('../web/src/i18n/ar.ts');
const { t } = require('../web/src/i18n/t.ts');
const P = require('../web/src/invoice/print.ts');
const INFO = require('../web/src/invoice/info.ts');
const L = require('../web/src/i18n/lang.ts');

// ما يُطبع: كل نص في الفاتورة وورقة الشراء ومستند المرتجع وسطور الرأس ومعاينتها، ما عدا ما في الشاشة وحدها
const SCREEN = new Set(['receipt.1', 'receipt.29', 'receipt.30', 'retnote.2', 'retnote.12', 'retnote.13']);
const PRINTED = Object.keys(ar).filter((k) => /^(receipt|retnote)\.|^info\.p_|^invinfo\.(19|20)$|^inv\.(temp|cash|card|card_end|card_no|paid)$/.test(k) && !SCREEN.has(k));
const ARABIC = /[\u0600-\u06FF]/;
const vars = (k) => Object.fromEntries([...ar[k].matchAll(/\{(\w+)\}/g)].map((m) => [m[1], 'X' + m[1]]));

test('the box off: every printed text is today\'s Arabic, letter for letter, before and after the Kurdish loads', async () => {
  for (const k of PRINTED) assert.equal(I.it('ar', k, vars(k)), t(k, vars(k)), k);
  assert.equal(I.invLangOf({ kurdistan: false }), 'ar');
  await I.loadInvCkb();
  assert.equal(I.invLangOf({ kurdistan: false }), 'ar', 'the box off stays Arabic');
  for (const k of PRINTED) assert.equal(I.it('ar', k, vars(k)), t(k, vars(k)), k + ' after the load');
  const inv = { pay: 'card', card_bank: 'مصرف الرافدين', card_last4: '4242', card_no: 'POS-7' };
  assert.equal(P.payLine(inv), P.payLine(inv, 'ar'));
  assert.equal(P.payLine({ pay: 'cash' }), 'نقدي · القبض مؤكد ✓');
  assert.equal(P.tempNo('op-abcdef123456'), 'مؤقت-123456');
  const info = { ...INFO.DEFAULT, phone: '0770 123 4567', license: 'L-1', tax_no: 'T-9', show: { ...INFO.DEFAULT.show, phone: true, license: true, tax_no: true } };
  assert.deepEqual(INFO.printed(info).lines, ['هاتف 0770 123 4567', 'رقم الإجازة L-1', 'الرقم الضريبي T-9']);
});

test('the box on: every printed text has its Kurdish, printed first, then the Arabic', async () => {
  await I.loadInvCkb();
  assert.ok(I.invCkbReady());
  assert.equal(I.invLangOf({ kurdistan: true }), 'ckb_ar');
  const { ckb } = require('../web/src/i18n/ckb.ts');
  for (const k of PRINTED) {
    assert.ok(Object.hasOwn(ckb, k), k + ' has a Kurdish text');
    const s = I.it('ckb_ar', k, vars(k));
    if (ckb[k] === ar[k]) { assert.equal(s, ar[k], k + ': the same in both prints once'); continue; }
    const ws = (x) => x.replace(/\{\w+\}/g, ' ').split(/[\s·:()/-]+/).filter((w) => ARABIC.test(w));
    const kw = ws(ckb[k]).find((w) => !ws(ar[k]).includes(w)), aw = ws(ar[k]).find((w) => !ws(ckb[k]).includes(w));
    if (kw && aw) assert.ok(s.indexOf(kw) >= 0 && s.indexOf(kw) < s.indexOf(aw), k + ': Kurdish first: ' + s);
    for (const w of ar[k].replace(/\{\w+\}/g, ' ').split(/[\s·:()-]+/).filter(Boolean)) assert.ok(s.includes(w), k + ': the Arabic word ' + w + ' is there');
    for (const [, v] of Object.entries(vars(k))) assert.equal(s.split(v).length - 1, 1, k + ': ' + v + ' printed once');
  }
  // the exact two-language forms, as the review file shows them
  assert.equal(I.it('ckb_ar', 'receipt.5'), 'پسوولەی فرۆشتن / فاتورة بيع');
  assert.equal(I.it('ckb_ar', 'info.p_phone', { v: '0770 123 4567' }), 'تەلەفۆن / هاتف 0770 123 4567');
  assert.equal(I.it('ckb_ar', 'receipt.16', { name: 'خاتم', v1: '4.00', k: 21, origin: 'تركي' }), 'خاتم · 4.00 گ / غ · عەیار / عيار 21 · تركي');
  assert.equal(I.it('ckb_ar', 'receipt.11'), '· فرۆشیار / البائع:');
  assert.equal(I.it('ckb_ar', 'receipt.25'), 'واژۆی فرۆشیار / توقيع البائع (ئارەزوومەندانە / اختياري): ________');
  assert.equal(I.it('ckb_ar', 'receipt.2'), 'ذَهَب', 'the brand once');
  assert.equal(I.it('ckb_ar', 'retnote.1'), ckb['retnote.1'] + '\n' + ar['retnote.1'], 'a sentence: two lines, Kurdish first');
  assert.equal(P.tempNo('op-abcdef123456', 'ckb_ar'), 'کاتی / مؤقت-123456');
  assert.equal(P.payLine({ pay: 'cash' }, 'ckb_ar'), 'نەختینە / نقدي · وەرگرتن پشتڕاستکراوە / القبض مؤكد ✓');
  assert.equal(P.payLine({ pay: 'card', card_bank: 'مصرف الرافدين', card_last4: '4242' }, 'ckb_ar'),
    'کارت / بطاقة: مصرف الرافدين · ژمارەکانی کۆتایی / تنتهي بـ 4242 · وەرگرتن پشتڕاستکراوە / القبض مؤكد ✓', 'the bank as typed, the number once');
  const info = { ...INFO.DEFAULT, kurdistan: true, address: 'أربيل، شارع 60', phone: '0750 111 2222', show: { ...INFO.DEFAULT.show, address: true, phone: true } };
  assert.deepEqual(INFO.printed(info).lines, ['أربيل، شارع 60', 'تەلەفۆن / هاتف 0750 111 2222'], 'the owner\'s own text prints once, as typed');
});

test('the store\'s setting decides, not the screen language', async () => {
  await I.loadInvCkb();
  await L.useLang('ckb');
  try {
    assert.equal(I.it(I.invLangOf({ kurdistan: false }), 'receipt.5'), 'فاتورة بيع', 'a Kurdish screen in a store outside the Region prints Arabic');
    assert.equal(INFO.printed({ ...INFO.DEFAULT, phone: '1', show: { ...INFO.DEFAULT.show, phone: true } }).lines[0], 'هاتف 1');
    assert.notEqual(t('receipt.29'), ar['receipt.29'], 'the print button (screen only) follows the screen language');
  } finally { await L.useLang('ar'); }
  assert.equal(I.it(I.invLangOf({ kurdistan: true }), 'receipt.5'), 'پسوولەی فرۆشتن / فاتورة بيع', 'an Arabic screen in a Kurdistan store prints both');
});

test('both(): the joining rules', () => {
  assert.equal(I.both('ا', 'ا'), 'ا');
  assert.equal(I.both('بڕ', 'المبلغ'), 'بڕ / المبلغ');
  assert.equal(I.both('{n} دێت', 'بـ {n}'), '{n} دێت / بـ {n}', 'slots in another order: both whole');
  assert.equal(I.both('یەک دوو سێ چوار', 'واحد اثنان ثلاثة أربعة'), 'یەک دوو سێ چوار\nواحد اثنان ثلاثة أربعة', 'a sentence: two lines');
  assert.equal(I.both('یەک ✓', 'واحد ✓'), 'یەک / واحد ✓', 'a shared last word once');
});

test('the invoice screens print through it(): t() only for what stays on the screen', () => {
  for (const f of ['app/Receipt.tsx', 'app/ReturnNote.tsx', 'app/InvoiceInfo.tsx', 'invoice/print.ts', 'invoice/info.ts']) {
    const src = fs.readFileSync(path.join(WEB, f), 'utf8');
    for (const [, k] of src.matchAll(/\bt\('([\w.]+)'/g)) assert.ok(!PRINTED.includes(k), f + ': ' + k + ' is printed, so it goes through it()');
  }
  const rc = fs.readFileSync(path.join(WEB, 'app/Receipt.tsx'), 'utf8'), rn = fs.readFileSync(path.join(WEB, 'app/ReturnNote.tsx'), 'utf8');
  for (const src of [rc, rn]) assert.ok(/data-inv-lang=\{L\}/.test(src) && /inv-ckb/.test(src), 'the print area carries the invoice language and the Kurdish font');
  assert.ok(/\.inv-ckb\s*\{[^}]*Noto Sans Arabic/.test(fs.readFileSync(path.join(WEB, 'index.css'), 'utf8')));
});
