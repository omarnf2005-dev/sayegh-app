'use strict';
// The IP address of the request is stored with every acceptance of the terms (explicit owner approval 2026-12-23, in his words:
// «نعم وانا اوافق على حفظه مع كل موافقة على الشروط»). Before this change users.js (sign-up) and /legal/accept passed null to
// legal.record. What it proves:
//  1. sign-up with a password (/auth/register) stores the address of the connection with each accepted document;
//  2. a new version accepted later (/legal/accept) stores it too;
//  3. X-Forwarded-For is ignored unless TRUST_PROXY=1 (a client could write anything there);
//  4. with TRUST_PROXY=1 the LAST address of X-Forwarded-For is stored (the one the nearest proxy saw), not the first;
//  5. on PostgreSQL, users.register stores the ip it is given (the application's adapter, the migrated baseline).
// Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const users = require('../users.js');
const { withDb } = require('./lib/ops-pg.js');

const savedTrust = process.env.TRUST_PROXY;
afterEach(() => { if (savedTrust === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = savedTrust; });

let seq = 0;
const docSql = 'INSERT INTO legal_documents(id,kind,version,title,body,status,requires_reacceptance,published_at,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)';
const docRow = (kind, version, req = 0) => [`doc-${kind}-${version}-${++seq}`, kind, version, kind, 'نص', 'published', req, 1000 + version, 'admin', 1000 + version];

/** SQLite: db.js in memory, terms and privacy published, and the server listening on 127.0.0.1. */
async function server(fn) {
  const db = await dbjs.open(':memory:');
  for (const k of ['terms', 'privacy']) db.prepare(docSql).run(...docRow(k, 1));
  const srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, p, body, headers = {}) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { s: r.status, ...(await r.json()) };
  };
  const register = (name, headers) => call('POST', '/auth/register', { store_name: name, name: 'مالك', password: 'password-1', password_confirm: 'password-1', accept_legal: true }, headers);
  const ips = (store) => db.prepare('SELECT kind, version, ip FROM legal_acceptances WHERE store_id=? ORDER BY id').all(store).map((r) => ({ ...r }));
  try { await fn({ db, call, register, ips }); } finally { await new Promise((r) => srv.close(r)); }
}

test('SQLite: sign-up stores the address of the connection with each accepted document', async () => {
  await server(async ({ register, ips }) => {
    const r = await register('متجر العنوان');
    assert.equal(r.s, 200, JSON.stringify(r));
    assert.deepEqual(ips(r.store_id), [{ kind: 'terms', version: 1, ip: '127.0.0.1' }, { kind: 'privacy', version: 1, ip: '127.0.0.1' }]);
  });
});

test('SQLite: a new version accepted later through /legal/accept stores the address too', async () => {
  await server(async ({ db, call, register, ips }) => {
    const r = await register('متجر القبول');
    const login = await call('POST', '/auth/login', { store_id: r.store_id, name: 'مالك', password: 'password-1' });
    db.prepare(docSql).run(...docRow('terms', 2, 1));
    const a = await call('POST', '/legal/accept', { docs: [{ kind: 'terms', version: 2 }] }, { authorization: 'Bearer ' + login.token });
    assert.equal(a.s, 200, JSON.stringify(a));
    assert.deepEqual(ips(r.store_id).at(-1), { kind: 'terms', version: 2, ip: '127.0.0.1' });
  });
});

test('SQLite: X-Forwarded-For is ignored unless TRUST_PROXY=1', async () => {
  await server(async ({ register, ips }) => {
    delete process.env.TRUST_PROXY;
    const r = await register('متجر بلا وكيل', { 'x-forwarded-for': '203.0.113.7' });
    assert.deepEqual(ips(r.store_id).map((x) => x.ip), ['127.0.0.1', '127.0.0.1'], 'a client-written header is not stored');
  });
});

test('SQLite: with TRUST_PROXY=1 the last address of X-Forwarded-For is stored, not the first', async () => {
  await server(async ({ register, ips }) => {
    process.env.TRUST_PROXY = '1';
    const r = await register('متجر خلف وكيل', { 'x-forwarded-for': '198.51.100.1, 203.0.113.7' });
    assert.deepEqual(ips(r.store_id).map((x) => x.ip), ['203.0.113.7', '203.0.113.7']);
    const r2 = await register('متجر خلف وكيل بلا ترويس');
    assert.deepEqual(ips(r2.store_id).map((x) => x.ip), ['127.0.0.1', '127.0.0.1'], 'no header: the address of the connection');
  });
});

test('PostgreSQL: users.register stores the ip it is given with each accepted document', async () => {
  await withDb(async ({ ha, sql }) => {
    await sql`INSERT INTO plans (id, code, name, internal, features, created_at) VALUES ('PT', 'trial', 'تجربة', 1, '{}', 1)`; // a new store starts on the trial plan
    for (const k of ['terms', 'privacy']) {
      const [id, kind, version, title, body, status, req, published_at, by, created_at] = docRow(k, 1);
      await sql`INSERT INTO legal_documents (id, kind, version, title, body, status, requires_reacceptance, published_at, created_by, created_at)
        VALUES (${id}, ${kind}, ${version}, ${title}, ${body}, ${status}, ${req}, ${published_at}, ${by}, ${created_at})`;
    }
    const r = await users.register(ha, { store_name: 'متجر PG', name: 'مالك', password: 'password-1', password_confirm: 'password-1', accept_legal: true }, '198.51.100.9');
    const rows = await sql`SELECT kind, version, ip FROM legal_acceptances WHERE store_id = ${r.store_id} ORDER BY id`;
    assert.deepEqual(rows.map((x) => ({ kind: x.kind, version: Number(x.version), ip: x.ip })), [{ kind: 'terms', version: 1, ip: '198.51.100.9' }, { kind: 'privacy', version: 1, ip: '198.51.100.9' }]);
  }, { items: [] });
});
