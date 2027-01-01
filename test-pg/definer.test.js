'use strict';
// M1.2b batch 4, PR 4.8a: lib/db/migrations/0003_definer.sql and lib/db/cross-store.ts ((س4) in docs/migration-plan.md «الدفعة 4:
// PR plan»), on a real PostgreSQL 16 server. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL (a superuser).
// What it proves:
//  1. the registry: the dhahab_ functions in pg_proc are exactly CROSS_FUNCTIONS; each is SECURITY DEFINER, STABLE, owned by
//     dhahab_definer, with search_path = pg_catalog, public, executable by dhahab_app and not by PUBLIC; dhahab_definer writes nothing;
//  2. parity: through cross(), each function returns exactly the rows of the SQLite statement the code keeps (run here on the same
//     data, as the superuser, so without RLS);
//  3. as dhahab_app, without a store context, the plain statement sees nothing (RLS) and the function finds the row; cross() refuses to
//     run inside a store context and refuses an unregistered name;
//  4. production paths through the PostgreSQL adapter connected as dhahab_app: sign-in, an API key request, both portals and the
//     archive job work under RLS; the server refuses a session token without st, and resolveSession without st refuses on PostgreSQL;
//  5. the platform admin's lists and details, the payment lookups and the expiry and subscription sweeps work as dhahab_app under RLS
//     (4.8b), and the bootstrap step is refused to it; the duplicate-proof check may run inside a store context and sees other stores' proofs;
//  6. the start-up partner assignment (review of 4.8b): dhahab_migrator may run it, and only stores created before the migration ran get
//     the partner plan; a newer store without a subscription gets nothing, through the function and through billing.bootstrap.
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
const { CROSS_FUNCTIONS, cross } = require('../lib/db/cross-store.ts');
const { bindClient } = require('../lib/db/client-of.ts');
const { withStore } = require('../lib/db/store-context.ts');
const U = require('../users');
const R = require('../routes');
const { withDb } = require('./lib/ops-pg.js');

let savedEnv;
before(() => { savedEnv = process.env.JWT_SECRET; process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = savedEnv; });
const { createApp } = require('../server');

const APP = 'dhahab_app';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const caught = async (p) => { try { await p; return null; } catch (e) { return e; } };
const TOKEN_C = 'cd'.repeat(16), TOKEN_W = 'ef'.repeat(16), TOKEN_OFF = '0f'.repeat(16), TOKEN_INV = 'a1'.repeat(16), TOKEN_RET = 'b2'.repeat(16); // L.13.3: رمزا تحقق

