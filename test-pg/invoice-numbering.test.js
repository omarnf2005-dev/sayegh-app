'use strict';
// INV.2 (docs/migration-plan.md «12. INV»; the owner's answer to q1 of 2026-12-30): the sale and scrap numbers per kind, branch and
// Baghdad year, «S-1-2027-00001» and «KS-1-2027-00001». What it proves, on SQLite through the real HTTP paths, and the PostgreSQL half
// through applyOp on the migrated database:
//  1. the shape, and one counter per kind: sales and scrap purchases count apart, each from 00001, and stores.seq (W and P) stays still;
//  2. the branch number: the main branch is 1, a new branch takes the next number when it is made and keeps it when renamed, a branch
//     from before the migration takes the next number at its first invoice, and each branch counts from 00001;
//  3. the year is the invoice time's year in Baghdad (UTC+3), a counter of its own;
//  4. a rejected operation leaves no gap and touches no counter;
//  5. on PostgreSQL the same numbers under RLS, a counter row is never deleted, the key read uses the primary key, and two parallel
//     purchases from two servers take two consecutive numbers.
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

const YEAR = (t) => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Baghdad', year: 'numeric' }).format(t));
let db, srv, base, O, store;
let n = 0;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function push(type, payload, t = Date.now()) {
  const op_id = `op-in-${++n}-${Math.random().toString(36).slice(2, 8)}`;
  const res = await call('POST', '/sync/push', O, { device: 'd', ops: [{ op_id, type, payload, t }] });
  assert.equal(res.s, 200);
  return { ...res.results[0], op_id };
}
let it = 0;
async function piece(branch) {
  const id = `in-item-${++it}`;
  const r = await push('item.add', { item: { id, name: 'خاتم ' + it, w: 4.5, k: 21, origin: 'عراقي محلي', stamped: true }, ...(branch ? { branch } : {}) });
  assert.equal(r.status, 'applied', JSON.stringify(r));
  return id;
}
const sale = async (branch) => { const r = await push('sale', { item_id: await piece(branch), pay: 'cash', received: true }); assert.equal(r.status, 'applied', JSON.stringify(r)); return r.invoice_no; };
const scrap = async (extra = {}, t) => { const r = await push('scrap.buy', { w: 2, k: 21, price: 100000, received: true, ...extra }, t); return r; };
const no = (kind, b, y, i) => `${kind}-${b}-${y}-${String(i).padStart(5, '0')}`;
const seq = () => db.prepare('SELECT seq FROM stores WHERE id=?').get(store).seq;
const bno = (id) => db.prepare('SELECT no FROM branches WHERE store_id=? AND id=?').get(store, id).no;

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الترقيم', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  store = reg.store_id;
  O = (await call('POST', '/auth/login', null, { store_id: store, name: 'مالك', password: 'password-1' })).token;
  assert.equal((await push('price.set', { prices: { 18: 98000, 21: 121500, 24: 141000 } })).status, 'applied');
});
after(() => srv.close());

test('the shape, one counter per kind, and stores.seq stays still', async () => {
  const y = YEAR(Date.now()), s0 = seq();
  assert.equal(await sale(), no('S', 1, y, 1));
  const k = await scrap();
  assert.equal(k.status, 'applied', JSON.stringify(k));
  assert.equal(k.invoice_no, no('KS', 1, y, 1), 'the scrap purchases count apart');
  assert.equal(await sale(), no('S', 1, y, 2));
  assert.equal(seq(), s0, 'W and P stay on stores.seq, untouched by sales and purchases');
  assert.equal(bno('main'), null, 'the main branch is 1 with no stored number');
  assert.equal(db.prepare("SELECT barcode FROM items WHERE id=?").get('ks-' + k.op_id).barcode, 'KS' + k.invoice_no.slice(3), 'the scrap piece barcode follows its number as before');
});

test('the branch number: made in order, kept on rename, given to an older branch at its first invoice', async () => {
  const y = YEAR(Date.now());
  for (const [id, name] of [['b2', 'الكرادة'], ['b3', 'المنصور']]) assert.equal((await push('branch.set', { id, name })).status, 'applied');
  assert.deepEqual([bno('b2'), bno('b3')], [2, 3]);
  assert.equal((await push('branch.set', { id: 'b2', name: 'الكرادة الجديدة' })).status, 'applied');
  assert.equal(bno('b2'), 2, 'kept on rename');
  assert.equal((await push('branch.set', { id: 'main', name: 'الرئيسي' })).status, 'applied');
  assert.equal(bno('main'), null, 'the main branch takes no stored number');
  assert.equal((await scrap({ branch: 'b3' })).invoice_no, no('KS', 3, y, 1), 'each branch counts from 00001');
  assert.equal(await sale('b2'), no('S', 2, y, 1));
  assert.equal(await sale('b2'), no('S', 2, y, 2));
  db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('old',?,'فرع قديم',1)").run(store); // as before the migration
  assert.equal(bno('old'), null);
  assert.equal((await scrap({ branch: 'old' })).invoice_no, no('KS', 4, y, 1), 'the next number at its first invoice');
  assert.equal(bno('old'), 4);
  assert.equal((await push('branch.set', { id: 'b5', name: 'الأعظمية' })).status, 'applied');
  assert.equal(bno('b5'), 5, 'after the largest number');
  assert.throws(() => db.prepare("UPDATE branches SET no=2 WHERE store_id=? AND id='b5'").run(store), /UNIQUE/, 'one number to one branch');
});

