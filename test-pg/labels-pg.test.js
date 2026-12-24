'use strict';
// M3.4c.0 (docs/migration-plan.md «M3.4c: PR plan»; the owner's explicit approval 2026-12-24): labels.set and label.printed on a real
// PostgreSQL 16 server, through applyOp and the adapter connected as dhahab_app (under RLS), as production runs. Separate from
// `npm test` (the 412 stay untouched). Needs DATABASE_URL. What it proves (the SQLite side is in labels.test.js):
//  1. labels.set writes the five columns of 0005_labels.sql; label.printed inserts then adds one on a reprint (ON CONFLICT … DO UPDATE);
//  2. as dhahab_app, store S2 sees no row of S1 in item_labels, and cannot write one (42501).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const postgres = require('postgres').default;
const { bindClient } = require('../lib/db/client-of.ts');
const O = require('../ops');
const { URL_, withDb } = require('./lib/ops-pg.js');

const ctx = (store, role = 'owner') => ({ store, user: { name: role === 'owner' ? 'المالك' : 'البائع', role, branch_id: 'main' } });
let n = 0;
const op = (type, payload) => ({ op_id: `op-lpg-${++n}-${Math.random().toString(36).slice(2, 8)}`, type, payload, t: Date.now() });

test('PostgreSQL as dhahab_app: labels.set and label.printed write their rows, and another store sees and writes none of them', async () => {
  await withDb(async ({ client, sql, name }) => {
    const app = client({ connection: { role: 'dhahab_app' } }), h = {};
    bindClient(h, app);
    assert.equal((await O.applyOp(h, ctx('S1'), op('labels.set', { on: true, size: '72x10', code: 'qr', dpi: 300, dx: -12 }))).status, 'applied');
    assert.deepEqual({ ...(await sql`SELECT labels_on,label_size,label_code,label_dpi,label_dx FROM stores WHERE id='S1'`)[0] },
      { labels_on: 1, label_size: '72x10', label_code: 'qr', label_dpi: 300, label_dx: -12 });
    assert.deepEqual({ ...(await sql`SELECT labels_on,label_size,label_code,label_dpi,label_dx FROM stores WHERE id='S2'`)[0] },
      { labels_on: 0, label_size: '40x25', label_code: 'auto', label_dpi: 203, label_dx: 0 }, 'S2 keeps the defaults of 0005, as db.js');
    assert.equal((await O.applyOp(h, ctx('S1', 'seller'), op('label.printed', { item_ids: ['i1', 'i2'] }))).status, 'applied');
    assert.equal((await O.applyOp(h, ctx('S1'), op('label.printed', { item_ids: ['i2'] }))).status, 'applied');
    const rows = await sql`SELECT store_id,item_id,n,by FROM item_labels ORDER BY item_id`;
    assert.deepEqual(rows.map((r) => [r.store_id, r.item_id, r.n, r.by]), [['S1', 'i1', 1, 'البائع'], ['S1', 'i2', 2, 'المالك']]);
    assert.equal((await sql`SELECT COUNT(*)::int n FROM audit WHERE store_id='S1' AND type='طباعة ملصق'`)[0].n, 2);
    const asApp = postgres(URL_, { database: name, max: 1, connection: { role: 'dhahab_app' }, onnotice: () => {} });
    try {
      const ROLLBACK = new Error('rollback');
      let seen, err;
      await asApp.begin(async (tx) => {
        await tx`SELECT set_config('app.store_id', 'S2', true)`;
        seen = (await tx`SELECT COUNT(*)::int n FROM item_labels`)[0].n;
        try { await tx`SAVEPOINT a`; await tx`INSERT INTO item_labels(store_id,item_id,t,by,n) VALUES('S1','i3',1,'x',1)`; } catch (e) { err = e; await tx`ROLLBACK TO SAVEPOINT a`; }
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
      assert.equal(seen, 0, 'S2 sees no row of S1');
      assert.equal(err && err.code, '42501', 'nor writes one');
    } finally { await asApp.end({ timeout: 5 }); }
  });
});
