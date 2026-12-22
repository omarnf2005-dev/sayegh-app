'use strict';
// M1.2b batch 4, PR 4.1 (decision 19, (س5)): `sale` and `scrap.buy` write one invoice_lines row per line inside the invoice's own
// transaction, next to invoices.lines (which stays the source for reads in batch 4). Separate from `npm test` (the 412 stay
// untouched). Needs DATABASE_URL; the last test runs on SQLite (db.js) and needs no server, but lives here with the others.
// Production code runs as is: applyOp gets a handle bound (bindClient) to a PostgreSQL adapter client. What it proves:
//  1. a sale of two items and a scrap purchase give rows that match invoices.lines line by line: order, item, weight and karat
//     (detail.item), gold price and its time, wage and its override, cost, metal, wage, stamp and total, and the line totals add up
//     to the invoice total; a fractional scrap gram price (N22, an open owner decision) is not rounded: gp is NULL and the exact
//     value is in detail.gp;
//  2. a technical error after the lines were written rolls the lines back with the invoice (nothing stored in ops), and a retry
//     with the same op_id writes them once;
//  3. the composite foreign keys: a line of one store cannot point at another store's invoice or item, and the same op_id in two
//     stores gives two invoices with the same id, each with its own lines;
//  4. the same on SQLite: the db.js table exists and the sale writes the same rows.
// Mutations checked by hand for this PR are listed in its description.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const O = require('../ops');
const { clientOf } = require('../lib/db/client-of.ts');
const { withStore } = require('../lib/db/store-context.ts');
const { caught, ctx, withDb, wrapClient, count } = require('./lib/ops-pg.js');

const T = 1_700_000_000_000;
const sale = (opId, ids, extra = {}) => ({ op_id: opId, type: 'sale', t: T, payload: { item_ids: ids, pay: 'cash', received: true, ...extra } });
const scrap = (opId, w, price) => ({ op_id: opId, type: 'scrap.buy', t: T, payload: { w, k: 21, price, pay: 'cash', received: true } });
const n = (v) => (v === null || v === undefined ? null : Number(v)); // BIGINT comes back as a string from Postgres.js

/** The invoice and its lines as plain values, the same for both databases. */
async function invoiceAndLines(c, store, id) {
  return withStore(store, async () => ({ // read in the store's context: the PostgreSQL adapter refuses store data without one (PR 4.10)
    inv: await c.one('SELECT id, total, lines FROM invoices WHERE store_id=? AND id=?', [store, id]),
    rows: await c.all('SELECT * FROM invoice_lines WHERE store_id=? AND invoice_id=? ORDER BY line_no', [store, id]),
  }));
}

/** Every row equals the JSON line at the same place; the totals add up to the invoice total. */
function sameAsJson({ inv, rows }) {
  const lines = JSON.parse(inv.lines);
  assert.equal(rows.length, lines.length, 'one row per line');
  rows.forEach((r, i) => {
    const l = lines[i], d = JSON.parse(r.detail);
    assert.equal(n(r.line_no), i + 1);
    assert.equal(r.item_id, l.item.id);
    assert.deepEqual(d.item, l.item, 'detail.item is the snapshot of the item in invoices.lines');
    assert.equal(d.item.w, l.item.w, 'weight');
    assert.equal(d.item.k, l.item.k, 'karat');
    for (const k of ['gp', 'gp_t', 'fee', 'cost']) {
      if (l[k] === undefined || l[k] === null) assert.equal(r[k], null, k);
      else if (Number.isSafeInteger(l[k])) assert.equal(n(r[k]), l[k], k);
      else { assert.equal(r[k], null, `${k}: not an integer, so not in the BIGINT column`); assert.equal(d[k], l[k], `${k}: exact value kept in detail`); }
    }
    assert.equal(r.wage_override === null ? null : n(r.wage_override), l.wage_override === undefined ? null : (l.wage_override ? 1 : 0), 'wage_override');
    for (const k of ['metal', 'wage', 'stamp', 'total']) assert.equal(n(r[k]), l[k], k);
  });
  assert.equal(rows.reduce((a, r) => a + n(r.total), 0), n(inv.total), 'the line totals add up to the invoice total');
}

