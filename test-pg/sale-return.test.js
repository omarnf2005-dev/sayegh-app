'use strict';
// INV.4 (docs/migration-plan.md «12. INV»; the owner's answer to q2 of 2026-12-30): the sale return, a new document R- that pays back the
// returned pieces' amounts as sold, in cash now, without touching the sale invoice. What it proves, on SQLite through the real HTTP
// paths, and the PostgreSQL half through applyOp on the migrated database:
//  1. some pieces of an invoice come back without the others, each whole and once: the amount is the sold line's, the piece is «جديد»
//     again and can be sold anew, the invoice and its lines stay as they were, the audit has the return, /invoices?op=1 lists it;
//  2. each refusal, with no counter moved: no such sale invoice (or a scrap one), no piece, a piece twice, a piece not in the invoice,
//     a piece already returned;
//  3. who: the owner anywhere, the branch manager in the invoice's branch only, the seller and the accountant not at all;
//  4. both tables are append-only and exported;
//  4b. the cash paid back, by return time and branch, in /returns (INV.4b);
//  5. on PostgreSQL the same under RLS, the index read, and two parallel returns of one piece from two servers: one return.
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

const YEAR = (t) => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Baghdad', year: 'numeric' }).format(t));
const no = (kind, b, i) => `${kind}-${b}-${YEAR(Date.now())}-${String(i).padStart(5, '0')}`;
let db, srv, base, store, O, Sl, Ac, Mg;
let n = 0;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function push(token, type, payload) {
  const op_id = `op-sr-${++n}-${Math.random().toString(36).slice(2, 8)}`;
  const res = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id, type, payload, t: Date.now() }] });
  assert.equal(res.s, 200);
  return { ...res.results[0], op_id };
}
let it = 0;
async function piece(branch) {
  const id = `sr-item-${++it}`;
  const r = await push(O, 'item.add', { item: { id, name: 'قطعة ' + it, w: 4 + it, k: 21, origin: 'عراقي محلي', stamped: true }, ...(branch ? { branch } : {}) });
  assert.equal(r.status, 'applied', JSON.stringify(r));
  return id;
}
async function sale(ids) {
  const r = await push(O, 'sale', { item_ids: ids, pay: 'cash', received: true });
  assert.equal(r.status, 'applied', JSON.stringify(r));
  return { ...r, id: 'inv-' + r.op_id };
}
const ret = (token, invoice_id, item_ids) => push(token, 'sale.return', { invoice_id, item_ids });
const status = (id) => db.prepare('SELECT status FROM items WHERE store_id=? AND id=?').get(store, id).status;
const counters = () => JSON.stringify(db.prepare("SELECT * FROM doc_counters WHERE store_id=? AND kind='R' ORDER BY branch_id,year").all(store));

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر المرتجع', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  store = reg.store_id;
  const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: store, name, password })).token;
  O = await login('مالك', 'password-1');
  assert.equal((await push(O, 'price.set', { prices: { 18: 98000, 21: 121500, 24: 141000 } })).status, 'applied');
  assert.equal((await push(O, 'branch.set', { id: 'b2', name: 'الكرادة' })).status, 'applied');
  for (const [name, role, branch_id] of [['بائع', 'seller', 'main'], ['محاسب', 'accountant', 'main'], ['مدير', 'manager', 'b2']]) {
    assert.equal((await call('POST', '/users', O, { name, role, password: 'password-2', branch_id })).s, 200);
  }
  [Sl, Ac, Mg] = [await login('بائع', 'password-2'), await login('محاسب', 'password-2'), await login('مدير', 'password-2')];
});
after(() => srv.close());

