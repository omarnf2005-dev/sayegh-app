'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { open } = require('./db');
const { createApp } = require('./server');
const E = require('./engine');

let srv, base, db, owner, seller, acct, store;
const id = () => crypto.randomUUID();
// DIAG: surface err.cause (e.g. ECONNRESET, UND_ERR_SOCKET) that "fetch failed" hides
const dfetch = async (...a) => { try { return await fetch(...a); } catch (err) { const c = err && err.cause; throw new Error((err && err.message) + ' | cause: ' + ((c && c.code) || '') + ' ' + ((c && c.message) || String(c)), { cause: err }); } };
const call = async (method, path, token, body) => {
  const r = await dfetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, ...(await r.json()) };
};
const push = (tok, ops) => call('POST', '/sync/push', tok, { device: 'dev1', ops });
const op = (type, payload, t) => ({ op_id: id(), type, payload, t: t || Date.now() });
const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: store, name, password })).token;

before(async () => {
  db = await open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  store = (await call('POST', '/auth/register', null, { store_name: 'متجر تجريبي', name: 'المالك', password: 'owner-pass-1' })).store_id;
  db.prepare('UPDATE stores SET aml_enforce=1 WHERE id=?').run(store); // الافتراضي الجديد معطّل؛ هذا الملف يختبر سلوك التفعيل
  owner = await login('المالك', 'owner-pass-1');
  await call('POST', '/users', owner, { name: 'علي', role: 'seller', password: 'seller-pass-1' });
  await call('POST', '/users', owner, { name: 'سارة', role: 'accountant', password: 'acct-pass-12' });
  seller = await login('علي', 'seller-pass-1'); acct = await login('سارة', 'acct-pass-12');
  await push(owner, [
    op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } }),
    op('wage.set', { origin: 'إماراتي', k: 21, fee: 35000 }),
    op('wage.set', { origin: 'عراقي محلي', k: 21, fee: 15000 }),
  ]);
});
after(() => srv.close());

const addItem = async (extra = {}) => {
  const it = { id: id(), name: 'خاتم', w: 5, k: 21, origin: 'عراقي محلي', stamped: true, ...extra };
  const r = await push(seller, [op('item.add', { item: it })]);
  assert.equal(r.results[0].status, 'applied'); return it;
};

test('التسعير: معدن + مصنعية بالمثقال + وسم، محسوب على الخادم', async () => {
  const it = await addItem({ w: 5.3, k: 21, origin: 'إماراتي' });
  const r = (await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0];
  assert.equal(r.status, 'applied');
  assert.equal(r.lines[0].metal, Math.round(5.3 * 94500));
  assert.equal(r.lines[0].wage, Math.round(35000 * 5.3 / 5));
  assert.equal(r.total, r.lines[0].metal + r.lines[0].wage + 2000);
});

test('يمنع الآجل والتقسيط والشيك المؤجل وتُسجَّل المحاولة', async () => {
  const it = await addItem();
  for (const pay of ['later', 'installment', 'credit', 'cheque'])
    assert.equal((await push(seller, [op('sale', { item_id: it.id, pay, received: true })])).results[0].code, 'RIBA_DEFERRED');
  const a = await call('GET', '/reports/attempts', owner);
  assert.ok(a.rows.length >= 4);
});

test('لا فاتورة بلا تأكيد القبض، والبطاقة تتطلب رقم عملية', async () => {
  const it = await addItem();
  assert.equal((await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: false })])).results[0].code, 'NOT_RECEIVED');
  assert.equal((await push(seller, [op('sale', { item_id: it.id, pay: 'card', received: true })])).results[0].code, 'CARD_REF');
  assert.equal((await push(seller, [op('sale', { item_id: it.id, pay: 'card', received: true, card_no: 'POS123' })])).results[0].status, 'applied');
});

test('يمنع بيع الأمانة/المحجوز/عند الورشة', async () => {
  const it = await addItem();
  for (const s of ['أمانة', 'محجوزة', 'عند الورشة']) {
    db.prepare('UPDATE items SET status=? WHERE id=?').run(s, it.id);
    assert.equal((await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0].code, 'ITEM_UNAVAILABLE');
  }
});