// Data every case below reads: two stores, users with a Google id in both, an API key, a customer and a workshop token.
async function seed(ha, sql) {
  for (const s of ['S1', 'S2']) await withStore(s, () => U.mkUser(ha, s, 'المالك', 'owner', 'owner-pass-1'));
  await sql`UPDATE users SET google_sub='g-1' WHERE name='المالك'`;
  await sql`INSERT INTO api_keys (id, store_id, name, prefix, key_hash, scopes, created_at) VALUES ('K1', 'S2', 'مفتاح', 'dk_', ${sha('dk_live_1')}, 'read,pos', 1)`;
  await sql`INSERT INTO customers (id, store_id, name, token, created_at) VALUES ('C1', 'S2', 'زبون', ${TOKEN_C}, 1)`;
  await sql`INSERT INTO customers (id, store_id, name, token, created_at, active) VALUES ('C2', 'S1', 'موقوف', ${TOKEN_OFF}, 1, 0)`;
  await sql`UPDATE workshops SET token=${TOKEN_W} WHERE store_id='S2' AND id='W1'`;
  await sql`UPDATE stores SET price_source='iqwealth' WHERE id='S2'`;
  // 4.8b: payments, refunds, receipts, invoices, audit and store_meta in both stores
  const po = (id, st, status, at, exp, rno = null) => sql`INSERT INTO payment_orders (id, store_id, kind, plan_id, period, amount_iqd, status, created_at, expires_at, receipt_no)
    VALUES (${id}, ${st}, 'subscribe', 'P0', 'month', 1000, ${status}, ${at}, ${exp}, ${rno})`;
  await po('po-1', 'S1', 'submitted', 10, 9e12);
  await po('po-2', 'S2', 'pending', 20, 5);
  await po('po-3', 'S2', 'approved', 30, 9e12, 'R-1');
  await sql`INSERT INTO payment_submissions (order_id, method, reference_no, paid_at, amount_claimed, proof_path, proof_mime, proof_hash, submitted_at) VALUES ('po-1', 'card', 'REF-1', 1, 1000, 'p', 'image/png', 'h-1', 1)`;
  await sql`INSERT INTO refund_requests (id, store_id, order_id, reason, status, created_at, updated_at) VALUES ('rf-1', 'S2', 'po-3', 'duplicate', 'new', 40, 40)`;
  await sql`INSERT INTO receipts (no, store_id, order_id, issued_at, amount_iqd, snapshot) VALUES ('R-1', 'S2', 'po-3', 30, 1000, '{}')`;
  // P4-S.3 (0008): po-3 decided at 31; a refund rejected at 45 in S1 (none approved: dhahab_admin_refunds 'approved' finds nothing)
  await sql`UPDATE payment_orders SET decided_at=31, decision_reason='مقبول' WHERE id='po-3'`;
  await sql`INSERT INTO refund_requests (id, store_id, order_id, reason, status, decision_reason, created_at, updated_at) VALUES ('rf-2', 'S1', 'po-1', 'duplicate', 'rejected', 'لا', 44, 45)`;
  // P5-S2.2 (0009): subscription events in both stores, at 50 and 60
  await sql`INSERT INTO subscription_events (store_id, t, type, actor, before, after) VALUES ('S1', 50, 'activated', 'system', NULL, '{"kind":"paid"}'), ('S2', 60, 'status.readonly', 'system', '{"status":"grace"}', '{"status":"readonly"}')`;
  // P5-S2.3 (0010): a sign-in in S1, items changed at 70 in S2, and conflicts open and resolved
  await sql`UPDATE users SET last_login_at=80 WHERE store_id='S1'`;
  await sql`UPDATE items SET updated_at=70 WHERE store_id='S2' AND id='i1'`;
  await sql`INSERT INTO conflicts (store_id, op_id, reason, op, status, t) VALUES ('S1', 'c1', 'r', '{}', 'open', 1), ('S1', 'c2', 'r', '{}', 'open', 1), ('S2', 'c3', 'r', '{}', 'resolved', 1)`;
  await sql`INSERT INTO invoices (id, store_id, no, type, t, by, lines, total, pay, received, verify_token) VALUES ('inv-1', 'S1', 'N1', 'sale', ${Date.now() - 86400e3}, 'م', '[]', 0, 'cash', 1, ${TOKEN_INV})`;
  await sql`INSERT INTO sale_returns (id, store_id, no, invoice_id, t, by, total, verify_token) VALUES ('ret-1', 'S1', 'R1', 'inv-1', ${Date.now() - 3600e3}, 'م', 0, ${TOKEN_RET})`; // L.13.3
  await sql`INSERT INTO audit (store_id, t, type, actor, det, prev, hash) VALUES ('S1', 5, 'x', 'م', 'd', 'GENESIS', 'h')`;
  await sql`INSERT INTO store_meta (store_id, tags, governorate) VALUES ('S1', '["vip"]', 'بغداد')`;
  // C.1 (0026): a coupon held by po-1 of S1
  await sql`INSERT INTO coupons (id, code, kind, value, max_uses, reserved, created_at, updated_at) VALUES ('c1', 'SEED10', 'percent', 10, 5, 1, 1, 1)`;
  await sql`INSERT INTO coupon_redemptions (coupon_id, store_id, order_id, status, list_price_iqd, discount_iqd, created_at) VALUES ('c1', 'S1', 'po-1', 'reserved', 1000, 100, 7)`;
  // P4-S.1: two messages, delivered to both stores, read in both and dismissed in one
  for (const id of ['m1', 'm2']) await sql`INSERT INTO platform_messages (id, title, body, kind, starts_at, status, created_at, updated_at) VALUES (${id}, 'عنوان', 'نص', 'info', 1, 'active', 1, 1)`;
  for (const st of ['S1', 'S2']) {
    await sql`INSERT INTO message_deliveries (store_id, message_id, delivered_at) VALUES (${st}, 'm1', 2)`;
    await sql`INSERT INTO message_reads (store_id, message_id, user_id, action, t) VALUES (${st}, 'm1', 'u', 'read', 3)`;
  }
  await sql`INSERT INTO message_reads (store_id, message_id, user_id, action, t) VALUES ('S2', 'm1', 'u', 'dismissed', 4)`;
  // P5-S1.1: snapshots of one day, S1 corrected once
  for (const [st, rev, mrr, reason] of [['S1', 1, 0, ''], ['S1', 2, 5000, 'تصحيح'], ['S2', 1, 3000, '']]) {
    await sql`INSERT INTO store_daily_snapshots (store_id, day, rev, status, plan_id, plan_code, kind, period, price_iqd, mrr_iqd, branches, users, last_activity, open_orders, taken_at, taken_by, reason)
      VALUES (${st}, '2026-12-24', ${rev}, 'active', 'P0', 'p0', 'paid', 'month', 5000, ${mrr}, 1, 2, 5, 0, ${rev}, 'system', ${reason})`;
  }
  return (await sql`SELECT id FROM users WHERE store_id='S2'`)[0].id;
}
// [how, fn, fnArgs, the SQLite statement, its params, found (default true), unordered (GROUP BY: compared sorted)]
const PAY_SQL = 'SELECT o.*, s.name store_name, p.code plan_code, sb.method, sb.reference_no, sb.paid_at, sb.amount_claimed, sb.flags FROM payment_orders o JOIN stores s ON s.id=o.store_id LEFT JOIN plans p ON p.id=o.plan_id LEFT JOIN payment_submissions sb ON sb.order_id=o.id';
const REF_SQL = "SELECT r.id,r.store_id,r.order_id,r.reason,r.status,r.created_at,r.refund_amount,s.name store_name,o.amount_iqd order_amount,o.receipt_no FROM refund_requests r JOIN stores s ON s.id=r.store_id JOIN payment_orders o ON o.id=r.order_id";
// C.1 review (0026): the four coupon writes, held in coupons-rls.test.js (the app role cannot write the tables, the store comes from the context)
const COUPON_WRITES = ['dhahab_admin_coupon_save', 'dhahab_coupon_release', 'dhahab_coupon_reserve', 'dhahab_coupon_use'];
const CASES = () => [
  ['one', 'dhahab_store_name_taken', ['محل S1'], 'SELECT 1 FROM stores WHERE lower(name)=lower(?)', ['محل S1']],
  ['one', 'dhahab_store_name_taken', ['لا يوجد'], 'SELECT 1 FROM stores WHERE lower(name)=lower(?)', ['لا يوجد'], false],
  ['all', 'dhahab_login_stores', ['S2'], 'SELECT id,name,created_at FROM stores WHERE id=? OR lower(name)=lower(?) ORDER BY created_at, id', ['S2', 'S2']],
  ['all', 'dhahab_login_stores', ['محل S1'], 'SELECT id,name,created_at FROM stores WHERE id=? OR lower(name)=lower(?) ORDER BY created_at, id', ['محل S1', 'محل S1']],
  ['all', 'dhahab_google_users', ['g-1'], 'SELECT u.id,u.store_id,u.name,u.role,u.salt,u.hash,u.active,u.branch_id,u.totp_secret,u.totp_on,u.email,u.google_sub,u.has_pw, s.name AS sname FROM users u JOIN stores s ON s.id=u.store_id WHERE u.google_sub=? AND u.active=1 ORDER BY u.id', ['g-1']],
  ['all', 'dhahab_stores_all', [], 'SELECT id FROM stores ORDER BY created_at, id', []],
  ['all', 'dhahab_stores_iqwealth', [], "SELECT id FROM stores WHERE price_source='iqwealth' ORDER BY created_at, id", []],
  ['one', 'dhahab_api_key', [sha('dk_live_1')], 'SELECT * FROM api_keys WHERE key_hash=? AND active=1', [sha('dk_live_1')]],
  ['one', 'dhahab_customer_by_token', [TOKEN_C], 'SELECT * FROM customers WHERE token=? AND active=1', [TOKEN_C]],
  ['one', 'dhahab_customer_by_token', [TOKEN_OFF], 'SELECT * FROM customers WHERE token=? AND active=1', [TOKEN_OFF], false],
  ['one', 'dhahab_workshop_by_token', [TOKEN_W], 'SELECT * FROM workshops WHERE token=? AND active=1', [TOKEN_W]],
  // L.13.3 (0024): the receipt verification page finds an invoice or a return by its code
  ['one', 'dhahab_receipt_by_token', [TOKEN_INV], "SELECT 'invoice' AS kind, store_id, id FROM invoices WHERE verify_token=? UNION ALL SELECT 'return' AS kind, store_id, id FROM sale_returns WHERE verify_token=?", [TOKEN_INV, TOKEN_INV]],
  ['one', 'dhahab_receipt_by_token', [TOKEN_RET], "SELECT 'invoice' AS kind, store_id, id FROM invoices WHERE verify_token=? UNION ALL SELECT 'return' AS kind, store_id, id FROM sale_returns WHERE verify_token=?", [TOKEN_RET, TOKEN_RET]],
  ['one', 'dhahab_receipt_by_token', ['c3'.repeat(16)], "SELECT 'invoice' AS kind, store_id, id FROM invoices WHERE verify_token=? UNION ALL SELECT 'return' AS kind, store_id, id FROM sale_returns WHERE verify_token=?", ['c3'.repeat(16), 'c3'.repeat(16)], false],
  // 4.8b
  ['all', 'dhahab_admin_branch_counts', [], 'SELECT store_id k, COUNT(*) c FROM branches WHERE active=1 GROUP BY store_id', [], true, true],
  ['all', 'dhahab_admin_user_counts', [], 'SELECT store_id k, COUNT(*) c FROM users WHERE active=1 GROUP BY store_id', [], true, true],
  ['all', 'dhahab_admin_invoice_counts', [Date.now() - 30 * 86400e3], 'SELECT store_id k, COUNT(*) c FROM invoices WHERE t>=? GROUP BY store_id', [Date.now() - 30 * 86400e3], true, true],
  ['all', 'dhahab_admin_last_activity', [], 'SELECT store_id k, MAX(t) c FROM audit GROUP BY store_id', [], true, true],
  ['all', 'dhahab_admin_store_meta', [], 'SELECT * FROM store_meta', [], true, true],
  ['all', 'dhahab_admin_subscribers', [], `SELECT s.id store_id, s.name, s.created_at, sub.plan_id, sub.kind, sub.period, sub.trial_ends_at, sub.period_end, sub.grace_ends_at, sub.suspended, sub.suspended_at, sub.cancel_at_period_end, sub.pending_plan_id,
      p.code plan_code, p.name plan_name FROM stores s LEFT JOIN subscriptions sub ON sub.store_id=s.id LEFT JOIN plans p ON p.id=sub.plan_id ORDER BY s.created_at, s.id`, []],
  ['one', 'dhahab_admin_plan_subscribers', ['P0'], 'SELECT COUNT(*) c FROM subscriptions WHERE plan_id=?', ['P0']],
  ['one', 'dhahab_admin_submitted_orders', [], "SELECT COUNT(*) c FROM payment_orders WHERE status='submitted'", []],
  ['one', 'dhahab_admin_new_refunds', [], "SELECT COUNT(*) c FROM refund_requests WHERE status='new'", []],
  ['all', 'dhahab_admin_payments', [null], PAY_SQL + " ORDER BY (o.status='submitted') DESC, o.created_at DESC", []],
  ['all', 'dhahab_admin_payments', ['pending'], PAY_SQL + " WHERE o.status=? ORDER BY (o.status='submitted') DESC, o.created_at DESC", ['pending']],
  ['all', 'dhahab_admin_payment_counts', [], 'SELECT status, COUNT(*) c FROM payment_orders GROUP BY status', [], true, true],
  ['one', 'dhahab_admin_payment', ['po-1'], PAY_SQL + ' WHERE o.id=?', ['po-1']],
  ['all', 'dhahab_admin_refunds', [null], REF_SQL + " ORDER BY (r.status='new') DESC, r.created_at DESC", []],
  ['all', 'dhahab_admin_refunds', ['approved'], REF_SQL + " WHERE r.status=? ORDER BY (r.status='new') DESC, r.created_at DESC", ['approved'], false],
  ['all', 'dhahab_subscriptions_all', [], 'SELECT * FROM subscriptions', [], true, true],
  ['one', 'dhahab_order', ['po-3'], 'SELECT * FROM payment_orders WHERE id=?', ['po-3']],
  ['all', 'dhahab_expired_order_stores', [Date.now()], "SELECT DISTINCT store_id FROM payment_orders WHERE status='pending' AND expires_at<=? ORDER BY store_id", [Date.now()]],
  ['one', 'dhahab_order_store', ['po-2'], 'SELECT store_id FROM payment_orders WHERE id=?', ['po-2']],
  ['one', 'dhahab_refund_store', ['rf-1'], 'SELECT store_id FROM refund_requests WHERE id=?', ['rf-1']],
  ['one', 'dhahab_proof_hash_seen', ['h-1'], 'SELECT 1 FROM payment_submissions WHERE proof_hash=?', ['h-1']],
  ['one', 'dhahab_proof_hash_seen', ['h-x'], 'SELECT 1 FROM payment_submissions WHERE proof_hash=?', ['h-x'], false],
  ['one', 'dhahab_receipt', ['R-1'], 'SELECT * FROM receipts WHERE no=?', ['R-1']],
  // P5-S1.1 (0006): the daily snapshots (seeded below: S1 with a correction, S2 once)
  ['all', 'dhahab_snap_extra', [], "SELECT s.id store_id, sub.price_snapshot, (SELECT COUNT(*) FROM payment_orders o WHERE o.store_id=s.id AND o.status IN ('pending','submitted')) open_orders FROM stores s LEFT JOIN subscriptions sub ON sub.store_id=s.id ORDER BY s.id", []],
  ['all', 'dhahab_snap_taken', ['2026-12-24'], 'SELECT DISTINCT store_id FROM store_daily_snapshots WHERE day=? ORDER BY store_id', ['2026-12-24']],
  ['all', 'dhahab_snap_taken', ['2026-12-01'], 'SELECT DISTINCT store_id FROM store_daily_snapshots WHERE day=? ORDER BY store_id', ['2026-12-01'], false],
  ['all', 'dhahab_snap_day', ['2026-12-24'], 'SELECT x.* FROM store_daily_snapshots x WHERE x.day=? AND x.rev=(SELECT MAX(y.rev) FROM store_daily_snapshots y WHERE y.store_id=x.store_id AND y.day=x.day) ORDER BY x.store_id', ['2026-12-24']],
  ['all', 'dhahab_snap_revs', ['S1', '2026-12-24'], 'SELECT * FROM store_daily_snapshots WHERE store_id=? AND day=? ORDER BY rev', ['S1', '2026-12-24']],
  // P4-S.1 (0007): the counts per platform message (seeded below)
  ['all', 'dhahab_msg_stats', [], "SELECT m.id message_id, (SELECT COUNT(*) FROM message_deliveries d WHERE d.message_id=m.id) delivered, (SELECT COUNT(*) FROM message_reads r WHERE r.message_id=m.id AND r.action='read') readers, (SELECT COUNT(*) FROM message_reads r WHERE r.message_id=m.id AND r.action='dismissed') dismissed FROM platform_messages m ORDER BY m.id", []],
  // C.1 (0026): the console's history of one coupon
  ['all', 'dhahab_admin_coupon_uses', ['c1'], 'SELECT r.store_id, s.name store_name, r.order_id, r.status, r.list_price_iqd, r.discount_iqd, r.created_at, r.decided_at FROM coupon_redemptions r JOIN stores s ON s.id=r.store_id WHERE r.coupon_id=? ORDER BY r.created_at DESC, r.id DESC LIMIT 200', ['c1']],
  ['all', 'dhahab_admin_coupon_uses', ['none'], 'SELECT r.store_id, s.name store_name, r.order_id, r.status, r.list_price_iqd, r.discount_iqd, r.created_at, r.decided_at FROM coupon_redemptions r JOIN stores s ON s.id=r.store_id WHERE r.coupon_id=? ORDER BY r.created_at DESC, r.id DESC LIMIT 200', ['none'], false],
  // P4-S.3 (0008): the decisions the lifecycle messages read since a time
  ['all', 'dhahab_life_orders', [0], "SELECT id, store_id, status, decision_reason, decided_at FROM payment_orders WHERE status IN ('approved','rejected') AND decided_at>=? ORDER BY decided_at NULLS FIRST, id", [0]],
  ['all', 'dhahab_life_orders', [32], "SELECT id, store_id, status, decision_reason, decided_at FROM payment_orders WHERE status IN ('approved','rejected') AND decided_at>=? ORDER BY decided_at NULLS FIRST, id", [32], false],
  ['all', 'dhahab_life_refunds', [0], "SELECT id, store_id, status, decision_reason, updated_at FROM refund_requests WHERE status IN ('approved','rejected') AND updated_at>=? ORDER BY updated_at, id", [0]],
  ['all', 'dhahab_life_refunds', [46], "SELECT id, store_id, status, decision_reason, updated_at FROM refund_requests WHERE status IN ('approved','rejected') AND updated_at>=? ORDER BY updated_at, id", [46], false],
  // P5-S2.3 (0010): the health signals per store
  ['all', 'dhahab_health_logins', [], 'SELECT store_id k, MAX(last_login_at) c FROM users WHERE last_login_at IS NOT NULL GROUP BY store_id ORDER BY store_id', []],
  ['all', 'dhahab_health_items', [50], 'SELECT store_id k, COUNT(*) c FROM items WHERE updated_at>=? GROUP BY store_id ORDER BY store_id', [50]],
  ['all', 'dhahab_health_items', [71], 'SELECT store_id k, COUNT(*) c FROM items WHERE updated_at>=? GROUP BY store_id ORDER BY store_id', [71], false],
  ['all', 'dhahab_health_conflicts', [], "SELECT store_id k, COUNT(*) c FROM conflicts WHERE status='open' GROUP BY store_id ORDER BY store_id", []],
  // P5-S2.2 (0009): the rows of a period across the stores
  ['all', 'dhahab_metric_events', [0, 100], "SELECT id, store_id, t, type, before, after FROM subscription_events WHERE t>=? AND t<? ORDER BY t, id", [0, 100]],
  ['all', 'dhahab_metric_events', [50, 60], "SELECT id, store_id, t, type, before, after FROM subscription_events WHERE t>=? AND t<? ORDER BY t, id", [50, 60]],
  ['all', 'dhahab_metric_events', [61, 100], "SELECT id, store_id, t, type, before, after FROM subscription_events WHERE t>=? AND t<? ORDER BY t, id", [61, 100], false],
  ['all', 'dhahab_metric_paid', [0, 100], "SELECT id, store_id, kind, amount_iqd, decided_at FROM payment_orders WHERE status='approved' AND decided_at>=? AND decided_at<? ORDER BY decided_at NULLS FIRST, id", [0, 100]],
  ['all', 'dhahab_metric_paid', [32, 100], "SELECT id, store_id, kind, amount_iqd, decided_at FROM payment_orders WHERE status='approved' AND decided_at>=? AND decided_at<? ORDER BY decided_at NULLS FIRST, id", [32, 100], false],
  ['all', 'dhahab_metric_refunds', [0, 100], "SELECT id, store_id, refund_amount, refunded_at FROM refund_requests WHERE status='approved' AND refunded_at>=? AND refunded_at<? ORDER BY refunded_at NULLS FIRST, id", [0, 100], false], // no approved refund in the seed (dhahab_admin_refunds 'approved' finds none)
  ['one', 'dhahab_refund_view', ['rf-1'], 'SELECT r.*, o.amount_iqd order_amount, o.receipt_no, s.name store_name FROM refund_requests r JOIN payment_orders o ON o.id=r.order_id JOIN stores s ON s.id=r.store_id WHERE r.id=?', ['rf-1']],
];

