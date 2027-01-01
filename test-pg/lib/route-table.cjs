'use strict';
// M1.6.0 (docs/migration-plan.md «M1.6: PR plan»): the route table of the live server, read by probing it over HTTP, so that a move of
// the routes (M1.6.1 to M1.6.9) that changes a route, its roles, whether it is open, or its body size limit fails a test.
// Candidate routes come from the sources (every R('METHOD', '/path' in the files that register routes, wherever they are), and every
// fact about a route comes from the running server: no token, then a token of each role, then bodies at and above each limit.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const exists = (f) => fs.existsSync(path.join(ROOT, f));
const walk = (dir) => (exists(dir) ? fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(dir + '/' + e.name) : [dir + '/' + e.name])) : []);

/** The files that register routes: the store routes (server.js, routes.js, lib/api/** but admin), the platform routes, the public handler. */
function sources() {
  const api = walk('lib/api').filter((f) => f.endsWith('.ts'));
  const adminFiles = ['lib/domain/admin.ts', 'lib/api/admin.ts'].filter(exists);
  const store = ['server.js', 'routes.js', ...api.filter((f) => !adminFiles.includes(f))].filter(exists);
  return { store, admin: adminFiles, public: ['routes.js', ...api].filter(exists) };
}
const scan = (files, re) => [...new Set(files.flatMap((f) => [...read(f).matchAll(re)].map((m) => m.slice(1).join(' '))))].sort();