test('the year is the invoice time\'s year in Baghdad, with a counter of its own', async () => {
  const before = Date.UTC(2025, 11, 31, 20, 59, 59), at = Date.UTC(2025, 11, 31, 21, 0, 0); // 23:59:59 and 00:00 in Baghdad
  assert.equal((await scrap({}, before)).invoice_no, no('KS', 1, 2025, 1));
  assert.equal((await scrap({}, at)).invoice_no, no('KS', 1, 2026, YEAR(Date.now()) === 2026 ? 2 : 1), 'Baghdad has turned the year');
  assert.equal((await scrap({}, before - 1000)).invoice_no, no('KS', 1, 2025, 2), 'the old year keeps counting on its own');
});

test('a rejected operation leaves no gap and touches no counter', async () => {
  const y = YEAR(Date.now()), all = () => JSON.stringify(db.prepare('SELECT * FROM doc_counters WHERE store_id=? ORDER BY branch_id,kind,year').all(store));
  db.prepare('UPDATE stores SET aml_enforce=1 WHERE id=?').run(store);
  const was = all(), big = await scrap({ w: 100, k: 24, price: 100000, branch: 'b3' });
  assert.equal(big.status, 'rejected');
  assert.equal(all(), was, 'no counter moved');
  assert.equal((await scrap({ branch: 'b3' })).invoice_no, no('KS', 3, y, 2), 'the next number follows the last one');
  db.prepare('UPDATE stores SET aml_enforce=0 WHERE id=?').run(store);
  assert.throws(() => db.prepare('DELETE FROM doc_counters WHERE store_id=?').run(store), /never deleted/);
});

test('PostgreSQL: the numbers under RLS, never deleted, the primary key read, and two parallel purchases', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    const y = YEAR(Date.now()), op = (id, type, payload) => ({ op_id: id, type, t: Date.now(), payload });
    const s = await Ops.applyOp(ha, { store: 'S1', user: OWNER }, op('op-in-pg-1', 'sale', { item_id: 'i1', pay: 'cash', received: true }));
    assert.equal(s.invoice_no, no('S', 1, y, 1), JSON.stringify(s));
    const k = await Ops.applyOp(ha, { store: 'S1', user: OWNER }, op('op-in-pg-2', 'scrap.buy', { w: 2, k: 21, price: 100000, received: true, branch: 'b2' }));
    assert.equal(k.invoice_no, no('KS', 2, y, 1), 'the fixture branch from before the migration takes 2');
    assert.equal(Number((await sql`SELECT no FROM branches WHERE store_id = 'S1' AND id = 'b2'`)[0].no), 2);
    const t = await Ops.applyOp(hb, { store: 'S2', user: OWNER }, op('op-in-pg-3', 'sale', { item_id: 'i1', pay: 'cash', received: true }));
    assert.equal(t.invoice_no, no('S', 1, y, 1), 'another store counts on its own');
    const both = await Promise.all(['a', 'b'].map((x, i) => Ops.applyOp(i ? hb : ha, { store: 'S1', user: OWNER }, op('op-in-pg-par-' + x, 'scrap.buy', { w: 2, k: 21, price: 100000, received: true }))));
    assert.deepEqual(both.map((r) => r.invoice_no).sort(), [no('KS', 1, y, 1), no('KS', 1, y, 2)], 'two consecutive numbers, none twice');
    await assert.rejects(sql`DELETE FROM doc_counters WHERE store_id = 'S1'`, /never deleted/);
    const plan = await sql.begin(async (tx) => { await tx`SET LOCAL enable_seqscan = off`; return (await tx`EXPLAIN SELECT n FROM doc_counters WHERE store_id = 'S1' AND branch_id = 'main' AND kind = 'S' AND year = 2027`).map((r) => r['QUERY PLAN']).join('\n'); });
    assert.match(plan, /doc_counters_pkey/, plan);
    await sql.begin(async (tx) => {
      await tx`SET LOCAL ROLE dhahab_app`;
      await tx`SELECT set_config('app.store_id', 'S1', true)`;
      const rows = await tx`SELECT store_id FROM doc_counters`;
      assert.ok(rows.length > 0 && rows.every((r) => r.store_id === 'S1'), 'its own store only');
    });
  });
});