test('some pieces come back, each whole and once: the sold amount, «جديد» again, the invoice untouched, audited and listed', async () => {
  const a = await piece(), b = await piece(), s = await sale([a, b]);
  const inv0 = db.prepare('SELECT * FROM invoices WHERE store_id=? AND id=?').get(store, s.id), lines0 = JSON.stringify(db.prepare('SELECT * FROM invoice_lines WHERE store_id=? AND invoice_id=? ORDER BY line_no').all(store, s.id));
  const la = JSON.parse(inv0.lines).find((l) => l.item.id === a);
  const r = await ret(O, s.id, [a]);
  assert.deepEqual([r.status, r.return_no, r.total], ['applied', no('R', 1, 1), la.total], JSON.stringify(r));
  assert.deepEqual([status(a), status(b)], ['جديد', 'مباع'], 'the returned piece is new again, the other stays sold');
  assert.deepEqual({ ...db.prepare('SELECT * FROM invoices WHERE store_id=? AND id=?').get(store, s.id) }, { ...inv0 }, 'the invoice is as it was');
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM invoice_lines WHERE store_id=? AND invoice_id=? ORDER BY line_no').all(store, s.id)), lines0);
  const row = db.prepare('SELECT * FROM sale_returns WHERE store_id=? AND id=?').get(store, 'ret-' + r.op_id);
  assert.deepEqual([row.no, row.invoice_id, row.total, row.by, row.branch_id], [r.return_no, s.id, la.total, 'مالك', 'main']);
  const au = db.prepare("SELECT det FROM audit WHERE store_id=? AND type='مرتجع بيع' ORDER BY seq DESC").get(store).det;
  assert.equal(au, `${r.return_no} · عن ${s.invoice_no} · ${la.total} د.ع · 1 قطعة نقداً`);
  const listed = (await call('GET', '/invoices?op=1', O)).rows.find((x) => x.no === s.invoice_no);
  assert.deepEqual(listed.returns.map((x) => [x.no, x.total, x.items]), [[r.return_no, la.total, [a]]]);
  assert.equal((await call('GET', '/invoices', O)).rows.find((x) => x.no === s.invoice_no).returns, undefined, 'the contract without ?op=1 stays');
  const r2 = await ret(O, s.id, [b]);
  assert.equal(r2.return_no, no('R', 1, 2), 'the other piece later, the next number');
  const again = await sale([a]);
  assert.equal(again.status, 'applied', 'a returned piece sells again');
  const c = await piece(), d = await piece(), s3 = await sale([c, d]), both = await ret(O, s3.id, [c, d]);
  assert.equal(both.status, 'applied');
  const l3 = (await call('GET', '/invoices?op=1', O)).rows.find((x) => x.no === s3.invoice_no).returns;
  assert.deepEqual(l3.map((x) => [x.no, x.items]), [[both.return_no, [c, d]]], 'one return of two pieces, listed once with both');
});

test('each refusal, with no counter moved', async () => {
  const a = await piece(), b = await piece(), s = await sale([a]), c0 = counters();
  const k = await push(O, 'scrap.buy', { w: 2, k: 21, price: 100000, received: true });
  const cases = [
    [{ invoice_id: 'inv-none', item_ids: [a] }, 'INVALID', 'فاتورة البيع غير موجودة'],
    [{ invoice_id: 'inv-' + k.op_id, item_ids: ['ks-' + k.op_id] }, 'INVALID', 'فاتورة البيع غير موجودة'],
    [{ invoice_id: s.id, item_ids: [] }, 'INVALID', 'اختر القطع المرتجعة'],
    [{ invoice_id: s.id }, 'INVALID', 'اختر القطع المرتجعة'],
    [{ invoice_id: s.id, item_ids: [a, a] }, 'INVALID', 'القطعة مكررة في المرتجع'],
    [{ invoice_id: s.id, item_ids: [b] }, 'INVALID', 'هذه القطعة ليست في الفاتورة'],
  ];
  for (const [p, code, message] of cases) {
    const r = await push(O, 'sale.return', p);
    assert.deepEqual([r.status, r.code, r.message], ['rejected', code, message], JSON.stringify(p));
  }
  assert.equal(counters(), c0, 'no counter moved');
  assert.equal((await ret(O, s.id, [a])).status, 'applied');
  const twice = await ret(O, s.id, [a]);
  assert.deepEqual([twice.status, twice.code, twice.message], ['rejected', 'RETURNED', 'هذه القطعة أُرجعت من قبل']);
  assert.equal(status(a), 'جديد');
});

