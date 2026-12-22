'use strict';
// M1.2b migration-runner hardening: lock timeouts, out-of-order protection, read-only status, CLI secrecy.
// Separate from `npm test`. Needs DATABASE_URL (a role that may CREATE DATABASE). Fixture migration dirs live under a temp dir.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const postgres = require('postgres').default;
const { migrate, status, assertRunner } = require('../lib/db/migrate.ts');

const URL_ = process.env.DATABASE_URL;
const CLI = path.join(__dirname, '..', 'lib', 'db', 'migrate-cli.ts');
const admin = postgres(URL_, { max: 1, onnotice: () => {} });
let seqNo = 0;
const connect = (db) => postgres(URL_, { database: db, max: 2, onnotice: () => {} });
const urlForDb = (db) => { const u = new URL(URL_); u.pathname = `/${db}`; return u.toString(); };

async function withDb(fn) {
  const name = `t_m12b_h_${process.pid}_${++seqNo}`;
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const sql = connect(name);
  try { return await fn(sql, name); }
  finally {
    await sql.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
  }
}
after(async () => { await admin.end({ timeout: 5 }); });

const tmpDirs = [];
function fixtureDir(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-h-'));
  tmpDirs.push(d);
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(d, f), text);
  return d;
}
after(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true }); });

const F1 = { '0001_one.sql': 'CREATE TABLE t_one(a INTEGER);' };
const F2 = { ...F1, '0002_two.sql': 'CREATE TABLE t_two(a INTEGER);' };
const exists = async (sql, t) => (await sql`SELECT to_regclass(${t}) AS t`)[0].t !== null;
const snapshot = async (sql) => ({
  tables: (await sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY 1`).map((r) => r.table_name),
  rows: (await sql`SELECT to_regclass('schema_migrations') AS t`)[0].t === null ? null : await sql`SELECT * FROM schema_migrations ORDER BY version`,
});

// Hold a lock from another connection until release() is called.
async function holdTx(sql, body) {
  let release;
  const gate = new Promise((r) => { release = r; });
  let ready;
  const readyP = new Promise((r) => { ready = r; });
  const held = sql.begin(async (tx) => { await body(tx); ready(); await gate; });
  await readyP;
  return async () => { release(); await held; };
}

// ---------------------------------------------------------------- lock timeouts

test('advisory lock wait times out with a clear error and applies nothing', { timeout: 15000 }, async () => {
  await withDb(async (sql, name) => {
    const holder = connect(name);
    const free = await holdTx(holder, (tx) => tx`SELECT pg_advisory_xact_lock(7124000001)`);
    const dir = fixtureDir(F1);
    const t0 = Date.now();
    await assert.rejects(migrate(sql, { dir, lockWaitMs: 400 }), (e) => {
      assert.match(e.message, /advisory lock/);
      assert.match(e.message, /400 ms/);
      assert.equal(e.code, '55P03');
      assert.doesNotMatch(e.message, /postgres:|localhost|host=/i);
      return true;
    });
    assert.ok(Date.now() - t0 < 5000, 'must fail near the timeout, not hang');
    await free();
    assert.equal(await exists(sql, 't_one'), false);
    assert.equal(await exists(sql, 'schema_migrations'), false);
    await holder.end({ timeout: 5 });
  });
});

test('a runner that waits for the advisory lock less than lockWaitMs still proceeds', async () => {
  await withDb(async (sql, name) => {
    const holder = connect(name);
    const free = await holdTx(holder, (tx) => tx`SELECT pg_advisory_xact_lock(7124000001)`);
    const run = migrate(sql, { dir: fixtureDir(F1), lockWaitMs: 5000 });
    await new Promise((r) => setTimeout(r, 400));
    await free();
    assert.deepEqual((await run).applied, ['0001_one.sql']);
    await holder.end({ timeout: 5 });
  });
});

test('DDL waiting on a table lock fails fast on lockTimeoutMs and rolls back', { timeout: 15000 }, async () => {
  await withDb(async (sql, name) => {
    await migrate(sql, { dir: fixtureDir(F1) });
    const holder = connect(name);
    const free = await holdTx(holder, (tx) => tx.unsafe('LOCK TABLE t_one IN ACCESS EXCLUSIVE MODE'));
    const dir = fixtureDir({ ...F1, '0002_alter.sql': 'ALTER TABLE t_one ADD COLUMN b INTEGER; CREATE TABLE t_after(a INTEGER);' });
    const t0 = Date.now();
    await assert.rejects(migrate(sql, { dir, lockTimeoutMs: 400 }), (e) => {
      assert.match(e.message, /0002_alter\.sql/);
      assert.match(e.message, /lock_timeout/);
      assert.match(e.message, /400 ms/);
      assert.equal(e.code, '55P03');
      return true;
    });
    assert.ok(Date.now() - t0 < 5000, 'must fail near the timeout, not block');
    await free();
    assert.equal(await exists(sql, 't_after'), false, 'rolled back');
    assert.equal((await sql`SELECT version FROM schema_migrations`).length, 1);
    assert.equal((await sql`SELECT column_name FROM information_schema.columns WHERE table_name='t_one'`).length, 1);
    await holder.end({ timeout: 5 });
  });
});

test('lock option values must be positive integers (0 would mean no timeout)', async () => {
  await withDb(async (sql) => {
    const dir = fixtureDir(F1);
    for (const bad of [0, -1, 1.5, NaN]) {
      await assert.rejects(migrate(sql, { dir, lockWaitMs: bad }), /lockWaitMs must be/);
      await assert.rejects(migrate(sql, { dir, lockTimeoutMs: bad }), /lockTimeoutMs must be/);
    }
    assert.equal(await exists(sql, 'schema_migrations'), false);
  });
});

// ---------------------------------------------------------------- out of order

test('an unapplied file below the highest applied version is refused and nothing is applied', async () => {
  await withDb(async (sql) => {
    await migrate(sql, { dir: fixtureDir({ '0001_one.sql': F1['0001_one.sql'], '0003_three.sql': 'CREATE TABLE t_three(a INTEGER);' }) });
    const dir = fixtureDir({ ...F1, '0002_two.sql': F2['0002_two.sql'], '0003_three.sql': 'CREATE TABLE t_three(a INTEGER);', '0004_four.sql': 'CREATE TABLE t_four(a INTEGER);' });
    const before = await snapshot(sql);
    await assert.rejects(migrate(sql, { dir }), /out-of-order.*0002_two\.sql/);
    assert.deepEqual(await snapshot(sql), before);
    assert.equal(await exists(sql, 't_two'), false);
    assert.equal(await exists(sql, 't_four'), false, 'later files are not applied either');
  });
});

test('an empty database and the ordered case still work', async () => {
  await withDb(async (sql) => {
    const dir = fixtureDir(F2);
    assert.deepEqual((await migrate(sql, { dir })).applied, ['0001_one.sql', '0002_two.sql']);
    fs.writeFileSync(path.join(dir, '0003_three.sql'), 'CREATE TABLE t_three(a INTEGER);');
    assert.deepEqual(await migrate(sql, { dir }), { applied: ['0003_three.sql'], skipped: ['0001_one.sql', '0002_two.sql'] });
  });
});

// ---------------------------------------------------------------- status

test('status on an empty database reports everything pending and creates nothing', async () => {
  await withDb(async (sql) => {
    const before = await snapshot(sql);
    const s = await status(sql, { dir: fixtureDir(F2) });
    assert.deepEqual(s, { applied: [], pending: [{ version: 1, name: 'one' }, { version: 2, name: 'two' }], problems: [] });
    assert.deepEqual(await snapshot(sql), before);
    assert.equal(await exists(sql, 'schema_migrations'), false);
  });
});

test('status on an up-to-date database', async () => {
  await withDb(async (sql) => {
    const dir = fixtureDir(F2);
    await migrate(sql, { dir });
    const s = await status(sql, { dir });
    assert.deepEqual(s, { applied: [{ version: 1, name: 'one' }, { version: 2, name: 'two' }], pending: [], problems: [] });
  });
});

test('status with a pending migration', async () => {
  await withDb(async (sql) => {
    await migrate(sql, { dir: fixtureDir(F1) });
    const s = await status(sql, { dir: fixtureDir(F2) });
    assert.deepEqual(s.applied, [{ version: 1, name: 'one' }]);
    assert.deepEqual(s.pending, [{ version: 2, name: 'two' }]);
    assert.deepEqual(s.problems, []);
  });
});

test('status reports a tampered checksum and a missing applied file', async () => {
  await withDb(async (sql) => {
    const dir = fixtureDir(F2);
    await migrate(sql, { dir });
    fs.appendFileSync(path.join(dir, '0001_one.sql'), '\n-- tampered\n');
    let s = await status(sql, { dir });
    assert.equal(s.problems.length, 1);
    assert.match(s.problems[0], /checksum mismatch.*0001_one\.sql/);
    fs.rmSync(path.join(dir, '0002_two.sql'));
    s = await status(sql, { dir });
    assert.equal(s.problems.length, 2);
    assert.ok(s.problems.some((p) => /migration 2 \(two\) is applied but its file is missing/.test(p)));
  });
});

test('status reports an out-of-order file', async () => {
  await withDb(async (sql) => {
    await migrate(sql, { dir: fixtureDir({ '0001_one.sql': F1['0001_one.sql'], '0003_three.sql': 'CREATE TABLE t_three(a INTEGER);' }) });
    const s = await status(sql, { dir: fixtureDir({ ...F2, '0003_three.sql': 'CREATE TABLE t_three(a INTEGER);' }) });
    assert.equal(s.problems.length, 1);
    assert.match(s.problems[0], /out-of-order.*0002_two\.sql/);
    assert.deepEqual(s.pending, [{ version: 2, name: 'two' }]);
  });
});

test('status leaves the database unchanged and takes no advisory lock', async () => {
  await withDb(async (sql, name) => {
    const dir = fixtureDir(F2);
    await migrate(sql, { dir: fixtureDir(F1) });
    const before = await snapshot(sql);
    // Another connection holds the runner's advisory lock: status must not wait for it.
    const holder = connect(name);
    const free = await holdTx(holder, (tx) => tx`SELECT pg_advisory_xact_lock(7124000001)`);
    const s = await Promise.race([status(sql, { dir }), new Promise((_, rej) => setTimeout(() => rej(new Error('status blocked on the advisory lock')), 3000))]);
    assert.equal(s.pending.length, 1);
    await free();
    await holder.end({ timeout: 5 });
    assert.deepEqual(await snapshot(sql), before);
  });
});

// ---------------------------------------------------------------- CLI

const runCli = (args, env) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], {
  env: { PATH: process.env.PATH, TZ: 'UTC', ...env }, encoding: 'utf8', timeout: 60000,
});

test('CLI never prints the URL, host, user, password or database on connection errors', () => {
  const fakeUrl = 'postgres://fakeuser_zq:FakePassw0rd_Zq9@fake-host-zq.invalid:6543/fakedb_zq';
  const r = runCli(['status'], { DATABASE_URL: fakeUrl });
  assert.equal(r.status, 1);
  const out = r.stdout + r.stderr;
  assert.match(out, /status failed:/);
  for (const secret of ['FakePassw0rd_Zq9', 'fakeuser_zq', 'fake-host-zq', 'fakedb_zq', '6543', 'postgres://']) {
    assert.ok(!out.includes(secret), `output must not contain ${secret}`);
  }
});

test('CLI never prints a fake password or database name when the server answers with an error', async () => {
  const u = new URL(URL_);
  u.username = 'postgres'; u.password = 'FakePassw0rd_Zq9'; u.pathname = '/fakedb_zq_missing';
  const r = runCli(['apply'], { DATABASE_URL: u.toString() });
  assert.equal(r.status, 1);
  const out = r.stdout + r.stderr;
  assert.match(out, /apply failed: \w+ \[\w+\]/, 'class and SQLSTATE are reported');
  for (const secret of ['FakePassw0rd_Zq9', 'fakedb_zq_missing']) assert.ok(!out.includes(secret), `output must not contain ${secret}`);
});

test('CLI status and apply work against a database and never print the URL', async () => {
  await withDb(async (_sql, name) => {
    const env = { DATABASE_URL: urlForDb(name) };
    const outputs = [];
    const run = (cmd) => { const x = runCli([cmd], env); outputs.push(x.stdout + x.stderr); return x; };
    let r = run('status');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /pending:\n  0001 baseline/);
    r = run('apply');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /applied:\n  0001_baseline\.sql/);
    r = run('apply');
    assert.match(r.stdout, /nothing to apply/);
    r = run('status');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /applied:\n  0001 baseline\n/);
    assert.match(r.stdout, /pending:\n  \(none\)\nproblems: none/);
    assert.equal(outputs.length, 4);
    for (const o of outputs) {
      assert.ok(!o.includes(name), 'output must not contain the database name');
      assert.ok(!o.includes(env.DATABASE_URL), 'output must not contain the URL');
    }
  });
});

test('CLI status exits 1 when there are problems', async () => {
  await withDb(async (sql, name) => {
    await sql`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at BIGINT NOT NULL)`;
    await sql`INSERT INTO schema_migrations VALUES (1, 'baseline', 'deadbeef', 1)`;
    const r = runCli(['status'], { DATABASE_URL: urlForDb(name) });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /checksum mismatch/);
  });
});

test('CLI without DATABASE_URL or with a bad command exits 2', () => {
  let r = runCli(['status'], {});
  assert.equal(r.status, 2);
  assert.match(r.stderr, /DATABASE_URL is not set/);
  r = runCli(['wat'], { DATABASE_URL: 'x' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/);
});

// M1.2b batch 4, PR 4.9 (condition (1) of the review of 4.7): the runner refuses a role that neither owns the tables nor is a member
// of dhahab_migrator, before it changes anything; dhahab_app is such a role. Roles are cluster-wide: the test makes its own and drops them.
test('runner role: a role that neither owns the tables nor is a member of dhahab_migrator is refused before any change; dhahab_app too', async () => {
  const other = `t_runner_${process.pid}`, member = `t_migmember_${process.pid}`;
  const ensure = (r) => admin.unsafe(`DO $$ BEGIN CREATE ROLE ${r} NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`);
  for (const r of ['dhahab_app', 'dhahab_migrator', other, member]) await ensure(r);
  await admin.unsafe(`GRANT dhahab_migrator TO ${member}`);
  try {
    await withDb(async (sql, name) => {
      const as = (role) => postgres(URL_, { database: name, max: 1, onnotice: () => {}, connection: { role } });
      // a database with no table yet: nothing to own, any role passes the check (the first migration)
      const fresh = as(other);
      try { await assertRunner(fresh); } finally { await fresh.end({ timeout: 5 }); }
      await migrate(sql, { dir: fixtureDir(F1) }); // the owner (the superuser of these tests)
      await assertRunner(sql);
      const before = await snapshot(sql);
      for (const role of [other, 'dhahab_app']) {
        const c = as(role);
        try {
          await assert.rejects(migrate(c, { dir: fixtureDir(F2) }), (e) => e.code === 'MIGRATION_ROLE' && e.message.includes(role), role);
        } finally { await c.end({ timeout: 5 }); }
        assert.deepEqual(await snapshot(sql), before, `${role}: nothing changed`);
      }
      const m = as(member);
      try { await assertRunner(m); } finally { await m.end({ timeout: 5 }); } // a member of dhahab_migrator passes
    });
  } finally {
    await admin.unsafe(`DROP ROLE IF EXISTS ${other}`);
    await admin.unsafe(`DROP ROLE IF EXISTS ${member}`);
  }
});
