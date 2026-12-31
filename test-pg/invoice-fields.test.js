'use strict';
// INV.3 (docs/migration-plan.md «12. INV»; the owner's answers 6, 7 and 16, 2026-12-29): three fields of the sale invoice, kept with it.
// What it proves, on SQLite through the real HTTP paths, and the PostgreSQL half through applyOp on the migrated database:
//  1. print_mode: 'detailed' by default, 'combined' when chosen, anything else refused; a scrap purchase is 'detailed';
//  2. card_bank and card_last4 for a card payment only: the last four digits exactly (never more, so no card number is stored), the
//     bank or machine one line of 1 to 40 characters with no markup; either may be left out; a cash sale with either is refused;
//  3. /invoices keeps its fields exactly without ?op=1 (the contract of test8.js), and ?op=1 adds the three after op_id;
//  4. a piece's description is its note, carried in the invoice line as before;
//  5. on PostgreSQL the sale writes the three columns of 0013_invoice_fields.sql, and the invoice stays immutable.
// Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const Ops = require('../ops');
const { OWNER, withDb } = require('./lib/ops-pg.js');
const { SPEC } = require('../lib/domain/export.ts');

let db, srv, base, O, Sl;
let n = 0;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function push(token, type, payload) {
  const op_id = `op-if-${++n}-${Math.random().toString(36).slice(2, 8)}`;
  const res = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id, type, payload, t: Date.now() }] });
  assert.equal(res.s, 200);
  return { ...res.results[0], op_id };
}
let it = 0;
async function piece(note = '') {
  const id = `if-item-${++it}`;
  const r = await push(O, 'item.add', { item: { id, name: 'خاتم ' + it, w: 4.5, k: 21, origin: 'عراقي محلي', stamped: true, note } });
  assert.equal(r.status, 'applied', JSON.stringify(r));
  return id;
}
const sale = async (payload, t = O) => push(t, 'sale', { item_id: await piece(), received: true, ...payload });
const refused = async (payload, message) => {
  const r = await sale(payload);
  assert.deepEqual([r.status, r.code, r.message], ['rejected', 'INVALID', message], JSON.stringify(payload));
};
const invOf = async (op_id) => (await call('GET', '/invoices?op=1', O)).rows.find((x) => x.op_id === op_id);

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الحقول', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  O = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' })).token;
  await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'password-2' });
  Sl = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'بائع', password: 'password-2' })).token;
  assert.equal((await push(O, 'price.set', { prices: { 18: 98000, 21: 121500, 24: 141000 } })).status, 'applied');
});
after(async () => { await new Promise((r) => srv.close(r)); });

test('print_mode: detailed by default, combined when chosen, anything else refused; a scrap purchase is detailed', async () => {
  const a = await sale({ pay: 'cash' }), b = await sale({ pay: 'cash', print_mode: 'combined' }, Sl);
  assert.deepEqual([a.status, b.status], ['applied', 'applied']);
  assert.equal((await invOf(a.op_id)).print_mode, 'detailed');
  assert.equal((await invOf(b.op_id)).print_mode, 'combined', 'the seller chooses it too');
  for (const bad of ['short', 'Combined', '', 1, null]) await refused({ pay: 'cash', print_mode: bad }, 'طريقة عرض الفاتورة غير معروفة');
  const k = await push(O, 'scrap.buy', { w: 3, k: 18, price: 90000, received: true });
  assert.equal(k.status, 'applied');
  assert.deepEqual((({ print_mode, card_bank, card_last4 }) => ({ print_mode, card_bank, card_last4 }))(await invOf(k.op_id)), { print_mode: 'detailed', card_bank: null, card_last4: null });
});

