'use strict';
// M1.2b batch 1: PostgreSQL baseline + migration runner. Separate from `npm test` (the 375 count is unchanged).
// Needs DATABASE_URL (a role that may CREATE DATABASE). Every test works in its own scratch database.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const postgres = require('postgres').default;
const { migrate, loadMigrations, MIGRATIONS_DIR } = require('../lib/db/migrate.ts');
const { open: openSqlite, SCHEMA } = require('../db');

const URL = process.env.DATABASE_URL;
const admin = postgres(URL, { max: 1, onnotice: () => {} });
let seqNo = 0;
const connect = (db) => postgres(URL, { database: db, max: 2, onnotice: () => {} });

// A fresh empty database per call; dropped afterwards.
async function withDb(fn, { migrated = true } = {}) {
  const name = `t_m12b_${process.pid}_${++seqNo}`;
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const sql = connect(name);
  try {
    if (migrated) await migrate(sql);
    return await fn(sql, name);
  } finally {
    await sql.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
  }
}
after(async () => { await admin.end({ timeout: 5 }); });

const tmpDirs = [];
const copyMigrations = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  tmpDirs.push(d);
  for (const f of fs.readdirSync(MIGRATIONS_DIR)) fs.copyFileSync(path.join(MIGRATIONS_DIR, f), path.join(d, f));
  return d;
};
after(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true }); });

// Run a statement, return { code, message } of the error or null.
const attempt = async (sql, text) => {
  try { await sql.unsafe(text); return null; } catch (e) { return { code: e.code, message: e.message }; }
};

// ---------------------------------------------------------------- runner

// PR 4.7: the shipped migrations are 0001_baseline, 0002_roles_rls (4.7) and later ones; the runner tests below follow the directory, and the files they
// add themselves are numbered 0099 so as not to clash with a shipped number.
const SHIPPED = loadMigrations().map((m) => m.file);
const N = SHIPPED.length;

test('baseline applies on an empty database and is recorded', async () => {
  await withDb(async (sql) => {
    const rows = await sql`SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version`;
    assert.equal(rows.length, N);
    assert.deepEqual(rows.map((r) => [r.version, r.name]), loadMigrations().map((m) => [m.version, m.name]));
    assert.deepEqual(rows.slice(0, 3).map((r) => r.name), ['baseline', 'roles_rls', 'definer']);
    assert.match(rows[0].checksum, /^[0-9a-f]{64}$/);
    assert.ok(Number(rows[0].applied_at) > 1.7e12, 'applied_at is a millisecond epoch');
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public'`;
    assert.ok(n > 40, `expected the full schema, got ${n} tables`);
  });
});

test('second run is a no-op', async () => {
  await withDb(async (sql) => {
    const before = await sql`SELECT * FROM schema_migrations`;
    const r = await migrate(sql);
    assert.deepEqual(r, { applied: [], skipped: SHIPPED });
    assert.deepEqual(await sql`SELECT * FROM schema_migrations`, before);
  });
});

test('checksum tampering of an applied file is refused, and nothing new is applied', async () => {
  const dir = copyMigrations();
  await withDb(async (sql) => {
    await migrate(sql, { dir });
    fs.appendFileSync(path.join(dir, '0001_baseline.sql'), '\n-- tampered\n');
    fs.writeFileSync(path.join(dir, '0099_extra.sql'), 'CREATE TABLE should_not_exist(a INTEGER);');
    await assert.rejects(migrate(sql, { dir }), /checksum mismatch.*0001_baseline\.sql/);
    const [{ t }] = await sql`SELECT to_regclass('public.should_not_exist') AS t`;
    assert.equal(t, null);
  }, { migrated: false });
});

test('an applied migration whose file disappeared is refused', async () => {
  const dir = copyMigrations();
  await withDb(async (sql) => {
    await migrate(sql, { dir });
    fs.writeFileSync(path.join(dir, '0099_extra.sql'), 'CREATE TABLE extra_one(a INTEGER);');
    await migrate(sql, { dir });
    fs.rmSync(path.join(dir, '0099_extra.sql'));
    await assert.rejects(migrate(sql, { dir }), /applied but its file is missing/);
  }, { migrated: false });
});

test('a failing migration rolls back entirely and is not recorded', async () => {
  const dir = copyMigrations();
  await withDb(async (sql) => {
    await migrate(sql, { dir });
    fs.writeFileSync(path.join(dir, '0099_bad.sql'), 'CREATE TABLE half_done(a INTEGER); SELECT 1/0;');
    await assert.rejects(migrate(sql, { dir }), /division by zero/);
    const [{ t }] = await sql`SELECT to_regclass('public.half_done') AS t`;
    assert.equal(t, null);
    assert.equal((await sql`SELECT version FROM schema_migrations`).length, N);
  }, { migrated: false });
});

test('bad file names and duplicate numbers are refused', () => {
  const dir = copyMigrations();
  fs.writeFileSync(path.join(dir, 'oops.sql'), 'SELECT 1');
  assert.throws(() => loadMigrations(dir), /must look like/);
  fs.rmSync(path.join(dir, 'oops.sql'));
  fs.writeFileSync(path.join(dir, '0001_other.sql'), 'SELECT 1');
  assert.throws(() => loadMigrations(dir), /duplicate migration number 0001/);
});