test('يمنع مقايضة الذهب بالذهب: كسر + جديد في فاتورة واحدة', async () => {
  const neu = await addItem();
  const ks = (await push(seller, [op('scrap.buy', { w: 3.2, k: 21, price: 88000, received: true })])).results[0];
  const r = (await push(seller, [op('sale', { item_ids: [neu.id, ks.item_id], pay: 'cash', received: true })])).results[0];
  assert.equal(r.code, 'SCRAP_IN_SALE');
});

test('الاستبدال بعقدين: شراء كسر ثم بيع جديد، ويرفض أي حقل «فرق»', async () => {
  const neu = await addItem();
  const ks = (await push(seller, [op('scrap.buy', { w: 3.2, k: 21, price: 88000, received: true })])).results[0];
  assert.equal(ks.total, 281600);
  assert.equal((await push(seller, [op('scrap.buy', { w: 1, k: 21, price: 88000, received: true, diff: 5 })])).results[0].code, 'NETTING');
  assert.equal((await push(seller, [op('sale', { item_id: neu.id, pay: 'cash', received: true, ex_ref: ks.invoice_no, difference: 100 })])).results[0].code, 'NETTING');
  const sale = (await push(seller, [op('sale', { item_id: neu.id, pay: 'cash', received: true, ex_ref: ks.invoice_no })])).results[0];
  assert.equal(sale.status, 'applied');
  assert.notEqual(sale.invoice_no, ks.invoice_no);
  assert.equal((await push(seller, [op('sale', { item_id: neu.id, pay: 'cash', received: true, ex_ref: 'KS-99999' })])).results[0].code, 'EXCHANGE_REF');
});

test('الكسر: لا يُشترى بالآجل ولا بدون قبض', async () => {
  assert.equal((await push(seller, [op('scrap.buy', { w: 1, k: 21, price: 80000, received: true, pay: 'later' })])).results[0].code, 'RIBA_DEFERRED');
  assert.equal((await push(seller, [op('scrap.buy', { w: 1, k: 21, price: 80000, received: false })])).results[0].code, 'NOT_RECEIVED');
});

test('Idempotency: إعادة إرسال نفس العملية لا تكرر الفاتورة', async () => {
  const it = await addItem(), o = op('sale', { item_id: it.id, pay: 'cash', received: true });
  const a = (await push(seller, [o])).results[0], b = (await push(seller, [o])).results[0];
  assert.equal(a.invoice_no, b.invoice_no); assert.equal(b.duplicate, true);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM invoices WHERE id=?').get('inv-' + o.op_id).c, 1);
});

test('تعارض المزامنة: بيع نفس القطعة من جهازين يُحوَّل للمراجعة اليدوية', async () => {
  const it = await addItem();
  const a = (await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0];
  const b = (await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0];
  assert.equal(a.status, 'applied'); assert.equal(b.status, 'conflict');
  const c = await call('GET', '/conflicts', owner); assert.ok(c.rows.length >= 1);
  assert.equal((await call('GET', '/conflicts', seller)).s, 403);
});

test('الأسعار بوقت العملية: بيع أوفلاين يُسعَّر بسعر لحظة البيع لا بسعر اليوم', async () => {
  const it = await addItem({ k: 18, w: 10, origin: 'إماراتي' });
  // The `before` hook dated its price (81000) at hook time, which is at or before `base`. All three times below are fixed gaps
  // from this ONE base, so the order hook price < 70000 < sale < today's price holds however long ago the hook ran (offsets
  // from separate Date.now() calls made the hook price win whenever the hook was 1.0 to 1.5 s old). The server clamps an op's
  // time to its own clock, so every time must be in the past: wait until the last one is.
  const base = Date.now();
  const tPrice = base + 1, tSale = base + 10, tToday = base + 20;
  while (Date.now() <= tToday) await new Promise((r) => setTimeout(r, 5));
  await push(owner, [op('price.set', { prices: { 18: 70000, 21: 94500, 24: 108000 } }, tPrice)]);
  await push(owner, [op('price.set', { prices: { 18: 90000, 21: 94500, 24: 108000 } }, tToday)]);
  const r = (await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true }, tSale)])).results[0];
  assert.equal(r.lines[0].gp, 70000);
});

