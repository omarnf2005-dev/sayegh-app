'use strict';
// L.13.2 (docs/migration-plan.md «17. L»؛ اختيار المالك 2026-12-31 «كردية وعربية معاً ... والكوردية أولاً»): بوابة الزبون وبوابة الورشة
// (lib/api/public.ts) بلغة المتجر من lib/i18n/pub.ts. يثبت: متجر لم يشغّل «المحل في إقليم كوردستان» يرى صفحتيه بالعربية كما كانتا
// (نصوص L.13.2 هي نصوص الشيفرة القديمة حرفاً بحرف)، ومتجر شغّله يراهما بالكوردية ثم العربية، وما كتبه المتجر (الأسماء والأصل والوصف)
// مرة كما كُتب، والرابط غير الصالح عربي لأنه بلا متجر. وكل نص كردي بخانات العربية نفسها.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { open } = require('../db');
const { createApp } = require('../server');
const C = require('../web/src/client/index.ts');
const P = require('../lib/i18n/pub.ts');

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

async function shop(kurdistan) {
  const db = await open(':memory:'), srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  try { return await build(kurdistan, srv); } catch (e) { srv.closeAllConnections(); srv.close(); throw e; }
}
async function build(kurdistan, srv) {
  const base = 'http://localhost:' + srv.address().port;
  const call = async (m, p, b, t) => (await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined })).json();
  const A = (await call('POST', '/auth/register', { store_name: 'مجوهرات أربيل', name: 'أحمد', password: 'owner-pass-1' })).store_id;
  const r = await call('POST', '/auth/login', { store_id: A, name: 'أحمد', password: 'owner-pass-1' });
  const s = mem(); C.applyLogin(s, r);
  const api = C.createApi((u, o) => fetch(u, o), () => C.load(s).auth.token, base);
  const state = await call('GET', '/state', null, r.token), T = state.origins[0].name, cid = C.uid(), item = C.uid(), shown = C.uid(), oid = C.uid();
  C.enqueue(s, 'price.set', { prices: { 18: 98000, 21: 121000, 24: 141000 } });
  C.enqueue(s, 'settings.set', { manager_wa: '9647501112233' });
  if (kurdistan) C.enqueue(s, 'invoice_info.set', { kurdistan: true });
  C.enqueue(s, 'customer.set', { id: cid, name: 'سارا', phone: '07501112233' });
  C.enqueue(s, 'item.add', { item: { id: shown, name: 'طقم ذهب', w: 12, k: 21, origin: T, stamped: true, status: 'جديد' } });
  C.enqueue(s, 'item.setpub', { item_id: shown, pub: true });
  C.enqueue(s, 'amanah.add', { customer: 'سارا', cust_id: cid, name: 'ساعة', w: 3, k: 18, reason: 'إصلاح', due: '2027-01-15' });
  C.enqueue(s, 'workshop.set', { id: 'ws-erbil-1', name: 'ورشة أربيل', phone: '07501112233' });
  const res = await C.pushAll(s, api);
  assert.equal(res.applied, kurdistan ? 8 : 7, JSON.stringify(res));
  const st = await call('GET', '/state', null, r.token), tok = st.customers.find((c) => c.id === cid).token;
  const ws = (await call('GET', '/ops/overview', null, r.token)).workshops.find((w) => w.id === 'ws-erbil-1');
  C.enqueue(s, 'workorder.create', { id: oid, workshop_id: ws.id, due: '2027-01-20', w_in: 20, k: 21, w_expected: 19, descr: 'سوار' });
  assert.equal((await C.pushAll(s, api)).applied, 1);
  const page = async (p) => { const x = await fetch(base + p); return { s: x.status, html: await x.text() }; };
  return { c: await page('/c/' + tok), w: await page('/w/' + ws.token), bad: await page('/c/' + '0'.repeat(32)), close: () => { srv.closeAllConnections(); srv.close(); }, item, T };
}

