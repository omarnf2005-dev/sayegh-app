'use strict';
// M1.2b step 3b, PR 6: payments.js under the per-store write lock (decision 23) and its WHERE guards (decision 31-b), on a real
// PostgreSQL 16 server with the migrated baseline. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL.
// Helpers in ./lib/ops-pg.js. Production code runs as is through handles bound to two adapter clients (two "servers").
// What it proves:
//  1. two parallel approvals of one submitted order: one receipt, the other ALREADY_DECIDED;
//  2. two parallel orders with the same idempotency_key: one order, both callers get it, no unique violation (23505);
//  3. two parallel refund requests for one payment: one request, the other REFUND_EXISTS (no unique violation);
//  4. orders for two stores while the global expiry sweep runs on the other server: no deadlock, every expired order marked;
//  5. each guard catches a stale check on its own (lock out of the picture): cancelOrder, submitProof (both transactions),
//     approveOrder, rejectOrder, decideRefund (reject and approve): the check's own rejection, and nothing written survives;
//  6. the lock is the first statement (store known), or follows the one store_id lookup (approve, reject, decide; L2).
// Mutations checked by hand for this PR are listed in its description.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bindClient } = require('../lib/db/client-of.ts');
const { LOCK_SQL } = require('../lib/db/store-lock.ts');
const B = require('../billing');
const P = require('../payments');
const { withDb, wrapClient, count, stale } = require('./lib/ops-pg.js');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString('base64');
const SUB = { kind: 'subscribe', plan_id: 'PP', period: 'month' };
const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));

// Stores S3 and S4 on a trial, a purchasable plan with a monthly price, and one active payment method.
async function prep(sql, ha) {
  await sql`INSERT INTO stores (id, name, created_at) VALUES ('S3', 'محل 3', 1), ('S4', 'محل 4', 1)`;
  await sql`INSERT INTO plans (id, code, name, internal, features, created_at) VALUES ('PT', 'trial', 'تجربة', 1, '{}', 1), ('PP', 'pro', 'احترافية', 0, '{}', 1)`;
  await sql`INSERT INTO plan_prices (plan_id, period, price_iqd, active, version, created_at) VALUES ('PP', 'month', 50000, 1, 1, 1)`;
  await sql`INSERT INTO payment_methods (id, kind, label, active, created_at) VALUES ('M1', 'zaincash', 'زين كاش', 1, 1)`;
  for (const s of ['S3', 'S4']) await B.startTrial(ha, s, {});
}
// A submitted order of `store` (submission skipped: approveOrder reads it as optional).
async function submitted(sql, ha, store, extra = {}) {
  const o = await P.createOrder(ha, store, null, { ...SUB, ...extra });
  await sql`UPDATE payment_orders SET status='submitted' WHERE id=${o.id}`;
  return o.id;
}
// An approved order of `store`.
async function approved(sql, ha, store) {
  const id = await submitted(sql, ha, store);
  await P.approveOrder(ha, id, { actor: 'مدير' });
  return id;
}
// Stale only on the first matching read, so a guard's own re-read sees the truth.
const staleOnce = (re, patch) => { let done = false; return (q, p, row) => (!done && row && re.test(q) ? ((done = true), { ...row, ...patch }) : row); };

test('two parallel approvals of one submitted order from two servers: one receipt, the other ALREADY_DECIDED', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    await prep(sql, ha);
    const id = await submitted(sql, ha, 'S3');
    const rs = await Promise.all([settle(P.approveOrder(ha, id, { actor: 'أ' })), settle(P.approveOrder(hb, id, { actor: 'ب' }))]);
    assert.equal(rs.filter((r) => r.ok).length, 1, JSON.stringify(rs.map((r) => r.ok || r.e.code)));
    assert.equal(rs.find((r) => !r.ok).e.code, 'ALREADY_DECIDED');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM receipts WHERE store_id='S3'"), 1);
    assert.equal(await count(sql, 'SELECT MAX(last) n FROM receipt_counters'), 1);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM subscription_events WHERE store_id='S3' AND type='payment.approved'"), 1);
  });
});

test('two parallel orders with the same idempotency_key: one order for both callers, no unique violation', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    await prep(sql, ha);
    const body = { ...SUB, idempotency_key: 'same-key-1' };
    const [a, b] = await Promise.all([P.createOrder(ha, 'S3', null, body), P.createOrder(hb, 'S3', null, body)]);
    assert.equal(a.id, b.id);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM payment_orders WHERE store_id='S3'"), 1);
  });
});

test('two parallel refund requests for one payment: one request, the other REFUND_EXISTS', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    await prep(sql, ha);
    const id = await approved(sql, ha, 'S3');
    const b = { order_id: id, reason: 'duplicate', details: 'دفعتان للفترة نفسها' };
    const rs = await Promise.all([settle(P.createRefund(ha, 'S3', null, b)), settle(P.createRefund(hb, 'S3', null, b))]);
    assert.equal(rs.filter((r) => r.ok).length, 1, JSON.stringify(rs.map((r) => r.ok || r.e.code)));
    assert.equal(rs.find((r) => !r.ok).e.code, 'REFUND_EXISTS');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM refund_requests WHERE order_id=$1", id), 1);
  });
});