test('registry: the dhahab_ functions are exactly CROSS_FUNCTIONS, SECURITY DEFINER, owned by dhahab_definer, fixed search_path, EXECUTE for dhahab_app only (the bootstrap step: dhahab_migrator only)', async () => {
  await withDb(async ({ sql }) => {
    const fns = await sql`SELECT p.proname, p.prosecdef, p.provolatile, pg_get_userbyid(p.proowner) owner, p.proconfig,
        has_function_privilege(${APP}, p.oid, 'EXECUTE') app, has_function_privilege('public', p.oid, 'EXECUTE') pub,
        has_function_privilege('dhahab_migrator', p.oid, 'EXECUTE') mig
      FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'dhahab\\_%' ORDER BY p.proname`;
    assert.deepEqual(fns.map((f) => f.proname), Object.keys(CROSS_FUNCTIONS).sort(), 'one function per registered path, no other');
    for (const f of fns) {
      const boot = f.proname === 'dhahab_bootstrap_partners'; // the start-up partner assignment: the one that writes, migrations connection only
      const snap = f.proname === 'dhahab_snap_insert'; // P5-S1.1: the daily snapshot row, written by the application's job
      const cpn = COUPON_WRITES.includes(f.proname); // C.1 review: the coupon writes (0026), the application's only way to write coupons
      assert.deepEqual([f.prosecdef, f.provolatile, f.owner, f.proconfig, f.app, f.pub, f.mig],
        [true, boot || snap || cpn ? 'v' : 's', 'dhahab_definer', ['search_path=pg_catalog, public'], !boot, false, boot], f.proname);
    }
    const writes = await sql`SELECT c.relname, has_table_privilege('dhahab_definer', c.oid, 'INSERT') i FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
      AND has_table_privilege('dhahab_definer', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE') ORDER BY c.relname`;
    assert.deepEqual(writes.map((w) => [w.relname, w.i]), [['coupon_redemptions', true], ['coupons', true], ['store_daily_snapshots', true], ['subscription_events', true], ['subscriptions', true]], 'dhahab_definer only inserts, for the bootstrap step and the snapshots, and writes the coupons (C.1 review)');
    for (const t of ['store_daily_snapshots', 'subscription_events', 'subscriptions']) {
      assert.equal((await sql`SELECT has_table_privilege('dhahab_definer', ${'public.' + t}, 'UPDATE,DELETE,TRUNCATE') w`)[0].w, false, t);
    }
    for (const t of ['coupons', 'coupon_redemptions']) { // C.1 review: updates the counters and the status, never deletes
      assert.equal((await sql`SELECT has_table_privilege('dhahab_definer', ${'public.' + t}, 'UPDATE') w`)[0].w, true, t);
      assert.equal((await sql`SELECT has_table_privilege('dhahab_definer', ${'public.' + t}, 'DELETE,TRUNCATE') w`)[0].w, false, t);
    }
    assert.equal((await sql`SELECT to_regprocedure('dhahab_session_user(text)') f`)[0].f, null, '4.8b: the st-less session read is gone');
    assert.equal((await sql`SELECT rolbypassrls b FROM pg_roles WHERE rolname='dhahab_definer'`)[0].b, false, 'it reads through its own SELECT policies');
  });
});

