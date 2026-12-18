'use strict';
// M1.2b batch 2, PR E: the TEST-ONLY synchronous PostgreSQL bridge (test-pg/bridge/) on a real server.
// Needs DATABASE_URL (a role that may CREATE DATABASE). Its databases use the prefix dhbt_<pid> and are dropped after.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBridge } = require('./bridge/client.cjs');
const { createTemplate, dropDatabases } = require('./bridge/template.mjs');
const { dbErrorKind } = require('../lib/db/errors.ts');
const { SCHEMA } = require('../db');

const URL = process.env.DATABASE_URL;
const PREFIX = `dhbt_${process.pid}`;
const TEMPLATE = `${PREFIX}_tpl`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dhbt-'));
const bridges = [];
const bridge = (o = {}) => {
  const b = createBridge({ url: URL, template: TEMPLATE, prefix: PREFIX, lockTimeoutMs: 300, statementTimeoutMs: 5000, ...o });
  bridges.push(b);
  return b;
};
let B;

before(async () => {
  await dropDatabases(URL, PREFIX);
  await createTemplate(URL, TEMPLATE);
  B = bridge();
});
after(async () => {
  for (const b of bridges) await b.terminate();
  await dropDatabases(URL, PREFIX);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const store = (db, id = 's1') => db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)').run(id, 'متجر', 1);
const count = (db, table = 'stores') => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

test('round trip: prepare().run/get/all/iterate and exec, synchronously', () => {
  const db = new B.DatabaseSync(':memory:');
  assert.deepEqual(store(db), { changes: 1, lastInsertRowid: undefined });
  db.exec("INSERT INTO stores(id,name,created_at) VALUES('s2','ب',2); INSERT INTO stores(id,name,created_at) VALUES('s3','ج',3)");
  assert.equal(db.prepare('SELECT name FROM stores WHERE id=?').get('s2').name, 'ب');
  assert.equal(db.prepare('SELECT name FROM stores WHERE id=?').get('none'), undefined);
  assert.deepEqual(db.prepare('SELECT id FROM stores ORDER BY id').all().map((r) => r.id), ['s1', 's2', 's3']);
  assert.deepEqual([...db.prepare('SELECT id FROM stores WHERE created_at>? ORDER BY id').iterate(1)].map((r) => r.id), ['s2', 's3']);
  assert.equal(db.prepare('UPDATE stores SET seq=seq+1').run().changes, 3);
  assert.equal(db.prepare('SELECT 1 AS x').sourceSQL, 'SELECT 1 AS x');
  db.close();
  assert.equal(db.isOpen, false);
  assert.throws(() => db.prepare('SELECT 1').get(), (e) => e.code === 'ERR_INVALID_STATE');
});

test('errors keep SQLSTATE, class and own properties; dbErrorKind works; the stack shows the calling test line', () => {
  const db = new B.DatabaseSync(':memory:');
  store(db);
  let err;
  try { store(db); } catch (e) { err = e; }
  assert.ok(err instanceof Error);
  assert.equal(err.name, 'PostgresError');
  assert.equal(err.code, '23505');
  assert.equal(err.constraint_name, 'stores_pkey');
  assert.equal(dbErrorKind(err), 'unique');
  assert.match(err.message, /duplicate key value violates unique constraint/);
  assert.match(err.stack, /PostgreSQL test bridge, called from/);
  assert.match(err.stack, /bridge\.test\.js/);
  assert.throws(() => db.prepare('SELECT 9007199254740993::bigint AS x').get(), (e) => e instanceof RangeError && /outside the safe integer range/.test(e.message));
  assert.throws(() => db.prepare('SELECT ? AS x').get(() => 1), (e) => e instanceof TypeError && e.code === 'ERR_INVALID_ARG_TYPE');
  assert.throws(() => db.prepare('SELECT ? AS x').get(undefined), (e) => e instanceof TypeError && e.code === 'ERR_INVALID_ARG_TYPE');
  assert.throws(() => db.prepare('SELECT nope FROM stores').all(), (e) => e.code === '42703' && dbErrorKind(e) === 'other');
  db.close();
});

test('values: null-prototype rows, int8 as number, bytea as Uint8Array, BigInt and Uint8Array parameters', () => {
  const db = new B.DatabaseSync(':memory:');
  const r = db.prepare('SELECT ?::bigint AS b, ?::bytea AS y, 1.5::float8 AS f, NULL AS n, (2>1) AS t').get(123n, new Uint8Array([1, 2, 255]));
  assert.equal(Object.getPrototypeOf(r), null);
  assert.deepEqual({ ...r }, { b: 123, y: new Uint8Array([1, 2, 255]), f: 1.5, n: null, t: 1 });
  assert.ok(r.y instanceof Uint8Array);
  assert.equal(Object.getPrototypeOf(db.prepare('SELECT 1 AS x').all()[0]), null);
  db.close();
});

test(':memory: is a fresh database per handle; a file path is one database for all its handles, and the file exists', () => {
  const a = new B.DatabaseSync(':memory:');
  const b = new B.DatabaseSync(':memory:');
  store(a);
  assert.equal(count(a), 1);
  assert.equal(count(b), 0, 'a second :memory: handle does not see the first');
  assert.notEqual(a.bridgeState().database, b.bridgeState().database);
  a.close(); b.close();

  const file = path.join(tmp, 'one.db');
  const f1 = new B.DatabaseSync(file);
  const f2 = new B.DatabaseSync(file);
  assert.ok(fs.existsSync(file), 'the file is created on disk, as with SQLite');
  assert.equal(f1.location(), file);
  store(f1, 'shared');
  assert.equal(count(f2), 1, 'concurrent handles of one path share the database');
  assert.equal(f1.bridgeState().database, f2.bridgeState().database);
  f1.close(); f2.close();
});

test('persistence: close and reopen of the same path keeps the data; a deleted file reopens empty', () => {
  const file = path.join(tmp, 'persist.db');
  let db = new B.DatabaseSync(file);
  store(db, 'kept');
  db.close();
  db = new B.DatabaseSync(file);
  assert.equal(db.prepare('SELECT id FROM stores').get().id, 'kept');
  db.close();
  fs.rmSync(file);
  db = new B.DatabaseSync(file);
  assert.equal(count(db), 0, 'a file that no longer exists is a new database');
  db.close();
  const lazy = new B.DatabaseSync(path.join(tmp, 'lazy.db'), { open: false });
  assert.equal(lazy.isOpen, false);
  lazy.open();
  assert.equal(lazy.isOpen, true);
  assert.throws(() => lazy.open(), (e) => e.code === 'ERR_INVALID_STATE');
  lazy.close();
});

test('BEGIN / COMMIT / ROLLBACK / SAVEPOINT on one handle, and the bridge tracks the open transaction', () => {
  const db = new B.DatabaseSync(':memory:');
  db.exec('BEGIN');
  assert.equal(db.bridgeState().inTx, true);
  store(db, 'gone');
  db.exec('ROLLBACK');
  assert.equal(db.bridgeState().inTx, false);
  assert.equal(count(db), 0);
  db.exec('BEGIN');
  store(db, 'a');
  db.exec('SAVEPOINT sp0');
  store(db, 'b');
  db.exec('ROLLBACK TO sp0; RELEASE sp0');
  assert.equal(db.bridgeState().inTx, true);
  db.exec('COMMIT');
  assert.equal(db.bridgeState().inTx, false);
  assert.deepEqual(db.prepare('SELECT id FROM stores').all().map((r) => r.id), ['a']);
  db.close();
});

test('lock_timeout: a statement waiting on a row lock held by another handle fails with 55P03 instead of hanging', () => {
  const file = path.join(tmp, 'locks.db');
  const a = new B.DatabaseSync(file);
  const b = new B.DatabaseSync(file);
  store(a, 'locked');
  a.exec('BEGIN');
  a.prepare("UPDATE stores SET name='a' WHERE id='locked'").run();
  const t = Date.now();
  assert.throws(() => b.prepare("UPDATE stores SET name='b' WHERE id='locked'").run(), (e) => e.code === '55P03' && dbErrorKind(e) === 'other');
  assert.ok(Date.now() - t < 3000, `failed after ${Date.now() - t} ms`);
  a.exec('ROLLBACK');
  assert.equal(b.prepare("UPDATE stores SET name='b' WHERE id='locked'").run().changes, 1);
  a.close(); b.close();
});

test('a late reply after a timeout is discarded, never read by the next call', () => {
  const slow = bridge();
  const db = new slow.DatabaseSync(':memory:');
  db.prepare('SELECT 1').get(); // the worker is started and connected
  slow.setRequestTimeout(400);
  assert.throws(() => db.prepare("SELECT pg_sleep(0.8), 'late' AS v").get(), (e) => e.code === 'ERR_BRIDGE_TIMEOUT');
  slow.setRequestTimeout(5000); // the next call waits while the worker finishes the slow statement and posts its late reply
  assert.equal(db.prepare("SELECT 'next' AS v").get().v, 'next');
  assert.equal(slow.stats().discarded, 1);
  db.close();
});

test('connection cap: the least recently used idle handle is evicted and reconnects with its settings; never one in a transaction', () => {
  const capped = bridge({ maxConnections: 2 });
  const file = path.join(tmp, 'cap.db');
  const h1 = new capped.DatabaseSync(file);
  const h2 = new capped.DatabaseSync(file);
  const h3 = new capped.DatabaseSync(file);
  h1.exec('BEGIN');
  store(h1, 'in-tx'); // h1 is the least recently used from here on, but it is inside a transaction
  assert.equal(count(h2), 0);
  assert.equal(count(h3), 0); // a third connection: h2 (idle) is evicted, not h1
  assert.deepEqual([h1.bridgeState().connected, h2.bridgeState().connected, h3.bridgeState().connected], [true, false, true]);
  assert.equal(h1.bridgeState().inTx, true);
  assert.equal(h1.prepare('SELECT COUNT(*) AS n FROM stores').get().n, 1, 'h1 still sees its uncommitted row');
  h1.exec('COMMIT');
  assert.equal(count(h3), 1);
  assert.equal(h2.prepare('SHOW lock_timeout').get().lock_timeout, '300ms', 'h2 reconnected with the session settings');
  assert.equal(h2.prepare('SHOW statement_timeout').get().statement_timeout, '5s');
  const w = capped.workerStats();
  assert.ok(w.evictions >= 2 && w.peak <= 2 && w.overCap === 0, JSON.stringify(w));

  h1.exec('BEGIN');
  h2.exec('BEGIN');
  assert.equal(count(h3), 1); // both others are in a transaction: the cap is exceeded rather than evict one
  assert.equal(capped.workerStats().overCap, 1);
  assert.equal(h1.bridgeState().connected && h2.bridgeState().connected, true);
  h1.exec('ROLLBACK'); h2.exec('ROLLBACK');
  h1.close(); h2.close(); h3.close();
});

test('translated fault-injection trigger on a real database: P0001 with the message, WHEN respected, DROP works', () => {
  const db = new B.DatabaseSync(':memory:');
  db.prepare("INSERT INTO plans(id,code,name,created_at) VALUES('p','pc','باقة',1)").run();
  db.exec("CREATE TRIGGER t_fail_price_ins BEFORE INSERT ON plan_prices WHEN NEW.price_iqd = 7777 BEGIN SELECT RAISE(ABORT,'forced price failure'); END");
  const ins = (price) => db.prepare("INSERT INTO plan_prices(plan_id,period,price_iqd,created_at) VALUES('p','month',?,1)").run(price);
  assert.throws(() => ins(7777), (e) => e.code === 'P0001' && e.message === 'forced price failure' && dbErrorKind(e) === 'trigger');
  assert.equal(ins(5000).changes, 1);
  db.exec("CREATE TEMP TRIGGER fail_branch BEFORE INSERT ON branches BEGIN SELECT RAISE(ABORT, 'محاكاة فشل إدراج الفرع'); END");
  store(db);
  assert.throws(() => db.prepare("INSERT INTO branches(id,store_id,name) VALUES('main','s1','x')").run(), (e) => e.message === 'محاكاة فشل إدراج الفرع');
  db.exec('DROP TRIGGER IF EXISTS fail_branch');
  db.exec('DROP TRIGGER IF EXISTS t_fail_price_ins');
  assert.equal(db.prepare("INSERT INTO branches(id,store_id,name) VALUES('main','s1','x')").run().changes, 1);
  assert.equal(ins(7777).changes, 1);
  db.close();
});

test('the template: db.js SCHEMA exec is a no-op, sqlite_master answers db.js and the tests, PRAGMA table_info is emulated', () => {
  const db = new B.DatabaseSync(':memory:');
  db.exec(SCHEMA);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const items = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='items'").get();
  assert.ok(items && items.sql.includes('مُسلَّمة'), 'db.js migrate() returns early on this row');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  for (const t of ['audit', 'items', 'stores', 'users']) assert.ok(tables.includes(t), t);
  assert.ok(db.prepare("SELECT 1 x FROM sqlite_master WHERE name='ix_items_store'").get());
  const cols = db.prepare('PRAGMA table_info("stores")').all();
  assert.equal(cols[0].name, 'id');
  assert.equal(cols[0].pk, 1);
  assert.equal(cols[0].notnull, 1);
  assert.ok(cols.some((c) => c.name === 'aml_enforce'));
  assert.equal(db.prepare('PRAGMA table_info(items)').all().filter((c) => c.pk > 0).length, 2, 'items has PRIMARY KEY (store_id, id)');
  assert.throws(() => db.exec("VACUUM INTO '/tmp/never.db'"), (e) => e.code === 'ERR_BRIDGE_UNSUPPORTED');
  db.close();
});