test('الصلاحيات: البائع لا يعدّل الأسعار والأجور، والمحاسب لا يكتب', async () => {
  assert.equal((await push(seller, [op('price.set', { prices: { 18: 1, 21: 1, 24: 1 } })])).results[0].code, 'FORBIDDEN');
  assert.equal((await push(seller, [op('wage.set', { origin: 'تركي', k: 21, fee: 1 })])).results[0].code, 'FORBIDDEN');
  assert.equal((await push(acct, [op('item.add', { item: { id: id(), name: 'x', w: 1, k: 21, origin: 'تركي' } })])).results[0].code, 'FORBIDDEN');
  assert.equal((await call('GET', '/reports/daily', seller)).s, 403);
  assert.equal((await call('GET', '/reports/daily', acct)).s, 200);
});

test('مكافحة غسل الأموال: هوية الزبون إلزامية فوق الحد', async () => {
  const it = await addItem({ w: 100, k: 24, origin: 'عراقي محلي' }); // ~10.8 مليون د.ع
  assert.equal((await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0].code, 'AML_ID_REQUIRED');
  assert.equal((await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true, customer: { name: 'محمد', id_no: '1234567' } })])).results[0].status, 'applied');
});

test('مكافحة غسل الأموال: قيمة NaN أو Infinity تُرفض لأي زبون ولا تتخطى شرط الهوية', () => {
  const thr = { amlUsd: 4000, usdRate: 1310, enforce: true };
  const custs = [undefined, null, {}, { name: 'محمد' }, { name: 'محمد', id_no: '1234567' }];
  for (const total of [NaN, Infinity, -Infinity, 'abc', undefined])
    for (const c of custs)
      assert.throws(() => E.checkAml(total, thr, c), (e) => e instanceof E.Reject && e.code === 'TOTAL_INVALID', `total=${String(total)}`);
});

test('مكافحة غسل الأموال: حدود القيم الصالحة لم تتغير (تحت الحد، عنده، فوقه)', () => {
  const thr = { amlUsd: 4000, usdRate: 1310, enforce: true }; // الحد 5,240,000 د.ع
  assert.doesNotThrow(() => E.checkAml(0, thr, undefined));
  assert.doesNotThrow(() => E.checkAml(5239999, thr, undefined));
  assert.throws(() => E.checkAml(5240000, thr, undefined), (e) => e.code === 'AML_ID_REQUIRED');
  assert.throws(() => E.checkAml(5240000, thr, { name: 'محمد' }), (e) => e.code === 'AML_ID_REQUIRED');
  assert.throws(() => E.checkAml(1e12, thr, undefined), (e) => e.code === 'AML_ID_REQUIRED');
  assert.doesNotThrow(() => E.checkAml(5240001, thr, { name: 'محمد', id_no: '1234567' }));
});

test('مكافحة غسل الأموال: بيع بقيمة غير صالحة يُرفض برسالة TOTAL_INVALID ولا يُسجَّل', async () => {
  const it = await addItem({ w: 100, k: 24, origin: 'عراقي محلي' });
  const orig = db.prepare('SELECT stamp_fee FROM stores WHERE id=?').get(store).stamp_fee;
  db.prepare('UPDATE stores SET stamp_fee=? WHERE id=?').run('غير رقمي', store); // يجعل الإجمالي نصّاً غير رقمي
  try {
    const r = await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true, customer: { name: 'محمد', id_no: '1234567' } })]);
    assert.equal(r.s, 200);
    assert.equal(r.results[0].status, 'rejected');
    assert.equal(r.results[0].code, 'TOTAL_INVALID');
    assert.equal(db.prepare('SELECT status FROM items WHERE id=?').get(it.id).status === 'مباع', false);
  } finally {
    db.prepare('UPDATE stores SET stamp_fee=? WHERE id=?').run(orig, store);
  }
});

