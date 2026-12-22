'use strict';
// M1.2b batch 4, PR 4.2: op_id idempotency on PostgreSQL (decisions 18 and 25, rule L7). No production change: these tests pin the
// behaviour of applyOp as it is. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL. What it proves:
//  1. a real database error raised inside the handler, after it has already written (a deadlock 40P01 raised by a trigger on the
//     invoice insert, and a lock_timeout 55P03 on an item row another server holds) reaches the caller as is: nothing in ops, no
//     audit row, no invoice, no line, the item unsold; the same op_id sent again is applied once, and the audit chain is valid;
//  2. a business rejection (Reject) and a conflict are stored in ops: the same op_id sent again returns the stored result with
//     duplicate, even after the cause is gone, and writes no second audit or conflict row;
//  3. an invalid op_id is rejected and not stored, so sending it again is rejected again (not a duplicate);
//  4. the same op_id in two stores gives two operations, each with its own ops row, invoice and duplicate answer.
// ops-lock.test.js already covers lock_timeout on the store lock itself (before the handler); this file covers the handler.
// Mutations checked by hand for this PR are listed in its description.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { bindClient } = require('../lib/db/client-of.ts');
const O = require('../ops');
const { gate, caught, ctx, withDb, count } = require('./lib/ops-pg.js');

const T = 1_700_000_000_000;
const sale = (opId, ids) => ({ op_id: opId, type: 'sale', t: T, payload: { item_ids: ids, pay: 'cash', received: true } });
const rows = async (sql, store) => ({
  ops: await count(sql, 'SELECT COUNT(*) n FROM ops WHERE store_id=$1', store),
  audit: await count(sql, 'SELECT COUNT(*) n FROM audit WHERE store_id=$1', store),
  invoices: await count(sql, 'SELECT COUNT(*) n FROM invoices WHERE store_id=$1', store),
  lines: await count(sql, 'SELECT COUNT(*) n FROM invoice_lines WHERE store_id=$1', store),
  conflicts: await count(sql, 'SELECT COUNT(*) n FROM conflicts WHERE store_id=$1', store),
});
const NOTHING = { ops: 0, audit: 0, invoices: 0, lines: 0, conflicts: 0 };
const itemStatus = async (sql, store, id) => (await sql`SELECT status FROM items WHERE store_id=${store} AND id=${id}`)[0].status;

test('a deadlock (40P01) raised inside the handler after its first writes: nothing is stored, and the same op_id is applied on retry', async () => {
  await withDb(async ({ ha, sql }) => {
    // A sequence is not rolled back with the transaction, so the trigger fails the first invoice insert only.
    await sql.unsafe(`CREATE SEQUENCE fail_once;
      CREATE FUNCTION fail_first_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF nextval('fail_once') = 1 THEN RAISE EXCEPTION 'simulated deadlock' USING ERRCODE = '40P01'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER fail_first_invoice BEFORE INSERT ON invoices FOR EACH ROW EXECUTE FUNCTION fail_first_invoice();`);
    const op = sale('op-dl-1', ['i1']);
    const e = await caught(O.applyOp(ha, ctx(), op));
    assert.equal(e.code, '40P01', String(e));
    assert.deepEqual(await rows(sql, 'S1'), NOTHING, 'a technical error stores nothing (decision 18, L7)');
    assert.equal(await itemStatus(sql, 'S1', 'i1'), 'جديد', 'the item marked sold before the failing insert is rolled back');
    assert.equal((await sql`SELECT seq FROM stores WHERE id='S1'`)[0].seq, '0', 'the invoice number taken before the failure is rolled back');

    const r = await O.applyOp(ha, ctx(), op);
    assert.equal(r.status, 'applied', JSON.stringify(r));
    assert.equal(r.duplicate, undefined, 'the retry is applied, not answered from ops');
    assert.equal(r.invoice_no.endsWith('1'), true, 'the retry takes the first number, none skipped');
    assert.deepEqual(await rows(sql, 'S1'), { ops: 1, audit: 1, invoices: 1, lines: 1, conflicts: 0 });
    assert.deepEqual(await O.verifyAudit(ha, 'S1'), { ok: true, count: 1 });
    assert.equal((await O.applyOp(ha, ctx(), op)).duplicate, true);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM ops WHERE store_id='S1'"), 1);
  });
});