test('who: the owner anywhere, the branch manager in the invoice branch only, not the seller nor the accountant', async () => {
  const a = await piece(), m1 = await piece('b2'), m2 = await piece('b2'), s = await sale([a]), s2 = await sale([m1, m2]);
  for (const t of [Sl, Ac]) assert.equal((await ret(t, s.id, [a])).code, 'FORBIDDEN');
  const wrong = await ret(Mg, s.id, [a]);
  assert.deepEqual([wrong.status, wrong.code, wrong.message], ['rejected', 'WRONG_BRANCH', 'هذه الفاتورة في فرع آخر']);
  const r = await ret(Mg, s2.id, [m1]);
  assert.deepEqual([r.status, r.return_no], ['applied', no('R', 2, 1)], 'his branch, its own counter');
  assert.equal(db.prepare('SELECT by,branch_id FROM sale_returns WHERE store_id=? AND id=?').get(store, 'ret-' + r.op_id).branch_id, 'b2');
  assert.equal((await ret(O, s2.id, [m2])).return_no, no('R', 2, 2), 'the owner in another branch, that branch\'s counter');
});

test('INV.4b: the cash paid back, by return time and branch, in /returns', async () => {
  const a = await piece(), m = await piece('b2'), s = await sale([a]), s2 = await sale([m]);
  const la = JSON.parse(db.prepare('SELECT lines FROM invoices WHERE store_id=? AND id=?').get(store, s.id).lines)[0].total;
  const lm = JSON.parse(db.prepare('SELECT lines FROM invoices WHERE store_id=? AND id=?').get(store, s2.id).lines)[0].total;
  const d0 = await call('GET', '/reports/daily', O), m0 = await call('GET', '/reports/daily', Mg);
  const r = await ret(O, s.id, [a]), r2 = await ret(Mg, s2.id, [m]);
  const d1 = await call('GET', '/reports/daily', O), m1 = await call('GET', '/reports/daily', Mg);
  assert.deepEqual(Object.keys(d1).filter((k) => k !== 's').sort(), ['by_carat', 'by_origin', 'by_payment', 'date', 'grams', 'invoices', 'refunds', 'scrap', 'total'], '/reports/daily as test8.js has it, with refunds since the owner\'s «1أ» (2026-12-31)');
  // the cash paid back today, by return time, in its own field: by_payment stays the sales, so cash + card is still total
  assert.deepEqual([d1.refunds.count - d0.refunds.count, d1.refunds.total - d0.refunds.total], [2, la + lm], 'the owner: both returns, every branch');
  assert.deepEqual([m1.refunds.count - m0.refunds.count, m1.refunds.total - m0.refunds.total], [1, lm], 'the branch manager: their branch only');
  assert.deepEqual([d1.by_payment, d1.total], [d0.by_payment, d0.total], 'a return changes neither the sales nor their payment split');
  assert.equal(d1.by_payment.cash + d1.by_payment.card, d1.total);
  const rows = (await call('GET', '/returns', O)).rows;
  assert.deepEqual(Object.keys(rows[0]).sort(), ['branch_id', 'by', 'invoice_no', 'items', 'no', 't', 'total'].sort());
  assert.deepEqual(rows.slice(0, 2).map((x) => [x.no, x.invoice_no, x.total, x.items, x.branch_id]), [[r2.return_no, s2.invoice_no, lm, [m], 'b2'], [r.return_no, s.invoice_no, la, [a], 'main']], 'newest first');
  assert.ok((await call('GET', '/returns', Mg)).rows.every((x) => x.branch_id === 'b2'), 'the manager sees their branch only');
  assert.ok((await call('GET', '/returns', Ac)).rows.every((x) => x.branch_id === 'main'), 'the accountant sees their branch only');
  assert.equal((await call('GET', '/returns', Sl)).s, 403, 'not the seller');
  assert.equal((await call('GET', '/returns?from=' + (Date.now() + 864e5), O)).rows.length, 0, 'by return time');
  assert.equal((await call('GET', '/returns?to=' + (Date.now() + 8 * 864e5), O)).rows.length, 0, 'seven days before to by default');
  assert.equal((await call('GET', '/returns?from=1&to=' + (Date.now() + 400 * 864e5), O)).rows.length, 0, 'a year at most');
  assert.deepEqual((await call('GET', '/returns?from=x', O)).s, 400);
});