test('مكافحة غسل الأموال: حد أو سعر صرف غير صالح يُرفض بـ THRESHOLD_INVALID لأي زبون ولا يتخطى شرط الهوية', () => {
  const bad = [
    { amlUsd: NaN, usdRate: 1310 }, { amlUsd: 4000, usdRate: NaN },
    { amlUsd: undefined, usdRate: 1310 }, { amlUsd: 4000, usdRate: undefined },
    { amlUsd: null, usdRate: 1310 }, { amlUsd: 4000, usdRate: null },
    { amlUsd: 0, usdRate: 1310 }, { amlUsd: 4000, usdRate: 0 },
    { amlUsd: -4000, usdRate: 1310 }, { amlUsd: 4000, usdRate: -1310 }, { amlUsd: -4000, usdRate: -1310 }, // سالبان يعطيان موجباً: يجب رفضهما
    { amlUsd: 'abc', usdRate: 1310 }, { amlUsd: 4000, usdRate: '' }, { amlUsd: Infinity, usdRate: 1310 }, { amlUsd: 4000, usdRate: '1e400' },
  ];
  const custs = [undefined, null, {}, { name: 'محمد' }, { name: 'محمد', id_no: '1234567' }];
  for (const thr of bad)
    for (const total of [0, 1, 5240000, 1e12])
      for (const c of custs)
        assert.throws(() => E.checkAml(total, { ...thr, enforce: true }, c), (e) => e instanceof E.Reject && e.code === 'THRESHOLD_INVALID', `thr=${String(thr.amlUsd)}/${String(thr.usdRate)} total=${total}`);
});

test('مكافحة غسل الأموال: حدود الإعداد الصالحة (الأدنى والأعلى والنصي الرقمي) تبقى كما كانت', () => {
  const min = { amlUsd: 1, usdRate: 100, enforce: true }; // الحد 100 د.ع
  assert.doesNotThrow(() => E.checkAml(99, min, undefined));
  assert.throws(() => E.checkAml(100, min, undefined), (e) => e.code === 'AML_ID_REQUIRED');
  assert.doesNotThrow(() => E.checkAml(100, min, { name: 'محمد', id_no: '1' }));
  const max = { amlUsd: 1e7, usdRate: 1e5, enforce: true }; // الحد 1e12 د.ع
  assert.doesNotThrow(() => E.checkAml(1e12 - 1, max, undefined));
  assert.throws(() => E.checkAml(1e12, max, undefined), (e) => e.code === 'AML_ID_REQUIRED');
  assert.throws(() => E.checkAml(5240000, { amlUsd: '4000', usdRate: '1310', enforce: true }, undefined), (e) => e.code === 'AML_ID_REQUIRED');
  assert.doesNotThrow(() => E.checkAml(5239999, { amlUsd: '4000', usdRate: '1310', enforce: true }, undefined));
});

test('مكافحة غسل الأموال: بيع مع حد قانوني تالف يُرفض بـ THRESHOLD_INVALID (لا 500) ولا يُسجَّل', async () => {
  const it = await addItem({ w: 1, k: 24, origin: 'عراقي محلي' });
  const orig = db.prepare('SELECT aml_usd FROM stores WHERE id=?').get(store).aml_usd;
  db.prepare('UPDATE stores SET aml_usd=? WHERE id=?').run('abc', store); // نص غير رقمي في القاعدة (إعداد تالف)
  try {
    const r = await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true, customer: { name: 'محمد', id_no: '1234567' } })]);
    assert.equal(r.s, 200);
    assert.equal(r.results[0].status, 'rejected');
    assert.equal(r.results[0].code, 'THRESHOLD_INVALID');
    assert.equal(db.prepare('SELECT status FROM items WHERE id=?').get(it.id).status === 'مباع', false);
  } finally {
    db.prepare('UPDATE stores SET aml_usd=? WHERE id=?').run(orig, store);
  }
});

test('مكافحة غسل الأموال: شراء كسر مع سعر صرف تالف يُرفض بـ THRESHOLD_INVALID ولا يُنشأ الكسر', async () => {
  const orig = db.prepare('SELECT usd_rate FROM stores WHERE id=?').get(store).usd_rate;
  const countScrap = () => db.prepare("SELECT COUNT(*) AS n FROM items WHERE store_id=? AND origin='كسر'").get(store).n;
  const before = countScrap();
  db.prepare('UPDATE stores SET usd_rate=? WHERE id=?').run('abc', store);
  try {
    const r = (await push(seller, [op('scrap.buy', { w: 1, k: 21, price: 80000, received: true })])).results[0];
    assert.equal(r.status, 'rejected');
    assert.equal(r.code, 'THRESHOLD_INVALID');
    assert.equal(countScrap(), before);
  } finally {
    db.prepare('UPDATE stores SET usd_rate=? WHERE id=?').run(orig, store);
  }
});