test('orders for two stores while the global expiry sweep runs on the other server: no deadlock, every expired order marked', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    await prep(sql, ha);
    for (let round = 0; round < 5; round++) {
      // expired pending orders in both stores (inserted directly: createOrder would reuse one pending order per plan)
      for (const s of ['S3', 'S4']) for (let i = 0; i < 2; i++) {
        await sql`INSERT INTO payment_orders (id, store_id, kind, plan_id, period, amount_iqd, status, created_at, expires_at) VALUES (${`old-${round}-${s}-${i}`}, ${s}, 'subscribe', 'PP', 'month', 1, 'pending', 1, 2)`;
      }
      await sql`UPDATE payment_orders SET status='cancelled' WHERE status='pending' AND expires_at>1000`;
      const jobs = [P.expireOrders(hb), P.createOrder(ha, 'S3', null, SUB), P.createOrder(ha, 'S4', null, SUB), P.expireOrders(ha)];
      await Promise.race([Promise.all(jobs), new Promise((_, rej) => setTimeout(() => rej(new Error('did not finish (deadlock?)')), 8000))]);
      assert.equal(await count(sql, "SELECT COUNT(*) n FROM payment_orders WHERE status='pending' AND expires_at<=2"), 0);
    }
  });
});

test('guard cancelOrder: a stale "pending" read of a submitted order is rejected NOT_CANCELLABLE and the order stays submitted', async () => {
  await withDb(async ({ a, ha, sql }) => {
    await prep(sql, ha);
    const id = await submitted(sql, ha, 'S3');
    const h = {};
    bindClient(h, stale(a, staleOnce(/^SELECT \* FROM payment_orders WHERE id=\?$/, { status: 'pending' })));
    const r = await settle(P.cancelOrder(h, 'S3', id));
    assert.deepEqual([r.ok, r.e && r.e.code, r.e && r.e.message], [false, 'NOT_CANCELLABLE', 'لا يمكن إلغاء هذا الطلب']);
    assert.equal((await sql`SELECT status FROM payment_orders WHERE id=${id}`)[0].status, 'submitted');
  });
});

test('guards submitProof: an order cancelled between the check and the write is rejected BAD_STATE in either transaction; nothing kept', async () => {
  await withDb(async ({ a, ha, sql }) => {
    await prep(sql, ha);
    const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pay-lock-'));
    try {
      const proof = (o, ref) => ({ order_id: o.id, method_id: 'M1', reference_no: ref, paid_at: Date.now(), amount: 50000, ack_refund_policy: true, proof: { data: PNG } });
      // (a) the second transaction: the read says pending, the order was cancelled meanwhile
      const o1 = await P.createOrder(ha, 'S3', null, SUB);
      await sql`UPDATE payment_orders SET status='cancelled' WHERE id=${o1.id}`;
      const h1 = {};
      bindClient(h1, stale(a, staleOnce(/^SELECT \* FROM payment_orders WHERE id=\?$/, { status: 'pending' })));
      const r1 = await settle(P.submitProof(h1, 'S3', null, proof(o1, 'REF-0001'), { uploadDir }));
      assert.deepEqual([r1.ok, r1.e && r1.e.code], [false, 'BAD_STATE']);
      // (b) the first transaction: the read says pending and expired, the order was cancelled meanwhile
      const o2 = await P.createOrder(ha, 'S4', null, SUB);
      await sql`UPDATE payment_orders SET status='cancelled' WHERE id=${o2.id}`;
      const h2 = {};
      bindClient(h2, stale(a, staleOnce(/^SELECT \* FROM payment_orders WHERE id=\?$/, { status: 'pending', expires_at: 1 })));
      const r2 = await settle(P.submitProof(h2, 'S4', null, proof(o2, 'REF-0002'), { uploadDir }));
      assert.deepEqual([r2.ok, r2.e && r2.e.code], [false, 'BAD_STATE']);
      assert.equal(await count(sql, 'SELECT COUNT(*) n FROM payment_submissions'), 0);
      assert.deepEqual((await sql`SELECT status FROM payment_orders WHERE id IN (${o1.id}, ${o2.id}) ORDER BY id`).map((r) => r.status), ['cancelled', 'cancelled']);
      assert.deepEqual(fs.existsSync(path.join(uploadDir, 'payments')) ? fs.readdirSync(path.join(uploadDir, 'payments')) : [], []); // the proof file is removed
    } finally { fs.rmSync(uploadDir, { recursive: true, force: true }); }
  });
});

