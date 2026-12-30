'use strict';
// INV.8 (docs/migration-plan.md «12. INV»; the owner's answers 21 and q4, 2026-12-30): the monthly or yearly register for the
// accountant, GET /reports/register, and recorded_at, when the server recorded each document. What it proves, on SQLite through the
// real HTTP paths, and the PostgreSQL half through applyOp on the migrated database:
//  1. a month or a year by Baghdad time: sales, scrap sheets and sale returns, ordered by sale time then number, each with its pieces
//     (no cost, no customer) and when the server recorded it, and the totals (net = sales less returns);
//  2. an offline sale stamped earlier than one already numbered: it comes first by sale time, its number after, its recorded_at later;
//  3. the refusals: neither or both of month and year, a month or a year not of the form;
//  4. who: the owner every branch, the accountant and the manager their branch, the seller not at all;
//  5. on PostgreSQL recorded_at is server time, written once.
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

const BG = 3 * 3600e3;
const ym = (t) => new Date(t + BG).toISOString().slice(0, 7);
let db, srv, base, store, O, Sl, Ac, Mg;
let n = 0;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function push(token, type, payload, t = Date.now()) {
  const op_id = `op-rg-${++n}-${Math.random().toString(36).slice(2, 8)}`;
  const res = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id, type, payload, t }] });
  assert.equal(res.s, 200);
  return { ...res.results[0], op_id };
}
let it = 0;
async function piece(token = O) {
  const id = `rg-item-${++it}`;
  const r = await push(token, 'item.add', { item: { id, name: 'قطعة ' + it, w: 4 + it, k: 21, origin: 'عراقي محلي', stamped: true } });
  assert.equal(r.status, 'applied', JSON.stringify(r));
  return id;
}
async function sale(ids, token = O, t) {
  const r = await push(token, 'sale', { item_ids: ids, pay: 'cash', received: true }, t);
  assert.equal(r.status, 'applied', JSON.stringify(r));
  return { ...r, id: 'inv-' + r.op_id };
}
const reg = (q, token = O) => call('GET', '/reports/register?' + q, token);

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const r = await call('POST', '/auth/register', null, { store_name: 'متجر السجل', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  store = r.store_id;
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

test('the month by Baghdad time: sales, scrap and returns by sale time, their pieces, recorded_at and the totals', async () => {
  const now = Date.now(), a = await piece(), b = await piece();
  const s = await sale([a, b]);
  const sc = await push(O, 'scrap.buy', { w: 2, k: 21, price: 111000, received: true });
  assert.equal(sc.status, 'applied', JSON.stringify(sc));
  const r = await push(O, 'sale.return', { invoice_id: s.id, item_ids: [a] });
  assert.equal(r.status, 'applied', JSON.stringify(r));
  const c = await piece(), s2 = await sale([c]);
  const g = await reg('month=' + ym(now));
  assert.equal(g.s, 200, JSON.stringify(g));
  assert.deepEqual(Object.keys(g).filter((k) => k !== 's').sort(), ['capped', 'from', 'period', 'rows', 'to', 'totals']);
  assert.equal(g.period, ym(now)); assert.equal(g.capped, false);
  assert.equal(new Date(g.from + BG).toISOString(), ym(now) + '-01T00:00:00.000Z', 'the first of the month at Baghdad midnight');
  const mine = g.rows.filter((x) => [s.invoice_no, sc.invoice_no, r.return_no, s2.invoice_no].includes(x.no));
  assert.deepEqual(mine.map((x) => x.kind), ['sale', 'scrap', 'return', 'sale'], 'by sale time, the return between the sales');
  assert.ok(g.rows.every((x, i) => !i || g.rows[i - 1].t <= x.t), 'the whole register by sale time');
  const scr = db.prepare('SELECT recorded_at FROM invoices WHERE store_id=? AND id=?').get(store, 'inv-' + sc.op_id);
  assert.ok(scr.recorded_at >= now && mine[1].recorded_at === scr.recorded_at, 'the scrap sheet recorded too');
  const inv = db.prepare('SELECT lines,total,recorded_at FROM invoices WHERE store_id=? AND id=?').get(store, s.id), lines = JSON.parse(inv.lines);
  assert.deepEqual(Object.keys(mine[0]).sort(), ['branch_id', 'by', 'invoice_no', 'kind', 'lines', 'no', 'pay', 'recorded_at', 't', 'total'].sort());
  assert.deepEqual(mine[0].lines, lines.map((l) => ({ name: l.item.name, w: l.item.w, k: l.item.k, origin: l.item.origin, total: l.total })), 'pieces without cost');
  assert.ok(!JSON.stringify(g).includes('cost') && !JSON.stringify(g).includes('customer'), 'no cost and no customer');
  assert.equal(mine[0].recorded_at, inv.recorded_at); assert.ok(inv.recorded_at >= now && inv.recorded_at <= Date.now(), 'server time');
  const rr = db.prepare('SELECT recorded_at FROM sale_returns WHERE store_id=? AND id=?').get(store, 'ret-' + r.op_id);
  assert.deepEqual([mine[2].invoice_no, mine[2].pay, mine[2].total, mine[2].recorded_at, mine[2].lines], [s.invoice_no, 'cash', r.total, rr.recorded_at, [mine[0].lines[0]]]);
  const sum = (k) => { const x = g.rows.filter((y) => y.kind === k); return { n: x.length, total: x.reduce((p, y) => p + y.total, 0) }; };
  assert.deepEqual(g.totals, { sales: sum('sale'), scrap: sum('scrap'), returns: sum('return'), net: sum('sale').total - sum('return').total });
  const y = await reg('year=' + ym(now).slice(0, 4));
  assert.equal(y.period, ym(now).slice(0, 4)); assert.ok(y.rows.length >= g.rows.length && mine.every((x) => y.rows.some((z) => z.no === x.no)), 'the year holds the month');
  assert.equal(new Date(y.from + BG).toISOString(), ym(now).slice(0, 4) + '-01-01T00:00:00.000Z');
  assert.equal(new Date(y.to + BG).toISOString(), (Number(ym(now).slice(0, 4)) + 1) + '-01-01T00:00:00.000Z');
  const other = await reg('month=2025-01');
  assert.equal(other.rows.length, 0); assert.deepEqual(other.totals, { sales: { n: 0, total: 0 }, scrap: { n: 0, total: 0 }, returns: { n: 0, total: 0 }, net: 0 });
});

test('an offline sale stamped earlier comes first by sale time, numbered after, recorded later; the same time by number', async () => {
  const a = await piece(), b = await piece(), t0 = Date.now() - 60e3;
  const first = await sale([a]);
  const late = await sale([b], O, t0);
  assert.ok(late.invoice_no > first.invoice_no, 'numbered after');
  const g = await reg('month=' + ym(Date.now()));
  const i = (no) => g.rows.findIndex((x) => x.no === no);
  if (ym(t0) === ym(Date.now())) assert.ok(i(late.invoice_no) < i(first.invoice_no), 'first by sale time');
  const r = g.rows.find((x) => x.no === late.invoice_no), f = g.rows.find((x) => x.no === first.invoice_no);
  assert.ok(r.t < f.t && r.recorded_at >= f.recorded_at, 'stamped earlier, recorded later');
  const c = await piece(), same = Date.now() - 30e3, s3 = await sale([c], O, same);
  const rt = await push(O, 'sale.return', { invoice_id: s3.id, item_ids: [c] }, same);
  assert.equal(rt.status, 'applied', JSON.stringify(rt));
  const g2 = await reg('month=' + ym(Date.now())), at = (no) => g2.rows.findIndex((x) => x.no === no);
  if (ym(same) === ym(Date.now())) assert.equal(at(rt.return_no), at(s3.invoice_no) - 1, 'the same sale time: by number, R before S');
});

test('the refusals: neither or both, and a month or a year not of the form', async () => {
  for (const [q, m] of [['', 'اختر شهراً أو سنة'], ['month=2026-12&year=2026', 'اختر شهراً أو سنة'], ['month=', 'اختر شهراً أو سنة'],
    ['month=2026-13', 'شهر غير صالح'], ['month=2026-1', 'شهر غير صالح'], ['month=1999-12', 'شهر غير صالح'], ['month=x', 'شهر غير صالح'],
    ['year=26', 'سنة غير صالحة'], ['year=2026-01', 'سنة غير صالحة'], ['year=1999', 'سنة غير صالحة']]) {
    const r = await reg(q);
    assert.deepEqual([r.s, r.error, r.message], [400, 'INVALID', m], q);
  }
  assert.equal((await reg('month=2026-01')).s, 200); assert.equal((await reg('year=2099')).s, 200);
});

test('who: the owner every branch, the accountant and the manager their branch, the seller not at all', async () => {
  const p = await piece(Mg), s = await sale([p], Mg), a = await piece(), m = await sale([a]);
  const rows = async (tk) => (await reg('month=' + ym(Date.now()), tk)).rows;
  const o = await rows(O);
  assert.ok(o.some((x) => x.no === s.invoice_no) && o.some((x) => x.no === m.invoice_no), 'the owner: both branches');
  const mg = await rows(Mg), ac = await rows(Ac);
  assert.ok(mg.length && mg.every((x) => x.branch_id === 'b2') && mg.some((x) => x.no === s.invoice_no), 'the manager: their branch');
  assert.ok(ac.length && ac.every((x) => x.branch_id === 'main') && !ac.some((x) => x.no === s.invoice_no), 'the accountant: their branch');
  assert.equal((await reg('month=' + ym(Date.now()), Sl)).s, 403, 'not the seller');
});

test('PostgreSQL: recorded_at is server time, written once', async () => {
  await withDb(async ({ ha, sql }) => {
    const t0 = Date.now(), op = (id, type, payload, t) => ({ op_id: id, type, t, payload });
    const s = await Ops.applyOp(ha, { store: 'S1', user: OWNER }, op('op-rg-pg-1', 'sale', { item_ids: ['i1', 'i2'], pay: 'cash', received: true }, t0 - 3600e3));
    assert.equal(s.status, 'applied', JSON.stringify(s));
    const r = await Ops.applyOp(ha, { store: 'S1', user: OWNER }, op('op-rg-pg-2', 'sale.return', { invoice_id: 'inv-op-rg-pg-1', item_ids: ['i1'] }, t0 - 1800e3));
    assert.equal(r.status, 'applied', JSON.stringify(r));
    const [i] = await sql`SELECT t, recorded_at FROM invoices WHERE store_id = 'S1' AND id = 'inv-op-rg-pg-1'`;
    const [x] = await sql`SELECT t, recorded_at FROM sale_returns WHERE store_id = 'S1' AND id = 'ret-op-rg-pg-2'`;
    for (const v of [i, x]) { assert.ok(Number(v.recorded_at) >= t0 && Number(v.recorded_at) <= Date.now(), 'server time'); assert.ok(Number(v.t) < t0, 'the operation time stays the device\'s'); }
    await assert.rejects(sql`UPDATE invoices SET recorded_at = 1 WHERE store_id = 'S1'`, /immutable/);
    await assert.rejects(sql`UPDATE sale_returns SET recorded_at = 1 WHERE store_id = 'S1'`, /immutable/);
  });
});