test('السجل والفواتير للإضافة فقط على مستوى القاعدة + سلسلة هاش سليمة', async () => {
  assert.throws(() => db.prepare('DELETE FROM audit').run(), /append-only/);
  assert.throws(() => db.prepare("UPDATE audit SET det='x'").run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM invoices').run(), /immutable/);
  assert.equal((await call('GET', '/audit/verify', owner)).ok, true);
});

test('المزامنة pull: التغييرات تُسلَّم بترتيب المؤشر', async () => {
  const s = await call('GET', '/state', owner);
  await addItem({ name: 'سوار' });
  const p = await call('GET', '/sync/pull?since=' + s.cursor, owner);
  assert.ok(p.changes.some((c) => c.entity === 'item' && c.data.name === 'سوار'));
  assert.ok(p.cursor > s.cursor);
});

test('المصادقة: رفض بلا توكن/توكن مزوَّر، وقفل بعد محاولات فاشلة', async () => {
  assert.equal((await call('GET', '/state')).s, 401);
  assert.equal((await call('GET', '/state', owner.slice(0, -3) + 'abc')).s, 401);
  let last; for (let i = 0; i < 6; i++) last = await call('POST', '/auth/login', null, { store_id: store, name: 'علي', password: 'wrong' });
  assert.equal(last.s, 429);
});

test('عزل المتاجر: متجر آخر لا يرى قطع هذا المتجر', async () => {
  const s2 = (await call('POST', '/auth/register', null, { store_name: 'آخر', name: 'مالك2', password: 'owner-pass-2' })).store_id;
  const t2 = (await call('POST', '/auth/login', null, { store_id: s2, name: 'مالك2', password: 'owner-pass-2' })).token;
  assert.equal((await call('GET', '/state', t2)).items.length, 0);
});

test('الدخول باسم المتجر، والاستبدال بمعرّف عملية الكسر (ex_op) للعمل أوفلاين', async () => {
  const r = await call('POST', '/auth/login', null, { store_id: 'متجر تجريبي', name: 'المالك', password: 'owner-pass-1' });
  assert.ok(r.token);
  const neu = await addItem(), k = op('scrap.buy', { w: 2, k: 21, price: 88000, received: true });
  await push(seller, [k]);
  const s = (await push(seller, [op('sale', { item_id: neu.id, pay: 'cash', received: true, ex_op: k.op_id })])).results[0];
  assert.equal(s.status, 'applied');
  assert.equal((await push(seller, [op('sale', { item_id: (await addItem()).id, pay: 'cash', received: true, ex_op: 'nope-nope-nope' })])).results[0].code, 'EXCHANGE_REF');
});

test('الفواتير: البائع يرى فواتيره فقط، والواجهة تُقدَّم على /', async () => {
  const mine = (await call('GET', '/invoices', seller)).rows, all = (await call('GET', '/invoices', owner)).rows;
  assert.ok(mine.length > 0 && mine.every((i) => i.by === 'علي') && all.length >= mine.length);
  const html = await (await fetch(base + '/')).text();
  assert.ok(html.includes('ذَهَب'));
});

test('العيارات: 24/21/18 إلزامية الأسعار، و22/14/9 اختيارية', async () => {
  assert.equal((await push(owner, [op('price.set', { prices: { 18: 1, 21: 1 } })])).results[0].code, 'INVALID');
  assert.equal((await push(owner, [op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000, 14: -5 } })])).results[0].code, 'INVALID');
  assert.equal((await push(seller, [op('item.add', { item: { id: id(), name: 'x', w: 5, k: 20, origin: 'عراقي محلي', stamped: true } })])).results[0].code, 'INVALID');
  const it14 = await addItem({ k: 14, w: 4 });
  assert.equal((await push(seller, [op('sale', { item_id: it14.id, pay: 'cash', received: true })])).results[0].code, 'PRICE_NOT_SET');
  await push(owner, [op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000, 14: 63000, 22: 99000, 9: 40000 } })]);
  const r = (await push(seller, [op('sale', { item_id: it14.id, pay: 'cash', received: true })])).results[0];
  assert.equal(r.status, 'applied'); assert.equal(r.lines[0].metal, 4 * 63000);
  const st = await call('GET', '/state', owner);
  assert.equal(st.prices[22], 99000); assert.ok(st.prices_t[22] > 0);
  const it22 = await addItem({ k: 22, origin: 'إماراتي', w: 5 });
  assert.equal((await push(seller, [op('sale', { item_id: it22.id, pay: 'cash', received: true })])).results[0].lines[0].metal, 5 * 99000);
  // تحديث بالمطلوب فقط لا يلغي أسعار الاختياري
  await push(owner, [op('price.set', { prices: { 18: 82000, 21: 95000, 24: 109000 } })]);
  assert.equal((await call('GET', '/state', owner)).prices[22], 99000);
});

