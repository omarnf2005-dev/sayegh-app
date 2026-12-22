'use strict';
// M1.2b batch 4, PR 4.6: the store context in payments.js, billing.js and admin.js, and in the background jobs ((س1) in
// docs/migration-plan.md «الدفعة 4: PR plan»), on a real PostgreSQL 16 server through the PostgreSQL adapter, whose closed list now
// holds only the cross-store sites of 4.8: any per-store statement sent without a context would be refused
// (STORE_CONTEXT_MISSING) and its route would answer 500. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL.
// What it proves:
//  1. the platform admin's detail routes run in the store's context: /admin/api/subscribers/:id, /payments/:id and
//     /payments/:id/proof answer 200 (and 404 for an unknown id) while another store has data;
//  2. the exported per-store functions of billing.js and payments.orderView run in their store's context whoever calls them;
//  3. the background jobs (billing.tick, payments.expireOrders over every store) run each store's work in its context;
//  4. bootstrap gives the legacy stores the partner plan in its one start-up transaction, by two statements of its own (listed as
//     cross-store until 4.8), no longer through ensureSubscription and logEvent, which now run in their store's context only;
//  5. what bootstrap gives a legacy store equals what ensureSubscription gives a store without a subscription, column by column.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const B = require('../billing');
const P = require('../payments');
const { currentStore } = require('../lib/db/store-context.ts');
const { withDb } = require('./lib/ops-pg.js');

let savedEnv;
before(() => { savedEnv = process.env.JWT_SECRET; process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = savedEnv; });
const A = require('../admin');

async function call(h, dir, method, p, token) {
  const req = { method, headers: { authorization: 'Bearer ' + token }, socket: { remoteAddress: '127.0.0.1' }, async *[Symbol.asyncIterator]() {} };
  let status, out;
  const res = { writeHead(s) { status = s; }, end(b) { out = b; }, setHeader() {} };
  assert.equal(await A.handler(h, { uploadDir: dir })(req, res, new URL('http://local' + p)), true);
  let body; try { body = JSON.parse(out); } catch { body = out; }
  return { status, body };
}
const order = (sql, id, store, status = 'pending') => sql`INSERT INTO payment_orders (id, store_id, kind, plan_id, period, amount_iqd, status, price_snapshot, created_at, expires_at)
  VALUES (${id}, ${store}, 'subscribe', 'P0', 'month', 1000, ${status}, ${JSON.stringify({ plan_name: 'شريك', new_period_end: 2 })}, ${Date.now() - 1000}, ${Date.now() + 3600e3})`;