test('a second runner started while the first is in progress waits, then skips', async () => {
  await withDb(async (sql, name) => {
    // Hold the runner's advisory lock from another connection: the runner must not finish until it is released.
    const holder = connect(name);
    let release;
    const gate = new Promise((r) => { release = r; });
    const held = holder.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(7124000001)`;
      await gate;
    });
    await new Promise((r) => setTimeout(r, 300));
    let done = false;
    const run = migrate(sql).then((x) => { done = true; return x; });
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(done, false, 'runner must wait for the lock');
    release();
    await held;
    const r = await run;
    assert.deepEqual(r.applied, SHIPPED);
    await holder.end({ timeout: 5 });
  }, { migrated: false });
});

test('two runners started at once end with each migration applied once', async () => {
  await withDb(async (sql, name) => {
    const other = connect(name);
    const a = migrate(sql);
    const b = migrate(other);
    const ra = await a;
    const rb = await b;
    assert.equal(ra.applied.length + rb.applied.length, N);
    assert.equal(ra.skipped.length + rb.skipped.length, N);
    assert.equal((await sql`SELECT version FROM schema_migrations`).length, N);
    await other.end({ timeout: 5 });
  }, { migrated: false });
});

// ---------------------------------------------------------------- schema shape

test('no column or table is named user; audit.actor exists; the SQL file has no bare user word', async () => {
  await withDb(async (sql) => {
    assert.equal((await sql`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public' AND lower(column_name) IN ('user','"user"')`).length, 0);
    assert.equal((await sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND lower(table_name)='user'`).length, 0);
    const actor = await sql`SELECT data_type FROM information_schema.columns WHERE table_schema='public' AND table_name='audit' AND column_name='actor'`;
    assert.equal(actor.length, 1);
    const text = fs.readFileSync(path.join(MIGRATIONS_DIR, '0001_baseline.sql'), 'utf8');
    assert.equal(/\buser\b/i.test(text), false);
  });
});

const COMPOSITE = ['items', 'customers', 'workshops', 'suppliers', 'work_orders', 'purchase_orders', 'supplier_payments', 'wa_queue',
  'invoices', 'po_receipts']; // D30 covers 8 tables; the owner extended it to invoices and po_receipts on 2026-12-16
const pkOf = async (sql, table) => (await sql`
  SELECT a.attname FROM pg_constraint c
  JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
  WHERE c.contype='p' AND c.conrelid = ${'public.' + table}::regclass ORDER BY k.ord`).map((r) => r.attname);

test('D30: the 10 tables have PRIMARY KEY (store_id, id); D25: ops is (store_id, op_id)', async () => {
  await withDb(async (sql) => {
    for (const t of COMPOSITE) assert.deepEqual(await pkOf(sql, t), ['store_id', 'id'], t);
    assert.deepEqual(await pkOf(sql, 'ops'), ['store_id', 'op_id']);
  });
});

test('composite keys behave: same id in two stores, cross-store references rejected', async () => {
  await withDb(async (sql) => {
    const c = (store, id) => `INSERT INTO customers(id,store_id,name,token,created_at) VALUES('${id}','${store}','n','tok-${store}-${id}',1)`;
    assert.equal(await attempt(sql, c('s1', 'c1')), null);
    assert.equal(await attempt(sql, c('s2', 'c1')), null, 'same id in another store is allowed');
    assert.equal((await attempt(sql, c('s1', 'c1').replace('tok-s1-c1', 'tok-other'))).code, '23505', 'same id in the same store is rejected');
    const wa = (store, cust) => `INSERT INTO wa_queue(id,store_id,t,cust_id,phone,text,kind,by,updated_t) VALUES('w-${store}-${cust}','${store}',1,'${cust}','1','x','k','u',1)`;
    assert.equal(await attempt(sql, wa('s1', 'c1')), null);
    assert.equal((await attempt(sql, wa('s3', 'c1'))).code, '23503', 'customer c1 does not exist in store s3');
    assert.equal(await attempt(sql, `INSERT INTO wa_queue(id,store_id,t,cust_id,phone,text,kind,by,updated_t) VALUES('w-null','s3',1,NULL,'1','x','k','u',1)`), null, 'NULL cust_id is not checked');
    assert.equal((await attempt(sql, `INSERT INTO ops(store_id,op_id,result) VALUES('s1','o1','{}')`)), null);
    assert.equal((await attempt(sql, `INSERT INTO ops(store_id,op_id,result) VALUES('s2','o1','{}')`)), null, 'op_id is unique per store only');
    assert.equal((await attempt(sql, `INSERT INTO ops(store_id,op_id,result) VALUES('s1','o1','{}')`)).code, '23505');
  });
});

test('D19: invoice_lines exists with FKs to invoices and stores, and its own indexes', async () => {
  await withDb(async (sql) => {
    const cols = (await sql`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='invoice_lines'`).map((r) => r.column_name);
    for (const c of ['invoice_id', 'line_no', 'store_id', 'item_id', 'total']) assert.ok(cols.includes(c), c);
    const fks = (await sql`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE contype='f' AND conrelid='public.invoice_lines'::regclass`).map((r) => r.def).sort();
    assert.deepEqual(fks, [
      'FOREIGN KEY (store_id) REFERENCES stores(id)',
      'FOREIGN KEY (store_id, invoice_id) REFERENCES invoices(store_id, id)',
      'FOREIGN KEY (store_id, item_id) REFERENCES items(store_id, id)',
    ]);
    assert.deepEqual(await pkOf(sql, 'invoice_lines'), ['store_id', 'invoice_id', 'line_no']);
    assert.equal((await sql`SELECT count(*)::int AS n FROM invoice_lines`)[0].n, 0);
  });
});

test('D28: every foreign key column set has a covering index (leading columns, in order)', async () => {
  await withDb(async (sql) => {
    const fks = await sql`
      SELECT c.conname, c.conrelid::regclass::text AS tbl, c.conrelid AS relid,
             array_agg(a.attname ORDER BY k.ord) AS cols,
             pg_get_constraintdef(c.oid) AS def
      FROM pg_constraint c
      JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
      WHERE c.contype='f' AND c.connamespace='public'::regnamespace
      GROUP BY c.oid, c.conname, c.conrelid ORDER BY 2, 1`;
    const idx = await sql`
      SELECT i.indrelid AS relid, ic.relname AS idx,
             (SELECT array_agg(a.attname ORDER BY k.ord) FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum WHERE k.attnum > 0) AS cols
      FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid
      WHERE i.indisvalid AND i.indpred IS NULL AND i.indexprs IS NULL AND ic.relnamespace='public'::regnamespace`;
    assert.ok(fks.length >= 16, `expected at least 16 foreign keys, found ${fks.length}`);
    const missing = [];
    for (const f of fks) {
      const covered = idx.some((i) => i.relid === f.relid && f.cols.every((c, n) => i.cols[n] === c));
      if (!covered) missing.push(`${f.tbl}(${f.cols.join(',')}): ${f.def}`);
    }
    assert.deepEqual(missing, [], 'foreign keys without a covering index');
  });
});

// ---------------------------------------------------------------- triggers (same writes rejected as SQLite)

const TRIGGERS = [
  ['subev_no_update', 'subscription_events'], ['subev_no_delete', 'subscription_events'],
  ['paud_no_update', 'platform_audit'], ['paud_no_delete', 'platform_audit'],
  ['legal_immutable', 'legal_documents'], ['legal_no_delete', 'legal_documents'],
  ['rcpt_no_update', 'receipts'], ['rcpt_no_delete', 'receipts'],
  ['audit_no_update', 'audit'], ['audit_no_delete', 'audit'],
  ['inv_no_update', 'invoices'], ['inv_no_delete', 'invoices'],
  ['il_no_update', 'invoice_lines'], ['il_no_delete', 'invoice_lines'], // PR 4.7 (0002_roles_rls.sql, and db.js)
  ['snap_no_update', 'store_daily_snapshots'], ['snap_no_delete', 'store_daily_snapshots'], // P5-S1.1 (0006_daily_snapshots.sql, and db.js)
  ['mdel_no_update', 'message_deliveries'], ['mdel_no_delete', 'message_deliveries'], ['mread_no_update', 'message_reads'], ['mread_no_delete', 'message_reads'], // P4-S.1 (0007)
  ['uname_no_update', 'user_names'], ['uname_no_delete', 'user_names'], // BM.2 (0014_branch_manager.sql, and db.js)
  ['dcount_no_delete', 'doc_counters'], // INV.2 (0016_doc_counters.sql, and db.js): a counter row is never deleted
  ['ret_no_update', 'sale_returns'], ['ret_no_delete', 'sale_returns'], ['retl_no_update', 'sale_return_lines'], ['retl_no_delete', 'sale_return_lines'], // INV.4 (0017)
  ['cpn_terms', 'coupons'], ['cpn_no_delete', 'coupons'], ['cred_move', 'coupon_redemptions'], ['cred_no_delete', 'coupon_redemptions'], // C.1 (0026_coupons.sql, and db.js)
  ['slogo_no_delete', 'store_logos'], // L.1 (0027_store_logo.sql, and db.js): a logo row is replaced, never deleted
];

test('all 32 triggers (12 converted, 2 on invoice_lines from PR 4.7, 2 on store_daily_snapshots from P5-S1.1, 4 on the message tables from P4-S.1, 2 on user_names from BM.2, 1 on doc_counters from INV.2, 4 on the sale returns from INV.4) exist, are BEFORE row triggers, and match db.js trigger names', async () => {
  await withDb(async (sql) => {
    const rows = await sql`
      SELECT t.tgname AS name, c.relname AS tbl, (t.tgtype & 2) <> 0 AS is_before, (t.tgtype & 1) <> 0 AS is_row
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relnamespace='public'::regnamespace ORDER BY t.tgname`;
    const byName = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0); // not the database collation
    assert.deepEqual(rows.map((r) => [r.name, r.tbl]).sort(byName), [...TRIGGERS].sort(byName));
    for (const r of rows) { assert.equal(r.is_before, true, r.name); assert.equal(r.is_row, true, r.name); }
    const lite = await openSqlite(':memory:');
    const liteNames = lite.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type='trigger' ORDER BY name").all().map((r) => [r.name, r.tbl_name]);
    assert.deepEqual(liteNames.sort(byName), [...TRIGGERS].sort(byName), 'trigger set matches db.js');
  });
});

// Each case: setup statements (valid on both engines), then statements with the expected outcome.
const INV = "INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received) VALUES('i1','s1','N1','sale',1,'u','[]',10,'cash',1)";
const SNAP0 = "INSERT INTO stores(id,name,created_at) VALUES('s1','s',1)";
const SNAP1 = "INSERT INTO store_daily_snapshots(store_id,day,rev,status,taken_at,taken_by) VALUES('s1','2026-12-25',1,'trial',1,'system')";
const PMSG = "INSERT INTO platform_messages(id,title,body,kind,starts_at,status,created_at,updated_at) VALUES('m1','t','b','info',1,'active',1,1)";
const CASES = [
  { name: 'audit update', setup: ["INSERT INTO audit(store_id,t,type,%A,det,prev,hash) VALUES('s1',1,'x','u','d','GENESIS','h')"], stmt: "UPDATE audit SET det='z'", msg: 'audit is append-only' },
  { name: 'audit delete', setup: ["INSERT INTO audit(store_id,t,type,%A,det,prev,hash) VALUES('s1',1,'x','u','d','GENESIS','h')"], stmt: 'DELETE FROM audit', msg: 'audit is append-only' },
  { name: 'invoice update', setup: [INV], stmt: "UPDATE invoices SET total=11", msg: 'invoices are immutable' },
  { name: 'invoice delete', setup: [INV], stmt: 'DELETE FROM invoices', msg: 'invoices are immutable' },
  { name: 'invoice line update (PR 4.7)', setup: ["INSERT INTO stores(id,name,created_at) VALUES('s1','s',1)", INV, "INSERT INTO invoice_lines(invoice_id,line_no,store_id,metal,wage,stamp,total) VALUES('i1',1,'s1',5,3,2,10)"], stmt: "UPDATE invoice_lines SET total=11", msg: 'invoice lines are immutable' },
  { name: 'snapshot update (P5-S1.1)', setup: [SNAP0, SNAP1], stmt: "UPDATE store_daily_snapshots SET mrr_iqd=1", msg: 'snapshots are append-only' },
  { name: 'snapshot delete (P5-S1.1)', setup: [SNAP0, SNAP1], stmt: 'DELETE FROM store_daily_snapshots', msg: 'snapshots are append-only' },
  { name: 'snapshot correction: a new row is allowed (P5-S1.1)', setup: [SNAP0, SNAP1], stmt: "INSERT INTO store_daily_snapshots(store_id,day,rev,status,taken_at,taken_by,reason) VALUES('s1','2026-12-25',2,'trial',2,'a','سبب')", msg: null },
  { name: 'message delivery update (P4-S.1)', setup: [SNAP0, PMSG, "INSERT INTO message_deliveries(store_id,message_id,delivered_at) VALUES('s1','m1',2)"], stmt: 'UPDATE message_deliveries SET delivered_at=3', msg: 'message deliveries are append-only' },
  { name: 'message delivery delete (P4-S.1)', setup: [SNAP0, PMSG, "INSERT INTO message_deliveries(store_id,message_id,delivered_at) VALUES('s1','m1',2)"], stmt: 'DELETE FROM message_deliveries', msg: 'message deliveries are append-only' },
  { name: 'message read update (P4-S.1)', setup: [SNAP0, PMSG, "INSERT INTO message_reads(store_id,message_id,user_id,action,t) VALUES('s1','m1','u1','read',2)"], stmt: 'UPDATE message_reads SET t=3', msg: 'message reads are append-only' },
  { name: 'message read delete (P4-S.1)', setup: [SNAP0, PMSG, "INSERT INTO message_reads(store_id,message_id,user_id,action,t) VALUES('s1','m1','u1','read',2)"], stmt: 'DELETE FROM message_reads', msg: 'message reads are append-only' },
  { name: 'platform message: cancelled by an update (P4-S.1)', setup: [PMSG], stmt: "UPDATE platform_messages SET status='cancelled' WHERE id='m1'", msg: null },
  { name: 'invoice line delete (PR 4.7)', setup: ["INSERT INTO stores(id,name,created_at) VALUES('s1','s',1)", INV, "INSERT INTO invoice_lines(invoice_id,line_no,store_id,metal,wage,stamp,total) VALUES('i1',1,'s1',5,3,2,10)"], stmt: 'DELETE FROM invoice_lines', msg: 'invoice lines are immutable' },
  { name: 'receipt update', setup: ["INSERT INTO receipts(no,store_id,order_id,issued_at,amount_iqd,snapshot) VALUES('R1','s1','o1',1,5,'{}')"], stmt: "UPDATE receipts SET amount_iqd=6", msg: 'receipts are immutable' },
  { name: 'receipt delete', setup: ["INSERT INTO receipts(no,store_id,order_id,issued_at,amount_iqd,snapshot) VALUES('R1','s1','o1',1,5,'{}')"], stmt: 'DELETE FROM receipts', msg: 'receipts are immutable' },
  { name: 'subscription event update', setup: ["INSERT INTO subscription_events(store_id,t,type,actor) VALUES('s1',1,'x','a')"], stmt: "UPDATE subscription_events SET reason='r'", msg: 'events are append-only' },
  { name: 'subscription event delete', setup: ["INSERT INTO subscription_events(store_id,t,type,actor) VALUES('s1',1,'x','a')"], stmt: 'DELETE FROM subscription_events', msg: 'events are append-only' },
  { name: 'platform audit update', setup: ["INSERT INTO platform_audit(t,admin_name,role,action) VALUES(1,'a','owner','x')"], stmt: "UPDATE platform_audit SET reason='r'", msg: 'platform audit is append-only' },
  { name: 'platform audit delete', setup: ["INSERT INTO platform_audit(t,admin_name,role,action) VALUES(1,'a','owner','x')"], stmt: 'DELETE FROM platform_audit', msg: 'platform audit is append-only' },
  // legal_documents: draft rows stay editable; non-draft rows reject UPDATE OF title/body/kind/version and DELETE.
  { name: 'legal published: update title', setup: ["INSERT INTO legal_documents(id,kind,version,title,body,status,created_at) VALUES('l1','terms',1,'t','b','published',1)"], stmt: "UPDATE legal_documents SET title='z' WHERE id='l1'", msg: 'published legal documents are immutable' },
  { name: 'legal published: update body', setup: ["INSERT INTO legal_documents(id,kind,version,title,body,status,created_at) VALUES('l1','terms',1,'t','b','published',1)"], stmt: "UPDATE legal_documents SET body='z' WHERE id='l1'", msg: 'published legal documents are immutable' },
  { name: 'legal published: update kind', setup: ["INSERT INTO legal_documents(id,kind,version,title,body,status,created_at) VALUES('l1','terms',1,'t','b','published',1)"], stmt: "UPDATE legal_documents SET kind='privacy' WHERE id='l1'", msg: 'published legal documents are immutable' },
  { name: 'legal published: update version', setup: ["INSERT INTO legal_documents(id,kind,version,title,body,status,created_at) VALUES('l1','terms',1,'t','b','published',1)"], stmt: "UPDATE legal_documents SET version=2 WHERE id='l1'", msg: 'published legal documents are immutable' },
  { name: 'legal published: SET title=title (column named, value unchanged)', setup: ["INSERT INTO legal_documents(id,kind,version,title,body,status,created_at) VALUES('l1','terms',1,'t','b','published',1)"], stmt: "UPDATE legal_documents SET title=title WHERE id='l1'", msg: 'published legal documents are immutable' },
  { name: 'legal archived: update title', setup: ["INSERT INTO legal_documents(id,kind,version,title,body,status,created_at) VALUES('l1','terms',1,'t','b','archived',1)"], stmt: "UPDATE legal_documents SET title='z' WHERE id='l1'", msg: 'published legal documents are immutable' },
  { name: 'legal published: delete', setup: ["INSERT INTO legal_documents(id,kind,version,title,body,status,created_at) VALUES('l1','terms',1,'t','b','published',1)"], stmt: "DELETE FROM legal_documents WHERE id='l1'", msg: 'published legal documents cannot be deleted' },
  { name: 'legal draft: update title allowed', setup: ["INSERT INTO legal_documents(id,kind,version,title,body,status,created_at) VALUES('l1','terms',1,'t','b','draft',1)"], stmt: "UPDATE legal_documents SET title='z' WHERE id='l1'", msg: null },
  { name: 'legal draft: delete allowed', setup: ["INSERT INTO legal_documents(id,kind,version,title,body,status,created_at) VALUES('l1','terms',1,'t','b','draft',1)"], stmt: "DELETE FROM legal_documents WHERE id='l1'", msg: null },
  { name: 'legal published: status change allowed (not a guarded column)', setup: ["INSERT INTO legal_documents(id,kind,version,title,body,status,created_at) VALUES('l1','terms',1,'t','b','published',1)"], stmt: "UPDATE legal_documents SET status='archived' WHERE id='l1'", msg: null },
  { name: 'legal published: requires_reacceptance allowed (not a guarded column)', setup: ["INSERT INTO legal_documents(id,kind,version,title,body,status,created_at) VALUES('l1','terms',1,'t','b','published',1)"], stmt: "UPDATE legal_documents SET requires_reacceptance=1 WHERE id='l1'", msg: null },
];

test('triggers: PostgreSQL rejects (by SQLSTATE P0001 and message) exactly the writes SQLite rejected', async () => {
  const ROLLBACK = new Error('rollback');
  await withDb(async (sql) => {
    for (const c of CASES) {
      const prep = (s, actorCol) => s.replace('%A', actorCol);
      // SQLite side (db.js): the audit column is still called user there.
      const lite = await openSqlite(':memory:');
      let liteErr = null;
      for (const s of c.setup) lite.exec(prep(s, 'user'));
      try { lite.exec(c.stmt); } catch (e) { liteErr = e.message; }
      // PostgreSQL side, inside a transaction that is always rolled back.
      let pgErr = null;
      await sql.begin(async (tx) => {
        for (const s of c.setup) await tx.unsafe(prep(s, 'actor'));
        pgErr = await attempt(tx, c.stmt);
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
      if (c.msg === null) {
        assert.equal(liteErr, null, `${c.name}: SQLite allows it`);
        assert.equal(pgErr, null, `${c.name}: PostgreSQL allows it`);
      } else {
        assert.ok(liteErr && liteErr.includes(c.msg), `${c.name}: SQLite rejects (${liteErr})`);
        assert.ok(pgErr, `${c.name}: PostgreSQL rejects`);
        assert.equal(pgErr.code, 'P0001', c.name);
        assert.equal(pgErr.message, c.msg, c.name);
      }
    }
  });
});

test('partial unique indexes keep their meaning (ux_pay_idem, ux_refund_open)', async () => {
  await withDb(async (sql) => {
    const po = (id, store, key) => `INSERT INTO payment_orders(id,store_id,kind,plan_id,period,amount_iqd,status,idempotency_key,created_at,expires_at) VALUES('${id}','${store}','subscribe','p','month',1,'pending',${key},1,2)`;
    assert.equal(await attempt(sql, po('a', 's1', 'NULL')), null);
    assert.equal(await attempt(sql, po('b', 's1', 'NULL')), null, 'NULL keys are not unique');
    assert.equal(await attempt(sql, po('c', 's1', "'k'")), null);
    assert.equal((await attempt(sql, po('d', 's1', "'k'"))).code, '23505');
    assert.equal(await attempt(sql, po('e', 's2', "'k'")), null, 'key is per store');
    const rf = (id, status) => `INSERT INTO refund_requests(id,store_id,order_id,reason,status,created_at,updated_at) VALUES('${id}','s1','a','duplicate','${status}',1,1)`;
    assert.equal(await attempt(sql, rf('r1', 'new')), null);
    assert.equal((await attempt(sql, rf('r2', 'approved'))).code, '23505', 'second open refund for one order');
    assert.equal(await attempt(sql, rf('r3', 'rejected')), null, 'rejected rows are outside the partial index');
    assert.equal((await attempt(sql, "UPDATE refund_requests SET status='bogus' WHERE id='r3'")).code, '23514');
  });
});

// ---------------------------------------------------------------- column types (D27) and parity with db.js

const BIGINT_TIME = new Set(['t', 'gp_t', 't_sent', 'received_t', 'created_t', 'updated_t', 'updated_at', 'created_at', 'added_at', 'returned_at', 'started_at',
  'trial_ends_at', 'period_start', 'period_end', 'grace_ends_at', 'suspended_at', 'cancel_requested_at', 'expires_at', 'submitted_at', 'decided_at',
  'published_at', 'accepted_at', 'issued_at', 'paid_at', 'refunded_at', 'last_login', 'last_used', 'iqw_pause_until',
  'last_activity', 'taken_at', // store_daily_snapshots (P5-S1.1)
  'starts_at', 'ends_at', 'delivered_at', // platform_messages and message_deliveries (P4-S.1)
  'last_login_at', // users (P5-S2.3)
  'recorded_at', // invoices and sale_returns (INV.8)
  'lock_until']); // login_guard (FX.5b)
const BIGINT_MONEY = new Set(['list_price_iqd', 'discount_iqd', 'total', 'price', 'fee', 'amount', 'amount_iqd', 'price_iqd', 'value_iqd', 'extra_iqd', 'shipping', 'fees', 'gp_in', 'total_cost',
  'stamp_fee', 'aml_usd', 'amount_claimed', 'refund_amount', 'gp', 'cost', 'metal', 'wage', 'stamp', 'mrr_iqd']); // invoice_lines (D19) joins db.js in batch 4 PR 4.1
const BIGINT_COUNTER = new Set(['seq', 'last', 'cursor']); // stores.seq, reviews.seq, receipt_counters.last, audit.seq, changes.cursor, users/origins/branches.seq
const IDENTITY = [['price_history', 'id'], ['audit', 'seq'], ['conflicts', 'id'], ['changes', 'cursor'], ['plan_prices', 'id'],
  ['subscription_events', 'id'], ['platform_audit', 'id'], ['legal_acceptances', 'id'], ['payment_submissions', 'id'], ['coupon_redemptions', 'id']];

// Tables and columns of the SQLite schema, derived by code from db.js (SCHEMA + EXTRA + migrate run through open()).
async function liteSchema() {
  const lite = await openSqlite(':memory:');
  const out = new Map();
  const tables = lite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  for (const t of tables) out.set(t, lite.prepare(`PRAGMA table_info(${t})`).all().map((c) => ({ name: c.name, type: c.type.toUpperCase(), notnull: !!c.notnull, pk: c.pk })));
  const uniques = [];
  for (const t of tables) {
    for (const ix of lite.prepare(`PRAGMA index_list(${t})`).all()) {
      if (!ix.unique || ix.origin === 'pk') continue;
      uniques.push(`${t}(${lite.prepare(`PRAGMA index_info(${ix.name})`).all().map((c) => c.name).join(',')})`);
    }
  }
  return { tables: out, uniques: uniques.sort() };
}

const pgSchema = async (sql) => {
  const rows = await sql`
    SELECT c.relname AS tbl, a.attname AS col, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull, a.attidentity AS ident
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' AND a.attnum > 0 AND NOT a.attisdropped ORDER BY c.relname, a.attnum`;
  const m = new Map();
  for (const r of rows) { if (!m.has(r.tbl)) m.set(r.tbl, new Map()); m.get(r.tbl).set(r.col, { type: r.type, notnull: r.notnull, ident: r.ident }); }
  return m;
};

test('D27: column-type families (time and money BIGINT, REAL -> double, TEXT -> text, flags INTEGER, no numeric/timestamp)', async () => {
  const lite = await liteSchema();
  await withDb(async (sql) => {
    const pg = await pgSchema(sql);
    const wrong = [];
    for (const [t, cols] of lite.tables) {
      for (const c of cols) {
        const name = c.name === 'user' ? 'actor' : c.name;
        const got = pg.get(t)?.get(name)?.type;
        let want;
        if (c.type === 'REAL') want = 'double precision';
        else if (c.type === 'TEXT') want = 'text';
        else if (c.type === 'BLOB') want = 'bytea'; // L.1: store_logos.bytes, the one binary column
        else if (c.type === 'INTEGER') {
          const idt = IDENTITY.some(([it, ic]) => it === t && ic === name);
          want = (BIGINT_TIME.has(name) || BIGINT_MONEY.has(name) || BIGINT_COUNTER.has(name) || idt || (t === 'coupons' && name === 'value')) ? 'bigint' : 'integer'; // C.1: coupons.value is IQD or a percent
        } else want = `?${c.type}`;
        if (got !== want) wrong.push(`${t}.${name}: ${got} (want ${want})`);
      }
    }
    assert.deepEqual(wrong, []);
    for (const [t, cols] of pg) for (const [name, c] of cols) assert.ok(!/numeric|timestamp|jsonb|date\b/.test(c.type), `${t}.${name} uses ${c.type}`);
    for (const [t, c] of IDENTITY) assert.equal(pg.get(t).get(c).ident, 'd', `${t}.${c} is GENERATED BY DEFAULT AS IDENTITY`);
  });
});

test('parity: tables and columns of db.js SCHEMA vs PostgreSQL; only the documented differences', async () => {
  const lite = await liteSchema();
  assert.ok(SCHEMA.includes('CREATE TABLE'), 'SCHEMA is exported by db.js');
  await withDb(async (sql) => {
    const pg = await pgSchema(sql);
    // Documented differences. Keep this list in step with the PR description.
    const RENAMED = { audit: { user: 'actor' } }; // D29
    const ADDED_TABLES = new Set(['schema_migrations']); // runner (invoice_lines is in db.js since batch 4 PR 4.1)
    const ADDED_COLS = { users: ['seq'], origins: ['seq'], branches: ['seq'] }; // replace ORDER BY rowid (plan 4.2)

    const liteNames = [...lite.tables.keys()].sort();
    const pgNames = [...pg.keys()].filter((t) => !ADDED_TABLES.has(t)).sort();
    assert.deepEqual(pgNames, liteNames, 'table set');
    for (const t of ADDED_TABLES) assert.ok(pg.has(t), t);

    for (const [t, cols] of lite.tables) {
      const want = new Set(cols.map((c) => RENAMED[t]?.[c.name] ?? c.name));
      for (const extra of ADDED_COLS[t] ?? []) want.add(extra);
      assert.deepEqual([...pg.get(t).keys()].sort(), [...want].sort(), `columns of ${t}`);
      for (const c of cols) {
        if (c.notnull) assert.equal(pg.get(t).get(RENAMED[t]?.[c.name] ?? c.name).notnull, true, `${t}.${c.name} stays NOT NULL`);
      }
    }
  });
});

test('parity: UNIQUE constraints and indexes are not added or lost beyond the documented ones', async () => {
  const lite = await liteSchema();
  await withDb(async (sql) => {
    const rows = await sql`
      SELECT c.relname AS tbl,
             (SELECT string_agg(a.attname, ',' ORDER BY k.ord) FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum) AS cols
      FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
      WHERE i.indisunique AND NOT i.indisprimary AND c.relnamespace='public'::regnamespace`;
    const pgUniques = rows.map((r) => `${r.tbl}(${r.cols})`).sort();
    assert.deepEqual(pgUniques, lite.uniques, 'unique indexes/constraints equal db.js (no new UNIQUE)');
    // users.google_sub etc. stay non-unique; sanity-check the candidate constraints are indeed absent.
    for (const absent of ['stores(name)', 'plan_prices(plan_id,period,version)', 'users(store_id,google_sub)', 'audit(store_id,seq)']) {
      assert.ok(!pgUniques.includes(absent), `${absent} must not be unique in this batch`);
    }
  });
});

test('tenant tables: every table with a store-like key is known; those without a store_id column are exactly the expected set', async () => {
  await withDb(async (sql) => {
    const rows = await sql`
      SELECT table_name FROM information_schema.tables t
      WHERE table_schema='public' AND table_type='BASE TABLE'
        AND NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=t.table_name AND c.column_name='store_id')
      `;
    assert.deepEqual(rows.map((r) => r.table_name).sort(), [
      'coupons', 'legal_documents', 'login_guard', 'payment_methods', 'payment_submissions', 'plan_prices', 'plans', 'platform_admins', // coupons: C.1
      'platform_messages', 'platform_settings', 'receipt_counters', 'schema_migrations', 'stores', // platform_messages: P4-S.1; login_guard: FX.5b
    ]);
  });
});

// ---------------------------------------------------------------- follow-up: key ownership, per-store ids, deeper parity

// Tables that have a store_id column and a PRIMARY KEY that does not start with store_id (D30 covers 10 tables).
// Reasons come from reading origin/main (ops.js, ext.js, payments.js, routes.js, users.js). A table must not be added here
// just to make the test pass: it must be understood first. invoices, po_receipts and invoice_lines left this list when the owner
// extended D30 to them (2026-12-16): their ids are derived from the client op_id, which is unique per store only.
const NON_STORE_LEADING_PK = {
  users: 'server-generated id (crypto.randomUUID in users.js mkUser)',
  api_keys: 'server-generated id (crypto.randomUUID in routes.js POST /apikeys)',
  payment_orders: 'server-generated id (crypto.randomUUID in payments.js createOrder)',
  refund_requests: 'server-generated id (crypto.randomUUID in payments.js createRefund)',
  receipts: 'server-generated number SUB-<year>-<n> from the global receipt_counters row (payments.js receiptNo), not derived from any client id',
  price_history: 'database identity (BIGINT GENERATED BY DEFAULT AS IDENTITY)',
  audit: 'database identity (seq)',
  conflicts: 'database identity',
  changes: 'database identity (cursor)',
  subscription_events: 'database identity',
  legal_acceptances: 'database identity',
  coupon_redemptions: 'database identity; one row per order (order_id UNIQUE), the order id itself server-generated (C.1, 0026_coupons.sql)',
  platform_audit: 'database identity; store_id is nullable (platform-level rows)',
};
// Tables with a store_id column and no PRIMARY KEY at all (same shape as SQLite).
const NO_PK = { rec_feedback: 'append-only feedback rows, no key in SQLite either' };

test('structural: tables with store_id and a primary key not starting with store_id match the explicit allow-list, in both directions', async () => {
  await withDb(async (sql) => {
    const rows = await sql`
      SELECT c.relname AS tbl,
             (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum = (p.conkey)[1]) AS first_col
      FROM pg_class c
      JOIN pg_attribute s ON s.attrelid = c.oid AND s.attname = 'store_id' AND NOT s.attisdropped
      LEFT JOIN pg_constraint p ON p.conrelid = c.oid AND p.contype = 'p'
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`;
    const leading = rows.filter((r) => r.first_col !== null && r.first_col !== 'store_id').map((r) => r.tbl).sort();
    const noPk = rows.filter((r) => r.first_col === null).map((r) => r.tbl).sort();
    assert.deepEqual(leading, Object.keys(NON_STORE_LEADING_PK).sort(), 'table set differs from the allow-list');
    assert.deepEqual(noPk, Object.keys(NO_PK).sort());
    for (const [t, why] of Object.entries(NON_STORE_LEADING_PK)) assert.ok(why.length > 10, `${t} needs a reason`);
    for (const t of ['amanat', ...COMPOSITE]) assert.ok(!leading.includes(t), `${t} must be keyed per store`);
  });
});

test('per-store ids: the same item id lives in two stores for items and amanat; a second amanat row for one item is rejected', async () => {
  await withDb(async (sql) => {
    for (const s of ['s1', 's2']) assert.equal(await attempt(sql, `INSERT INTO stores(id,name,created_at) VALUES('${s}','store ${s}',1)`), null);
    const item = (s) => `INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES('it-same','${s}','x',1,21,'o',1)`;
    const am = (s) => `INSERT INTO amanat(item_id,store_id,customer,reason,due,t) VALUES('it-same','${s}','c','r','2030-01-01',1)`;
    assert.equal(await attempt(sql, item('s1')), null);
    assert.equal(await attempt(sql, am('s1')), null);
    assert.equal(await attempt(sql, item('s2')), null, 'same item id in another store');
    assert.equal(await attempt(sql, am('s2')), null, 'same amanat item id in another store');
    assert.equal((await attempt(sql, am('s1'))).code, '23505', 'second amanat row for the same item in the same store');
    assert.equal((await attempt(sql, `INSERT INTO amanat(item_id,store_id,customer,reason,due,t) VALUES('missing','s1','c','r','d',1)`)).code, '23503', 'amanat item must exist in the same store');
    assert.deepEqual(await pkOf(sql, 'amanat'), ['store_id', 'item_id']);
  });
});

// Column details of the SQLite schema (NOT NULL, default, CHECK count), derived from db.js through open().
async function liteDetails() {
  const lite = await openSqlite(':memory:');
  const cols = new Map(); // "table.column" -> { notnull, dflt }
  const checks = new Map(); // table -> number of CHECK( in its CREATE TABLE
  for (const { name, sql: ddl } of lite.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
    checks.set(name, (ddl.match(/\bCHECK\s*\(/gi) || []).length);
    for (const c of lite.prepare(`PRAGMA table_info(${name})`).all()) cols.set(`${name}.${c.name === 'user' ? 'actor' : c.name}`, { notnull: !!c.notnull, dflt: c.dflt_value });
  }
  return { cols, checks };
}

// Normalisation for DEFAULT comparison: drop ::type casts, surrounding parentheses and surrounding single quotes.
// Both sides then compare as plain strings (numbers stay numbers: 0.5 vs 0.5, 5 vs 5).
const normDefault = (d) => {
  if (d === null || d === undefined) return null;
  let s = String(d).trim().replace(/::[a-z_ ]+(\(\d+\))?/gi, '').trim();
  while (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1).trim();
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) s = s.slice(1, -1);
  return s;
};

// Allowed differences. Each key is "table.column" (or a table name for CHECK counts) and must have a reason.
// The tests fail when a difference exists that is not listed, and when a listed difference no longer exists.
const PK_NULLABLE_IN_SQLITE = 'primary key column: SQLite lets a non-INTEGER PRIMARY KEY hold NULL, PostgreSQL never does';
const NOTNULL_STRICTER_IN_PG = {
  'stores.id': PK_NULLABLE_IN_SQLITE, 'users.id': PK_NULLABLE_IN_SQLITE, 'items.id': 'part of PRIMARY KEY (store_id, id) (D30); ' + PK_NULLABLE_IN_SQLITE,
  'invoices.id': 'part of PRIMARY KEY (store_id, id) (D30, extended 2026-12-16); ' + PK_NULLABLE_IN_SQLITE, 'customers.id': 'part of PRIMARY KEY (store_id, id) (D30); ' + PK_NULLABLE_IN_SQLITE,
  'workshops.id': 'part of PRIMARY KEY (store_id, id) (D30); ' + PK_NULLABLE_IN_SQLITE, 'work_orders.id': 'part of PRIMARY KEY (store_id, id) (D30); ' + PK_NULLABLE_IN_SQLITE,
  'suppliers.id': 'part of PRIMARY KEY (store_id, id) (D30); ' + PK_NULLABLE_IN_SQLITE, 'purchase_orders.id': 'part of PRIMARY KEY (store_id, id) (D30); ' + PK_NULLABLE_IN_SQLITE,
  'supplier_payments.id': 'part of PRIMARY KEY (store_id, id) (D30); ' + PK_NULLABLE_IN_SQLITE, 'wa_queue.id': 'part of PRIMARY KEY (store_id, id) (D30); ' + PK_NULLABLE_IN_SQLITE,
  'po_receipts.id': 'part of PRIMARY KEY (store_id, id) (D30, extended 2026-12-16); ' + PK_NULLABLE_IN_SQLITE, 'amanat.item_id': 'part of PRIMARY KEY (store_id, item_id); ' + PK_NULLABLE_IN_SQLITE,
  'api_keys.id': PK_NULLABLE_IN_SQLITE, 'plans.id': PK_NULLABLE_IN_SQLITE, 'platform_admins.id': PK_NULLABLE_IN_SQLITE, 'platform_settings.key': PK_NULLABLE_IN_SQLITE,
  'legal_documents.id': PK_NULLABLE_IN_SQLITE, 'payment_methods.id': PK_NULLABLE_IN_SQLITE, 'payment_orders.id': PK_NULLABLE_IN_SQLITE,
  'receipts.no': PK_NULLABLE_IN_SQLITE, 'refund_requests.id': PK_NULLABLE_IN_SQLITE, 'store_meta.store_id': PK_NULLABLE_IN_SQLITE, 'subscriptions.store_id': PK_NULLABLE_IN_SQLITE,
  'receipt_counters.year': 'INTEGER PRIMARY KEY in SQLite is a rowid alias reported as nullable; ' + PK_NULLABLE_IN_SQLITE,
  'price_history.id': 'AUTOINCREMENT rowid alias reported as nullable; identity column is NOT NULL', 'audit.seq': 'AUTOINCREMENT rowid alias reported as nullable; identity column is NOT NULL',
  'conflicts.id': 'AUTOINCREMENT rowid alias reported as nullable; identity column is NOT NULL', 'changes.cursor': 'AUTOINCREMENT rowid alias reported as nullable; identity column is NOT NULL',
  'plan_prices.id': 'AUTOINCREMENT rowid alias reported as nullable; identity column is NOT NULL', 'subscription_events.id': 'AUTOINCREMENT rowid alias reported as nullable; identity column is NOT NULL',
  'platform_audit.id': 'AUTOINCREMENT rowid alias reported as nullable; identity column is NOT NULL', 'legal_acceptances.id': 'AUTOINCREMENT rowid alias reported as nullable; identity column is NOT NULL',
  'payment_submissions.id': 'AUTOINCREMENT rowid alias reported as nullable; identity column is NOT NULL',
  'coupon_redemptions.id': 'AUTOINCREMENT rowid alias reported as nullable; identity column is NOT NULL', 'coupons.id': PK_NULLABLE_IN_SQLITE, // C.1
};
const NOTNULL_LOOSER_IN_PG = {}; // nothing: PostgreSQL must never be more permissive than db.js
const DEFAULT_DIFFS = {}; // no differences expected after normalisation
const CHECK_DIFFS = {}; // no differences expected

test('parity: NOT NULL in both directions, differences only from the explicit allow-lists', async () => {
  const lite = await liteDetails();
  await withDb(async (sql) => {
    const pg = await pgSchema(sql);
    const stricter = [], looser = [];
    for (const [key, c] of lite.cols) {
      const [t, col] = key.split('.');
      const p = pg.get(t)?.get(col);
      assert.ok(p, `${key} exists in PostgreSQL`);
      if (p.notnull && !c.notnull) stricter.push(key);
      if (!p.notnull && c.notnull) looser.push(key);
    }
    assert.deepEqual(stricter.sort(), Object.keys(NOTNULL_STRICTER_IN_PG).sort(), 'PostgreSQL NOT NULL stricter than db.js: set differs from the allow-list');
    assert.deepEqual(looser.sort(), Object.keys(NOTNULL_LOOSER_IN_PG).sort(), 'PostgreSQL nullable where db.js is NOT NULL');
    for (const k of Object.keys(NOTNULL_STRICTER_IN_PG)) assert.ok(NOTNULL_STRICTER_IN_PG[k].length > 10, k);
  });
});

test('parity: DEFAULT values match db.js after normalisation (casts, parentheses, quotes stripped)', async () => {
  const lite = await liteDetails();
  await withDb(async (sql) => {
    const rows = await sql`
      SELECT c.relname AS tbl, a.attname AS col, pg_get_expr(d.adbin, d.adrelid) AS dflt
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' AND a.attnum > 0 AND NOT a.attisdropped`;
    const pgDef = new Map(rows.map((r) => [`${r.tbl}.${r.col}`, r.dflt]));
    // Sanity: the normaliser maps representative PostgreSQL expressions to the SQLite form.
    assert.equal(normDefault("'جديد'::text"), 'جديد');
    assert.equal(normDefault('(0)'), '0');
    assert.equal(normDefault("'x'::character varying(5)"), 'x');
    assert.equal(normDefault('5::double precision'), '5');
    const diffs = [];
    for (const [key, c] of lite.cols) {
      const a = normDefault(c.dflt), b = normDefault(pgDef.get(key));
      if (a !== b) diffs.push(key);
    }
    assert.ok([...lite.cols.values()].filter((c) => c.dflt !== null).length > 60, 'many defaults compared');
    assert.deepEqual(diffs.sort(), Object.keys(DEFAULT_DIFFS).sort(), 'default values differ from db.js outside the allow-list');
  });
});

test('parity: number of CHECK constraints per table equals db.js', async () => {
  const lite = await liteDetails();
  await withDb(async (sql) => {
    const rows = await sql`
      SELECT c.relname AS tbl, count(k.oid)::int AS n
      FROM pg_class c LEFT JOIN pg_constraint k ON k.conrelid = c.oid AND k.contype = 'c'
      WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' GROUP BY c.relname`;
    const pg = new Map(rows.map((r) => [r.tbl, r.n]));
    const diffs = [];
    let total = 0;
    for (const [t, n] of lite.checks) { total += n; if ((pg.get(t) ?? 0) !== n) diffs.push(t); }
    for (const t of ['invoice_lines', 'schema_migrations']) assert.equal(pg.get(t), 0, `${t} has no CHECK`);
    assert.ok(total >= 20, `expected many CHECKs, counted ${total}`);
    assert.deepEqual(diffs.sort(), Object.keys(CHECK_DIFFS).sort(), 'CHECK count differs from db.js outside the allow-list');
  });
});

test('per-store ids (D30 extended): same invoice id, invoice line and po_receipts id in two stores; a line cannot point at another store\'s invoice', async () => {
  await withDb(async (sql) => {
    const ok = async (text, msg) => assert.equal(await attempt(sql, text), null, msg || text);
    for (const s of ['s1', 's2']) await ok(`INSERT INTO stores(id,name,created_at) VALUES('${s}','store ${s}',1)`);
    for (const s of ['s1', 's2']) await ok(`INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES('it1','${s}','x',1,21,'o',1)`);
    const inv = (s, id, no) => `INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received) VALUES('${id}','${s}','${no}','sale',1,'u','[]',10,'cash',1)`;
    const line = (s, inv_id, n) => `INSERT INTO invoice_lines(invoice_id,line_no,store_id,item_id,metal,wage,stamp,total) VALUES('${inv_id}',${n},'${s}','it1',1,1,1,3)`;
    // invoices
    await ok(inv('s1', 'inv-same', 'N1'), 'invoice in s1');
    await ok(inv('s2', 'inv-same', 'N1'), 'same invoice id (and number) in s2');
    assert.equal((await attempt(sql, inv('s1', 'inv-same', 'N2'))).code, '23505', 'same invoice id in the same store');
    // invoice_lines: same (invoice_id, line_no) in two stores, duplicate in one store rejected
    await ok(line('s1', 'inv-same', 1), 'line in s1');
    await ok(line('s2', 'inv-same', 1), 'same (invoice_id, line_no) in s2');
    assert.equal((await attempt(sql, line('s1', 'inv-same', 1))).code, '23505', 'same line in the same store');
    // a line whose store differs from its invoice's store is rejected
    await ok(inv('s1', 'inv-only-s1', 'N3'));
    assert.equal((await attempt(sql, line('s2', 'inv-only-s1', 1))).code, '23503', 'invoice_lines.store_id must equal the invoice store');
    assert.equal((await attempt(sql, line('s1', 'inv-missing', 1))).code, '23503', 'invoice must exist');
    // po_receipts
    for (const s of ['s1', 's2']) {
      await ok(`INSERT INTO suppliers(id,store_id,name) VALUES('sup1','${s}','n')`);
      await ok(`INSERT INTO purchase_orders(id,store_id,no,supplier_id,currency,fx_rate,lines,due,created_t,by) VALUES('po1','${s}','PO1','sup1','USD',1,'[]','d',1,'u')`);
    }
    const rc = (s, id, po) => `INSERT INTO po_receipts(id,store_id,po_id,t,by,w_total,value_iqd,extra_iqd,pieces) VALUES('${id}','${s}','${po}',1,'u',1,1,1,1)`;
    await ok(rc('s1', 'rc-same', 'po1'), 'receipt in s1');
    await ok(rc('s2', 'rc-same', 'po1'), 'same po_receipts id in s2');
    assert.equal((await attempt(sql, rc('s1', 'rc-same', 'po1'))).code, '23505', 'same receipt id in the same store');
    assert.equal((await attempt(sql, rc('s1', 'rc-x', 'po-missing'))).code, '23503', 'purchase order must exist in the same store');
  });
});
