'use strict';
// M1.2b-H3: every production statement that reads or writes a composite-PK table (PRIMARY KEY(store_id, ...), decisions 30 and 33)
// must constrain that table's store_id. On SQLite an id is globally unique, so `WHERE id=?` is safe there; on PostgreSQL the same
// id can exist in two stores, so an id-only SELECT reads, and an id-only UPDATE writes, rows of more than one store.
// Static part: the composite tables come from the migrated PostgreSQL schema; the scan (test-pg/lib/store-scope-scan.js) fails on any
// production statement that references one without a store_id comparison, unless it is in ALLOW with a written reason.
// Dynamic part: two stores that use the SAME ids; the real fixed statement texts (taken from the production scan, not retyped)
// run for one store and must touch or return only that store's rows.
// Separate from `npm test`; needs DATABASE_URL.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const postgres = require('postgres').default;
const { migrate } = require('../lib/db/migrate.ts');
const { createPostgresClient } = require('../lib/db/adapters/postgres.ts');
const { assembled, assembledOf, unconstrained, bare } = require('./lib/store-scope-scan.js');

const URL_ = process.env.DATABASE_URL;
const NAME = `t_storescope_${process.pid}`;
let admin;
let raw;
let client;
let composite;

before(async () => {
  admin = postgres(URL_, { max: 1, onnotice: () => {} });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE ${NAME}`);
  raw = postgres(URL_, { database: NAME, max: 1, onnotice: () => {} });
  await migrate(raw);
  client = createPostgresClient(URL_, { database: NAME, max: 1, onnotice: () => {} }, { allowContextFree: true }); // the test sends SQL text itself (PR 4.10)
  const rows = await raw.unsafe(`
    SELECT c.relname AS t, array_agg(a.attname::text ORDER BY k.ord) AS cols
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum, ord) ON true
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
    WHERE i.indisprimary AND n.nspname = 'public'
    GROUP BY c.relname, i.indexrelid`);
  composite = new Set(rows.filter((r) => r.cols.length > 1 && r.cols.includes('store_id')).map((r) => r.t));
});
after(async () => {
  if (client) await client.end({ timeout: 5 });
  if (raw) await raw.end({ timeout: 5 });
  if (admin) {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
    await admin.end({ timeout: 5 });
  }
});

const flat = (sql) => bare(sql).replace(/\s+/g, ' ');
const DML_START = /^\s*(SELECT|UPDATE|DELETE|WITH|INSERT|REPLACE)\b/i;

// Statements that legitimately do not constrain store_id. Every entry needs a written reason (>= 20 characters).
const ALLOW = [
  ['lib/domain/health.ts', 'SELECT store_id k, COUNT(*) c FROM items', 'platform health score (P5-S2.3): counts the items changed in 30 days per store with GROUP BY store_id, read only into a Map for the owner of the platform, through dhahab_health_items on PostgreSQL (the SQLite statement mirrors it)'],
  ['lib/domain/admin.ts', 'SELECT store_id k, COUNT(*) c FROM branches', 'platform dashboard: counts branches per store with GROUP BY store_id, read only into a Map for the owner of the platform, so it must span all stores'],
  ['lib/domain/admin.ts', 'SELECT store_id k, COUNT(*) c FROM invoices', 'platform dashboard: counts invoices per store with GROUP BY store_id, read only into a Map for the owner of the platform, so it must span all stores'],
  ['lib/domain/snapshots.ts', 'SELECT DISTINCT store_id FROM store_daily_snapshots WHERE day=?', 'platform job (P5-S1.2): the stores that already have a snapshot of the day, across the stores, read only, through dhahab_snap_taken on PostgreSQL (the SQLite statement mirrors it); the table is the platform\'s alone (P5-S1.1)'],
  ['lib/domain/snapshots.ts', 'SELECT x.* FROM store_daily_snapshots x WHERE x.day=?', 'platform read (P5-S1.2): the latest rev of each store for one day, across the stores, read only, through dhahab_snap_day on PostgreSQL (the SQLite statement mirrors it); the table is the platform\'s alone (P5-S1.1)'],
  ['lib/domain/messages.ts', 'SELECT m.id message_id, (SELECT COUNT(*) FROM message_deliveries d WHERE d.message_id=m.id)', 'platform console (P4-S.2): counts the deliveries, reads and dismissals of each platform message across the stores, read only, through dhahab_msg_stats on PostgreSQL (the SQLite form of the same statement)'],
  ['db.js', 'UPDATE items SET added_at=updated_at WHERE added_at IS NULL', 'one-off startup backfill of the SQLite database (addCols migration): it must repair the rows of every store'],
  ['db.js', 'INSERT INTO origins(store_id,name,active) SELECT DISTINCT store_id, origin, 1 FROM wages', 'one-off startup backfill of the SQLite database: it copies the wage origins of every store into origins'],
  ['lib/api/public.ts', 'SELECT * FROM customers WHERE token=? AND active=1', 'customer portal: the 32-hex token (UNIQUE index ux_cust_token) identifies the customer and therefore the store; the store is derived from the row, not given'],
  ['lib/api/public.ts', "SELECT 'invoice' AS kind, store_id, id FROM invoices WHERE verify_token=? UNION ALL SELECT 'return' AS kind, store_id, id FROM sale_returns WHERE verify_token=?", 'receipt verification page (L.13.3): the 32-hex code (UNIQUE indexes ux_inv_verify and ux_ret_verify) identifies the document and therefore the store; the page reads the rest in that store\'s context (withStore); on PostgreSQL through dhahab_receipt_by_token (0024)'],
  ['lib/api/public.ts', 'SELECT * FROM workshops WHERE token=? AND active=1', 'workshop portal: the 32-hex token (UNIQUE index ux_ws_token) identifies the workshop and therefore the store; the store is derived from the row, not given'],
];
const allowed = (s) => ALLOW.find(([file, prefix]) => s.file === file && flat(s.sql).startsWith(flat(prefix)));

const production = () => assembled().filter((s) => DML_START.test(s.sql));
const touching = (s) => unconstrained(s.sql, composite);

test('store scope: the composite-PK tables come from the migrated schema (every PRIMARY KEY with store_id and more than one column)', () => {
  for (const t of ['items', 'customers', 'invoices', 'suppliers', 'workshops', 'work_orders', 'purchase_orders', 'po_receipts', 'supplier_payments', 'wa_queue', 'amanat', 'wages', 'origins', 'branches', 'goaml', 'pos_tx', 'ops', 'reviews', 'invoice_lines', 'item_labels', 'user_names', 'doc_counters', 'sale_returns', 'sale_return_lines', 'store_daily_snapshots', 'message_deliveries', 'message_reads']) { // item_labels: M3.4c.0; store_daily_snapshots: P5-S1.1
    assert.ok(composite.has(t), `${t} is composite`);
  }
  for (const t of ['users', 'stores', 'audit', 'price_history', 'conflicts', 'api_keys', 'subscriptions', 'store_meta']) assert.ok(!composite.has(t), `${t} is single-column`);
  assert.equal(composite.size, 27, [...composite].sort().join(' '));
});

test('store scope: every production statement on a composite-PK table constrains its store_id, or is in the allowlist with a reason', () => {
  const stmts = production();
  const refs = stmts.filter((s) => touching(s).length);
  const offenders = refs.filter((s) => !allowed(s)).map((s) => `${s.file}:${s.line}: ${touching(s).map((u) => `${u.op} ${u.table}`).join('; ')} :: ${flat(s.sql).slice(0, 110)}`);
  assert.deepEqual(offenders, [], 'add `AND store_id=?` (or the qualified form in a JOIN), or an allowlist entry with a reason');
  assert.deepEqual(stmts.filter((s) => s.unresolved).map((s) => `${s.file}:${s.line}`), [], 'a statement built from a non-literal piece cannot be checked: write it as a literal or add a reasoned ALLOW entry');
  assert.ok(stmts.length > 300, `not vacuous (${stmts.length} production statements scanned)`);
  const onComposite = stmts.filter((s) => [...flat(s.sql).matchAll(/\b(?:FROM|JOIN|UPDATE)\s+([a-z_]+)/gi)].some((m) => composite.has(m[1].toLowerCase())));
  assert.ok(onComposite.length > 100, `not vacuous (${onComposite.length} statements on composite tables)`);
});

test('store scope: every allowlist entry is alive (matches a statement that would otherwise fail) and has a reason of at least 20 characters', () => {
  const needing = production().filter((s) => touching(s).length);
  const bad = ALLOW.filter(([file, prefix, reason]) => !needing.some((s) => s.file === file && flat(s.sql).startsWith(flat(prefix))) || typeof reason !== 'string' || reason.trim().length < 20);
  assert.deepEqual(bad.map((e) => e[1]), []);
  assert.equal(new Set(ALLOW.map((e) => e[0] + e[1])).size, ALLOW.length, 'no duplicate entries');
});

test('store scope: the classifier itself (id-only SELECT/UPDATE/DELETE, JOIN, subquery, alias and a correct statement)', () => {
  const bad = (sql) => unconstrained(sql, composite).map((u) => `${u.op} ${u.table}`);
  assert.deepEqual(bad('SELECT * FROM items WHERE id=?'), ['SELECT items']);
  assert.deepEqual(bad('UPDATE items SET status=? WHERE id=?'), ['UPDATE items']);
  assert.deepEqual(bad('DELETE FROM customers WHERE id=?'), ['DELETE customers']);
  assert.deepEqual(bad('SELECT 1 FROM items WHERE id=? AND store_id=?'), []);
  assert.deepEqual(bad('UPDATE items SET status=? WHERE store_id=? AND id=?'), []);
  assert.deepEqual(bad('SELECT i.name FROM amanat a JOIN items i ON i.id=a.item_id WHERE a.store_id=?'), ['SELECT items'], 'a JOIN on ids alone');
  assert.deepEqual(bad('SELECT i.name FROM amanat a JOIN items i ON i.id=a.item_id AND i.store_id=a.store_id WHERE a.store_id=?'), []);
  assert.deepEqual(bad('SELECT 1 FROM invoices x WHERE x.store_id=? AND x.id IN (SELECT invoice_id FROM invoice_lines WHERE item_id=?)'), ['SELECT invoice_lines'], 'a subquery has its own scope');
  assert.deepEqual(bad('SELECT 1 FROM invoices x WHERE x.store_id=? AND x.id IN (SELECT invoice_id FROM invoice_lines l WHERE l.store_id=x.store_id AND l.item_id=?)'), []);
  assert.deepEqual(bad('SELECT store_id FROM items WHERE id=?'), ['SELECT items'], 'selecting store_id is not comparing it');
  assert.deepEqual(bad('SELECT * FROM stores WHERE id=?'), [], 'a single-column table is not checked');
  assert.deepEqual(bad("UPDATE items SET note='store_id=' WHERE id=?"), ['UPDATE items'], 'a string literal is not a predicate');
  const [open] = assembledOf('x.js', "db.prepare('SELECT * FROM items WHERE id=?' + extra)");
  assert.equal(open.unresolved, true, 'a non-literal piece appended with + makes the statement unresolved');
  const [closed] = assembledOf('x.js', "db.prepare('SELECT * FROM items WHERE id=?' + ' AND store_id=?')");
  assert.equal(closed.unresolved, false, 'a fully literal statement is resolved');
});

// ------------------------------------------------------------------ dynamic: two stores with the same ids

const A = 'store-a';
const B = 'store-b';

async function seed() {
  // several composite tables have no foreign key to stores, so the tables are emptied explicitly
  await raw.unsafe(`TRUNCATE stores, ${[...composite].join(', ')} CASCADE`);
  for (const s of [A, B]) {
    await raw.unsafe('INSERT INTO stores(id,name,created_at) VALUES($1,$1,1)', [s]);
    await raw.unsafe('INSERT INTO suppliers(id,store_id,name) VALUES($1,$2,$2)', ['sp1', s]);
    await raw.unsafe('INSERT INTO workshops(id,store_id,name,token) VALUES($1,$2,$2,$3)', ['ws1', s, 'wtok-' + s]);
    await raw.unsafe('INSERT INTO customers(id,store_id,name,token,created_at) VALUES($1,$2,$2,$3,1)', ['c1', s, 'ctok-' + s]);
    await raw.unsafe("INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES($1,$2,$2,1,21,'x',1)", ['i1', s]);
    await raw.unsafe("INSERT INTO purchase_orders(id,store_id,no,supplier_id,currency,fx_rate,lines,due,created_t,by) VALUES('po1',$1,'P1','sp1','IQD',1,'[]','2026-01-01',1,'u')", [s]);
    await raw.unsafe("INSERT INTO po_receipts(id,store_id,po_id,t,by,w_total,value_iqd,extra_iqd,pieces,detail) VALUES('rc1',$1,'po1',1,'u',1,0,0,1,$1)", [s]);
    await raw.unsafe("INSERT INTO supplier_payments(id,store_id,supplier_id,t,amount,by) VALUES('pay1',$1,'sp1',1,5,'u')", [s]);
    await raw.unsafe("INSERT INTO work_orders(id,store_id,no,workshop_id,t_sent,due,w_in,k,w_expected,gp_in,by) VALUES('wo1',$1,'W1','ws1',1,'2026-01-01',1,21,1,1,'u')", [s]);
    await raw.unsafe("INSERT INTO wa_queue(id,store_id,t,phone,text,kind,by,updated_t) VALUES('wq1',$1,1,'1','t','k','u',1)", [s]);
    await raw.unsafe("INSERT INTO amanat(item_id,store_id,customer,reason,due,t,cust_id) VALUES('i1',$1,$1,'r','2026-01-01',1,'c1')", [s]);
  }
  // ids that only store B has: a lookup for store A must find nothing
  await raw.unsafe("INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES('only-b',$1,$1,1,21,'x',1)", [B]);
  await raw.unsafe("INSERT INTO customers(id,store_id,name,token,created_at) VALUES('only-b',$1,$1,'ctok-only-b',1)", [B]);
  await raw.unsafe("INSERT INTO suppliers(id,store_id,name) VALUES('only-b',$1,$1)", [B]);
  await raw.unsafe("INSERT INTO workshops(id,store_id,name,token) VALUES('only-b',$1,$1,'wtok-only-b')", [B]);
  await raw.unsafe("INSERT INTO purchase_orders(id,store_id,no,supplier_id,currency,fx_rate,lines,due,created_t,by) VALUES('only-b',$1,'P9','sp1','IQD',1,'[]','2026-01-01',1,'u')", [B]);
  await raw.unsafe("INSERT INTO work_orders(id,store_id,no,workshop_id,t_sent,due,w_in,k,w_expected,gp_in,by) VALUES('only-b',$1,'W9','ws1',1,'2026-01-01',1,21,1,1,'u')", [B]);
  await raw.unsafe("INSERT INTO supplier_payments(id,store_id,supplier_id,t,amount,by) VALUES('only-b',$1,'sp1',1,5,'u')", [B]);
  await raw.unsafe("INSERT INTO wa_queue(id,store_id,t,phone,text,kind,by,updated_t) VALUES('only-b',$1,1,'1','t','k','u',1)", [B]);
}

/** The production statements of `file` that start with `prefix`, as rebuilt by the scan (placeholders as `?`). */
function find(file, prefix) {
  const hits = production().filter((s) => s.file === file && flat(s.sql).startsWith(flat(prefix)));
  assert.ok(hits.length >= 1, `no production statement ${file}: ${prefix}`);
  return hits.map((s) => s.sql);
}

const PK = { items: 'id', customers: 'id', workshops: 'id', suppliers: 'id', work_orders: 'id', purchase_orders: 'id', wa_queue: 'id', amanat: 'item_id', supplier_payments: 'id', po_receipts: 'id' };
const snap = async (table, store) => JSON.stringify(await raw.unsafe(`SELECT * FROM ${table} WHERE store_id=$1 ORDER BY ${PK[table]}`, [store]));

/** Run an UPDATE for store A that matches one id used by both stores: exactly one row changes and store B's rows are untouched. */
async function writeScoped(file, prefix, table, params) {
  for (const sql of find(file, prefix)) {
    await seed();
    const before = await snap(table, B);
    const res = await client.run(sql, params);
    assert.equal(Number(res.changes), 1, `${file}: ${prefix}: changed ${res.changes} rows, expected only the caller's`);
    assert.equal(await snap(table, B), before, `${file}: ${prefix}: store B changed`);
    assert.notEqual(await snap(table, A), '[]');
  }
}