test('the admin detail routes run in the store context: subscribers/:id, payments/:id and its proof answer 200 on PostgreSQL', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-admin-'));
  try {
    await withDb(async ({ ha, sql }) => {
      const token = A.makeToken(await A.createAdmin(ha, { name: 'مدير المنصة', password: 'admin-pass-123', role: 'owner' }), Date.now());
      for (const [id, s] of [['po-1', 'S1'], ['po-0', 'S1'], ['po-2', 'S2']]) await order(sql, id, s);
      fs.writeFileSync(path.join(dir, 'proof-1.png'), 'png-bytes');
      await sql`INSERT INTO payment_submissions (order_id, method, reference_no, paid_at, amount_claimed, proof_path, proof_mime, proof_hash, submitted_at)
        VALUES ('po-1', 'card', 'REF-1', 1, 1000, 'proof-1.png', 'image/png', 'h1', 1)`;
      const sub = await call(ha, dir, 'GET', '/admin/api/subscribers/S1', token);
      assert.equal(sub.status, 200, JSON.stringify(sub.body));
      assert.equal(sub.body.store.id, 'S1');
      assert.equal(typeof sub.body.usage.items, 'number');
      assert.equal((await call(ha, dir, 'GET', '/admin/api/subscribers/S9', token)).status, 404);
      const pay = await call(ha, dir, 'GET', '/admin/api/payments/po-1', token);
      assert.equal(pay.status, 200, JSON.stringify(pay.body));
      assert.deepEqual(pay.body.other_orders.map((o) => o.id), ['po-0'], 'the other orders of the same store only');
      assert.equal(pay.body.submission.proof_mime, 'image/png');
      assert.equal((await call(ha, dir, 'GET', '/admin/api/payments/nope', token)).status, 404);
      const proof = await call(ha, dir, 'GET', '/admin/api/payments/po-1/proof', token);
      assert.equal(proof.status, 200, String(proof.body).slice(0, 200));
      assert.equal(String(proof.body), 'png-bytes');
      assert.equal((await call(ha, dir, 'GET', '/admin/api/payments/po-2/proof', token)).status, 404, 'an order without a proof');
      assert.equal((await call(ha, dir, 'GET', '/admin/api/payments/nope/proof', token)).status, 404, 'an unknown order');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the exported per-store functions of billing.js and payments.orderView run in their store context, whoever calls them', async () => {
  await withDb(async ({ ha, sql }) => {
    assert.equal(currentStore(), undefined, 'the caller has no context');
    assert.equal((await B.getSubscription(ha, 'S1')).store_id, 'S1');
    assert.equal((await B.ensureSubscription(ha, 'S2', Date.now())).store_id, 'S2');
    assert.equal(typeof (await B.usage(ha, 'S1')).users, 'number');
    assert.equal((await B.entitlement(ha, 'S1', Date.now())).status, 'active');
    assert.deepEqual(await B.checkLimits(ha, 'S1', { max_branches: 1, max_users: null }), [{ what: 'branches', have: 2, max: 1 }]);
    await B.logEvent(ha, 'S1', 'note.test', 'test', 'سبب', null, null, Date.now());
    assert.equal((await sql`SELECT COUNT(*)::int n FROM subscription_events WHERE store_id='S1' AND type='note.test'`)[0].n, 1);
    await order(sql, 'po-2', 'S2');
    const v = await P.orderView(ha, await P.getOrder(ha, 'po-2'), { admin: true });
    assert.equal(v.id, 'po-2');
    assert.equal(v.submission, null);
  });
});

test('the background jobs run each store\'s work in that store\'s context: billing.tick and payments.expireOrders over every store', async () => {
  await withDb(async ({ ha, sql }) => {
    await sql`UPDATE subscriptions SET last_status='old'`;
    const moved = await B.tick(ha, Date.now());
    assert.deepEqual(moved.map((m) => m.store_id).sort(), ['S1', 'S2']);
    for (const [id, s] of [['po-1', 'S1'], ['po-2', 'S2']]) {
      await order(sql, id, s);
      await sql`UPDATE payment_orders SET expires_at=${Date.now() - 5} WHERE id=${id}`;
    }
    assert.equal(await P.expireOrders(ha, Date.now()), 2);
    assert.equal((await sql`SELECT COUNT(*)::int n FROM payment_orders WHERE status='expired'`)[0].n, 2);
  });
});

test('bootstrap gives the legacy stores without a subscription the partner plan in its one start-up transaction, on PostgreSQL', async () => {
  await withDb(async ({ ha, sql }) => {
    await sql`DELETE FROM subscriptions`;
    await sql`INSERT INTO stores (id, name, created_at) VALUES ('S3', 'محل S3', 1)`;
    await B.bootstrap(ha, 5);
    const subs = await sql`SELECT store_id, kind, started_at FROM subscriptions ORDER BY store_id`;
    assert.deepEqual(subs.map((r) => [r.store_id, r.kind, Number(r.started_at)]), [['S1', 'partner', 5], ['S2', 'partner', 5], ['S3', 'partner', 5]]);
    const ev = await sql`SELECT store_id, type, actor, before, after FROM subscription_events WHERE type='partner.assigned' ORDER BY store_id`;
    assert.deepEqual(ev.map((e) => [e.store_id, e.actor, e.before, e.after]), [['S1', 'system', null, null], ['S2', 'system', null, null], ['S3', 'system', null, null]]);
    await B.bootstrap(ha, 6);
    assert.equal((await sql`SELECT COUNT(*)::int n FROM subscription_events WHERE type='partner.assigned'`)[0].n, 3, 'a second start-up assigns nothing');
  });
});

// Coordinator's condition on PR 4.6 (المدير الفني بتفويض المالك 2026-12-22): bootstrap's own two statements must give a legacy store
// exactly what ensureSubscription gives a store without a subscription. Compared column by column, the store id aside.
test('bootstrap and ensureSubscription give a store without a subscription the same partner subscription and the same event', async () => {
  await withDb(async ({ ha, sql }) => {
    await sql`DELETE FROM subscriptions WHERE store_id='S1'`;
    await B.bootstrap(ha, 7); // S1, a legacy store, through bootstrap's own statements
    await sql`INSERT INTO stores (id, name, created_at) VALUES ('S3', 'محل S3', 1)`;
    await B.ensureSubscription(ha, 'S3', 7); // S3 through ensureSubscription
    const subs = await sql`SELECT * FROM subscriptions WHERE store_id IN ('S1', 'S3') ORDER BY store_id`;
    assert.equal(subs.length, 2);
    const strip = (r, ...keys) => Object.fromEntries(Object.entries(r).filter(([k]) => !keys.includes(k)));
    assert.deepEqual(strip(subs[0], 'store_id'), strip(subs[1], 'store_id'), 'the same subscription row');
    const ev = await sql`SELECT * FROM subscription_events WHERE type='partner.assigned' ORDER BY store_id`;
    assert.deepEqual(ev.map((e) => e.store_id), ['S1', 'S3']);
    assert.deepEqual(strip(ev[0], 'store_id', 'id'), strip(ev[1], 'store_id', 'id'), 'the same event');
  });
});
