'use strict';
// M1.5.8 (SEC-1, docs/migration-plan.md «M1.5: PR plan»): with NODE_ENV=production `node server.js` refuses to start without a
// JWT_SECRET of 32 characters at least, and with a DATA_KEY that is set but shorter than that or empty. It exits with a non-zero
// code and an Arabic message that names the variable and never prints its value, before it opens the database, so no .dhahab-secret
// and no database file is written. Outside production nothing changes (test17.js and the .dhahab-secret file). Each case starts the
// real server in a temporary folder. No database server is needed: run with test:pg (separate from the 412).
// The upgrade of a running install (review of the coordinator): its root today is the .dhahab-secret file (or DATA_KEY), so JWT_SECRET
// set to that file's content reads what was written before, and a newly generated secret reads none of it.
// M2.4: production also needs an explicit TRUST_PROXY (test-pg/proxy-ip.test.js), so each production start here sets TRUST_PROXY=0;
// the secret check runs first, so the refusals below are the same.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const keys = require('../lib/auth/keys.ts');

const SERVER = path.resolve(__dirname, '..', 'server.js');
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Starts server.js with `env` (JWT_SECRET, DATA_KEY and NODE_ENV taken only from it) in a fresh folder. */
async function boot(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-sec-')), port = await freePort();
  const e = { ...process.env, DB_FILE: path.join(dir, 'boot.db'), BACKUP_DIR: path.join(dir, 'backups'), ARCHIVE_DIR: path.join(dir, 'archives'), PORT: String(port) };
  for (const k of ['JWT_SECRET', 'DATA_KEY', 'NODE_ENV', 'JWT_SECRET_PREVIOUS', 'BACKUP_MIRROR_DIR', 'TRUST_PROXY', 'TRUST_PROXY_HOPS']) delete e[k];
  Object.assign(e, env);
  let out = '', exited = null;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER], { cwd: dir, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const done = new Promise((r) => child.on('exit', (code) => { exited = { code }; r(); }));
  // Ready when it answers over HTTP, or done when it exits; 20 seconds at most.
  const deadline = Date.now() + 20000;
  let up = false;
  while (!exited && !up && Date.now() < deadline) {
    try { up = (await fetch(`http://127.0.0.1:${port}/health`)).status === 200; } catch { await sleep(100); }
  }
  const files = { db: fs.existsSync(path.join(dir, 'boot.db')), secret: fs.existsSync(path.join(dir, '.dhahab-secret')) };
  if (!exited) { child.kill('SIGKILL'); await done; }
  fs.rmSync(dir, { recursive: true, force: true });
  return { up, exited: up ? null : exited, out, files };
}

const S = (n, c = 'k') => c.repeat(n); // built, not literal key-like strings (gitleaks)

test('production without JWT_SECRET: refuses to start, names JWT_SECRET, writes neither .dhahab-secret nor the database', async () => {
  const r = await boot({ NODE_ENV: 'production', TRUST_PROXY: '0' });
  assert.equal(r.up, false, r.out);
  assert.notEqual(r.exited.code, 0);
  assert.match(r.out, /JWT_SECRET غير مضبوط/);
  assert.deepEqual(r.files, { db: false, secret: false });
});

test('production with a JWT_SECRET of 31 characters refuses, and of 32 starts', async () => {
  const short = await boot({ NODE_ENV: 'production', TRUST_PROXY: '0', JWT_SECRET: S(31) });
  assert.equal(short.up, false, short.out);
  assert.notEqual(short.exited.code, 0);
  assert.match(short.out, /JWT_SECRET أقصر من 32 حرفاً/);
  assert.ok(!short.out.includes(S(31)), 'the value is never printed');
  assert.deepEqual(short.files, { db: false, secret: false });
  const ok = await boot({ NODE_ENV: 'production', TRUST_PROXY: '0', JWT_SECRET: S(32) });
  assert.equal(ok.up, true, ok.out);
  assert.equal(ok.files.secret, false, 'no .dhahab-secret in production');
});

test('production with DATA_KEY set but short or empty refuses and names DATA_KEY; DATA_KEY alone is not enough', async () => {
  for (const [dk, word] of [[S(31, 'd'), 'أقصر من 32 حرفاً'], ['', 'فارغ']]) {
    const r = await boot({ NODE_ENV: 'production', TRUST_PROXY: '0', JWT_SECRET: S(40), DATA_KEY: dk });
    assert.equal(r.up, false, r.out);
    assert.notEqual(r.exited.code, 0);
    assert.match(r.out, new RegExp('DATA_KEY مضبوط لكنه ' + word));
    if (dk) assert.ok(!r.out.includes(dk), 'the value is never printed');
  }
  const alone = await boot({ NODE_ENV: 'production', TRUST_PROXY: '0', DATA_KEY: S(40, 'd') });
  assert.equal(alone.up, false, alone.out);
  assert.match(alone.out, /JWT_SECRET غير مضبوط/);
  const both = await boot({ NODE_ENV: 'production', TRUST_PROXY: '0', JWT_SECRET: S(40), DATA_KEY: S(32, 'd') });
  assert.equal(both.up, true, both.out);
});

