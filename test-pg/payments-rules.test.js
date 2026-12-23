'use strict';
// Behavioural tests of the payment rules in lib/domain/payments.ts that no test pinned, asked for by the coordinator's review of
// M1.4.7 (docs/migration-plan.md, M1.4). Six mutations of payments.ts survived the 412 and a full test:pg run, on the moved file and
// on payments.js of main alike (the strip diff shows the same code): gaps that were there before the move. Each test below kills one:
//  1. submitProof: a transaction reference has 4 to 40 characters (3 is refused, 4 is accepted);
//  2. submitProof: the payment date may be at most 5 minutes after now (5 min is accepted, 5 min + 1 ms is refused);
//  3. submitProof: a PDF proof starts with the five bytes "%PDF-" ("%PDFx" is refused as an unknown type);
//  4. decideRefund: the refund amount is at most the amount of the order (order + 1 is refused, the order amount is approved);
//  5. decideRefund: a rejection needs a reason of 3 characters or more (2 is refused, 3 rejects);
//  6. submitProof: the claimed amount is at most 10^10 (10^10 is accepted, 10^10 + 1 is refused).
// A refused call writes nothing: the order stays pending (or the refund request stays new). The same assertions run on SQLite
// (db.js, in memory) and on PostgreSQL 16 (the migrated baseline, the application's adapter). Needs DATABASE_URL for the PostgreSQL
// half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbjs = require('../db.js');
const B = require('../billing');
const P = require('../payments');
const { withDb } = require('./lib/ops-pg.js');

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);
const SUB = { kind: 'subscribe', plan_id: 'PP', period: 'month' };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const b64 = (buf) => buf.toString('base64');
let seq = 0;

/** SQLite: a fresh in-memory database through db.js (which seeds the trial plan), store S3 on a trial, plan PP with a monthly price. */
async function sqliteEnv(fn) {
  const db = await dbjs.open(':memory:');
  const run = (q, ...p) => db.prepare(q).run(...p);
  run("INSERT INTO stores(id,name,created_at) VALUES('S3','محل 3',1)");
  run("INSERT INTO plans(id,code,name,internal,features,created_at) VALUES('PP','pp-rules','احترافية',0,'{}',1)");
  run("INSERT INTO plan_prices(plan_id,period,price_iqd,active,version,created_at) VALUES('PP','month',50000,1,1,1)");
  run("INSERT INTO payment_methods(id,kind,label,active,created_at) VALUES('M1','zaincash','زين كاش',1,1)");
  await B.startTrial(db, 'S3', { now: NOW });
  await fn({ h: db, row: async (q, ...p) => db.prepare(q).get(...p) });
}
/** PostgreSQL: a fresh migrated database (test-pg/lib/ops-pg.js withDb) with the same set-up as payments-lock.test.js. */
async function pgEnv(fn) {
  await withDb(async ({ ha, sql }) => {
    await sql`INSERT INTO stores (id, name, created_at) VALUES ('S3', 'محل 3', 1)`;
    await sql`INSERT INTO plans (id, code, name, internal, features, created_at) VALUES ('PT', 'trial', 'تجربة', 1, '{}', 1), ('PP', 'pro', 'احترافية', 0, '{}', 1)`;
    await sql`INSERT INTO plan_prices (plan_id, period, price_iqd, active, version, created_at) VALUES ('PP', 'month', 50000, 1, 1, 1)`;
    await sql`INSERT INTO payment_methods (id, kind, label, active, created_at) VALUES ('M1', 'zaincash', 'زين كاش', 1, 1)`;
    await B.startTrial(ha, 'S3', { now: NOW });
    await fn({
      h: ha,
      row: async (q, ...p) => {
        let n = 0;
        const r = (await sql.unsafe(q.replace(/\?/g, () => '$' + ++n), p))[0];
        return r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v]));
      },
    });
  }, { items: [] });
}
const ENVS = [['SQLite', sqliteEnv], ['PostgreSQL', pgEnv]];

/** A pending order of S3. A proof body names its order; `extra` overrides fields of the body. */
async function pendingOrder(h) {
  return P.createOrder(h, 'S3', null, SUB, NOW);
}
const proofBody = (order, extra = {}) => ({ order_id: order.id, method_id: 'M1', reference_no: 'REF-' + ++seq, paid_at: NOW, amount: 50000, proof: { data: b64(PNG) }, ack_refund_policy: true, ...extra });
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pay-rules-'));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const submit = (h, body, now = NOW) => P.submitProof(h, 'S3', null, body, { uploadDir: DIR, now });
const statusOf = async (row, id) => (await row('SELECT status FROM payment_orders WHERE id=?', id)).status;
/** An approved order of S3 and a refund request on it: { orderId, refundId }. */
async function refundRequest(h) {
  const o = await pendingOrder(h);
  await submit(h, proofBody(o));
  await P.approveOrder(h, o.id, { actor: 'مدير', now: NOW });
  const r = await P.createRefund(h, 'S3', null, { order_id: o.id, reason: 'duplicate', details: 'دفعتان للفترة نفسها' }, NOW);
  return { orderId: o.id, refundId: r.id };
}