/** A read for store A: the id both stores use returns one row (store A's); an id only store B has returns nothing. */
async function readScoped(file, prefix, params, onlyB, marker = null) {
  for (const sql of find(file, prefix)) {
    await seed();
    const rows = await client.all(sql, params);
    assert.equal(rows.length, 1, `${file}: ${prefix}: ${rows.length} rows for an id used by both stores`);
    if (marker) assert.equal(rows[0][marker], A, `${file}: ${prefix}: row of another store`);
    if (onlyB) assert.equal((await client.all(sql, onlyB)).length, 0, `${file}: ${prefix}: found another store's row`);
  }
}

test('store scope (PostgreSQL, two stores with the same ids): items statements of ops.js and ext.js touch and return only the caller store', async () => {
  await writeScoped('lib/domain/ext.ts', 'UPDATE items SET branch_id=?', 'items', ['b2', 5, 'i1', A]);
  await writeScoped('lib/domain/ext.ts', 'UPDATE items SET pub=?', 'items', [1, 'i1', A]);
  await writeScoped('lib/domain/ext.ts', "UPDATE items SET status='',note=?", 'items', ['n', 5, 'i1', A]); // sent to the workshop, and consumed on receipt
  await writeScoped('lib/domain/ops.ts', 'UPDATE items SET stamped=1', 'items', ['S1', 5, 'i1', A]);
  await writeScoped('lib/domain/ops.ts', 'UPDATE items SET status=?,note=?', 'items', ['كسر', 'n', 5, 'i1', A, 'جديد', 'محجوزة', 'عند الورشة']); // item.setstatus: guard on the hold statuses (3b PR 3)
  await writeScoped('lib/domain/ops.ts', "UPDATE items SET status='',note=?", 'items', ['n', 5, 'i1', A]); // amanah.return
  await writeScoped('lib/domain/ops.ts', "UPDATE items SET status='',ver=ver+1", 'items', [5, 'i1', A]); // sale
  await readScoped('lib/domain/ops.ts', 'SELECT store_id FROM items WHERE id=?', ['i1', A], ['only-b', A], 'store_id');
  await readScoped('lib/domain/ops.ts', 'SELECT 1 FROM items WHERE id=?', ['i1', A], ['only-b', A]);
  await readScoped('lib/domain/ext.ts', 'SELECT 1 FROM items WHERE id=?', ['i1', A], ['only-b', A]);
});