test('parity: through cross(), each function returns exactly the rows of the SQLite statement the code keeps', async () => {
  await withDb(async ({ ha, client, sql }) => {
    await seed(ha, sql);
    const app = client({ connection: { role: APP } });
    const a = client({}, { allowContextFree: true }); // the test sends the SQLite statements itself, as the superuser (PR 4.10)
    const tested = new Set();
    const key = (r) => JSON.stringify(Object.entries(r).sort());
    for (const [how, fn, fnArgs, liteSql, params, found = true, unordered = false] of CASES()) {
      tested.add(fn);
      const viaFn = await cross(app, how, fn, fnArgs, liteSql, params);
      const plain = how === 'one' ? await a.one(liteSql, params) : await a.all(liteSql, params); // the superuser's client: no RLS
      if (how === 'one' && plain) {
        assert.deepEqual(Object.values(viaFn), Object.values(plain), `${fn}(${fnArgs}): same values`);
        if (!liteSql.startsWith('SELECT 1 ')) assert.deepEqual(Object.keys(viaFn), Object.keys(plain), `${fn}: same columns`);
      } else if (unordered) {
        assert.deepEqual(viaFn.map(key).sort(), plain.map(key).sort(), `${fn}(${fnArgs})`);
      } else {
        assert.deepEqual(viaFn, plain, `${fn}(${fnArgs})`);
      }
      assert.equal(Boolean(how === 'one' ? viaFn : viaFn.length), found, `${fn}(${fnArgs}): finds rows or not, as the case says`);
    }
    const reads = Object.keys(CROSS_FUNCTIONS).filter((f) => f !== 'dhahab_bootstrap_partners' && f !== 'dhahab_snap_insert' && f !== 'dhahab_schema_state' && !COUPON_WRITES.includes(f)).sort(); // the coupon writes: coupons-rls.test.js
    assert.deepEqual([...tested].sort(), reads, 'every read function has a parity case (the bootstrap step is compared in context-billing-admin, the snapshot insert in snapshots-schema, the schema state, which has no SQLite statement, in pg-boot)');
  });
});