test('the refusal gives the command that makes a 96-character secret', async () => {
  const r = await boot({ NODE_ENV: 'production', TRUST_PROXY: '0' });
  assert.ok(r.out.includes("randomBytes(48).toString('hex')"), r.out);
});

test('outside production nothing changes: without a secret it starts and writes .dhahab-secret next to the database', async () => {
  const r = await boot({});
  assert.equal(r.up, true, r.out);
  assert.equal(r.files.secret, true);
});

test('bootProblem is the same rule as a pure function, and the root refuses the random secret in production', () => {
  assert.equal(keys.MIN_ROOT, 32);
  assert.equal(keys.bootProblem({}), null);
  assert.equal(keys.bootProblem({ NODE_ENV: 'development' }), null);
  assert.match(keys.bootProblem({ NODE_ENV: 'production', JWT_SECRET: '' }), /JWT_SECRET غير مضبوط/);
  assert.equal(keys.bootProblem({ NODE_ENV: 'production', JWT_SECRET: S(32) }), null);
  assert.match(keys.bootProblem({ NODE_ENV: 'production', JWT_SECRET: S(32), DATA_KEY: '' }), /DATA_KEY مضبوط لكنه فارغ/);
  assert.equal(keys.bootProblem({ NODE_ENV: 'production', JWT_SECRET: S(32), DATA_KEY: S(32, 'd') }), null);
  // a second guard for a use without the server's boot: in production the root never falls back to the random secret
  const env = { ...process.env, NODE_ENV: 'production' }; delete env.JWT_SECRET; delete env.DATA_KEY;
  const r = require('node:child_process').spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', "require('./lib/auth/keys.ts').root()"], { cwd: path.dirname(SERVER), env, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /لا سر للخادم في الإنتاج/);
  delete env.NODE_ENV;
  assert.equal(require('node:child_process').spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', "require('./lib/auth/keys.ts').root()"], { cwd: path.dirname(SERVER), env }).status, 0);
});

test('upgrade of a running install: JWT_SECRET set to the content of .dhahab-secret reads what was written before; a new secret does not', () => {
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-up-')), file = path.join(dir, '.dhahab-secret');
  const run = (env, src) => {
    const e = { ...process.env, ...env, UP_FILE: file }; for (const k of ['JWT_SECRET', 'DATA_KEY', 'NODE_ENV', 'JWT_SECRET_PREVIOUS']) if (!(k in env)) delete e[k];
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', src], { cwd: path.dirname(SERVER), env: e, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout);
  };
  try {
    // before the upgrade: no secret set, the server's start-up takes it from .dhahab-secret (as server.js does), and writes v2 data
    const before = run({}, `
      const s = require('./server.js'); process.env.JWT_SECRET = s.loadSecret(process.env.UP_FILE);
      const P = require('./lib/domain/payments.ts'), Q = require('./lib/domain/prices.ts'), T = require('./lib/auth/token.ts');
      process.stdout.write(JSON.stringify({ pm: P.seal('ref-' + '5555'), iqw: Q.enc('iqw-' + 'abcdefgh123'), tok: T.makeToken({ id: 'u1', store_id: 's1' }) }));`);
    assert.ok(before.pm.startsWith('v2:') && before.iqw.startsWith('v2:'));
    const read = `
      const K = require('./lib/auth/keys.ts'), P = require('./lib/domain/payments.ts'), Q = require('./lib/domain/prices.ts'), T = require('./lib/auth/token.ts');
      const b = JSON.parse(process.env.UP_BEFORE), t = T.readToken(b.tok);
      process.stdout.write(JSON.stringify({ problem: K.bootProblem(), pm: P.unseal(b.pm), iqw: Q.dec(b.iqw), sub: t && t.sub }));`;
    const content = fs.readFileSync(file, 'utf8').trim();
    assert.equal(content.length, 96, 'the file holds a 96-character secret, long enough for production');
    const after = run({ NODE_ENV: 'production', JWT_SECRET: content, UP_BEFORE: JSON.stringify(before) }, read);
    assert.deepEqual(after, { problem: null, pm: 'ref-5555', iqw: 'iqw-abcdefgh123', sub: 'u1' });
    const fresh = run({ NODE_ENV: 'production', JWT_SECRET: require('node:crypto').randomBytes(48).toString('hex'), UP_BEFORE: JSON.stringify(before) }, read);
    assert.deepEqual(fresh, { problem: null, pm: '', iqw: '', sub: null }, 'a newly generated secret reads nothing written before');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