test('store scope (PostgreSQL, two stores with the same ids): customers, workshops and suppliers lookups and updates touch only the caller store', async () => {
  await readScoped('lib/domain/ext.ts', 'SELECT * FROM customers WHERE id=?', ['c1', A], ['only-b', A], 'name');
  await writeScoped('lib/domain/ext.ts', 'UPDATE customers SET name=?', 'customers', ['n', 'p', 'i', 'x', null, 1, 'c1', A]);
  await readScoped('lib/api/routes/reports.ts', 'SELECT name,phone,id_no FROM customers WHERE id=?', ['c1', A], ['only-b', A], 'name');
  await readScoped('lib/domain/ext.ts', 'SELECT * FROM workshops WHERE id=?', ['ws1', A], ['only-b', A], 'name');
  await writeScoped('lib/domain/ext.ts', 'UPDATE workshops SET name=?', 'workshops', ['n', 'p', 1, 'ws1', A]);
  await readScoped('lib/domain/ext.ts', 'SELECT * FROM suppliers WHERE id=?', ['sp1', A], ['only-b', A], 'name');
  await writeScoped('lib/domain/ext.ts', 'UPDATE suppliers SET name=?', 'suppliers', ['n', 'p', 'x', 1, 'sp1', A]);
});

test('store scope (PostgreSQL, two stores with the same ids): work orders, including the workshop portal, touch and return only the caller store', async () => {
  await readScoped('lib/domain/ext.ts', 'SELECT 1 FROM work_orders WHERE id=?', ['wo1', A], ['only-b', A]);
  await writeScoped('lib/domain/ext.ts', 'UPDATE work_orders SET status=? WHERE id=?', 'work_orders', ['ready', 'wo1', A]);
  await writeScoped('lib/domain/ext.ts', "UPDATE work_orders SET status='received'", 'work_orders', [9, 1, 0, 0, 0, 0, 0, 'n', 'wo1', A]);
  await readScoped('lib/api/public.ts', 'SELECT * FROM work_orders WHERE id=?', ['wo1', A, 'ws1'], ['only-b', A, 'ws1'], 'store_id');
  await writeScoped('lib/api/public.ts', 'UPDATE work_orders SET status=? WHERE id=?', 'work_orders', ['ready', 'wo1', A]);
});

