'use strict';
// INV.6 (docs/migration-plan.md «12. INV»، «الفاتورة المطبوعة»؛ قرار المالك 2026-12-29 «تنبيه لا منع»): the screen's side of the printed
// invoice, with no React. What it proves:
//  1. cardProblem refuses before the queue exactly what sale refuses in the card details, with the server's own message, and lets
//     through what it applies;
//  2. salePayload sends print_mode only when combined and the card details only for a card payment, so an ordinary sale is the payload
//     core.js sent; the local invoice carries them for printing;
//  3. above the reporting limit without an ID and the rule off, saleProblem and scrapProblem ask for the confirmation last, after
//     everything the server refuses; a name and an ID together need none; the rule on still refuses without an ID, confirmed or not;
//  4. the date and hour print in Baghdad time whatever the device's zone, and the temporary number is مؤقت- and the operation's last six.
// Needs DATABASE_URL only because test:pg asks it of every file (this one runs on SQLite).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const S = require('../web/src/app/sale.ts');
const P = require('../web/src/invoice/print.ts');

let db, srv, base, O, n = 0, it = 0;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
}
async function push(type, payload) {
  const res = await call('POST', '/sync/push', O, { device: 'd', ops: [{ op_id: 'op-ip-' + (++n), type, payload, t: Date.now() }] });
  return res.results[0];
}
async function server(card) {
  const id = 'ip-item-' + (++it);
  assert.equal((await push('item.add', { item: { id, name: 'خاتم', w: 2, k: 21, origin: 'عراقي محلي', stamped: true } })).status, 'applied');
  const r = await push('sale', { item_ids: [id], received: true, pay: card.pay, ...(card.pay === 'card' ? { card_no: 'POS-1' } : {}), ...(card.cb !== undefined ? { card_bank: card.cb } : {}), ...(card.l4 !== undefined ? { card_last4: card.l4 } : {}) });
  return r.status === 'applied' ? null : r.message;
}
before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  O = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' })).token;
  assert.equal((await push('price.set', { prices: { 18: 98000, 21: 121500, 24: 141000 } })).status, 'applied');
});
after(() => srv.close());

test('cardProblem refuses what sale refuses in the card details, with its message, and passes what it applies', async () => {
  const cases = [
    { pay: 'card', cb: 'الرافدين', l4: '4242' }, { pay: 'card', cb: 'ب'.repeat(40) }, { pay: 'card', cb: 'ب'.repeat(41) }, { pay: 'card', cb: '<b>x</b>' },
    { pay: 'card', cb: 'سطر\nثانٍ' }, { pay: 'card', cb: 'a < b' }, { pay: 'card', l4: '123' }, { pay: 'card', l4: '12345' }, { pay: 'card', l4: '12a4' },
    { pay: 'card', l4: '٤٢٤٢' }, { pay: 'card', l4: '0000' }, { pay: 'cash', cb: 'الرافدين' }, { pay: 'cash', l4: '4242' }, { pay: 'card' }, { pay: 'cash' },
  ];
  let refused = 0;
  for (const c of cases) {
    const want = await server(c);
    if (want) refused++;
    assert.equal(S.cardProblem(c), want, JSON.stringify(c));
  }
  assert.ok(refused >= 8 && refused <= cases.length - 5, 'both kinds: ' + refused);
});

const ST = { aml_usd: 4000, usd_rate: 1500, aml_enforce: 0, stamp_fee: 1000, mithqal_g: 5, scrap_pct: 93 };
const state = (st = {}) => ({
  auth: { store_id: 'S1', user: { id: 'u', name: 'مالك', role: 'owner' } }, st: { ...ST, ...st }, prices: { 21: 1000000 }, ptk: { 21: Date.now() }, myBr: 'main', outbox: [], invL: [], invS: [],
  wages: { 'عراقي محلي': { 21: 0 } }, items: [{ id: 'big', name: 'سبيكة', w: 10, k: 21, origin: 'عراقي محلي', status: 'جديد', stamped: true, barcode: 'GD1' }, { id: 'small', name: 'خاتم', w: 1, k: 21, origin: 'عراقي محلي', status: 'جديد', stamped: false, barcode: 'GD2' }],
});
const cart = (o) => ({ ...S.emptyCart(), ok: true, ...o });