test('ترحيل قاعدة قديمة (بلا 22/14/9) دون فقد بيانات', async () => {
  const { DatabaseSync } = require('node:sqlite'), os = require('node:os'), path = require('node:path'), { SCHEMA } = require('./db');
  const f = path.join(os.tmpdir(), 'dh-' + id() + '.db'), raw = new DatabaseSync(f);
  raw.exec(SCHEMA.replace('9,14,18,21,22,24', '18,21,24').replace(",'مُسلَّمة'", '').replace(', scrap_pct INTEGER NOT NULL DEFAULT 93', ''));
  raw.prepare("INSERT INTO stores(id,name,created_at) VALUES('s1','قديم',1)").run();
  const ins = (i, k) => `INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES('${i}','s1','خاتم',5,${k},'عراقي محلي',1)`;
  raw.exec("INSERT INTO wages(store_id,origin,k,fee) VALUES('s1','عراقي محلي',21,0)");
  raw.exec(ins('i-old-1', 21));
  assert.throws(() => raw.exec(ins('i-old-2', 22)), /CHECK/);
  raw.close();
  const d = await open(f);
  assert.equal(d.prepare('SELECT COUNT(*) c FROM items').get().c, 1);
  d.exec(ins('i-new-1', 22)); d.exec(ins('i-new-2', 14)); d.exec(ins('i-new-3', 9));
  assert.equal(d.prepare('SELECT COUNT(*) c FROM items').get().c, 4);
  assert.ok(d.prepare("SELECT 1 x FROM sqlite_master WHERE name='ix_items_store'").get());
  assert.equal(d.prepare('SELECT scrap_pct FROM stores').get().scrap_pct, 93);          // عمود جديد أُضيف
  assert.equal(d.prepare('SELECT active FROM origins').get().active, 1);               // المناشئ رُحّلت من جدول الأجور
});

test('تسجيل المحاولات الممنوعة من الواجهة (حتى لو منعتها الواجهة قبل الإرسال)', async () => {
  const before = (await call('GET', '/reports/attempts', owner)).rows.length;
  const r = await push(seller, [op('attempt.log', { kind: 'later', detail: 'محاولة اختيار الدفع لاحقاً' }), op('attempt.log', { kind: 'blocked_item', detail: 'طقم: أمانة' }), op('attempt.log', { kind: 'abandoned', detail: '1 قطعة' })]);
  assert.ok(r.results.every((x) => x.status === 'applied'));
  assert.equal((await call('GET', '/reports/attempts', owner)).rows.length, before + 2);
  assert.equal((await call('GET', '/audit?type=' + encodeURIComponent('قبض غير مؤكد'), owner)).rows.length >= 1, true);
  assert.equal((await push(seller, [op('attempt.log', { kind: 'xx' })])).results[0].code, 'INVALID');
  assert.equal((await push(acct, [op('attempt.log', { kind: 'later' })])).results[0].code, 'FORBIDDEN');
});

test('الإعدادات: وسم، حد الهوية، نسبة الكسر؛ للمالك فقط وتؤثر فعلاً', async () => {
  assert.equal((await push(seller, [op('settings.set', { stamp_fee: 0 })])).results[0].code, 'FORBIDDEN');
  assert.equal((await push(owner, [op('settings.set', { scrap_pct: 10 })])).results[0].code, 'INVALID');
  assert.equal((await push(owner, [op('settings.set', { stamp_fee: 5000, scrap_pct: 90, aml_usd: 100000 })])).results[0].status, 'applied');
  const st = await call('GET', '/state', owner);
  assert.equal(st.store.stamp_fee, 5000); assert.equal(st.store.scrap_pct, 90);
  const it = await addItem({ w: 100, k: 24 });     // فوق حد 4000$ سابقاً، والآن الحد 100,000$
  const r = (await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0];
  assert.equal(r.status, 'applied'); assert.equal(r.lines[0].stamp, 5000);
  await push(owner, [op('settings.set', { stamp_fee: 2000, aml_usd: 4000 })]);
});

