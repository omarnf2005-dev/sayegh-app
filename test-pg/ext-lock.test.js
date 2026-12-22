'use strict';
// M1.2b step 3b, PR 4: the WHERE guards of ext.js (decision 31-b, L6) on a real PostgreSQL 16 server with the migrated
// baseline, through applyOp (which takes the store lock first since PR 3). Separate from `npm test` (the 412 stay untouched).
// Needs DATABASE_URL. Helpers in ./lib/ops-pg.js (shared with ops-lock.test.js). What it proves:
//  1. two parallel receipts of the same work order from two "servers": one is applied, the other gets the same NOT_FOUND
//     rejection as the check, and only one set of received items exists;
//  2. the same for two parallel closing receipts of one purchase order;
//  3. each of the five guards (item.transfer, workorder.create, workorder.status, workorder.receive, po.receive) catches a
//     stale check on its own, with the lock out of the picture: the same rejection as the check, and no write survives.
// Mutations checked by hand for this PR are listed in its description (removing each guard fails its case in 3).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { bindClient } = require('../lib/db/client-of.ts');
const O = require('../ops');
const { ctx, withDb, count, stale } = require('./lib/ops-pg.js');

const T = 1_700_000_000_000;
const op = (op_id, type, payload) => ({ op_id, type, t: T, payload });
const woCreate = (id, ids) => op('op-' + id, 'workorder.create', { id, workshop_id: 'W1', due: '2026-12-31', item_ids: ids, w_expected: 1.9 });
const woReceive = (opId, id, itemId) => op(opId, 'workorder.receive', { id, fee: 1000, items: [{ id: itemId, name: 'خاتم', w: 1.9, k: 21, origin: 'عراقي' }] });
const poCreate = (id) => op('op-' + id, 'po.create', { id, supplier_id: 'SP1', currency: 'IQD', due: '2026-12-31', lines: [{ w: 10, k: 21, origin: 'عراقي', price: 90000 }] });
const poReceive = (opId, id, itemId) => op(opId, 'po.receive', { po_id: id, close: true, items: [{ id: itemId, line: 0, name: 'سوار', w: 10, k: 21, origin: 'عراقي', stamped: true }] });
const rej = (r) => ({ status: r.status, code: r.code, message: r.message });
const one = async (sql, q) => (await sql.unsafe(q))[0];

test('two parallel receipts of the same work order from two servers: one applied, the other NOT_FOUND, one set of items', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    assert.equal((await O.applyOp(ha, ctx(), woCreate('wo-0001', ['i1']))).status, 'applied');
    const rs = await Promise.all([O.applyOp(ha, ctx(), woReceive('op-rcv-a', 'wo-0001', 'rcv-a01')), O.applyOp(hb, ctx(), woReceive('op-rcv-b', 'wo-0001', 'rcv-b01'))]);
    assert.deepEqual(rs.map((r) => r.status).sort(), ['applied', 'rejected'], JSON.stringify(rs));
    assert.deepEqual(rej(rs.find((r) => r.status === 'rejected')), { status: 'rejected', code: 'NOT_FOUND', message: 'أمر الشغل غير موجود أو مُستلَم سابقاً' });
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM items WHERE store_id='S1' AND id IN ('rcv-a01','rcv-b01')"), 1);
    assert.equal((await one(sql, "SELECT status FROM work_orders WHERE store_id='S1' AND id='wo-0001'")).status, 'received');
    assert.equal((await one(sql, "SELECT status FROM items WHERE store_id='S1' AND id='i1'")).status, 'مُسلَّمة');
    assert.equal((await O.verifyAudit(ha, 'S1')).ok, true);
  });
});

test('two parallel closing receipts of one purchase order from two servers: one applied, the other NOT_FOUND, one receipt', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    assert.equal((await O.applyOp(ha, ctx(), poCreate('po-0001'))).status, 'applied');
    const rs = await Promise.all([O.applyOp(ha, ctx(), poReceive('op-po-a', 'po-0001', 'pur-a01')), O.applyOp(hb, ctx(), poReceive('op-po-b', 'po-0001', 'pur-b01'))]);
    assert.deepEqual(rs.map((r) => r.status).sort(), ['applied', 'rejected'], JSON.stringify(rs));
    assert.deepEqual(rej(rs.find((r) => r.status === 'rejected')), { status: 'rejected', code: 'NOT_FOUND', message: 'أمر الشراء غير موجود أو مُغلَق' });
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM items WHERE store_id='S1' AND id IN ('pur-a01','pur-b01')"), 1);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM po_receipts WHERE store_id='S1' AND po_id='po-0001'"), 1);
    assert.equal((await O.verifyAudit(ha, 'S1')).ok, true);
  });
});

// Guards: feed the handler a stale row for its check (as if another writer changed the row after the check, which the lock now
// prevents), and show that the guard alone gives the check's own rejection and that no write of the handler survives.
const staleItem = (ids) => (q, p, row) => (row && /^SELECT \* FROM items WHERE id=\? AND store_id=\?$/.test(q) && ids.includes(p[0]) ? { ...row, status: 'جديد' } : row);

