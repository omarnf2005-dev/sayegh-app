'use strict';
// BM.2 (docs/migration-plan.md «13. BM»): the schema of lib/db/migrations/0014_branch_manager.sql and db.js, on SQLite and on a real
// PostgreSQL 16 server. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL. What it proves:
//  1. on both databases: users.role takes 'manager' besides the three roles, and nothing else; user_names is append-only, and a
//     former name belongs to one user in a store (primary key), while another store may have it;
//  2. an older SQLite database (the CHECK without 'manager', with users and every added column) is rebuilt once on opening: every
//     row and column kept, the Google index back, and opening it again changes nothing;
//  3. as dhahab_app on PostgreSQL: a store's own former names only, another store's refused, no UPDATE or DELETE;
//  4. EXPLAIN (PERF-1): a user's former names by ix_user_names_user, a name's owner by the primary key.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const dbjs = require('../db.js');
const { clientOf } = require('../lib/db/client-of.ts');
const { dbErrorKind } = require('../lib/db/errors.ts');
const { withDb } = require('./lib/ops-pg.js');

const USER = 'INSERT INTO users(id,store_id,name,role,salt,hash) VALUES(?,?,?,?,?,?)';
const NAME = 'INSERT INTO user_names(store_id,name,user_id,t) VALUES(?,?,?,?)';
const caught = async (p) => { try { await p; return null; } catch (e) { return e; } };
const kindOf = async (p) => dbErrorKind(await caught(p));

async function rules(c, label) {
  for (const s of ['S1', 'S2']) await c.run('INSERT INTO stores(id,name,created_at) VALUES(?,?,1) ON CONFLICT DO NOTHING', [s, 'محل ' + s]);
  for (const [i, role] of ['owner', 'seller', 'accountant', 'manager'].entries()) assert.equal((await c.run(USER, ['u' + i, 'S1', 'اسم' + i, role, 's', 'h'])).changes, 1, `${label}: ${role}`);
  for (const role of ['boss', 'Manager', '']) assert.equal(await kindOf(c.run(USER, ['ux', 'S1', 'آخر', role, 's', 'h'])), 'check', `${label}: no role ${role || '(empty)'}`);
  await c.run(NAME, ['S1', 'علي', 'u1', 10]);
  assert.equal(await kindOf(c.run(NAME, ['S1', 'علي', 'u3', 11])), 'unique', `${label}: a former name is one user's`);
  assert.equal((await c.run(NAME, ['S2', 'علي', 'v1', 12])).changes, 1, `${label}: another store may have it`);
  await c.run(NAME, ['S1', 'علي ٢', 'u1', 13]);
  for (const sql of ['UPDATE user_names SET t=1', 'DELETE FROM user_names']) assert.equal(await kindOf(c.run(sql)), 'trigger', `${label}: ${sql}`);
  assert.deepEqual((await c.all("SELECT name FROM user_names WHERE store_id='S1' AND user_id='u1' ORDER BY t")).map((r) => r.name), ['علي', 'علي ٢']);
}

test('SQLite (db.js): the manager role, append-only former names, one user per former name in a store', async () => {
  await rules(clientOf(await dbjs.open(':memory:')), 'SQLite');
});

test('PostgreSQL (0014): the same, as the owner', async () => {
  await withDb(async ({ client }) => { await rules(client({}, { allowContextFree: true }), 'PostgreSQL'); });
});