async function listen(handler) {
  const srv = http.createServer(handler);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, base: `http://127.0.0.1:${srv.address().port}` };
}
async function call(base, method, p, { token, body, raw, headers = {} } = {}) {
  // a server that answers before it has read the whole body may cut the upload: that answer, or its absence, is recorded too
  const keepAlive = setTimeout(() => {}, 20000); // the loop must not empty while an upload hangs
  let r;
  try {
    r = await fetch(base + p, {
      signal: AbortSignal.timeout(15000),
      method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(raw !== undefined || body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) { clearTimeout(keepAlive); return { s: 'cut: ' + (e.cause && e.cause.code || e.name) }; }
  clearTimeout(keepAlive);
  const text = await r.text().catch(() => ''); let j = null; try { j = JSON.parse(text); } catch { /* html or empty */ }
  return { s: r.status, error: j && j.error, message: j && j.message };
}
const pad = (n) => '{"x":"' + 'a'.repeat(n - 8) + '"}'; // valid JSON of exactly n characters

/** Builds the table on a fresh SQLite database: { store, admin, public }. */
async function buildTable() {
  const dbjs = require(path.join(ROOT, 'db.js'));
  const { createApp } = require(path.join(ROOT, 'server.js'));
  const A = require(path.join(ROOT, 'lib/domain/admin.ts'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routes-table-'));
  const db = await dbjs.open(':memory:');
  const { srv, base } = await listen(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), googleClientId: '' }));
  try {
    // a store on its trial (every feature), and one user of each role
    const reg = await fetch(base + '/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ store_name: 'متجر الجدول', name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1', accept_legal: true }) }).then((r) => r.json());
    const login = async (name, password) => (await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ store_id: reg.store_id, name, password }) }).then((r) => r.json())).token;
    const tokens = { owner: await login('المالك', 'owner-pass-1') };
    for (const role of ['seller', 'accountant', 'manager']) { // BM.3: manager
      await call(base, 'POST', '/users', { token: tokens.owner, body: { name: 'مستخدم ' + role, role, password: role + '-pass-1' } });
      tokens[role] = await login('مستخدم ' + role, role + '-pass-1');
    }
    const ROLES = ['owner', 'seller', 'accountant', 'manager']; // BM.3
    // L2: POST /auth/logout ends the caller's sessions, so each token it is probed with is minted again right after
    const PW = { owner: ['المالك', 'owner-pass-1'], seller: ['مستخدم seller', 'seller-pass-1'], accountant: ['مستخدم accountant', 'accountant-pass-1'], manager: ['مستخدم manager', 'manager-pass-1'] };
    const relog = async (p, role) => { if (p === '/auth/logout') tokens[role] = await login(...PW[role]); };
    const closedMsg = (await call(base, 'GET', '/state')).message; // what a closed route answers without a token
    const src = sources();

    const store = [];
    for (const r of scan(src.store, /\bR\('(GET|POST)', '([^']+)'/g)) {
      const [method, p] = r.split(' ');
      // without a token: the answer itself (a closed route answers what resolveSession throws, an open one what its handler does)
      const a0 = await call(base, method, p, method === 'POST' ? { body: {} } : {});
      const anon = `${a0.s} ${a0.error || ''} ${a0.message || ''}`.trim();
      const open = !(a0.s === 401 && a0.error === 'AUTH' && a0.message === closedMsg);
      const roles = [];
      for (const role of ROLES) { const x = await call(base, method, p, { token: tokens[role], ...(method === 'POST' ? { body: {} } : {}) }); await relog(p, role); if (x.s !== 403 || x.error !== 'FORBIDDEN') roles.push(role); }
      let bodyLimit = null;
      if (method === 'POST') {
        const token = open ? undefined : tokens[roles[0]];
        for (const L of [65536, 140000, 2e6, 3.2e6]) { // L.1: 140 KB for /store-logo. P8a.2: 64 KB لكل مسار إلا المزامنة وإثبات الدفع
          if ((await call(base, method, p, { token, raw: pad(L + 1) })).s === 413) { bodyLimit = (await call(base, method, p, { token, raw: pad(L) })).s === 413 ? 'below ' + L : L; break; }
        }
        if (bodyLimit === null) bodyLimit = 'none up to 3200001';
        if (!open) await relog(p, roles[0]);
      }
      store.push({ method, path: p, open, anon, roles, ...(method === 'POST' ? { bodyLimit } : {}) });
    }

    // platform admins of each role, with tokens minted the way the console signs in
    const admins = {};
    for (const role of ['owner', 'support', 'finance']) {
      const id = 'adm-' + role;
      db.prepare("INSERT INTO platform_admins(id,name,role,salt,hash,totp_secret,active,created_at) VALUES(?,?,?,'00','00','',1,1)").run(id, 'مدير ' + role, role);
      admins[role] = A.makeToken({ id, role });
    }
    const admin = [];
    for (const r of scan(src.admin, /\bR\('(GET|POST)', '([^']+)'/g)) {
      const [method, pattern] = r.split(' '), p = '/admin/api' + pattern.replace(/:(\w+)/g, 'x-$1');
      const roles = [];
      for (const role of ['owner', 'support', 'finance']) { const x = await call(base, method, p, { token: admins[role], ...(method === 'POST' ? { body: {} } : {}) }); if (x.s !== 403 || x.error !== 'FORBIDDEN') roles.push(role); }
      admin.push({ method, pattern, roles });
    }
    const adminBody = { at: (await call(base, 'POST', '/admin/api/login', { raw: pad(1e6) })).s, above: (await call(base, 'POST', '/admin/api/login', { raw: pad(1e6 + 1) })).s };

    // the public handler: an API key of each scope (the trial has the api feature)
    const keyOf = async (scopes) => (await fetch(base + '/apikeys', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokens.owner }, body: JSON.stringify({ name: 'مفتاح ' + scopes, scopes }) }).then((r) => r.json())).key;
    const keys = { read: await keyOf('read'), pos: await keyOf('pos') };
    const pub = [];
    for (const p of scan(src.public, /'(\/api\/v1\/[a-z0-9._/-]+|\/pos\/webhook)'/g)) {
      const method = p === '/pos/webhook' ? 'POST' : 'GET', body = method === 'POST' ? {} : undefined;
      const row = { method, path: p, nokey: (await call(base, method, p, { body })).s };
      for (const [scope, key] of Object.entries(keys)) row[scope] = (await call(base, method, p, { body, headers: { 'x-api-key': key } })).s;
      pub.push(row);
    }
    const head = '{"tx_id":"tx-0001","amount":1,"pad":"', webhook = (n) => head + 'a'.repeat(n - head.length - 2) + '"}'; // valid JSON of exactly n characters
    const publicBody = { at: (await call(base, 'POST', '/pos/webhook', { raw: webhook(1e5), headers: { 'x-api-key': keys.pos } })).s, above: (await call(base, 'POST', '/pos/webhook', { raw: webhook(1e5 + 1), headers: { 'x-api-key': keys.pos } })).s };
    const token = crypto.randomBytes(16).toString('hex');
    const portals = { customer: (await call(base, 'GET', '/c/' + token)).s, workshop: (await call(base, 'GET', '/w/' + token)).s, workshopStatus: (await call(base, 'POST', '/w/' + token + '/status', { body: {} })).s };
    return { store, admin, adminBody, public: pub, publicBody, portals };
  } finally {
    await new Promise((r) => srv.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { buildTable, sources };
