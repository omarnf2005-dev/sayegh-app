'use strict';
// Pilot prep (launch checklist, the visitor's real address behind Cloudflare, then Caddy, then node): deploy/Caddyfile.cloudflare
// drops every connection that does not come from Cloudflare's published ranges, and replaces X-Forwarded-For with Cloudflare's
// CF-Connecting-IP, so the server (TRUST_PROXY=1, one hop) stores the visitor's address with each acceptance of the terms and no
// address a client wrote. docker-compose.yml takes it with CADDYFILE=Caddyfile.cloudflare, and Caddyfile stays the default.
// The last two tests run the file itself in Caddy in front of the real server when a caddy binary is on PATH (skipped otherwise,
// as in CI: the file is then checked by reading it). Separate from the 412. Needs DATABASE_URL like the rest of test:pg.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

const DEPLOY = path.join(__dirname, '..', 'deploy');
const file = fs.readFileSync(path.join(DEPLOY, 'Caddyfile.cloudflare'), 'utf8');
const body = file.replace(/^\s*#.*$/gm, '');
// https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6, read 2026-12-31
const V4 = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20',
  '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'];
const V6 = ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'];

test('Caddyfile.cloudflare lets in Cloudflare\'s published ranges only, and drops everything else', () => {
  const m = body.match(/@notcf not remote_ip ([^\n]+)\n\s*abort @notcf/);
  assert.ok(m, 'the matcher and the abort, in that order');
  assert.deepEqual(m[1].trim().split(/\s+/), [...V4, ...V6]);
  assert.ok(body.indexOf('abort @notcf') < body.indexOf('reverse_proxy'), 'dropped before anything is proxied');
});

test('X-Forwarded-For is replaced with CF-Connecting-IP, one address, so the server takes exactly one hop', () => {
  assert.match(body, /reverse_proxy dhahab:8787 \{\s*header_up X-Forwarded-For \{http\.request\.header\.CF-Connecting-IP\}\s*\}/);
  assert.doesNotMatch(body, /header_up \+X-Forwarded-For/, 'not appended: a client\'s own X-Forwarded-For never reaches the server');
  const plain = fs.readFileSync(path.join(DEPLOY, 'Caddyfile'), 'utf8').replace(/^\s*#.*$/gm, '');
  for (const h of ['encode gzip', 'header Strict-Transport-Security "max-age=31536000"', 'header -Server']) {
    assert.ok(plain.includes(h) && body.includes(h), 'the same headers as Caddyfile: ' + h);
  }
});

test('docker-compose.yml takes it with CADDYFILE=Caddyfile.cloudflare, keeps Caddyfile by default, and the server trusts one hop', () => {
  const c = fs.readFileSync(path.join(DEPLOY, 'docker-compose.yml'), 'utf8');
  assert.match(c, /volumes: \[ "\.\/\$\{CADDYFILE:-Caddyfile\}:\/etc\/caddy\/Caddyfile:ro", "caddy-data:\/data" \]/);
  assert.match(c, /TRUST_PROXY: "1"/);
  assert.doesNotMatch(c.replace(/^\s*#.*$/gm, ''), /TRUST_PROXY_HOPS/, 'the default single hop');
});

const caddy = spawnSync('caddy', ['version'], { encoding: 'utf8' });
const haveCaddy = caddy.status === 0;
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The real server on SQLite with TRUST_PROXY=1, terms and privacy published, behind Caddy running Caddyfile.cloudflare itself,
 * on plain HTTP on 127.0.0.1 (the only changes: the site address, the upstream, and, for "from Cloudflare", 127.0.0.1 let in). */
async function stack(fromCloudflare, fn) {
  const saved = process.env.TRUST_PROXY; process.env.TRUST_PROXY = '1';
  const db = await dbjs.open(':memory:');
  for (const k of ['terms', 'privacy']) db.prepare('INSERT INTO legal_documents(id,kind,version,title,body,status,requires_reacceptance,published_at,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run('d-' + k, k, 1, k, 'نص', 'published', 0, 1001, 'admin', 1001);
  const app = http.createServer(createApp(db));
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const port = await freePort(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caddy-cf-'));
  let conf = file.replace(/^gold\.example\.com \{/m, `http://127.0.0.1:${port} {`).replace('reverse_proxy dhahab:8787', `reverse_proxy 127.0.0.1:${app.address().port}`);
  if (fromCloudflare) conf = conf.replace('@notcf not remote_ip ', '@notcf not remote_ip 127.0.0.1/32 ');
  assert.notEqual(conf, file);
  fs.writeFileSync(path.join(dir, 'Caddyfile'), '{\n\tadmin off\n\tauto_https off\n}\n' + conf);
  const child = spawn('caddy', ['run', '--config', path.join(dir, 'Caddyfile'), '--adapter', 'caddyfile'], { cwd: dir, env: { ...process.env, HOME: dir, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '', exited = false; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const gone = new Promise((r) => child.once('exit', () => { exited = true; r(); }));
  try {
    for (let i = 0; i < 100 && !exited; i++) { try { await new Promise((res, rej) => { const s = net.connect(port, '127.0.0.1', () => { s.end(); res(); }); s.once('error', rej); }); break; } catch { await sleep(100); } }
    assert.equal(exited, false, 'Caddy runs the file: ' + log);
    const register = (name, headers) => fetch(`http://127.0.0.1:${port}/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ store_name: name, name: 'مالك', password: 'password-1', password_confirm: 'password-1', accept_legal: true }) });
    await fn({ db, register, log: () => log });
  } finally {
    if (!exited) child.kill('SIGTERM'); await gone;
    await new Promise((r) => app.close(r)); fs.rmSync(dir, { recursive: true, force: true });
    if (saved === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = saved;
  }
}

test('in Caddy, from Cloudflare: the visitor\'s address is stored with the terms, not Caddy\'s and not one the client wrote', { skip: haveCaddy ? false : 'no caddy binary on PATH' }, async () => {
  await stack(true, async ({ db, register, log }) => {
    const r = await register('متجر خلف Cloudflare', { 'cf-connecting-ip': '198.51.100.23', 'x-forwarded-for': '203.0.113.9' });
    const j = await r.json();
    assert.equal(r.status, 200, JSON.stringify(j) + log());
    assert.deepEqual(db.prepare('SELECT ip FROM legal_acceptances WHERE store_id=? ORDER BY id').all(j.store_id).map((x) => x.ip), ['198.51.100.23', '198.51.100.23']);
  });
});

test('in Caddy, not from Cloudflare: the connection is dropped and nothing reaches the server', { skip: haveCaddy ? false : 'no caddy binary on PATH' }, async () => {
  await stack(false, async ({ db, register }) => {
    await assert.rejects(register('متجر مباشر', { 'cf-connecting-ip': '198.51.100.23' }), 'a closed connection, no answer');
    assert.equal(db.prepare('SELECT count(*) AS n FROM legal_acceptances').get().n, 0);
  });
});
