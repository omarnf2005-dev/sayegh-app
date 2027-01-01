'use strict';
// L15 (engineering review 2027-01-01): the platform console's store health counts each store's items changed in the last 30
// days (lib/domain/health.ts, dhahab_health_items). Without an index on items.updated_at that read scanned every item of every
// store (490 ms on 5.5 million rows). 0029_items_updated.sql and db.js add ix_items_updated; this test proves that PostgreSQL can
// use it for the exact query (EXPLAIN with sequential scans off, as test-pg/login-protection.test.js does for login_guard), that
// db.js has the same index for SQLite, and that the health counts themselves are unchanged. Separate from the 412. Needs DATABASE_URL.
if (!process.env.DATABASE_URL) { console.error('test:pg needs DATABASE_URL'); process.exit(1); }
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dbjs = require('../db.js');
const { withDb } = require('./lib/ops-pg.js');

const health = fs.readFileSync(path.join(__dirname, '..', 'lib', 'domain', 'health.ts'), 'utf8');
const QUERY = health.match(/'dhahab_health_items', \[since\], '([^']+)'/)[1];

test('the query is the one health.ts runs, and 0029 adds the index', () => {
  assert.equal(QUERY, 'SELECT store_id k, COUNT(*) c FROM items WHERE updated_at>=? GROUP BY store_id ORDER BY store_id');
  const m = fs.readFileSync(path.join(__dirname, '..', 'lib', 'db', 'migrations', '0029_items_updated.sql'), 'utf8').replace(/^--.*$/gm, '').trim();
  assert.equal(m, 'CREATE INDEX ix_items_updated ON items(updated_at);');
});

test('PostgreSQL: the health read of recent items can use ix_items_updated', async () => {
  await withDb(async ({ sql }) => {
    await sql`SET enable_seqscan = off`;
    try {
      const plan = (await sql.unsafe('EXPLAIN ' + QUERY.replace('?', '$1'), [Date.now() - 30 * 864e5])).map((r) => r['QUERY PLAN']).join('\n');
      assert.match(plan, /ix_items_updated/, plan);
    } finally { await sql`RESET enable_seqscan`; }
  }, { items: [] });
});

test('SQLite: db.js has the same index, and the counts are what they were', async () => {
  const db = await dbjs.open(':memory:');
  // SQLite (development only) keeps choosing its own plan on an unanalysed table; what matters there is that the index exists
  assert.equal(db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='ix_items_updated'").get().sql, 'CREATE INDEX ix_items_updated ON items(updated_at)');
  for (const st of ['S1', 'S2']) db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)').run(st, 'محل ' + st, 1);
  const now = Date.now(), add = db.prepare("INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,barcode,note,updated_at,added_at,branch_id) VALUES(?,?,?,?,?,?,'جديد',1,?,'',?,?,'main')");
  for (const [id, st, t] of [['a1', 'S1', now], ['a2', 'S1', now - 40 * 864e5], ['b1', 'S2', now - 864e5]]) add.run(id, st, 'قطعة', 1, 21, 'تركي', 'B' + id, t, t);
  assert.deepEqual(db.prepare(QUERY).all(now - 30 * 864e5).map((r) => ({ ...r })), [{ k: 'S1', c: 1 }, { k: 'S2', c: 1 }]);
});
