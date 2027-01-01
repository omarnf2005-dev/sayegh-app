'use strict';
// L13 and L14 (eng review 2027-01-01, docs/security-review.md). L13: /health never asked the database, so a stopped database left
// it at ok:true; /ready asks it (SELECT 1) and answers 503 DB_DOWN when it cannot, and the compose server service is healthy only
// while /ready answers. /health is unchanged for the device. L14: node ran as PID 1 with no SIGTERM handler, so docker stop killed
// it after 10 s with requests under way; now compose runs an init as PID 1 and server.js closes on SIGTERM: no new connections,
// the requests under way finish, the database pool ends, exit 0. Runs on SQLite, through the real HTTP server and a real child
// process for the shutdown. Separate from the 412; part of test:pg.
if (!process.env.DATABASE_URL) { console.error('test:pg needs DATABASE_URL'); process.exit(1); }
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

const ROOT = path.resolve(__dirname, '..');

test('L13: /ready answers while the database does, and 503 DB_DOWN once it does not; /health stays ok', async () => {
  const db = await dbjs.open(':memory:');
  const srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = async (p) => { const r = await fetch(base + p); return { s: r.status, ...(await r.json()) }; };
  try {
    const ok = await get('/ready');
    assert.equal(ok.s, 200); assert.equal(ok.ok, true);
    const prepare = db.prepare; db.prepare = () => { throw new Error('database is gone'); }; // the database goes away under a running server
    const down = await get('/ready');
    assert.equal(down.s, 503); assert.equal(down.error, 'DB_DOWN');
    assert.equal((await get('/health')).ok, true, 'the device check is unchanged and still cheap');
    db.prepare = prepare;
    assert.equal((await get('/ready')).s, 200, 'ready again once the database is back');
  } finally { await new Promise((r) => srv.close(r)); }
});

test('L13 and L14: the compose server service runs an init and is healthy only through /ready', () => {
  const compose = fs.readFileSync(path.join(ROOT, 'deploy', 'docker-compose.yml'), 'utf8');
  const i = compose.indexOf('\n  dhahab:\n'); assert.ok(i > 0);
  const j = compose.slice(i + 1).search(/\n {2}\S[^\n]*:\n/);
  const d = compose.slice(i, j < 0 ? undefined : i + 1 + j).replace(/^\s*#.*$/gm, '');
  assert.match(d, /\n {4}init: true\n/);
  assert.match(d, /healthcheck:\n {6}test: \[ "CMD", "node", "-e", ".*\/ready.*" \]/);
  assert.doesNotMatch(d.match(/test: \[.*\]/)[0], /\/health\b/, 'not the device check, which never asks the database');
  for (const k of ['interval', 'timeout', 'retries', 'start_period']) assert.match(d, new RegExp(`\\n {6}${k}: `), k);
});

test('L14: on SIGTERM the server closes its idle connections, stops, and exits 0 at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dhahab-stop-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const env = { ...process.env, PORT: String(port), DB_FILE: path.join(dir, 'd.db'), BACKUP_DIR: path.join(dir, 'b'), ARCHIVE_DIR: path.join(dir, 'a'), NODE_ENV: 'development' };
  delete env.DATABASE_URL; delete env.APP_DATABASE_URL;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (b) => { out += b; }); child.stderr.on('data', (b) => { out += b; });
  const exited = new Promise((r) => child.on('exit', (code, sig) => r({ code, sig })));
  try {
    for (let k = 0; k < 100 && !out.includes('localhost:' + port); k++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(out.includes('localhost:' + port), out);
    const agent = new http.Agent({ keepAlive: true }); // an idle keep-alive connection must not hold the process open
    const call = (p) => new Promise((res, rej) => http.get({ host: '127.0.0.1', port, path: p, agent }, (r) => { let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => res({ s: r.statusCode, b })); }).on('error', rej));
    assert.equal((await call('/ready')).s, 200);
    const t0 = Date.now();
    child.kill('SIGTERM');
    const end = await exited;
    assert.deepEqual(end, { code: 0, sig: null }, out);
    assert.ok(Date.now() - t0 < 5000, 'it stops well before compose would kill it');
    assert.match(out, /\[shutdown\] SIGTERM: closing/);
    agent.destroy();
  } finally { if (child.exitCode === null) child.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); }
});