test('as dhahab_app without a context the plain statement sees nothing and the function finds the row; cross() refuses a store context and an unknown name', async () => {
  await withDb(async ({ ha, client, sql }) => {
    await seed(ha, sql);
    const app = client({ connection: { role: APP } });
    const raw = postgresApp(sql.options.database);
    try {
      assert.equal((await raw`SELECT * FROM customers WHERE token=${TOKEN_C}`).length, 0, 'RLS: no row without a context');
      assert.equal((await raw`SELECT * FROM dhahab_customer_by_token(${TOKEN_C})`)[0].store_id, 'S2');
    } finally { await raw.end({ timeout: 5 }); }
    const inStore = await caught(withStore('S1', () => cross(app, 'one', 'dhahab_customer_by_token', [TOKEN_C], 'SELECT * FROM customers WHERE token=? AND active=1', [TOKEN_C])));
    assert.match(inStore?.message ?? '', /مسار عابر للمتاجر داخل سياق المتجر S1/, 'a DEFINER function inside a store request could read another store');
    assert.match((await caught(cross(app, 'one', 'dhahab_nope', [], 'SELECT 1', [])))?.message ?? '', /غير مسجَّل/);
  });
});
function postgresApp(database) {
  return require('postgres').default(process.env.DATABASE_URL, { database, max: 1, connection: { role: APP }, onnotice: () => {} });
}

