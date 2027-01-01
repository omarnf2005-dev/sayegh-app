'use strict';
// PG.1 (docs/migration-plan.md «16. PG»): فتح قاعدة الخادم عند الإقلاع (lib/db/open.ts).
//  - dbProblem قبل أي اتصال: بلا APP_DATABASE_URL لا شيء؛ سلسلة غير PostgreSQL ترفض؛ وفي الإنتاج ملف SQLite قائم على DB_FILE معه يرفض.
//  - openDb بلا APP_DATABASE_URL: SQLite كما كان. وبه: المقبض مربوط بعميل PostgreSQL بدور dhahab_app، وعبارة على جدول متجر بلا سياق ترمي.
//  - كل فحص يرفض برسالته، ويُغلق الاتصال: خادم لا يُصل إليه، ومستخدم ليس عضواً في dhahab_app، وترحيل معلّق، وبصمة مختلفة، وقبل 0021.
//  - dhahab_schema_state: دور التطبيق لا يقرأ schema_migrations ويقرأ الدالة.
// منفصل عن الـ 412. يحتاج DATABASE_URL (دور يُنشئ قواعد وأدواراً، كـ test:pg).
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
const { migrate, loadMigrations } = require('../lib/db/migrate.ts');
const { clientOf } = require('../lib/db/client-of.ts');
const { withStore } = require('../lib/db/store-context.ts');
const { dbProblem, openDb, migrationProblem, DB_MSG, BootDbError } = require('../lib/db/open.ts');

const URL_ = process.env.DATABASE_URL;
const admin = postgres(URL_, { max: 1, onnotice: () => {} });
after(async () => { await admin.end({ timeout: 5 }); });
const urlOf = (name, user, pass) => { const u = new URL(URL_); u.pathname = '/' + name; if (user) { u.username = user; u.password = pass; } return u.toString(); };
const caught = async (p) => { try { await p; } catch (e) { return e; } assert.fail('expected a rejection'); };
let n = 0;
async function withDb(fn) {
  const name = `t_pgboot_${process.pid}_${++n}`;
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const sql = postgres(urlOf(name), { max: 1, onnotice: () => {} });
  try { await migrate(sql); return await fn({ name, sql }); } finally {
    await sql.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  }
}