test('a lock_timeout (55P03) on an item row another server holds, inside the handler: nothing is stored, and the retry is applied', async () => {
  await withDb(async ({ raw, client, sql }) => {
    const impatient = client({ connection: { lock_timeout: '300' } });
    const hi = {};
    bindClient(hi, impatient);
    const holder = raw();
    const held = gate(), done = gate();
    // The store row is free, so applyOp passes its store lock and fails in the handler, on the UPDATE of the held item.
    const holding = holder.begin(async (t) => { await t`SELECT id FROM items WHERE store_id='S1' AND id='i2' FOR UPDATE`; held.open(); await done.p; });
    await held.p;
    const op = sale('op-lt-1', ['i2']);
    const e = await caught(O.applyOp(hi, ctx(), op));
    assert.equal(e.code, '55P03', String(e));
    assert.deepEqual(await rows(sql, 'S1'), NOTHING);
    done.open();
    await holding;
    const r = await O.applyOp(hi, ctx(), op);
    assert.equal(r.status, 'applied', JSON.stringify(r));
    assert.equal(r.duplicate, undefined);
    assert.deepEqual(await rows(sql, 'S1'), { ops: 1, audit: 1, invoices: 1, lines: 1, conflicts: 0 });
    assert.equal(await itemStatus(sql, 'S1', 'i2'), 'مباع');
  });
});

test('a business rejection and a conflict are stored: the same op_id returns the stored result even after the cause is gone', async () => {
  await withDb(async ({ ha, sql }) => {
    const rej = sale('op-rej-1', ['missing1']);
    const r1 = await O.applyOp(ha, ctx(), rej);
    assert.equal(r1.status, 'rejected');
    assert.equal(r1.code, 'NOT_FOUND');
    assert.deepEqual(await rows(sql, 'S1'), { ops: 1, audit: 1, invoices: 0, lines: 0, conflicts: 0 });
    await sql`INSERT INTO items (id, store_id, name, w, k, origin, updated_at) VALUES ('missing1', 'S1', 'قطعة', 2, 21, 'عراقي', 1)`;
    const r2 = await O.applyOp(ha, ctx(), rej);
    assert.deepEqual(r2, { ...r1, duplicate: true }, 'the stored rejection, not a new attempt');
    assert.equal(await itemStatus(sql, 'S1', 'missing1'), 'جديد');

    assert.equal((await O.applyOp(ha, ctx(), sale('op-first-1', ['i1']))).status, 'applied');
    const cf = sale('op-conf-1', ['i1']);
    const c1 = await O.applyOp(ha, ctx(), cf);
    assert.equal(c1.status, 'conflict');
    assert.equal(c1.reason, 'ITEM_ALREADY_SOLD');
    const before = await rows(sql, 'S1');
    assert.deepEqual(await O.applyOp(ha, ctx(), cf), { ...c1, duplicate: true });
    assert.deepEqual(await rows(sql, 'S1'), before, 'no second conflict, audit or ops row');
    assert.equal(before.conflicts, 1);
    assert.deepEqual(await O.verifyAudit(ha, 'S1'), { ok: true, count: before.audit });
  });
});

test('an invalid op_id is rejected and not stored, so sending it again is rejected again, not answered as a duplicate', async () => {
  await withDb(async ({ ha, sql }) => {
    const op = sale('x', ['i1']); // ID_RE needs 6 to 80 word characters or dashes
    const r1 = await O.applyOp(ha, ctx(), op);
    assert.equal(r1.status, 'rejected');
    assert.equal(r1.message, 'معرّف العملية غير صالح');
    const r2 = await O.applyOp(ha, ctx(), op);
    assert.equal(r2.status, 'rejected');
    assert.equal(r2.duplicate, undefined);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM ops WHERE store_id='S1'"), 0);
    assert.equal(await itemStatus(sql, 'S1', 'i1'), 'جديد');
  });
});

test('the same op_id in two stores is two operations: each store has its own ops row, invoice and duplicate answer', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    const op = sale('op-two-stores', ['i1']);
    const a = await O.applyOp(ha, ctx('S1'), op);
    const b = await O.applyOp(hb, ctx('S2'), op);
    assert.equal(a.status, 'applied');
    assert.equal(b.status, 'applied', 'S1 having the op_id does not make it a duplicate in S2');
    assert.equal(b.duplicate, undefined);
    for (const s of ['S1', 'S2']) {
      assert.deepEqual(await rows(sql, s), { ops: 1, audit: 1, invoices: 1, lines: 1, conflicts: 0 }, s);
      assert.equal(await itemStatus(sql, s, 'i1'), 'مباع', s);
    }
    assert.deepEqual(await O.applyOp(hb, ctx('S2'), op), { ...b, duplicate: true });
    assert.deepEqual(await O.applyOp(ha, ctx('S1'), op), { ...a, duplicate: true });
    assert.equal(await count(sql, 'SELECT COUNT(*) n FROM ops'), 2);
  });
});
