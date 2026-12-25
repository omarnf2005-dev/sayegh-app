'use strict';
// P3-S.3 (docs/migration-plan.md «P3-S: PR plan»): the store export on a real PostgreSQL 16 server, through the adapter connected as
// dhahab_app under RLS in the store's context, as production runs. Needs DATABASE_URL. What it proves (the SQLite side, the route and
// the allowlist are in export-data.test.js):
//  1. every exported table reads on PostgreSQL with its named columns: the audit's user column (actor on PostgreSQL) comes back as
//     user, payment_submissions through payment_orders, the keyset batches past 500 rows;
//  2. the counts are the store's own rows, and no row of the other store is in the file, even where RLS alone would decide;
//  3. outside a store context the export refuses before any statement (STORE_CONTEXT_MISSING);
//  4. every column of each table's key or order is NOT NULL, so the one dynamic statement needs no NULLS clause.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { bindClient } = require('../lib/db/client-of.ts');
const { withStore } = require('../lib/db/store-context.ts');
const X = require('../lib/domain/export.ts');
const { withDb } = require('./lib/ops-pg.js');

const collect = async (h, store) => { let out = ''; await withStore(store, () => X.exportStore(h, store, async (s) => { out += s; }, 1000)); return out; };

test('PostgreSQL as dhahab_app under RLS: every table exports its named columns, the store\'s rows only, past one batch', async () => {
  await withDb(async ({ client, sql }) => {
    for (const s of ['S1', 'S2']) {
      await sql`INSERT INTO audit (store_id, t, type, actor, det, prev, hash) VALUES (${s}, 1, 'تصدير', ${'مستخدم ' + s}, ${'سجل ' + s}, 'GENESIS', ${'h-' + s})`;
      await sql`INSERT INTO api_keys (id, store_id, name, prefix, key_hash, sandbox, scopes, created_at, active) VALUES (${'K-' + s}, ${s}, 'مفتاح', 'dk_ab', ${'keyhash-' + s}, 0, 'read', 1, 1)`;
      await sql`INSERT INTO customers (id, store_id, name, token, id_image, created_at) VALUES (${'C-' + s}, ${s}, ${'زبون ' + s}, ${'ctok-' + s}, 'data:image/jpeg;base64,AAAA', 1)`;
      await sql`INSERT INTO payment_orders (id, store_id, kind, plan_id, period, amount_iqd, price_snapshot, status, provider, provider_ref, idempotency_key, created_by, created_at, expires_at)
        VALUES (${'O-' + s}, ${s}, 'subscribe', 'P0', 'month', 50000, '{}', 'submitted', 'manual', ${'pref-' + s}, ${'idem-' + s}, 'u', 1, 2)`;
      await sql`INSERT INTO payment_submissions (order_id, method, reference_no, paid_at, amount_claimed, proof_path, proof_mime, proof_hash, submitted_at, flags)
        VALUES (${'O-' + s}, 'card', ${'REF-' + s}, 1, 50000, ${'path-' + s}, 'image/png', ${'phash-' + s}, 1, '[]')`;
      await sql`INSERT INTO subscription_events (store_id, t, type, actor, reason) VALUES (${s}, 5, 'admin.extended', ${'مدير ' + s}, ${'ملاحظة ' + s})`;
    }
    await sql`INSERT INTO items ${sql(Array.from({ length: 1203 }, (_, i) => ({ id: 'x' + String(i).padStart(5, '0'), store_id: 'S1', name: 'قطعة', w: 2, k: 21, origin: 'عراقي', updated_at: 1 })))}`;
    const app = client({ connection: { role: 'dhahab_app' } }), h = {};
    bindClient(h, app);
    const text = await collect(h, 'S1'), j = JSON.parse(text);
    assert.equal(j.store_id, 'S1');
    for (const v of ['S2', 'keyhash-S1', 'ctok-S1', 'pref-S1', 'idem-S1', 'path-S1', 'phash-S1', 'مدير S1', 'ملاحظة S1', 'tok-S1']) assert.ok(!text.includes(v), 'left the store or a secret: ' + v);
    for (const [t, s] of Object.entries(X.SPEC)) {
      const want = t === 'stores' ? 1 : t === 'payment_submissions'
        ? (await sql`SELECT COUNT(*)::int n FROM payment_submissions WHERE order_id IN (SELECT id FROM payment_orders WHERE store_id='S1')`)[0].n
        : (await sql.unsafe(`SELECT COUNT(*)::int n FROM ${t} WHERE store_id='S1'`))[0].n;
      assert.equal(j.tables[t].length, want, t);
      for (const row of j.tables[t]) assert.deepEqual(Object.keys(row).sort(), t === 'subscription_events' ? ['after', 'before', 'by', 'id', 'reason', 't', 'type'] : [...s.cols].sort(), t);
    }
    assert.deepEqual(j.tables.audit.map((a) => [a.user, a.det]), [['مستخدم S1', 'سجل S1']], 'actor on PostgreSQL comes back as user');
    assert.equal(j.tables.items.length, 1207, 'past two batches of 500 (the four items of withDb and 1203)');
    assert.equal(new Set(j.tables.items.map((i) => i.id)).size, 1207);
    assert.deepEqual(j.tables.payment_submissions.map((p) => p.reference_no), ['REF-S1']);
    assert.deepEqual(j.tables.subscription_events.map((e) => [e.by, e.reason]), [['platform', null]]);
    await assert.rejects(() => X.exportStore(h, 'S1', async () => {}, 1000), (e) => e.code === 'STORE_CONTEXT_MISSING');
    // the order of every table is total and needs no NULLS clause: each column of its key (or order) is NOT NULL here, so the
    // order-by guards may skip this one dynamic statement (parity.test.js and order-by-guard.test.js)
    const nullable = new Set((await sql`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public' AND is_nullable='YES'`).map((r) => r.table_name + '.' + r.column_name));
    const orderCols = Object.entries(X.SPEC).flatMap(([t, s]) => (s.key.length ? s.key : s.order.split(',')).map((c) => t + '.' + c));
    assert.deepEqual(orderCols.filter((c) => nullable.has(c)), [], 'a key or order column that may be NULL');
  });
});
