'use strict';
// H2 (المراجعة الهندسية 2027-01-01؛ قرار المالك 2027-01-01 «1»): البيع دون اتصال ثم تغيّر السعر قبل المزامنة. يثبت:
//  1. الجهاز يرسل ما حسب به (quote)، والخادم يحفظ مبلغ الإيصال حين سعر الغرام مسجّل للمحل قبل وقت البيع، ويضع في «المراجعة»
//     (تعارض PRICE_DIFF) المبلغين: الإيصال وأسعار الخادم في وقت البيع (جهاز لم يأخذ سعراً أحدث)؛ ولا تعارض حين يتطابقان؛
//  2. سعر غرام غير مسجّل، أو مسجّل بعد وقت البيع فقط: رفض PRICE_UNKNOWN برسالة لها رمزها، ولا فاتورة؛
//  3. بنود لا يساوي مجموعها مجموع الإيصال، أو قطعة ناقصة، أو أجرة تخالف الأجرة المعدّلة: رفض QUOTE_MISMATCH؛
//  4. بلا quote كما كان: أسعار الخادم بلا تعارض (الأجهزة الأقدم والـ 412)؛
//  5. الجهاز (sell): الحمولة تحمل quote بأرقام الإيصال، و«المراجعة» تعرض السطر بالفاتورة والمبلغين.
// منفصل عن npm test (الـ 412 كما هي).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const C = require('../web/src/client/index.ts');
const S = require('../web/src/app/sale.ts');
const RV = require('../web/src/app/review.ts');
const { SRV } = require('../lib/i18n/srv-ar.ts');
const { ar } = require('../web/src/i18n/ar.ts');

let db, srv, base, O, T, t0;
const call = async (method, p, token, body) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
};
let n = 0;
const push = async (type, payload, t = Date.now()) => (await call('POST', '/sync/push', O, { device: 'd', ops: [{ op_id: `op-h2-${++n}-${crypto.randomUUID().slice(0, 8)}`, type, payload, t }] })).results[0];
const addItem = async (w = 10, k = 21) => { const id = crypto.randomUUID(); assert.equal((await push('item.add', { item: { id, name: 'خاتم', w, k, origin: T, stamped: true, status: 'جديد', note: '' } })).status, 'applied'); return id; };
const quote = (id, gp, fee = 5000, stamp = 2000, w = 10) => { const metal = Math.round(w * gp), wage = Math.round(fee * w / 5); return { total: metal + wage + stamp, lines: { [id]: { gp, fee, stamp } } }; };
const sale = (id, q, t) => push('sale', { item_ids: [id], pay: 'cash', received: true, ...(q ? { quote: q } : {}) }, t);
const openCf = async () => (await call('GET', '/conflicts', O)).rows;

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الأسعار', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  O = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' })).token;
  T = (await call('GET', '/state', O)).origins[0].name;
  t0 = Date.now() - 60 * 60e3;
  assert.equal((await push('price.set', { prices: { 18: 90000, 21: 100000, 24: 120000 } }, t0)).status, 'applied');
  assert.equal((await push('wage.set', { origin: T, k: 21, fee: 5000 })).status, 'applied');
});
after(async () => { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); });

test('H2: a sale made at the old price keeps the receipt amount, and «المراجعة» gets both totals', async () => {
  const id = await addItem();
  // another device raised the price at 40 minutes ago; this one, offline, still had 100,000 when it sold at 30 minutes ago
  assert.equal((await push('price.set', { prices: { 18: 95000, 21: 110000, 24: 125000 } }, Date.now() - 40 * 60e3)).status, 'applied');
  const soldAt = Date.now() - 30 * 60e3;
  const q = quote(id, 100000);
  const r = await sale(id, q, soldAt);
  assert.equal(r.status, 'applied', JSON.stringify(r));
  assert.equal(r.total, q.total, 'the receipt\'s amount');
  assert.equal(r.lines[0].gp, 100000);
  const server = Math.round(10 * 110000) + 10000 + 2000;
  const cf = (await openCf()).find((c) => c.op_id && c.reason === 'PRICE_DIFF' && c.op.no === r.invoice_no);
  assert.ok(cf, 'a line in «المراجعة»');
  assert.deepEqual([cf.op.receipt, cf.op.server], [q.total, server]);
  const text = RV.cfText(cf, (v) => String(v));
  assert.equal(text, ar['review_m.7'].replace('{no}', r.invoice_no).replace('{a}', String(q.total)).replace('{b}', String(server)));
  // resolved like any other conflict
  assert.equal((await call('POST', '/conflicts/resolve', O, { id: cf.id })).ok, true);
  // the same price on both sides: saved, no line
  const id2 = await addItem();
  const r2 = await sale(id2, quote(id2, 110000));
  assert.equal(r2.status, 'applied');
  assert.equal((await openCf()).filter((c) => c.reason === 'PRICE_DIFF').length, 0);
});

