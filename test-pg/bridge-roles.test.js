'use strict';
// M1.2b batch 4, PR 4.9 (docs/migration-plan.md «الدفعة 4: PR plan»): the roles the TEST-ONLY bridge runs each statement as, which make
// `npm run test:on-pg` run the 412 with production code as dhahab_app under RLS. Needs DATABASE_URL (a superuser that may CREATE
// DATABASE). Its databases use the prefix dhbr_<pid> and are dropped after. What it proves:
//  1. who.cjs: a production caller runs as dhahab_app with its store context ('' without one), a registered cross-store path as
//     dhahab_definer, and a test file or db.js start-up work as the owner; the bridge's own frames are not the caller;
//  2. the worker: each role and store context is the session's (current_user, app.store_id), RLS hides and refuses another store's
//     rows for dhahab_app, dhahab_definer reads across stores, the owner sees everything, and without whoOf nothing changes;
//  3. the remembered role is set again after a ROLLBACK (which reverts session settings), after an aborted transaction (whose
//     ROLLBACK still gets through) and after a reconnect (an evicted handle).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createBridge } = require('./bridge/client.cjs');
const { createTemplate, dropDatabases } = require('./bridge/template.mjs');
const { whoOf } = require('./bridge/who.cjs');
const { withStore } = require('../lib/db/store-context.ts');
const { cross } = require('../lib/db/cross-store.ts');

const URL = process.env.DATABASE_URL;
const PREFIX = `dhbr_${process.pid}`;
const TEMPLATE = `${PREFIX}_tpl`;
const ROOT = path.join(__dirname, '..');
const bridges = [];
let who; // what whoOf answers for the next statement (the tests of the worker set it)
const bridge = (o = {}) => {
  const b = createBridge({ url: URL, template: TEMPLATE, prefix: PREFIX, lockTimeoutMs: 300, statementTimeoutMs: 5000, whoOf: () => who, ...o });
  bridges.push(b);
  return b;
};

before(async () => {
  await dropDatabases(URL, PREFIX);
  await createTemplate(URL, TEMPLATE);
});
after(async () => {
  for (const b of bridges) await b.terminate();
  await dropDatabases(URL, PREFIX);
});

const OWNER = { as: 'owner' };
const app = (store) => ({ as: 'app', store });
const DEFINER = { as: 'definer' };
const at = (file) => () => `Error\n    at f (${path.join(ROOT, file)}:10:5)\n    at g (${path.join(ROOT, 'lib/db/adapters/sqlite.ts')}:68:25)`;

test('who.cjs: production as dhahab_app with its store context, a cross-store path as dhahab_definer, a test file and db.js as the owner', async () => {
  const prod = at('routes.js');
  assert.deepEqual(whoOf(prod), app(''), 'no context: an empty store, so RLS shows nothing');
  assert.deepEqual(withStore('S1', () => whoOf(prod)), app('S1'));
  assert.deepEqual(whoOf(at('bin/admin-create.js')), app(''), 'bin/ is production');
  assert.deepEqual(whoOf(at('test8.js')), OWNER, "the tests' own statements");
  assert.deepEqual(whoOf(at('e2e/smoke.js')), OWNER);
  assert.deepEqual(whoOf(at('db.js')), OWNER, 'db.js start-up work (the migrations job on PostgreSQL)');
  assert.deepEqual(whoOf(() => 'Error'), app(''), 'an unknown caller is production: no exemption');
  // inside cross() on SQLite (the bridge's dialect), whatever the caller
  const fake = { dialect: 'sqlite', one: async () => whoOf(prod) };
  assert.deepEqual(await cross(fake, 'one', 'dhahab_order', ['x'], 'SELECT * FROM payment_orders WHERE id=?', ['x']), DEFINER);
  // the default stack: this file is a test file, and the bridge's frames above it are left out
  assert.deepEqual(whoOf(), OWNER);
});

test('worker: each role and store context is the session\'s, RLS hides and refuses another store\'s rows, the definer reads across', () => {
  const B = bridge();
  const db = new B.DatabaseSync(':memory:');
  const me = () => db.prepare("SELECT current_user AS u, current_setting('app.store_id', true) AS s").get();
  const ids = () => db.prepare('SELECT store_id FROM branches ORDER BY store_id').all().map((r) => r.store_id);
  who = OWNER;
  db.exec("INSERT INTO stores(id,name,created_at) VALUES('S1','أ',1),('S2','ب',1); INSERT INTO branches(id,store_id,name) VALUES('main','S1','x'),('main','S2','y')");
  const owner = me().u;
  assert.deepEqual(ids(), ['S1', 'S2']);
  who = app('S1');
  assert.deepEqual({ ...me() }, { u: 'dhahab_app', s: 'S1' });
  assert.deepEqual(ids(), ['S1'], 'RLS: its own store only');
  assert.throws(() => db.prepare("INSERT INTO branches(id,store_id,name) VALUES('b2','S2','z')").run(), (e) => e.code === '42501', 'and no row for another store');
  assert.equal(db.prepare("UPDATE branches SET name='w' WHERE store_id='S2'").run().changes, 0);
  who = app('');
  assert.deepEqual({ ...me() }, { u: 'dhahab_app', s: '' });
  assert.deepEqual(ids(), [], 'no context: no row (fail closed)');
  who = DEFINER;
  assert.equal(me().u, 'dhahab_definer');
  assert.deepEqual(ids(), ['S1', 'S2'], 'the definer reads across stores (definer_read)');
  who = OWNER;
  assert.deepEqual({ ...me() }, { u: owner, s: '' });
  assert.equal(db.prepare("SELECT name FROM branches WHERE store_id='S2'").get().name, 'y', 'nothing written by the refused statements');
  db.close();
  // without whoOf: the connecting role for everything, as before PR 4.9
  const plain = bridge({ whoOf: undefined });
  const d2 = new plain.DatabaseSync(':memory:');
  who = app('S1');
  assert.equal(d2.prepare('SELECT current_user AS u').get().u, owner);
  d2.close();
});

test('worker: the role is set again after a ROLLBACK, after an aborted transaction and after a reconnect', () => {
  const B = bridge({ maxConnections: 1 });
  const db = new B.DatabaseSync(':memory:');
  const u = () => db.prepare('SELECT current_user AS u').get().u;
  who = OWNER;
  const owner = u();
  db.exec('BEGIN');
  who = app('S1');
  assert.equal(u(), 'dhahab_app');
  db.exec('ROLLBACK'); // reverts the role set inside the transaction
  assert.equal(u(), 'dhahab_app', 'set again after the ROLLBACK');
  who = OWNER;
  db.exec('BEGIN');
  who = app('S1');
  assert.throws(() => db.prepare("INSERT INTO stores(id,name,created_at) VALUES('S9','x',1)").run(), (e) => e.code === '42501');
  db.exec('ROLLBACK'); // an aborted transaction: the ROLLBACK must get through, with no role statement before it
  assert.equal(u(), 'dhahab_app');
  // a reconnect: another handle takes the one connection, then this one reconnects with no remembered role
  const other = new B.DatabaseSync(':memory:');
  who = OWNER;
  assert.equal(other.prepare('SELECT current_user AS u').get().u, owner);
  who = app('S1');
  assert.equal(u(), 'dhahab_app', 'set again on the new connection');
  assert.ok(B.stats().asApp > 0 && B.stats().asOwner > 0, 'statements are counted by role');
  other.close();
  db.close();
});