test('L.13.2 texts: the Kurdish has the Arabic\'s {slots}, and the Arabic is today\'s', () => {
  const slots = (v) => [...String(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  assert.deepEqual(Object.keys(P.PUB_CKB).sort(), Object.keys(P.PUB_AR).sort(), 'every key has its Kurdish');
  for (const k of Object.keys(P.PUB_AR)) {
    assert.equal(slots(P.PUB_CKB[k]), slots(P.PUB_AR[k]), k);
    assert.ok(P.PUB_CKB[k].length && P.PUB_CKB[k] === P.PUB_CKB[k].trim(), k);
  }
  assert.equal(P.pubLangOf({ inv_kurdistan: 0 }), 'ar');
  assert.equal(P.pubLangOf({ inv_kurdistan: 1 }), 'ckb_ar');
  assert.equal(P.pubLangOf(null), 'ar');
  for (const v of ['فحص', 'إصلاح', 'ضمان', 'أخرى']) assert.equal(P.reasonOf('ar', v), v, 'a stored reason, in Arabic, as stored');
  assert.equal(P.reasonOf('ckb_ar', 'إصلاح'), 'چاککردنەوە / إصلاح');
  assert.equal(P.reasonOf('ckb_ar', 'غيره'), 'غيره', 'an unknown value as stored');
  assert.equal(P.ptLines('ckb_ar', 'pub.c.book', { name: 'خاتم', w: 4, k: 21, barcode: 'B1' }), 'سڵاو، دەمەوێت ئەمەم بۆ ڕابگرن: خاتم 4گ عەیار 21 (B1)\nالسلام عليكم، أرغب بحجز: خاتم 4غ عيار 21 (B1)');
});

test('a store outside the Region: both portals in Arabic, as before', async () => {
  const x = await shop(false);
  try {
    assert.equal(x.c.s, 200);
    for (const s of ['<title>ذَهَب</title>', '<div class="k">أهلاً سارا</div>', '<h2>أماناتكم لدينا</h2>', '<b>ساعة</b> 3غ · عيار 18', '<div class="k">إصلاح · موعد الاستلام 2027-01-15</div>',
      '<h2>قطع معروضة</h2>', '<span class="t">عيار 21</span>', `<div class="k">12 غرام · ${x.T} · يبدأ من `, '">تواصل عبر واتساب</a>',
      encodeURIComponent(`السلام عليكم، أرغب بحجز: طقم ذهب 12غ عيار 21 (`)]) assert.ok(x.c.html.includes(s), s);
    assert.ok(!/[ەڕڵێۆ]/.test(x.c.html) && !x.c.html.includes('Noto'), 'no Kurdish, no Kurdish font');
    assert.equal(x.w.s, 200);
    for (const s of ['<div class="k">أوامر الشغل من مجوهرات أربيل</div>', '<span class="t">جديد</span>', '<div class="k">داخل 20غ عيار 21 · متوقع 19غ · تسليم 2027-01-20</div>', '<div>سوار</div>',
      'data-st="in_production">قيد التصنيع</button>', 'data-st="ready">جاهز للاستلام</button>']) assert.ok(x.w.html.includes(s), s);
    assert.ok(!/[ەڕڵێۆ]/.test(x.w.html));
    assert.equal(x.bad.s, 404); assert.ok(x.bad.html.includes('<h1>الرابط غير صالح</h1>'));
  } finally { x.close(); }
});

test('a store in the Kurdistan Region: both portals in Kurdish, then Arabic; the store\'s own words once', async () => {
  const x = await shop(true);
  try {
    assert.equal(x.c.s, 200);
    for (const s of ['<div class="k">بەخێربێیت / أهلاً سارا</div>', '<h2>ئەمانەتەکانتان لای ئێمە / أماناتكم لدينا</h2>', '<b>ساعة</b> 3گ / غ · عەیار / عيار 18',
      '<div class="k">چاککردنەوە / إصلاح · کاتی وەرگرتنەوە / موعد الاستلام 2027-01-15</div>', '<h2>پارچە پیشاندراوەکان / قطع معروضة</h2>', '<span class="t">عەیار / عيار 21</span>',
      `12 گرام / غرام · ${x.T} · دەست پێدەکات لە / يبدأ من `, '">پەیوەندی لە ڕێگەی واتساپەوە / تواصل عبر واتساب</a>', 'Noto Sans Arabic',
      encodeURIComponent('سڵاو، دەمەوێت ئەمەم بۆ ڕابگرن: طقم ذهب 12گ عەیار 21 (')]) assert.ok(x.c.html.includes(s), s);
    assert.equal(x.c.html.split('طقم ذهب').length - 1, 1, 'the piece\'s name once on the page');
    assert.equal(x.c.html.split(encodeURIComponent('طقم ذهب')).length - 1, 2, 'and once in each line of the message');
    assert.equal(x.w.s, 200);
    for (const s of ['<div class="k">فەرمانەکانی کار لە / أوامر الشغل من مجوهرات أربيل</div>', '<span class="t">نوێ / جديد</span>',
      '<div class="k">هاتوو / داخل 20گ عەیار / غ عيار 21 · چاوەڕوانکراو / متوقع 19گ / غ · ڕادەستکردن / تسليم 2027-01-20</div>', '<div>سوار</div>',
      'data-st="in_production">لە دروستکردندایە / قيد التصنيع</button>', 'data-st="ready">ئامادەی وەرگرتنە / جاهز للاستلام</button>']) assert.ok(x.w.html.includes(s), s);
    assert.ok(x.bad.html.includes('<h1>الرابط غير صالح</h1>'), 'a bad link has no store: Arabic');
  } finally { x.close(); }
});

test('the portal source has no Arabic page text left: it comes from lib/i18n/pub.ts', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'lib', 'api', 'public.ts'), 'utf8');
  for (const s of ['أماناتكم لدينا', 'قطع معروضة', 'تواصل عبر واتساب', 'أوامر الشغل من', 'الرابط غير صالح', '">المزيد<']) assert.ok(!src.includes(s), s);
  void crypto;
});