test('the card: bank or machine and the last four digits, for a card payment only, never more than four digits', async () => {
  const ok = await sale({ pay: 'card', card_no: 'TX-1', card_bank: '  مصرف الرافدين  ', card_last4: '4321' });
  assert.equal(ok.status, 'applied', JSON.stringify(ok));
  const inv = await invOf(ok.op_id);
  assert.deepEqual([inv.card_no, inv.card_bank, inv.card_last4], ['TX-1', 'مصرف الرافدين', '4321'], 'trimmed; the transaction number stays');
  const none = await sale({ pay: 'card', card_no: 'TX-2' });
  assert.deepEqual([(await invOf(none.op_id)).card_bank, (await invOf(none.op_id)).card_last4], [null, null], 'both may be left out');
  const empty = await sale({ pay: 'card', card_no: 'TX-3', card_bank: '', card_last4: '' });
  assert.deepEqual([(await invOf(empty.op_id)).card_bank, (await invOf(empty.op_id)).card_last4], [null, null], 'empty is left out');
  assert.equal((await sale({ pay: 'card', card_no: 'TX-4', card_bank: 'ب'.repeat(40) })).status, 'applied', '40 characters');
  for (const bad of ['123', '12345', '12a4', '4111111111111111', 4321, ' 4321']) await refused({ pay: 'card', card_no: 'TX-5', card_last4: bad }, 'اكتب آخر 4 أرقام من البطاقة فقط');
  for (const bad of ['ب'.repeat(41), '   ', 'مصرف <b>', 'سطر\nثانٍ', 7]) await refused({ pay: 'card', card_no: 'TX-6', card_bank: bad }, 'المصرف أو الجهاز: سطر واحد حتى 40 حرفاً بلا HTML');
  await refused({ pay: 'cash', card_last4: '4321' }, 'بيانات البطاقة للدفع بالبطاقة وحده');
  await refused({ pay: 'cash', card_bank: 'مصرف' }, 'بيانات البطاقة للدفع بالبطاقة وحده');
  assert.ok(!(await call('GET', '/invoices?op=1', O)).rows.some((x) => x.card_last4 && x.card_last4.length !== 4), 'no more than four digits stored');
});

test('/invoices keeps its fields without ?op=1, and ?op=1 adds the three; the description is the piece\'s note', async () => {
  const id = await piece('خاتم بفص أزرق');
  const r = await push(O, 'sale', { item_id: id, pay: 'cash', received: true });
  assert.equal(r.status, 'applied');
  const plain = (await call('GET', '/invoices', O)).rows[0];
  assert.deepEqual(Object.keys(plain).sort(), ['branch_id', 'by', 'card_no', 'cust_id', 'customer', 'ex_ref', 'lines', 'no', 'pay', 't', 'total', 'type'].sort(), 'the contract of test8.js');
  const withOp = (await call('GET', '/invoices?op=1', O)).rows[0];
  assert.deepEqual(Object.keys(withOp).slice(-6), ['op_id', 'print_mode', 'card_bank', 'card_last4', 'verify_token', 'returns']); // INV.4: and a sale's returns; L.13.3: the verification code
  assert.equal(withOp.lines[0].item.note, 'خاتم بفص أزرق', 'the description travels in the line');
  for (const c of ['print_mode', 'card_bank', 'card_last4']) assert.ok(SPEC.invoices.cols.includes(c), 'exported: ' + c);
  assert.throws(() => db.prepare("UPDATE invoices SET print_mode='combined' WHERE no=?").run(plain.no), /immutable/);
});

test('PostgreSQL: the sale writes the three columns of 0013_invoice_fields.sql, and the invoice stays immutable', async () => {
  await withDb(async ({ ha, sql }) => {
    const r = await Ops.applyOp(ha, { store: 'S1', user: OWNER }, { op_id: 'op-if-pg-1', type: 'sale', t: Date.now(), payload: { item_id: 'i1', pay: 'card', card_no: 'TX-PG', card_bank: 'آسيا حوالة', card_last4: '0042', received: true, print_mode: 'combined' } });
    assert.equal(r.status, 'applied', JSON.stringify(r));
    const [row] = await sql`SELECT print_mode, card_bank, card_last4, card_no FROM invoices WHERE id = 'inv-op-if-pg-1'`;
    assert.deepEqual({ ...row }, { print_mode: 'combined', card_bank: 'آسيا حوالة', card_last4: '0042', card_no: 'TX-PG' });
    await assert.rejects(sql`UPDATE invoices SET print_mode = 'detailed' WHERE id = 'inv-op-if-pg-1'`, /immutable/);
  });
});