test('مكافحة غسل الأموال تشمل شراء الكسر أيضاً', async () => {
  const big = op('scrap.buy', { w: 100, k: 24, price: 100000, received: true });
  assert.equal((await push(seller, [big])).results[0].code, 'AML_ID_REQUIRED');
  assert.equal((await push(seller, [op('scrap.buy', { w: 100, k: 24, price: 100000, received: true, customer: { name: 'خالد', id_no: '9988' } })])).results[0].status, 'applied');
});

test('تعطيل منشأ: لا تُضاف قطع جديدة به، ويمكن إعادة تفعيله؛ والمنشأ الجديد عبر wage.set', async () => {
  await push(owner, [op('wage.set', { origin: 'سوري', k: 21, fee: 20000 })]);
  assert.ok((await call('GET', '/state', owner)).origins.some((o) => o.name === 'سوري' && o.active));
  await addItem({ origin: 'سوري' });
  assert.equal((await push(owner, [op('origin.set', { name: 'سوري', active: false })])).results[0].status, 'applied');
  assert.equal((await push(seller, [op('item.add', { item: { id: id(), name: 'x', w: 1, k: 21, origin: 'سوري', stamped: true } })])).results[0].code, 'INVALID');
  assert.equal((await push(seller, [op('origin.set', { name: 'سوري', active: true })])).results[0].code, 'FORBIDDEN');
  await push(owner, [op('origin.set', { name: 'سوري', active: true })]);
  await addItem({ origin: 'سوري' });
});

test('الحجز والورشة وتغيير الحالة، ومنع البيع أثناءها', async () => {
  const it = await addItem();
  assert.equal((await push(seller, [op('item.setstatus', { item_id: it.id, status: 'محجوزة', note: 'الزبون سعد' })])).results[0].status, 'applied');
  const r = (await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0];
  assert.equal(r.code, 'ITEM_UNAVAILABLE'); assert.ok(r.message.includes('الزبون سعد'));
  await push(seller, [op('item.setstatus', { item_id: it.id, status: 'جديد' })]);
  assert.equal((await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0].status, 'applied');
  const w = await addItem({ status: 'عند الورشة' }).catch(() => null);
  assert.equal((await push(seller, [op('item.add', { item: { id: id(), name: 'y', w: 2, k: 21, origin: 'تركي', stamped: true, status: 'مباع' } })])).results[0].code, 'INVALID');
});

test('الأمانات: استلام بتوقيع، منع البيع، ظهورها بالمستحق، ثم التسليم', async () => {
  const sig = 'data:image/png;base64,iVBORw0KGgo=';
  const a = (await push(seller, [op('amanah.add', { customer: 'أحمد', phone: '0770', name: 'طقم', w: 12, k: 21, reason: 'إصلاح', due: '2026-11-01', signature: sig })])).results[0];
  assert.equal(a.status, 'applied');
  assert.equal((await push(seller, [op('amanah.add', { customer: '', w: 1, k: 21, reason: 'فحص', due: '2026-11-01' })])).results[0].code, 'INVALID');
  assert.equal((await push(seller, [op('amanah.add', { customer: 'س', w: 1, k: 21, reason: 'فحص', due: 'غداً' })])).results[0].code, 'INVALID');
  assert.equal((await push(seller, [op('sale', { item_id: a.item_id, pay: 'cash', received: true })])).results[0].code, 'ITEM_UNAVAILABLE');
  const st = await call('GET', '/state', seller), am = st.amanat.find((x) => x.item_id === a.item_id);
  assert.ok(am && am.has_sig && am.due === '2026-11-01'); assert.equal(am.signature, undefined);
  assert.equal((await push(seller, [op('amanah.return', { item_id: a.item_id })])).results[0].status, 'applied');
  assert.equal((await push(seller, [op('amanah.return', { item_id: a.item_id })])).results[0].code, 'NOT_FOUND');
  const st2 = await call('GET', '/state', seller);
  assert.ok(!st2.amanat.some((x) => x.item_id === a.item_id) && !st2.items.some((i) => i.id === a.item_id));
});

