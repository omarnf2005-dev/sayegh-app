'use strict';
// Pilot prep (launch checklist, the Compose migrations service): on PostgreSQL the migrations and the bootstrap run before the server
// starts, from the same image, as the migrate service of deploy/docker-compose.yml. This test reads the service (behind the pg
// profile, given only DATABASE_URL from .env, so the app's secrets never reach it, and the server waits for it to finish without
// error, a wait that only holds with the pg profile), then runs the service's exact command twice on a fresh database: both runs
// succeed, the second applies nothing, and neither prints the connection string. Separate from the 412. Needs DATABASE_URL.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const postgres = require('postgres').default;

const ROOT = path.resolve(__dirname, '..');
const compose = fs.readFileSync(path.join(ROOT, 'deploy', 'docker-compose.yml'), 'utf8');
const block = (name) => { const i = compose.indexOf(`\n  ${name}:\n`); assert.ok(i > 0, name); const j = compose.slice(i + 1).search(/\n {2}\S[^\n]*:\n/); return compose.slice(i, j < 0 ? undefined : i + 1 + j); };
const URL_ = process.env.DATABASE_URL;
const admin = postgres(URL_, { max: 1, onnotice: () => {} });
after(async () => { await admin.end({ timeout: 5 }); });
const urlOf = (name) => { const u = new URL(URL_); u.pathname = '/' + name; return u.toString(); };

test('the migrate service: the same image, behind the pg profile, runs once, and takes only DATABASE_URL from .env', () => {
  const m = block('migrate').replace(/^\s*#.*$/gm, ''); // the service's own lines, without the comments around it
  assert.match(m, /build: \{ context: \.\., dockerfile: deploy\/Dockerfile \}/, 'the app image itself');
  assert.match(m, /profiles: \[ "pg" \]/);
  assert.match(m, /restart: "no"/, 'a one-off job, not restarted');
  assert.doesNotMatch(m, /env_file/);
  assert.deepEqual([...m.matchAll(/\$\{([A-Z_]+)/g)].map((x) => x[1]), ['DATABASE_URL']);
  assert.doesNotMatch(m, /JWT_SECRET|DATA_KEY|KEY_GEN_|APP_DATABASE_URL/);
  assert.match(m, /command: \[ "sh", "-c", "npm run -s db:migrate:apply && npm run -s db:bootstrap" \]/);
  assert.doesNotMatch(m, /ports:|volumes:/, 'no port and no data volume: it only talks to the database');
});

test('the server waits for the migrations to finish without error, and only with the pg profile', () => {
  const d = block('dhahab');
  assert.match(d, /depends_on: \{ migrate: \{ condition: service_completed_successfully, required: false \} \}/);
  assert.match(block('pgbackup'), /profiles: \[ "pg" \]/, 'the backup service unchanged');
});

test('the service\'s command on a fresh database: twice, both succeed, the second adds nothing, and no connection string is printed', async () => {
  const name = `t_deploymig_${process.pid}`;
  await admin.unsafe(`DROP DATABASE IF EXISTS ${name}`);
  await admin.unsafe(`CREATE DATABASE ${name}`);
  try {
    const cmd = compose.match(/command: \[ "sh", "-c", "([^"]+)" \]/)[1];
    const run = () => spawnSync('sh', ['-c', cmd], { cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: urlOf(name) }, encoding: 'utf8', timeout: 120000 });
    const first = run();
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /bootstrap done/);
    const sql = postgres(urlOf(name), { max: 1, onnotice: () => {} });
    let plans, applied;
    try {
      plans = Number((await sql`SELECT count(*) AS n FROM plans`)[0].n);
      applied = Number((await sql`SELECT count(*) AS n FROM schema_migrations`)[0].n);
    } finally { await sql.end({ timeout: 5 }); }
    assert.ok(plans > 0 && applied > 0, 'migrated and bootstrapped');
    const second = run();
    assert.equal(second.status, 0, second.stdout + second.stderr);
    const sql2 = postgres(urlOf(name), { max: 1, onnotice: () => {} });
    try {
      assert.equal(Number((await sql2`SELECT count(*) AS n FROM plans`)[0].n), plans, 'the bootstrap adds nothing the second time');
      assert.equal(Number((await sql2`SELECT count(*) AS n FROM schema_migrations`)[0].n), applied, 'and no migration is applied again');
    } finally { await sql2.end({ timeout: 5 }); }
    const u = new URL(urlOf(name));
    for (const out of [first.stdout + first.stderr, second.stdout + second.stderr]) {
      assert.ok(!out.includes(urlOf(name)) && !(u.password && out.includes(u.password)), 'the connection string is never printed');
    }
  } finally {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  }
});