for (const [name, env] of ENVS) {
  test(`${name}: a transaction reference has at least 4 characters`, async () => {
    await env(async ({ h, row }) => {
      const o = await pendingOrder(h);
      await assert.rejects(submit(h, proofBody(o, { reference_no: 'AB1' })), { code: 'BAD_REFERENCE' });
      assert.equal(await statusOf(row, o.id), 'pending', 'the refused proof writes nothing');
      await submit(h, proofBody(o, { reference_no: 'AB12' }));
      assert.equal(await statusOf(row, o.id), 'submitted');
    });
  });

  test(`${name}: the payment date may be at most five minutes after now`, async () => {
    await env(async ({ h, row }) => {
      const o = await pendingOrder(h);
      await assert.rejects(submit(h, proofBody(o, { paid_at: NOW + 5 * 6e4 + 1 })), { code: 'BAD_DATE' });
      assert.equal(await statusOf(row, o.id), 'pending', 'the refused proof writes nothing');
      await submit(h, proofBody(o, { paid_at: NOW + 5 * 6e4 }));
      assert.equal(await statusOf(row, o.id), 'submitted');
    });
  });

  test(`${name}: a PDF proof starts with the five bytes %PDF-`, async () => {
    await env(async ({ h, row }) => {
      const o = await pendingOrder(h);
      await assert.rejects(submit(h, proofBody(o, { proof: { data: b64(Buffer.from('%PDFx1.4 not a pdf')) } })), { code: 'BAD_PROOF_TYPE' });
      assert.equal(await statusOf(row, o.id), 'pending', 'the refused proof writes nothing');
      await submit(h, proofBody(o, { proof: { data: b64(Buffer.from('%PDF-1.4 minimal')) } }));
      assert.equal((await row('SELECT proof_mime FROM payment_submissions WHERE order_id=?', o.id)).proof_mime, 'application/pdf');
    });
  });

  test(`${name}: the claimed amount is at most 10^10`, async () => {
    await env(async ({ h, row }) => {
      const o = await pendingOrder(h);
      await assert.rejects(submit(h, proofBody(o, { amount: 1e10 + 1 })), { code: 'BAD_AMOUNT' });
      assert.equal(await statusOf(row, o.id), 'pending', 'the refused proof writes nothing');
      await submit(h, proofBody(o, { amount: 1e10 }));
      assert.equal((await row('SELECT amount_claimed FROM payment_submissions WHERE order_id=?', o.id)).amount_claimed, 1e10);
    });
  });

  test(`${name}: a refund is at most the amount of the order`, async () => {
    await env(async ({ h, row }) => {
      const { refundId } = await refundRequest(h);
      const approve = (amount) => P.decideRefund(h, refundId, { decision: 'approve', amount, method: 'زين كاش', ref: 'RF-1', action: 'none', now: NOW });
      await assert.rejects(approve(50001), { code: 'BAD_AMOUNT' });
      assert.equal((await row('SELECT status FROM refund_requests WHERE id=?', refundId)).status, 'new', 'the refused decision writes nothing');
      await approve(50000);
      const r = await row('SELECT status, refund_amount FROM refund_requests WHERE id=?', refundId);
      assert.deepEqual({ status: r.status, refund_amount: r.refund_amount }, { status: 'approved', refund_amount: 50000 });
    });
  });

  test(`${name}: a refund rejection needs a reason of at least 3 characters`, async () => {
    await env(async ({ h, row }) => {
      const { refundId } = await refundRequest(h);
      const reject = (reason) => P.decideRefund(h, refundId, { decision: 'reject', reason, now: NOW });
      await assert.rejects(reject(' مب '), { code: 'REASON_REQUIRED' });
      assert.equal((await row('SELECT status FROM refund_requests WHERE id=?', refundId)).status, 'new', 'the refused decision writes nothing');
      await reject('مكرر');
      assert.equal((await row('SELECT status FROM refund_requests WHERE id=?', refundId)).status, 'rejected');
    });
  });
}