test('علامة «تمت المراجعة» على سجل التدقيق (للمالك) تظهر في السجل', async () => {
  const row = (await call('GET', '/audit?type=' + encodeURIComponent('قبض غير مؤكد'), owner)).rows[0];
  assert.equal(row.reviewed, false);
  assert.equal((await push(seller, [op('review.mark', { seq: row.seq })])).results[0].code, 'FORBIDDEN');
  assert.equal((await push(owner, [op('review.mark', { seq: row.seq })])).results[0].status, 'applied');
  assert.equal((await call('GET', '/audit?type=' + encodeURIComponent('قبض غير مؤكد'), owner)).rows.find((r) => r.seq === row.seq).reviewed, true);
  assert.equal((await push(owner, [op('review.mark', { seq: 999999 })])).results[0].code, 'NOT_FOUND');
});

test('سجل الأسعار، والفواتير بنطاق تاريخ، وفلاتر التدقيق (مستخدم/تاريخ)', async () => {
  const h = (await call('GET', '/prices/history?days=30', seller)).rows;
  assert.ok(h.length >= 2 && h[0].prices[24] && h[0].by);
  assert.ok(h[0].t >= h[h.length - 1].t);
  const all = (await call('GET', '/invoices?from=0&to=' + (Date.now() + 1000), owner)).rows;
  assert.ok(all.length > 0 && all[0].lines[0].gp_t > 0);
  assert.equal((await call('GET', '/invoices?from=0&to=1', owner)).rows.length, 0);
  assert.ok((await call('GET', '/audit?user=' + encodeURIComponent('علي'), owner)).rows.every((r) => r.user === 'علي'));
  assert.equal((await call('GET', '/audit?from=' + (Date.now() + 5e4), owner)).rows.length, 0);
});

test('إدارة المستخدمين: تعطيل يقطع الجلسة فوراً، إعادة كلمة المرور، تغيير كلمة المرور', async () => {
  const u = (await call('POST', '/users', owner, { name: 'مؤقت', role: 'seller', password: 'temp-pass-12' }));
  const t = await login('مؤقت', 'temp-pass-12'); assert.equal((await call('GET', '/state', t)).s, 200);
  await call('POST', '/users/update', owner, { id: u.id, active: false });
  assert.equal((await call('GET', '/state', t)).s, 401);
  assert.equal((await call('POST', '/auth/login', null, { store_id: store, name: 'مؤقت', password: 'temp-pass-12' })).s, 401);
  await call('POST', '/users/update', owner, { id: u.id, active: true, password: 'new-pass-1234' });
  const t2 = await login('مؤقت', 'new-pass-1234'); assert.ok(t2);
  assert.equal((await call('POST', '/auth/password', t2, { old: 'غلط', new: 'another-pass-1' })).s, 401);
  assert.equal((await call('POST', '/auth/password', t2, { old: 'new-pass-1234', new: 'قصيرة' })).s, 400);
  assert.equal((await call('POST', '/auth/password', t2, { old: 'new-pass-1234', new: 'another-pass-1' })).s, 200);
  assert.ok(await login('مؤقت', 'another-pass-1'));
  assert.equal((await call('POST', '/users/update', seller, { id: u.id, active: false })).s, 403);
  const me = (await call('GET', '/users', owner)).users.find((x) => x.name === 'المالك');
  assert.equal((await call('POST', '/users/update', owner, { id: me.id, active: false })).s, 400);
});

test('النسخ الاحتياطي: ملف متسق قابل للفتح ويحتفظ بآخر N نسخة، وأصول PWA تُقدَّم', async () => {
  const os = require('node:os'), fs = require('node:fs'), path = require('node:path'), { backup } = require('./server');
  const dir = path.join(os.tmpdir(), 'dhb-' + id()); const f = await backup(db, dir);
  const { DatabaseSync } = require('node:sqlite'), copy = new DatabaseSync(f);
  assert.ok(copy.prepare('SELECT COUNT(*) c FROM invoices').get().c > 0); copy.close();
  for (const d of ['2020-01-01', '2020-01-02', '2020-01-03']) fs.writeFileSync(path.join(dir, `dhahab-${d}.db`), 'x');
  await backup(db, dir, 2); assert.equal(fs.readdirSync(dir).length, 2);
  for (const p of ['/sw.js', '/manifest.webmanifest', '/icon.svg']) assert.equal((await fetch(base + p)).status, 200);
});