test('production paths as dhahab_app under RLS: sign-in, an API key request, both portals, the archive job; a token without st is refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'definer-'));
  try {
    await withDb(async ({ ha, client, sql }) => {
      const uid = await seed(ha, sql);
      const hApp = {};
      bindClient(hApp, client({ connection: { role: APP } }));
      const app = createApp(hApp, { uploadDir: dir, archiveDir: dir, googleClientId: '' });
      const call = async (method, p, { token, body, headers = {} } = {}) => {
        const raw = body === undefined ? '' : JSON.stringify(body);
        const req = { method, url: p, headers: { ...headers, ...(token ? { authorization: 'Bearer ' + token } : {}) }, async *[Symbol.asyncIterator]() { if (raw) yield raw; } };
        let status, out;
        await new Promise((resolve) => { app(req, { writeHead(s) { status = s; }, setHeader() {}, end(b) { out = b; resolve(); } }); });
        let parsed; try { parsed = JSON.parse(out); } catch { parsed = out; }
        return { status, body: parsed };
      };
      const lg = await call('POST', '/auth/login', { body: { store_id: 'S2', name: 'المالك', password: 'owner-pass-1' } });
      assert.equal(lg.status, 200, JSON.stringify(lg.body));
      assert.equal((await call('GET', '/state', { token: lg.body.token })).status, 200);
      const byName = await call('POST', '/auth/login', { body: { store_id: 'محل S1', name: 'المالك', password: 'owner-pass-1' } });
      assert.equal(byName.status, 200, 'the store found by its name: ' + JSON.stringify(byName.body));
      assert.equal(byName.body.store_id, 'S1');
      const pub = R.publicHandler(hApp);
      const pcall = async (p, headers = {}) => {
        const req = { method: 'GET', headers, async *[Symbol.asyncIterator]() {} };
        const res = { writeHead(s) { this.status = s; }, end(b) { this.body = b; } };
        assert.equal(await pub(req, res, new URL('http://local' + p)), true);
        return res;
      };
      const inv = await pcall('/api/v1/inventory', { 'x-api-key': 'dk_live_1' });
      assert.equal(inv.status, 200, String(inv.body).slice(0, 200));
      assert.equal(Number((await sql`SELECT last_used FROM api_keys WHERE id='K1'`)[0].last_used) > 0, true, 'the key is stamped in its store context');
      assert.equal((await pcall('/c/' + TOKEN_C)).status, 200);
      assert.equal((await pcall('/w/' + TOKEN_W)).status, 200);
      assert.equal((await pcall('/c/' + 'ab'.repeat(16))).status, 404);
      // L.13.3: the receipt verification page finds the invoice and the return through its function, the rest in the store's context
      for (const [tk, want] of [[TOKEN_INV, 'N1'], [TOKEN_RET, 'R1']]) { const r = await pcall('/r/' + tk); assert.equal(r.status, 200, String(r.body).slice(0, 300)); assert.ok(String(r.body).includes(want), want); }
      assert.equal((await pcall('/r/' + 'c3'.repeat(16))).status, 404);
      await sql`INSERT INTO invoices (id, store_id, no, type, t, by, lines, total, pay, received) VALUES ('inv-a', 'S2', 'S-1', 'sale', ${Date.UTC(2026, 0, 15)}, 'م', '[]', 0, 'cash', 1)`;
      await R.archiveMonths(hApp, dir, Date.UTC(2026, 3, 1));
      assert.ok(fs.existsSync(path.join(dir, 'S2', '2026-01.json')), 'the archive job lists the stores through its function');
      // a token without st, correctly signed: the server path refuses it (makeToken always sets st)
      const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const h = b64({ alg: 'HS256' }) + '.' + b64({ sub: uid, exp: Date.now() + 60e3 });
      const noSt = h + '.' + crypto.createHmac('sha256', process.env.JWT_SECRET).update(h).digest('base64url');
      assert.equal((await call('GET', '/state', { token: noSt })).status, 401);
      assert.equal((await caught(U.resolveSession(hApp, { sub: uid })))?.code, 'AUTH', '4.8b: a token without st is refused on PostgreSQL (no function reads a user by id alone)');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('4.8b as dhahab_app under RLS: every admin GET, a payment decision, the sweeps, the bootstrap step refused, and the duplicate-proof check from a store', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'definer-b-'));
  try {
    await withDb(async ({ ha, client, sql }) => {
      await seed(ha, sql);
      const hApp = {}, app = client({ connection: { role: APP } });
      bindClient(hApp, app);
      const A = require('../admin'), B = require('../billing'), P = require('../payments');
      const token = A.makeToken(await A.createAdmin(hApp, { name: 'مدير المنصة', password: 'admin-pass-123', role: 'owner' }), Date.now());
      const admin = async (method, p, body) => {
        const raw = body === undefined ? '' : JSON.stringify(body);
        const req = { method, headers: { authorization: 'Bearer ' + token }, socket: { remoteAddress: '127.0.0.1' }, async *[Symbol.asyncIterator]() { if (raw) yield Buffer.from(raw); } };
        let status, out;
        const res = { writeHead(s) { status = s; }, end(b) { out = b; }, setHeader() {} };
        assert.equal(await A.handler(hApp, { uploadDir: dir })(req, res, new URL('http://local' + p)), true);
        let parsed; try { parsed = JSON.parse(out); } catch { parsed = out; }
        return { status, body: parsed };
      };
      for (const p of ['/me', '/overview', '/subscribers', '/subscribers.csv', '/subscribers/S1', '/plans', '/settings', '/legal', '/admins', '/audit',
        '/payments', '/payments?status=pending', '/payments/po-1', '/refunds', '/refunds?status=new', '/refunds/rf-1', '/payment-methods']) {
        const r = await admin('GET', '/admin/api' + p);
        assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.body).slice(0, 300)}`);
      }
      const ov = (await admin('GET', '/admin/api/overview')).body;
      assert.equal(ov.pending_payments, 1);
      assert.equal(ov.pending_refunds, 1);
      assert.deepEqual((await admin('GET', '/admin/api/subscribers')).body.rows.map((r) => r.store_id), ['S1', 'S2'], 'both stores, through the functions');
      const rej = await admin('POST', '/admin/api/payments/po-1/reject', { reason: 'الإيصال غير واضح للمراجعة' });
      assert.equal(rej.status, 200, JSON.stringify(rej.body));
      assert.equal((await sql`SELECT status FROM payment_orders WHERE id='po-1'`)[0].status, 'rejected', 'the decision found the store by id and wrote under its lock and context');
      // the sweeps and the start-up step
      await sql`UPDATE subscriptions SET last_status='old'`;
      assert.deepEqual((await B.tick(hApp, Date.now())).map((m) => m.store_id).sort(), ['S1', 'S2']);
      assert.equal((await sql`SELECT status FROM payment_orders WHERE id='po-2'`)[0].status, 'expired', 'GET /payments ran the expiry sweep');
      await sql`INSERT INTO payment_orders (id, store_id, kind, plan_id, period, amount_iqd, status, created_at, expires_at) VALUES ('po-4', 'S1', 'subscribe', 'P0', 'month', 1, 'pending', 1, 2)`;
      assert.equal(await P.expireOrders(hApp, Date.now()), 1);
      await sql`INSERT INTO stores (id, name, created_at) VALUES ('S3', 'محل S3', 1)`;
      await assert.rejects(B.bootstrap(hApp, 7), (e) => e.code === '42501', 'the application may not run the start-up partner assignment');
      assert.equal((await sql`SELECT COUNT(*)::int n FROM subscriptions WHERE store_id='S3'`)[0].n, 0, 'nothing assigned, nothing seeded half-way');
      // the duplicate-proof check: a store's request sees that another store uploaded the same proof (yes or no only)
      assert.ok(await withStore('S2', () => cross(app, 'one', 'dhahab_proof_hash_seen', ['h-1'], 'SELECT 1 FROM payment_submissions WHERE proof_hash=?', ['h-1'])));
      assert.equal(await withStore('S2', () => app.one('SELECT 1 FROM payment_submissions WHERE proof_hash=?', ['h-1'])), undefined, 'the plain statement would miss it under RLS');
      // a lookup that a store request and the platform share: in the store's context the plain statement (RLS), without one the function
      assert.equal(await withStore('S2', () => P.getOrder(hApp, 'po-1')), undefined, 'S2 cannot read S1\'s order');
      assert.equal((await P.getOrder(hApp, 'po-1')).store_id, 'S1');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Review of 4.8b (المدير الفني بتفويض المالك 2026-12-22): the partner plan is free, so the start-up step that gives it runs on the
// migrations connection alone, and only for stores older than the moment 0004 ran on this database (a constant in the function body).
test('4.8b bootstrap step: dhahab_migrator runs it, and a store created after the migration never gets the partner plan', async () => {
  await withDb(async ({ ha, client, sql }) => {
    await sql`DELETE FROM subscriptions`;
    await sql`INSERT INTO stores (id, name, created_at) VALUES ('S3', 'محل S3', 1), ('S4', 'محل S4', ${Date.now() + 1})`;
    const mig = client({ connection: { role: 'dhahab_migrator' } });
    const got = await mig.all('SELECT * FROM dhahab_bootstrap_partners(?)', [7]);
    assert.deepEqual(got.map((r) => r.store_id), ['S1', 'S2', 'S3'], 'the old stores, as dhahab_migrator');
    assert.equal((await sql`SELECT COUNT(*)::int n FROM subscriptions WHERE store_id='S4'`)[0].n, 0, 'a store newer than the cutoff gets no partner plan');
    await require('../billing').bootstrap(ha, 8); // the migrations connection in these tests (the superuser that ran the migrations)
    assert.equal((await sql`SELECT COUNT(*)::int n FROM subscriptions WHERE store_id='S4'`)[0].n, 0, 'nor through billing.bootstrap');
    assert.equal((await sql`SELECT COUNT(*)::int n FROM subscription_events WHERE type='partner.assigned'`)[0].n, 3);
    const app = client({ connection: { role: APP } });
    await assert.rejects(app.all('SELECT * FROM dhahab_bootstrap_partners(?)', [9]), (e) => e.code === '42501', 'never the application');
  });
});