test('dbProblem: nothing without APP_DATABASE_URL; a non-PostgreSQL string refused; in production an existing SQLite file at DB_FILE with it refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-boot-'));
  const file = path.join(dir, 'dhahab.db');
  try {
    assert.equal(dbProblem({}), null);
    assert.equal(dbProblem({ APP_DATABASE_URL: '' }), null);
    for (const bad of ['not a url', 'mysql://u:p@h/db', 'postgres://', 'file:/tmp/x.db']) assert.equal(dbProblem({ APP_DATABASE_URL: bad }), DB_MSG.badUrl, bad);
    const ok = 'postgres://u:p@db.example:5432/app';
    assert.equal(dbProblem({ APP_DATABASE_URL: ok, DB_FILE: file }), null, 'no file');
    assert.equal(dbProblem({ APP_DATABASE_URL: 'postgresql://u@h/d', NODE_ENV: 'production', DB_FILE: file }), null, 'production, no file at DB_FILE');
    fs.writeFileSync(file, 'x');
    assert.equal(dbProblem({ APP_DATABASE_URL: ok, NODE_ENV: 'production', DB_FILE: file }), DB_MSG.both);
    assert.equal(dbProblem({ APP_DATABASE_URL: ok, DB_FILE: file }), null, 'outside production a leftover file is allowed');
    for (const m of Object.values(DB_MSG)) assert.doesNotMatch(typeof m === 'function' ? m(1) : m, /db\.example|u:p|5432/, 'no connection detail in a message');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('migrationProblem: none applied before 0021, a pending one, a changed checksum, all applied', () => {
  const files = loadMigrations();
  const all = files.map((f) => ({ version: f.version, name: f.name, checksum: f.checksum }));
  assert.equal(migrationProblem(all, files), null);
  assert.equal(migrationProblem(all.slice(0, -1), files), DB_MSG.pending(1));
  assert.equal(migrationProblem(null, files), DB_MSG.pending(files.filter((f) => f.version >= 21).length));
  assert.equal(migrationProblem(all.map((r, i) => (i === 3 ? { ...r, checksum: 'x' } : r)), files), DB_MSG.checksum);
  assert.match(DB_MSG.pending(2), /\(2\)/);
});

test('openDb without APP_DATABASE_URL opens SQLite on DB_FILE, as before', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-boot-sqlite-'));
  try {
    const o = await openDb({ DB_FILE: path.join(dir, 'dhahab.db') });
    assert.equal(o.dialect, 'sqlite');
    assert.equal(clientOf(o.db).dialect, 'sqlite');
    assert.ok((await clientOf(o.db).one("SELECT id FROM plans WHERE code='partner'")), 'db.js open() ran its boot steps (bootstrap)');
    assert.ok(fs.existsSync(path.join(dir, 'dhahab.db')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('openDb with APP_DATABASE_URL: the handle is bound to PostgreSQL as dhahab_app; a store table without a context throws; with one it reads', async () => {
  await withDb(async ({ name, sql }) => {
    await sql`INSERT INTO stores (id, name, created_at) VALUES ('S1', 'محل', 1)`;
    const o = await openDb({ APP_DATABASE_URL: urlOf(name) });
    try {
      assert.equal(o.dialect, 'postgres');
      const c = clientOf(o.db);
      assert.equal(c.dialect, 'postgres');
      assert.equal((await c.one('SELECT current_user AS u')).u, 'dhahab_app');
      assert.equal((await caught(c.all('SELECT id FROM stores'))).code, 'STORE_CONTEXT_MISSING');
      assert.deepEqual((await withStore('S1', () => c.all('SELECT id FROM stores'))).map((r) => r.id), ['S1']);
      assert.equal((await caught(c.all('SELECT * FROM schema_migrations'))).code, '42501', 'the application reads nothing of schema_migrations');
      assert.equal((await c.all('SELECT * FROM dhahab_schema_state()')).length, loadMigrations().length, 'and reads the state through the function');
    } finally { await o.close(); }
  });
});

test('openDb refuses with its message and closes the connection: unreachable server, a user outside dhahab_app, a pending migration, a changed checksum, before 0021', async () => {
  const refused = async (env, msg) => { const e = await caught(openDb(env)); assert.ok(e instanceof BootDbError, String(e)); assert.equal(e.message, msg); };
  const dead = new URL(URL_); dead.port = '1'; dead.hostname = '127.0.0.1';
  await refused({ APP_DATABASE_URL: dead.toString() }, DB_MSG.connect);
  await withDb(async ({ name, sql }) => {
    const user = `pgboot_${process.pid}_${n}`;
    await admin.unsafe(`CREATE ROLE ${user} LOGIN PASSWORD 'pw-pgboot'`);
    try {
      await refused({ APP_DATABASE_URL: urlOf(name, user, 'pw-pgboot') }, DB_MSG.role);
      await admin.unsafe(`GRANT dhahab_app TO ${user}`);
      const o = await openDb({ APP_DATABASE_URL: urlOf(name, user, 'pw-pgboot') }); // a login member of the role: the production shape
      assert.equal((await clientOf(o.db).one('SELECT current_user AS u, session_user AS s')).u, 'dhahab_app');
      await o.close();
    } finally { await admin.unsafe(`DROP OWNED BY ${user}; DROP ROLE ${user}`); }
    const last = loadMigrations().at(-1);
    await sql.unsafe(`UPDATE schema_migrations SET checksum = 'x' WHERE version = ${last.version}`);
    await refused({ APP_DATABASE_URL: urlOf(name) }, DB_MSG.checksum);
    await sql.unsafe(`DELETE FROM schema_migrations WHERE version = ${last.version}`);
    await refused({ APP_DATABASE_URL: urlOf(name) }, DB_MSG.pending(1));
    await sql.unsafe('DROP FUNCTION dhahab_schema_state()');
    await refused({ APP_DATABASE_URL: urlOf(name) }, DB_MSG.pending(loadMigrations().filter((f) => f.version >= 21).length));
    // every refused openDb closed its connection: nothing of dhahab_app is left on this database
    for (let i = 0; i < 20; i++) { if (!(await admin`SELECT 1 FROM pg_stat_activity WHERE datname = ${name} AND usename <> current_user`).length) break; await new Promise((r) => setTimeout(r, 100)); }
    assert.equal((await admin`SELECT count(*)::int AS c FROM pg_stat_activity WHERE datname = ${name} AND pid <> pg_backend_pid() AND application_name <> 'psql' AND backend_type = 'client backend' AND usename <> ${(await admin`SELECT current_user AS u`)[0].u}`)[0].c, 0);
  });
});

test('ENG-M2: openDb sets statement, lock and idle-in-transaction timeouts on its sessions, and an explicit pool size; env overrides them', async () => {
  const { poolOptions } = require('../lib/db/open.ts');
  const d = poolOptions({});
  assert.deepEqual([d.max, d.connection.statement_timeout, d.connection.lock_timeout, d.connection.idle_in_transaction_session_timeout], [10, '30000', '10000', '60000']);
  const e = poolOptions({ PG_POOL_MAX: '6', PG_STATEMENT_TIMEOUT_MS: '5000', PG_LOCK_TIMEOUT_MS: 'x', PG_IDLE_TX_TIMEOUT_MS: '-1' });
  assert.deepEqual([e.max, e.connection.statement_timeout, e.connection.lock_timeout, e.connection.idle_in_transaction_session_timeout], [6, '5000', '10000', '60000'], 'invalid values keep the defaults');
  await withDb(async ({ name }) => {
    const o = await openDb({ APP_DATABASE_URL: urlOf(name), PG_STATEMENT_TIMEOUT_MS: '700' });
    try {
      const c = clientOf(o.db);
      assert.deepEqual({ ...(await c.one("SELECT current_setting('statement_timeout') s, current_setting('lock_timeout') l, current_setting('idle_in_transaction_session_timeout') i")) }, { s: '700ms', l: '10s', i: '1min' });
      assert.equal((await caught(c.one('SELECT pg_sleep(2)'))).code, '57014', 'a statement over the timeout is cancelled');
    } finally { await o.close(); }
  });
});