test('guard approveOrder: a stale "submitted" read of an approved order is rejected ALREADY_DECIDED; no second receipt or renewal', async () => {
  await withDb(async ({ a, ha, sql }) => {
    await prep(sql, ha);
    const id = await approved(sql, ha, 'S3');
    const end = (await B.getSubscription(ha, 'S3')).period_end;
    const h = {};
    bindClient(h, stale(a, staleOnce(/^SELECT \* FROM payment_orders WHERE id=\?$/, { status: 'submitted' })));
    const r = await settle(P.approveOrder(h, id, { actor: 'ب' }));
    assert.deepEqual([r.ok, r.e && r.e.code, r.e && r.e.message], [false, 'ALREADY_DECIDED', 'تم اعتماد هذا الطلب سابقاً']);
    assert.equal(await count(sql, 'SELECT COUNT(*) n FROM receipts'), 1);
    assert.equal(Number((await B.getSubscription(ha, 'S3')).period_end), Number(end));
  });
});

test('guard rejectOrder: a stale "submitted" read of an approved order is rejected ALREADY_DECIDED and the order stays approved', async () => {
  await withDb(async ({ a, ha, sql }) => {
    await prep(sql, ha);
    const id = await approved(sql, ha, 'S3');
    const h = {};
    bindClient(h, stale(a, staleOnce(/^SELECT \* FROM payment_orders WHERE id=\?$/, { status: 'submitted' })));
    const r = await settle(P.rejectOrder(h, id, { actor: 'ب', reason: 'إيصال غير واضح' }));
    assert.deepEqual([r.ok, r.e && r.e.code], [false, 'ALREADY_DECIDED']);
    assert.equal((await sql`SELECT status FROM payment_orders WHERE id=${id}`)[0].status, 'approved');
  });
});

test('guards decideRefund: a stale "new" read of a decided refund is rejected ALREADY_DECIDED, the subscription action rolls back', async () => {
  await withDb(async ({ a, ha, sql }) => {
    await prep(sql, ha);
    const id = await approved(sql, ha, 'S3');
    const rf = await P.createRefund(ha, 'S3', null, { order_id: id, reason: 'outage', details: 'انقطاع طويل في الخدمة' });
    await sql`UPDATE refund_requests SET status='rejected' WHERE id=${rf.id}`;
    const before = await B.getSubscription(ha, 'S3');
    for (const decision of ['reject', 'approve']) {
      const h = {};
      bindClient(h, stale(a, staleOnce(/^SELECT r\.\*, o\.amount_iqd order_amount/, { status: 'new' })));
      const r = await settle(P.decideRefund(h, rf.id, { actor: 'ب', decision, reason: 'سبب القرار', amount: 1000, method: 'زين كاش', ref: 'RF-1', action: 'cancel_now' }));
      assert.deepEqual([r.ok, r.e && r.e.code, r.e && r.e.message], [false, 'ALREADY_DECIDED', 'تم البت في هذا الطلب سابقاً'], decision);
    }
    assert.equal((await sql`SELECT status FROM refund_requests WHERE id=${rf.id}`)[0].status, 'rejected');
    const after = await B.getSubscription(ha, 'S3');
    assert.deepEqual([after.cancel_at_period_end, Number(after.period_end)], [before.cancel_at_period_end, Number(before.period_end)]); // cancel_now rolled back
  });
});

test('payments: the store lock is the first statement, or follows the one store_id lookup (approve, reject, refund decision)', async () => {
  await withDb(async ({ a, ha, sql }) => {
    await prep(sql, ha);
    const seen = [];
    const h = {};
    bindClient(h, wrapClient(a, (t) => {
      for (const m of ['one', 'all', 'run', 'query']) { const f = t[m]; t[m] = (q, p) => { seen.push(q); return f.call(t, q, p); }; }
      return t;
    }));
    const first = async (fn) => { seen.length = 0; await fn(); return seen.slice(0, 2); };
    // PR 4.8b: on PostgreSQL the store of an order or a refund is found by its DEFINER function (lib/db/cross-store.ts)
    const lookup = (t) => `SELECT * FROM ${t === 'payment_orders' ? 'dhahab_order_store' : 'dhahab_refund_store'}(?)`;
    assert.equal((await first(() => P.quote(h, 'S3', SUB)))[0], LOCK_SQL.postgres);
    const o = await P.createOrder(h, 'S3', null, SUB);
    assert.equal((await first(() => P.cancelOrder(h, 'S3', o.id)))[0], LOCK_SQL.postgres);
    const id = await submitted(sql, ha, 'S3');
    assert.deepEqual(await first(() => P.approveOrder(h, id, { actor: 'أ' })), [lookup('payment_orders'), LOCK_SQL.postgres]);
    const id2 = await submitted(sql, ha, 'S4');
    assert.deepEqual(await first(() => P.rejectOrder(h, id2, { actor: 'أ', reason: 'سبب كافٍ' })), [lookup('payment_orders'), LOCK_SQL.postgres]);
    let rf;
    assert.equal((await first(async () => { rf = await P.createRefund(h, 'S3', null, { order_id: id, reason: 'outage', details: 'انقطاع طويل في الخدمة' }); }))[0], LOCK_SQL.postgres);
    assert.deepEqual(await first(() => P.decideRefund(h, rf.id, { actor: 'أ', decision: 'reject', reason: 'سبب كافٍ' })), [lookup('refund_requests'), LOCK_SQL.postgres]);
  });
});