test('store scope (PostgreSQL, two stores with the same ids): purchase orders, receipts and supplier payments touch and return only the caller store', async () => {
  await readScoped('lib/domain/ext.ts', 'SELECT 1 FROM purchase_orders WHERE id=?', ['po1', A], ['only-b', A]);
  await writeScoped('lib/domain/ext.ts', 'UPDATE purchase_orders SET status=?', 'purchase_orders', ['partial', 5, 'po1', A]);
  await readScoped('lib/domain/ext.ts', 'SELECT detail FROM po_receipts WHERE po_id=?', ['po1', A], ['only-b', A], 'detail');
  await readScoped('lib/domain/ext.ts', 'SELECT 1 FROM supplier_payments WHERE id=?', ['pay1', A], ['only-b', A]);
});

test('store scope (PostgreSQL, two stores with the same ids): WhatsApp queue, amanat and the amanat-items join touch and return only the caller store', async () => {
  await readScoped('lib/domain/ext.ts', 'SELECT 1 FROM wa_queue WHERE id=?', ['wq1', A], ['only-b', A]);
  await writeScoped('lib/domain/ext.ts', 'UPDATE wa_queue SET status=?', 'wa_queue', ['sent', 5, 'wq1', A]);
  await writeScoped('lib/domain/ops.ts', 'UPDATE amanat SET returned_at=?', 'amanat', [5, 'u', 'i1', A]);
  // customer portal: the join of amanat with items must stay inside the amanat row's store (the same item id exists in both)
  // M1.6.12 (PERF-6): the portal page reads a.item_id for its cursor, and the scanned text carries the cursor clause (three '' : every row)
  await readScoped('lib/api/public.ts', 'SELECT a.item_id,a.reason,a.due,i.name,i.w,i.k FROM amanat a JOIN items i', [A, 'c1', '', '', ''], null, 'name');
});
