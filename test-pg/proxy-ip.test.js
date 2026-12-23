'use strict';
// M2.4 (docs/migration-plan.md «M2: PR plan», decided by the technical director on the owner's delegation, 2026-12-23): the address
// stored with each acceptance of the terms, behind a proxy. TRUST_PROXY_HOPS (default 1, as before; only 1, 2 or 3) says how many trusted
// proxies stand in front of the server, and the address is taken that many places from the right of X-Forwarded-For, so what the client
// writes at the left is never taken. A chain shorter than that, or an invalid count, gives the connection's own address. Without
// TRUST_PROXY=1 the header is never read. In production the server refuses to start without an explicit TRUST_PROXY (0 or 1), and in any
// environment with an invalid TRUST_PROXY_HOPS, before it opens the database. Outside production nothing else changes.
// No database server is needed: run with test:pg (separate from the 412).
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { clientIp, proxyProblem } = require('../lib/api/http.ts');

const saved = { TRUST_PROXY: process.env.TRUST_PROXY, TRUST_PROXY_HOPS: process.env.TRUST_PROXY_HOPS };
const set = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
afterEach(() => { for (const [k, v] of Object.entries(saved)) set(k, v); });
const req = (xff, remote = '10.0.0.9') => ({ headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: remote } });
const ip = (trust, hops, xff, remote) => { set('TRUST_PROXY', trust); set('TRUST_PROXY_HOPS', hops); return clientIp(req(xff, remote)); };

test('direct (no TRUST_PROXY, or 0): the connection address, and X-Forwarded-For is never read', () => {
  for (const t of [undefined, '', '0', 'true', 'yes']) {
    assert.equal(ip(t, undefined, '6.6.6.6, 1.1.1.1'), '10.0.0.9', String(t));
    assert.equal(ip(t, '2', '6.6.6.6, 1.1.1.1, 2.2.2.2'), '10.0.0.9', String(t));
  }
  assert.equal(ip(undefined, undefined, undefined, ''), null, 'no address at all is null, as before');
});

test('behind one proxy (TRUST_PROXY=1, HOPS 1 by default): the last address, never what the client wrote first', () => {
  for (const h of [undefined, '', '1']) {
    assert.equal(ip('1', h, '1.1.1.1'), '1.1.1.1');
    assert.equal(ip('1', h, '6.6.6.6, 1.1.1.1'), '1.1.1.1', 'a client-written address at the left is ignored');
    assert.equal(ip('1', h, ' 6.6.6.6 ,, 1.1.1.1 , '), '1.1.1.1', 'empty items and spaces are dropped');
    assert.equal(ip('1', h, undefined), '10.0.0.9', 'no header: the connection address');
    assert.equal(ip('1', h, ' , '), '10.0.0.9', 'an empty chain: the connection address');
  }
});

test('behind two or three proxies: HOPS places from the right; a shorter chain gives the connection address', () => {
  assert.equal(ip('1', '2', '6.6.6.6, 1.1.1.1, 2.2.2.2'), '1.1.1.1');
  assert.equal(ip('1', '2', '1.1.1.1, 2.2.2.2'), '1.1.1.1');
  assert.equal(ip('1', '2', '2.2.2.2'), '10.0.0.9', 'one address for two proxies: not trusted');
  assert.equal(ip('1', '3', '6.6.6.6, 1.1.1.1, 2.2.2.2, 3.3.3.3'), '1.1.1.1');
  assert.equal(ip('1', '3', '2.2.2.2, 3.3.3.3'), '10.0.0.9');
  for (const h of ['0', '4', '1.5', ' 2', '2 ', '-1', 'two', '02']) assert.equal(ip('1', h, '6.6.6.6, 1.1.1.1, 2.2.2.2'), '10.0.0.9', 'invalid HOPS ' + JSON.stringify(h) + ': the header is not trusted');
  assert.equal(ip('1', '1', 'x'.repeat(100)), 'x'.repeat(64), 'cut to 64 characters, as before');
});