test('both tables are append-only and exported', () => {
  assert.throws(() => db.prepare('UPDATE sale_returns SET total=0 WHERE store_id=?').run(store), /sale returns are immutable/);
  assert.throws(() => db.prepare('DELETE FROM sale_returns WHERE store_id=?').run(store), /sale returns are immutable/);
  assert.throws(() => db.prepare('UPDATE sale_return_lines SET total=0 WHERE store_id=?').run(store), /sale return lines are immutable/);
  assert.throws(() => db.prepare('DELETE FROM sale_return_lines WHERE store_id=?').run(store), /sale return lines are immutable/);
  assert.ok(SPEC.sale_returns && SPEC.sale_return_lines, 'exported');
});

test('PostgreSQL: the return under RLS, the index read, and two parallel returns of one piece', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    const op = (id, type, payload) => ({ op_id: id, type, t: Date.now(), payload });
    const s = await Ops.applyOp(ha, { store: 'S1', user: OWNER }, op('op-sr-pg-1', 'sale', { item_ids: ['i1', 'i2'], pay: 'cash', received: true }));
    assert.equal(s.status, 'applied', JSON.stringify(s));
    const r = await Ops.applyOp(ha, { store: 'S1', user: OWNER }, op('op-sr-pg-2', 'sale.return', { invoice_id: 'inv-op-sr-pg-1', item_ids: ['i1'] }));
    assert.deepEqual([r.status, r.return_no], ['applied', no('R', 1, 1)], JSON.stringify(r));
    assert.equal((await sql`SELECT status FROM items WHERE store_id = 'S1' AND id = 'i1'`)[0].status, 'جديد');
    const both = await Promise.all(['a', 'b'].map((x, i) => Ops.applyOp(i ? hb : ha, { store: 'S1', user: OWNER }, op('op-sr-pg-par-' + x, 'sale.return', { invoice_id: 'inv-op-sr-pg-1', item_ids: ['i2'] }))));
    assert.deepEqual(both.map((x) => x.status).sort(), ['applied', 'rejected'], JSON.stringify(both));
    assert.equal(both.find((x) => x.status === 'rejected').code, 'RETURNED');
    assert.equal(Number((await sql`SELECT COUNT(*) n FROM sale_return_lines WHERE store_id = 'S1' AND item_id = 'i2'`)[0].n), 1, 'one return of the piece');
    for (const q of ['UPDATE sale_returns SET total = 0', 'DELETE FROM sale_returns', 'UPDATE sale_return_lines SET total = 0', 'DELETE FROM sale_return_lines']) await assert.rejects(sql.unsafe(q), /immutable/, q);
    const plan = await sql.begin(async (tx) => { await tx`SET LOCAL enable_seqscan = off`; return (await tx`EXPLAIN SELECT no FROM sale_returns WHERE store_id = 'S1' AND invoice_id = 'inv-x'`).map((x) => x['QUERY PLAN']).join('\n'); });
    assert.match(plan, /ix_sale_returns_invoice/, plan);
    await sql.begin(async (tx) => {
      await tx`SET LOCAL ROLE dhahab_app`;
      await tx`SELECT set_config('app.store_id', 'S2', true)`;
      assert.equal((await tx`SELECT id FROM sale_returns`).length, 0, 'another store sees none');
    });
  });
});