test('salePayload: print_mode only when combined, the card details only with a card; the local invoice carries them', () => {
  const s = state();
  assert.deepEqual(S.salePayload(s, cart({ ids: ['small'] })), { item_ids: ['small'], pay: 'cash', received: true }, 'an ordinary sale: as core.js sent it');
  assert.deepEqual(S.salePayload(s, cart({ ids: ['small'], pm: 'combined', cb: ' الرافدين ', l4: ' 4242 ' })), { item_ids: ['small'], pay: 'cash', received: true, print_mode: 'combined' }, 'cash: no card details');
  assert.deepEqual(S.salePayload(s, cart({ ids: ['small'], pay: 'card', card: ' P-1 ', cb: ' الرافدين ', l4: ' 4242 ' })), { item_ids: ['small'], pay: 'card', received: true, card_no: 'P-1', card_bank: 'الرافدين', card_last4: '4242' });
  assert.deepEqual(S.salePayload(s, cart({ ids: ['small'], pay: 'card', card: 'P-1', cb: '  ', l4: '' })), { item_ids: ['small'], pay: 'card', received: true, card_no: 'P-1' }, 'blank details: not sent');
  const m = new Map(), st = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
  st.setItem('dhahab_client_v1', JSON.stringify({ ...s, outbox: [], auL: [] }));
  const { inv } = S.sell(st, s, cart({ ids: ['small'], us: true, pay: 'card', card: 'P-1', pm: 'combined', cb: 'الرافدين', l4: '4242' }));
  assert.deepEqual([inv.print_mode, inv.card_bank, inv.card_last4, inv.branch_id], ['combined', 'الرافدين', '4242', 'main']);
  assert.equal(S.saleProblem(s, cart({ ids: ['small'], us: true, pay: 'card', card: 'P-1', l4: '42' })), 'اكتب آخر 4 أرقام من البطاقة فقط', 'checked before the queue');
});

test('above the limit without an ID: confirm last; with the ID none; the rule on refuses whatever is confirmed', () => {
  const s = state(), big = cart({ ids: ['big'] }); // 10 غ × 1,000,000 فوق 6,000,000
  assert.equal(S.amlWarn(s, big, S.cartTotal(s, big).t), true);
  assert.equal(S.saleProblem(s, big), S.AML_CONFIRM);
  assert.equal(S.saleProblem(s, { ...big, aw: true }), null, 'confirmed: sold, and the server flags it');
  assert.equal(S.saleProblem(s, { ...big, ok: false }), 'لا تُعتمد الفاتورة إلا بعد تأكيد قبض كامل المبلغ.', 'what the server refuses comes first');
  assert.equal(S.saleProblem(s, { ...big, cn: 'علي' }), S.AML_CONFIRM, 'a name alone is no ID');
  assert.equal(S.saleProblem(s, { ...big, cn: 'علي', ci: 'A1' }), null, 'a name and an ID: nothing to confirm');
  assert.equal(S.saleProblem(s, cart({ ids: ['big', 'small'], aw: true })), S.UNSTAMPED_CONFIRM, 'both confirmations, each asked');
  assert.equal(S.saleProblem(s, cart({ ids: ['small'], us: true })), null, 'under the limit: no warning');
  assert.equal(S.amlWarn(s, cart({ ids: ['small'] }), S.cartTotal(s, cart({ ids: ['small'] })).t), false);
  const on = state({ aml_enforce: 1 });
  assert.equal(S.amlWarn(on, big, S.cartTotal(on, big).t), false, 'the rule on: no warning, the ID is required');
  assert.equal(S.saleProblem(on, { ...big, aw: true }), 'تجاوزت العملية الحد القانوني: اسم الزبون ورقم هويته إلزاميان.');
  const sc = { w: 10, k: 21, price: 1000000, cn: '', ci: '', pw: true }; // pw: L8's confirm (this price is above the store's scrap price)
  assert.equal(S.scrapProblem(s, sc), S.AML_CONFIRM);
  assert.equal(S.scrapProblem(s, { ...sc, aw: true }), null);
  assert.equal(S.scrapProblem(s, { ...sc, w: 1 }), null, 'under the limit');
  assert.equal(S.scrapProblem(on, { ...sc, aw: true }), 'تجاوزت العملية الحد القانوني: اسم الزبون ورقم هويته إلزاميان.');
});

test('Baghdad date and hour, the temporary number, the payment line', () => {
  const t = Date.UTC(2026, 11, 31, 22, 30); // 01:30 في بغداد، 1 كانون الثاني 2027
  assert.equal(P.bdDate(t), '01/01/2027');
  assert.equal(P.bdTime(t), '01:30');
  assert.equal(P.bdTime(Date.UTC(2026, 5, 1, 9, 5)), '12:05');
  assert.equal(P.tempNo('8f2c-4a1b-9d3e7a'), 'مؤقت-9d3e7a');
  assert.equal(P.tempNo('abcdef123456'), 'مؤقت-123456');
  assert.equal(P.payLine({ pay: 'cash', card_no: 'x' }), 'نقدي · القبض مؤكد ✓');
  assert.equal(P.payLine({ pay: 'card', card_bank: 'الرافدين', card_last4: '4242', card_no: ' P-1 ' }), 'بطاقة: الرافدين · تنتهي بـ 4242 · عملية الجهاز P-1 · القبض مؤكد ✓');
  assert.equal(P.payLine({ pay: 'card', card_bank: null, card_last4: null, card_no: '' }), 'بطاقة · القبض مؤكد ✓', 'an older invoice');
});