test('H2: a gram price the store never had, or had only after the sale, is refused with its key, and nothing is written', async () => {
  const id = await addItem();
  const r = await sale(id, quote(id, 123456));
  assert.equal(r.status, 'rejected');
  assert.equal(r.code, 'PRICE_UNKNOWN');
  assert.equal(r.key, 'ops.price_unknown');
  assert.equal(r.message, SRV['ops.price_unknown'].replace('{k}', '21'));
  const later = await sale(id, quote(id, 110000), t0 - 60e3); // before any price was set
  assert.equal(later.code, 'PRICE_UNKNOWN');
  const st = await call('GET', '/state', O);
  assert.equal(st.items.find((i) => i.id === id).status, 'جديد', 'the item is not sold');
});

test('H2: a quote whose lines do not add up, or miss an item, or break a wage override, is refused', async () => {
  const id = await addItem();
  const q = quote(id, 110000);
  for (const bad of [{ ...q, total: q.total + 1 }, { ...q, lines: {} }, { total: q.total, lines: { [id]: { gp: 110000, fee: -1, stamp: 2000 } } }, 'x', { lines: q.lines }]) {
    const r = await sale(id, bad);
    assert.equal(r.code, 'QUOTE_MISMATCH', JSON.stringify(bad));
    assert.equal(r.key, 'ops.quote_mismatch');
  }
  const r = await push('sale', { item_ids: [id], pay: 'cash', received: true, wage_overrides: { [id]: 3000 }, quote: q });
  assert.equal(r.code, 'QUOTE_MISMATCH', 'the quote\'s wage must be the override');
  const ok = await push('sale', { item_ids: [id], pay: 'cash', received: true, wage_overrides: { [id]: 3000 }, quote: quote(id, 110000, 3000) });
  assert.equal(ok.status, 'applied', JSON.stringify(ok));
});

test('H2: without a quote the server prices as before, with no line in «المراجعة»', async () => {
  const id = await addItem();
  const r = await sale(id, null, Date.now() - 20 * 60e3);
  assert.equal(r.status, 'applied');
  assert.equal(r.total, Math.round(10 * 110000) + 10000 + 2000);
  assert.equal((await openCf()).filter((c) => c.reason === 'PRICE_DIFF').length, 0);
});

test('H2: the device sends what the receipt shows', async () => {
  const s = (() => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; })();
  C.applyLogin(s, { token: O, user: { name: 'مالك', role: 'owner' }, store_id: 'S', store_name: 'متجر' });
  C.update(s, (x) => {
    x.prices = { 18: 90000, 21: 100000, 24: 120000 }; x.ptk = { 18: 1, 21: 1, 24: 1 }; x.wages = { [T]: { 21: 5000 } }; x.st = { ...x.st, stamp_fee: 2000 };
    x.items = [{ id: 'it-1', name: 'خاتم', w: 10, k: 21, origin: T, stamped: true, status: 'جديد' }];
  });
  const st = C.load(s);
  const { op, inv } = S.sell(s, st, { ids: ['it-1'], wg: {}, pay: 'cash', card: '', ok: true, exOp: null, exNo: '', cn: '', ci: '', cu: '', aw: true, us: true });
  assert.deepEqual(op.payload.quote, { total: inv.total, lines: { 'it-1': { gp: 100000, fee: 5000, stamp: 2000 } } });
  assert.equal(inv.total, 1000000 + 10000 + 2000);
});

test('«غير محدد» (the owner\'s decision 2027-01-01 «أ»): no stamp fee in the engine, which the server and the device both price with', async () => {
  const E = require('../lib/domain/engine.ts');
  assert.deepEqual(E.priceItem({ w: 10, origin: 'غير محدد' }, 110000, 5000, 2000), { metal: 1100000, wage: 10000, stamp: 0, total: 1110000 });
  assert.equal(E.priceItem({ w: 10, origin: T }, 110000, 5000, 2000).stamp, 2000, 'a known origin keeps its stamp');
  assert.equal(E.priceItem({ w: 10, origin: 'كسر' }, 110000, 5000, 2000).total, 1100000, 'scrap as before');
  const I = require('../web/src/app/items.ts');
  const st = { prices: { 21: 110000 }, wages: {}, st: { stamp_fee: 2000 } };
  assert.equal(I.expected(st, { w: 10, k: 21, origin: 'غير محدد' }).stamp, 0, 'the device as before');
});