test('sale and scrap.buy write one invoice_lines row per line, equal to invoices.lines; a fractional scrap price is kept exact in detail', async () => {
  await withDb(async ({ a, ha, sql }) => {
    await sql`UPDATE items SET cost=${JSON.stringify({ metal: 150000, total: 152500 })} WHERE store_id='S1' AND id='i2'`;
    const r = await O.applyOp(ha, ctx(), sale('op-il-1', ['i1', 'i2'], { wage_overrides: { i1: 7000 } }));
    assert.equal(r.status, 'applied', JSON.stringify(r));
    const s = await invoiceAndLines(a, 'S1', 'inv-op-il-1');
    sameAsJson(s);
    assert.equal(s.rows.length, 2);
    assert.equal(n(s.rows[0].wage_override), 1);
    assert.equal(n(s.rows[0].fee), 7000);
    assert.equal(n(s.rows[1].wage_override), 0);
    assert.equal(s.rows[0].cost, null, 'no cost recorded for i1');
    assert.equal(n(s.rows[1].cost), 152500);
    assert.equal(n(s.rows[0].gp), 100000);
    assert.equal(n(s.rows[0].gp_t), 1);

    const k = await O.applyOp(ha, ctx(), scrap('op-il-2', 3.5, 90000.5));
    assert.equal(k.status, 'applied', JSON.stringify(k));
    const ks = await invoiceAndLines(a, 'S1', 'inv-op-il-2');
    sameAsJson(ks);
    assert.equal(ks.rows.length, 1);
    assert.equal(ks.rows[0].item_id, 'ks-op-il-2', 'the line points at the scrap item the purchase created');
    assert.equal(ks.rows[0].gp, null);
    assert.equal(JSON.parse(ks.rows[0].detail).gp, 90000.5);
    assert.equal(n(ks.rows[0].total), Math.round(3.5 * 90000.5));
    for (const c of ['gp_t', 'fee', 'cost', 'wage_override']) assert.equal(ks.rows[0][c], null, c);

    const ki = await O.applyOp(ha, ctx(), scrap('op-il-3', 2, 90000));
    assert.equal(ki.status, 'applied');
    const kis = await invoiceAndLines(a, 'S1', 'inv-op-il-3');
    sameAsJson(kis);
    assert.equal(n(kis.rows[0].gp), 90000, 'an integer scrap price is in the column');
    assert.equal(JSON.parse(kis.rows[0].detail).gp, undefined);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM invoice_lines WHERE store_id='S1'"), 4);
  });
});

test('a technical error after the lines were written rolls them back with the invoice; the same op_id then writes them once', async () => {
  await withDb(async ({ a, ha, sql }) => {
    let lineWritten = false;
    let fail = true;
    // Fails the change-feed insert that follows the lines inside the sale's transaction (a technical error, not a Reject).
    const failing = wrapClient(a, (t) => {
      const run = t.run;
      t.run = async (q, p) => {
        if (/^INSERT INTO invoice_lines/.test(q)) lineWritten = true;
        if (fail && lineWritten && /^INSERT INTO changes/.test(q)) { const e = new Error('simulated technical failure'); e.code = '08006'; throw e; }
        return run.call(t, q, p);
      };
      return t;
    });
    const hf = {};
    require('../lib/db/client-of.ts').bindClient(hf, failing);
    const e = await caught(O.applyOp(hf, ctx(), sale('op-il-rb', ['i3'])));
    assert.match(e.message, /simulated technical failure/);
    assert.equal(lineWritten, true, 'the lines were written before the failure');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM invoice_lines WHERE store_id='S1'"), 0, 'lines rolled back');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM invoices WHERE store_id='S1'"), 0, 'invoice rolled back');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM ops WHERE store_id='S1'"), 0, 'a technical error is not stored (decision 18)');
    assert.equal((await sql`SELECT status FROM items WHERE store_id='S1' AND id='i3'`)[0].status, 'جديد');

    fail = false;
    const r = await O.applyOp(ha, ctx(), sale('op-il-rb', ['i3']));
    assert.equal(r.status, 'applied', JSON.stringify(r));
    sameAsJson(await invoiceAndLines(a, 'S1', 'inv-op-il-rb'));
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM invoice_lines WHERE store_id='S1'"), 1);
  });
});