test('guard item.transfer: a stale "new" read of a sold item is rejected ITEM_UNAVAILABLE and the item stays in its branch', async () => {
  await withDb(async ({ a, sql }) => {
    await sql`UPDATE items SET status='مباع' WHERE store_id='S1' AND id='i1'`;
    const h = {};
    bindClient(h, stale(a, staleItem(['i1'])));
    const r = await O.applyOp(h, ctx(), op('op-g-tr', 'item.transfer', { item_id: 'i1', to: 'b2' }));
    assert.deepEqual(rej(r), { status: 'rejected', code: 'ITEM_UNAVAILABLE', message: 'تُنقل القطع الجديدة والكسر فقط' });
    assert.equal((await one(sql, "SELECT branch_id FROM items WHERE store_id='S1' AND id='i1'")).branch_id, 'main');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM changes WHERE store_id='S1'"), 0);
  });
});

test('guard workorder.create: a stale "new" read of a sold item is rejected ITEM_UNAVAILABLE; no order, number or item change survives', async () => {
  await withDb(async ({ a, sql }) => {
    await sql`UPDATE items SET status='مباع' WHERE store_id='S1' AND id='i2'`;
    const h = {};
    bindClient(h, stale(a, staleItem(['i2'])));
    const r = await O.applyOp(h, ctx(), woCreate('wo-0002', ['i1', 'i2']));
    assert.deepEqual(rej(r), { status: 'rejected', code: 'ITEM_UNAVAILABLE', message: 'تُرسل القطع الجديدة والكسر فقط' });
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM work_orders WHERE store_id='S1'"), 0);
    assert.equal((await one(sql, "SELECT seq FROM stores WHERE id='S1'")).seq, '0');
    assert.equal((await one(sql, "SELECT status FROM items WHERE store_id='S1' AND id='i1'")).status, 'جديد'); // sent first, rolled back
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM changes WHERE store_id='S1'"), 0);
  });
});

test('guard workorder.status: a stale "not received" read is rejected NOT_FOUND and the order stays received', async () => {
  await withDb(async ({ a, ha, sql }) => {
    assert.equal((await O.applyOp(ha, ctx(), woCreate('wo-0001', ['i1']))).status, 'applied');
    await sql`UPDATE work_orders SET status='received' WHERE store_id='S1' AND id='wo-0001'`;
    const h = {};
    bindClient(h, stale(a, (q, p, row) => (/^SELECT \* FROM work_orders WHERE id=\? AND store_id=\? AND status!='received'$/.test(q) ? { id: 'wo-0001', no: 'W-00001', status: 'open' } : row)));
    const r = await O.applyOp(h, ctx(), op('op-g-ws', 'workorder.status', { id: 'wo-0001', status: 'ready' }));
    assert.deepEqual(rej(r), { status: 'rejected', code: 'NOT_FOUND', message: 'أمر الشغل غير موجود أو مُستلَم' });
    assert.equal((await one(sql, "SELECT status FROM work_orders WHERE store_id='S1' AND id='wo-0001'")).status, 'received');
  });
});

test('guard workorder.receive: a stale "open" read of a received order is rejected NOT_FOUND; no received item survives', async () => {
  await withDb(async ({ a, ha, sql }) => {
    assert.equal((await O.applyOp(ha, ctx(), woCreate('wo-0001', ['i1']))).status, 'applied');
    await sql`UPDATE work_orders SET status='received' WHERE store_id='S1' AND id='wo-0001'`;
    const before = await count(sql, "SELECT COUNT(*) n FROM changes WHERE store_id='S1'");
    const h = {};
    bindClient(h, stale(a, (q, p, row) => (row && /^SELECT \* FROM work_orders WHERE id=\? AND store_id=\?$/.test(q) ? { ...row, status: 'open' } : row)));
    const r = await O.applyOp(h, ctx(), woReceive('op-g-wr', 'wo-0001', 'rcv-g01'));
    assert.deepEqual(rej(r), { status: 'rejected', code: 'NOT_FOUND', message: 'أمر الشغل غير موجود أو مُستلَم سابقاً' });
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM items WHERE store_id='S1' AND id='rcv-g01'"), 0);
    assert.equal((await one(sql, "SELECT status FROM items WHERE store_id='S1' AND id='i1'")).status, 'عند الورشة'); // not consumed
    assert.equal((await one(sql, "SELECT received_t FROM work_orders WHERE store_id='S1' AND id='wo-0001'")).received_t, null);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM changes WHERE store_id='S1'"), before);
  });
});

test('guard po.receive: a stale "open" read of a closed purchase order is rejected NOT_FOUND; no item or receipt survives', async () => {
  await withDb(async ({ a, ha, sql }) => {
    assert.equal((await O.applyOp(ha, ctx(), poCreate('po-0001'))).status, 'applied');
    await sql`UPDATE purchase_orders SET status='received' WHERE store_id='S1' AND id='po-0001'`;
    const h = {};
    bindClient(h, stale(a, (q, p, row) => (row && /^SELECT \* FROM purchase_orders WHERE id=\? AND store_id=\?$/.test(q) ? { ...row, status: 'open' } : row)));
    const r = await O.applyOp(h, ctx(), poReceive('op-g-po', 'po-0001', 'pur-g01'));
    assert.deepEqual(rej(r), { status: 'rejected', code: 'NOT_FOUND', message: 'أمر الشراء غير موجود أو مُغلَق' });
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM items WHERE store_id='S1' AND id='pur-g01'"), 0);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM po_receipts WHERE store_id='S1'"), 0);
  });
});