test('an older SQLite database is rebuilt once: every row and column kept, the Google index back', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm2-')), file = path.join(dir, 'old.db');
  try {
    const first = await dbjs.open(file);
    await clientOf(first).run("INSERT INTO stores(id,name,created_at) VALUES('S1','محل',1)");
    const raw0 = new DatabaseSync(file);
    // the table as it stood before BM.2: the old CHECK, the columns added since by addCols
    const sql = raw0.prepare("SELECT sql FROM sqlite_master WHERE name='users'").get().sql;
    assert.ok(sql.includes("'manager'"), 'a new database has the new CHECK');
    raw0.exec('DROP INDEX ix_users_gsub; ALTER TABLE users RENAME TO users_x;');
    raw0.exec(sql.replace("CHECK(role IN('owner','seller','accountant','manager'))", "CHECK(role IN('owner','seller','accountant'))").replace(/^CREATE TABLE (IF NOT EXISTS )?users\s*\(/, 'CREATE TABLE users('));
    raw0.exec('INSERT INTO users SELECT * FROM users_x; DROP TABLE users_x;');
    raw0.prepare("INSERT INTO users(id,store_id,name,role,salt,hash,branch_id,totp_on,email,google_sub,has_pw,last_login_at) VALUES('u1','S1','علي','seller','s1','h1','b2',1,'a@x','g-1',0,99)").run();
    raw0.prepare("INSERT INTO users(id,store_id,name,role,salt,hash) VALUES('u2','S1','حسن','accountant','s2','h2')").run();
    assert.throws(() => raw0.prepare("INSERT INTO users(id,store_id,name,role,salt,hash) VALUES('u3','S1','م','manager','s','h')").run(), /CHECK/, 'the old CHECK');
    const before = raw0.prepare('SELECT * FROM users ORDER BY id').all();
    raw0.close();
    const db = await dbjs.open(file), raw = new DatabaseSync(file);
    assert.ok(raw.prepare("SELECT sql FROM sqlite_master WHERE name='users'").get().sql.includes("'manager'"), 'rebuilt with the new CHECK');
    assert.deepEqual(raw.prepare('SELECT * FROM users ORDER BY id').all(), before, 'every row and column kept');
    assert.ok(raw.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='ix_users_gsub'").get(), 'the Google index is back');
    assert.equal(raw.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name LIKE 'users_%'").get().n, 0, 'no leftover table');
    assert.equal((await clientOf(db).run(USER, ['u3', 'S1', 'مدير', 'manager', 's', 'h'])).changes, 1, 'a manager now');
    raw.close();
    await dbjs.open(file); // a second opening: nothing to rebuild
    const raw2 = new DatabaseSync(file);
    assert.equal(raw2.prepare('SELECT COUNT(*) n FROM users').get().n, 3);
    raw2.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('dhahab_app: a store\'s own former names only, another store\'s refused, no UPDATE or DELETE', async () => {
  await withDb(async ({ sql }) => {
    await sql`INSERT INTO user_names (store_id, name, user_id, t) VALUES ('S2', 'سعد', 'v1', 5)`;
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx) => {
      await tx`SET LOCAL ROLE dhahab_app`;
      await tx`SELECT set_config('app.store_id', 'S1', true)`;
      await tx`INSERT INTO user_names (store_id, name, user_id, t) VALUES ('S1', 'علي', 'u1', 7)`;
      assert.deepEqual((await tx`SELECT store_id FROM user_names ORDER BY store_id`).map((r) => r.store_id), ['S1'], 'its own only');
      const sp = async (q) => { await tx`SAVEPOINT x`; const e = await caught(tx.unsafe(q)); await tx`ROLLBACK TO SAVEPOINT x`; return e?.code; };
      assert.equal(await sp("INSERT INTO user_names (store_id, name, user_id, t) VALUES ('S2', 'علي', 'u1', 8)"), '42501', 'another store\'s refused');
      assert.equal(await sp('UPDATE user_names SET t=1'), '42501', 'no UPDATE');
      assert.equal(await sp('DELETE FROM user_names'), '42501', 'no DELETE');
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });
});

test('EXPLAIN (PERF-1): a user\'s former names by ix_user_names_user, a name\'s owner by the primary key', async () => {
  await withDb(async ({ sql }) => {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      const plan = async (q) => (await tx.unsafe(`EXPLAIN ${q}`)).map((r) => r['QUERY PLAN']).join('\n');
      assert.match(await plan("SELECT name FROM user_names WHERE store_id='S1' AND user_id='u1'"), /ix_user_names_user/);
      assert.match(await plan("SELECT user_id FROM user_names WHERE store_id='S1' AND name='علي'"), /user_names_pkey/);
      throw new Error('rollback');
    }).catch((e) => { if (e.message !== 'rollback') throw e; });
  });
});