test('proxyProblem: production needs TRUST_PROXY 0 or 1; an invalid TRUST_PROXY_HOPS is refused everywhere', () => {
  for (const t of [undefined, '', 'true', 'yes', '2', ' 1']) assert.match(proxyProblem({ NODE_ENV: 'production', TRUST_PROXY: t }), /TRUST_PROXY (غير مضبوط|غير صالح)/, String(t));
  assert.match(proxyProblem({ NODE_ENV: 'production' }), /TRUST_PROXY غير مضبوط/);
  assert.match(proxyProblem({ NODE_ENV: 'production', TRUST_PROXY: 'yes' }), /TRUST_PROXY غير صالح/);
  for (const t of ['0', '1']) for (const h of [undefined, '', '1', '2', '3']) assert.equal(proxyProblem({ NODE_ENV: 'production', TRUST_PROXY: t, TRUST_PROXY_HOPS: h }), null, t + '/' + h);
  for (const env of [{}, { NODE_ENV: 'development' }, { TRUST_PROXY: 'yes' }]) assert.equal(proxyProblem(env), null, 'outside production nothing changes');
  for (const h of ['0', '4', '1.5', ' 2', 'two']) {
    assert.match(proxyProblem({ TRUST_PROXY_HOPS: h }), /TRUST_PROXY_HOPS يجب أن يكون 1 أو 2 أو 3/, h);
    assert.match(proxyProblem({ NODE_ENV: 'production', TRUST_PROXY: '1', TRUST_PROXY_HOPS: h }), /TRUST_PROXY_HOPS/, h);
  }
});

const SERVER = path.resolve(__dirname, '..', 'server.js');
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function boot(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-proxy-')), port = await freePort();
  const e = { ...process.env, DB_FILE: path.join(dir, 'boot.db'), BACKUP_DIR: path.join(dir, 'backups'), ARCHIVE_DIR: path.join(dir, 'archives'), PORT: String(port) };
  for (const k of ['JWT_SECRET', 'DATA_KEY', 'NODE_ENV', 'JWT_SECRET_PREVIOUS', 'BACKUP_MIRROR_DIR', 'TRUST_PROXY', 'TRUST_PROXY_HOPS']) delete e[k];
  Object.assign(e, env);
  let out = '', exited = null;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER], { cwd: dir, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const done = new Promise((r) => child.on('exit', (code) => { exited = { code }; r(); }));
  const deadline = Date.now() + 20000;
  let up = false;
  while (!exited && !up && Date.now() < deadline) {
    try { up = (await fetch(`http://127.0.0.1:${port}/health`)).status === 200; } catch { await sleep(100); }
  }
  const db = fs.existsSync(path.join(dir, 'boot.db'));
  if (!exited) { child.kill('SIGKILL'); await done; }
  fs.rmSync(dir, { recursive: true, force: true });
  return { up, exited: up ? null : exited, out, db };
}
const SECRET = 'k'.repeat(40); // built, not a literal key-like string (gitleaks)

test('server.js in production: refuses without TRUST_PROXY (before the database), starts with 0 or 1; outside production it starts as before', async () => {
  const none = await boot({ NODE_ENV: 'production', JWT_SECRET: SECRET });
  assert.equal(none.up, false, none.out);
  assert.notEqual(none.exited.code, 0);
  assert.match(none.out, /TRUST_PROXY غير مضبوط/);
  assert.equal(none.db, false, 'refused before the database is opened');
  const hops = await boot({ NODE_ENV: 'production', JWT_SECRET: SECRET, TRUST_PROXY: '1', TRUST_PROXY_HOPS: '4' });
  assert.equal(hops.up, false, hops.out);
  assert.match(hops.out, /TRUST_PROXY_HOPS/);
  assert.equal(hops.db, false);
  for (const t of ['0', '1']) assert.equal((await boot({ NODE_ENV: 'production', JWT_SECRET: SECRET, TRUST_PROXY: t, TRUST_PROXY_HOPS: '2' })).up, true, t);
  assert.equal((await boot({})).up, true, 'outside production no TRUST_PROXY is needed');
});