test('composite foreign keys: no line for another store\'s invoice or item; the same op_id in two stores gives each store its own lines', async () => {
  await withDb(async ({ a, ha, hb, sql }) => {
    const r1 = await O.applyOp(ha, ctx('S1'), sale('op-il-same', ['i1']));
    const r2 = await O.applyOp(hb, ctx('S2'), sale('op-il-same', ['i1', 'i2']));
    assert.equal(r1.status, 'applied');
    assert.equal(r2.status, 'applied');
    const s1 = await invoiceAndLines(a, 'S1', 'inv-op-il-same');
    const s2 = await invoiceAndLines(a, 'S2', 'inv-op-il-same');
    sameAsJson(s1);
    sameAsJson(s2);
    assert.deepEqual([s1.rows.length, s2.rows.length], [1, 2]);

    const insert = (store, inv, item, no) => sql.unsafe(
      'INSERT INTO invoice_lines(invoice_id,line_no,store_id,item_id,metal,wage,stamp,total) VALUES($1,$2,$3,$4,0,0,0,0)', [inv, no, store, item]);
    await sql`INSERT INTO items (id, store_id, name, w, k, origin, updated_at) VALUES ('only-s1', 'S1', 'قطعة', 2, 21, 'عراقي', 1)`;
    const e1 = await caught(insert('S2', 'inv-op-il-1-missing', 'i3', 9)); // no such invoice anywhere
    assert.equal(e1.code, '23503');
    await O.applyOp(ha, ctx('S1'), sale('op-il-only1', ['i3']));
    const e2 = await caught(insert('S2', 'inv-op-il-only1', 'i3', 9)); // S1's invoice, written as S2
    assert.equal(e2.code, '23503', 'a line cannot belong to another store\'s invoice');
    const e3 = await caught(insert('S2', 'inv-op-il-same', 'only-s1', 9)); // S2's invoice, S1's item
    assert.equal(e3.code, '23503', 'a line cannot point at another store\'s item');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM invoice_lines WHERE store_id='S2'"), 2);
  });
});

test('SQLite (db.js): invoice_lines is in the schema and the sale writes the same rows', async () => {
  const db = await require('../db.js').open(':memory:');
  for (const s of ['S1', 'S2']) db.prepare("INSERT INTO stores(id,name,created_at) VALUES(?,?,1)").run(s, 'محل ' + s);
  await require('../billing').bootstrap(db); // a partner subscription for each new store, so guardOp lets the writes through
  for (const s of ['S1', 'S2']) {
    db.prepare("INSERT INTO price_history(store_id,t,k,price,by) VALUES(?,1,21,100000,'م')").run(s);
    db.prepare("INSERT INTO origins(store_id,name) VALUES(?,'عراقي') ON CONFLICT DO NOTHING").run(s);
  }
  db.prepare("INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES('i1','S1','قطعة',2,21,'عراقي',1),('i2','S1','قطعة',3,21,'عراقي',1)").run();
  const r = await O.applyOp(db, ctx('S1'), sale('op-il-lite', ['i1', 'i2'], { wage_overrides: { i2: 5000 } }));
  assert.equal(r.status, 'applied', JSON.stringify(r));
  sameAsJson(await invoiceAndLines(clientOf(db), 'S1', 'inv-op-il-lite'));
  const k = await O.applyOp(db, ctx('S1'), scrap('op-il-lite-k', 1.5, 85000.25));
  assert.equal(k.status, 'applied', JSON.stringify(k));
  const ks = await invoiceAndLines(clientOf(db), 'S1', 'inv-op-il-lite-k');
  sameAsJson(ks);
  assert.equal(JSON.parse(ks.rows[0].detail).gp, 85000.25);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoice_lines').get().n, 3);
});
