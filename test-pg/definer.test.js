'use strict';
// M1.2b batch 4, PR 4.8a: lib/db/migrations/0003_definer.sql and lib/db/cross-store.ts ((س4) in docs/migration-plan.md «الدفعة 4:
// PR plan»), on a real PostgreSQL 16 server. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL (a superuser).
// What it proves:
//  1. the registry: the dhahab_ functions in pg_proc are exactly CROSS_FUNCTIONS; each is SECURITY DEFINER, STABLE, owned by
//     dhahab_definer, with search_path = pg_catalog, public, executable by dhahab_app and not by PUBLIC; dhahab_definer writes nothing;
//  2. parity: through cross(), each function returns exactly the rows of the SQLite statement the code keeps (run here on the same
//     data, as the superuser, so without RLS);
//  3. as dhahab_app, without a store context, the plain statement sees nothing (RLS) and the function finds the row; cross() refuses to
//     run inside a store context and refuses an unregistered name;
//  4. production paths through the PostgreSQL adapter connected as dhahab_app: sign-in, an API key request, both portals and the
//     archive job work under RLS; the server refuses a session token without st.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CROSS_FUNCTIONS, cross } = require('../lib/db/cross-store.ts');
const { bindClient } = require('../lib/db/client-of.ts');
const { withStore } = require('../lib/db/store-context.ts');
const U = require('../users');
const R = require('../routes');
const { withDb } = require('./lib/ops-pg.js');

let savedEnv;
before(() => { savedEnv = process.env.JWT_SECRET; process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = savedEnv; });
const { createApp } = require('../server');

const APP = 'dhahab_app';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const caught = async (p) => { try { await p; return null; } catch (e) { return e; } };
const TOKEN_C = 'cd'.repeat(16), TOKEN_W = 'ef'.repeat(16), TOKEN_OFF = '0f'.repeat(16);

// Data every case below reads: two stores, users with a Google id in both, an API key, a customer and a workshop token.
async function seed(ha, sql) {
  for (const s of ['S1', 'S2']) await withStore(s, () => U.mkUser(ha, s, 'المالك', 'owner', 'owner-pass-1'));
  await sql`UPDATE users SET google_sub='g-1' WHERE name='المالك'`;
  await sql`INSERT INTO api_keys (id, store_id, name, prefix, key_hash, scopes, created_at) VALUES ('K1', 'S2', 'مفتاح', 'dk_', ${sha('dk_live_1')}, 'read,pos', 1)`;
  await sql`INSERT INTO customers (id, store_id, name, token, created_at) VALUES ('C1', 'S2', 'زبون', ${TOKEN_C}, 1)`;
  await sql`INSERT INTO customers (id, store_id, name, token, created_at, active) VALUES ('C2', 'S1', 'موقوف', ${TOKEN_OFF}, 1, 0)`;
  await sql`UPDATE workshops SET token=${TOKEN_W} WHERE store_id='S2' AND id='W1'`;
  await sql`UPDATE stores SET price_source='iqwealth' WHERE id='S2'`;
  return (await sql`SELECT id FROM users WHERE store_id='S2'`)[0].id;
}
const CASES = (uid) => [
  ['one', 'dhahab_store_name_taken', ['محل S1'], 'SELECT 1 FROM stores WHERE lower(name)=lower(?)', ['محل S1']],
  ['one', 'dhahab_store_name_taken', ['لا يوجد'], 'SELECT 1 FROM stores WHERE lower(name)=lower(?)', ['لا يوجد'], false],
  ['all', 'dhahab_login_stores', ['S2'], 'SELECT id,name,created_at FROM stores WHERE id=? OR lower(name)=lower(?) ORDER BY created_at, id', ['S2', 'S2']],
  ['all', 'dhahab_login_stores', ['محل S1'], 'SELECT id,name,created_at FROM stores WHERE id=? OR lower(name)=lower(?) ORDER BY created_at, id', ['محل S1', 'محل S1']],
  ['all', 'dhahab_google_users', ['g-1'], 'SELECT u.id,u.store_id,u.name,u.role,u.salt,u.hash,u.active,u.branch_id,u.totp_secret,u.totp_on,u.email,u.google_sub,u.has_pw, s.name AS sname FROM users u JOIN stores s ON s.id=u.store_id WHERE u.google_sub=? AND u.active=1 ORDER BY u.id', ['g-1']],
  ['one', 'dhahab_session_user', [uid], 'SELECT id,store_id,name,role,branch_id,totp_on,email,google_sub,has_pw FROM users WHERE id=? AND active=1', [uid]],
  ['all', 'dhahab_stores_all', [], 'SELECT id FROM stores ORDER BY created_at, id', []],
  ['all', 'dhahab_stores_iqwealth', [], "SELECT id FROM stores WHERE price_source='iqwealth' ORDER BY created_at, id", []],
  ['one', 'dhahab_api_key', [sha('dk_live_1')], 'SELECT * FROM api_keys WHERE key_hash=? AND active=1', [sha('dk_live_1')]],
  ['one', 'dhahab_customer_by_token', [TOKEN_C], 'SELECT * FROM customers WHERE token=? AND active=1', [TOKEN_C]],
  ['one', 'dhahab_customer_by_token', [TOKEN_OFF], 'SELECT * FROM customers WHERE token=? AND active=1', [TOKEN_OFF], false],
  ['one', 'dhahab_workshop_by_token', [TOKEN_W], 'SELECT * FROM workshops WHERE token=? AND active=1', [TOKEN_W]],
];

test('registry: the dhahab_ functions are exactly CROSS_FUNCTIONS, SECURITY DEFINER, owned by dhahab_definer, fixed search_path, EXECUTE for dhahab_app only', async () => {
  await withDb(async ({ sql }) => {
    const fns = await sql`SELECT p.proname, p.prosecdef, p.provolatile, pg_get_userbyid(p.proowner) owner, p.proconfig,
        has_function_privilege(${APP}, p.oid, 'EXECUTE') app, has_function_privilege('public', p.oid, 'EXECUTE') pub
      FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'dhahab\\_%' ORDER BY p.proname`;
    assert.deepEqual(fns.map((f) => f.proname), Object.keys(CROSS_FUNCTIONS).sort(), 'one function per registered path, no other');
    for (const f of fns) {
      assert.deepEqual([f.prosecdef, f.provolatile, f.owner, f.proconfig, f.app, f.pub],
        [true, 's', 'dhahab_definer', ['search_path=pg_catalog, public'], true, false], f.proname);
    }
    const writes = await sql`SELECT c.relname FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
      AND has_table_privilege('dhahab_definer', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')`;
    assert.deepEqual([...writes], [], 'dhahab_definer writes nothing');
    assert.equal((await sql`SELECT rolbypassrls b FROM pg_roles WHERE rolname='dhahab_definer'`)[0].b, false, 'it reads through its own SELECT policies');
  });
});

test('parity: through cross(), each function returns exactly the rows of the SQLite statement the code keeps', async () => {
  await withDb(async ({ a, ha, client, sql }) => {
    const uid = await seed(ha, sql);
    const app = client({ connection: { role: APP } });
    for (const [how, fn, fnArgs, liteSql, params, found = true] of CASES(uid)) {
      const viaFn = await cross(app, how, fn, fnArgs, liteSql, params);
      const plain = how === 'one' ? await a.one(liteSql, params) : await a.all(liteSql, params); // the superuser's client: no RLS
      if (how === 'one' && plain) {
        assert.deepEqual(Object.values(viaFn), Object.values(plain), `${fn}(${fnArgs}): same values`);
        if (!liteSql.startsWith('SELECT 1 ')) assert.deepEqual(Object.keys(viaFn), Object.keys(plain), `${fn}: same columns`);
      } else {
        assert.deepEqual(viaFn, plain, `${fn}(${fnArgs})`);
      }
      assert.equal(Boolean(how === 'one' ? viaFn : viaFn.length), found, `${fn}(${fnArgs}): finds rows or not, as the case says`);
    }
  });
});

test('as dhahab_app without a context the plain statement sees nothing and the function finds the row; cross() refuses a store context and an unknown name', async () => {
  await withDb(async ({ ha, client, sql }) => {
    await seed(ha, sql);
    const app = client({ connection: { role: APP } });
    const raw = postgresApp(sql.options.database);
    try {
      assert.equal((await raw`SELECT * FROM customers WHERE token=${TOKEN_C}`).length, 0, 'RLS: no row without a context');
      assert.equal((await raw`SELECT * FROM dhahab_customer_by_token(${TOKEN_C})`)[0].store_id, 'S2');
    } finally { await raw.end({ timeout: 5 }); }
    const inStore = await caught(withStore('S1', () => cross(app, 'one', 'dhahab_customer_by_token', [TOKEN_C], 'SELECT * FROM customers WHERE token=? AND active=1', [TOKEN_C])));
    assert.match(inStore?.message ?? '', /مسار عابر للمتاجر داخل سياق المتجر S1/, 'a DEFINER function inside a store request could read another store');
    assert.match((await caught(cross(app, 'one', 'dhahab_nope', [], 'SELECT 1', [])))?.message ?? '', /غير مسجَّل/);
  });
});
function postgresApp(database) {
  return require('postgres').default(process.env.DATABASE_URL, { database, max: 1, connection: { role: APP }, onnotice: () => {} });
}

test('production paths as dhahab_app under RLS: sign-in, an API key request, both portals, the archive job; a token without st is refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'definer-'));
  try {
    await withDb(async ({ ha, client, sql }) => {
      const uid = await seed(ha, sql);
      const hApp = {};
      bindClient(hApp, client({ connection: { role: APP } }));
      const app = createApp(hApp, { uploadDir: dir, archiveDir: dir, googleClientId: '' });
      const call = async (method, p, { token, body, headers = {} } = {}) => {
        const raw = body === undefined ? '' : JSON.stringify(body);
        const req = { method, url: p, headers: { ...headers, ...(token ? { authorization: 'Bearer ' + token } : {}) }, async *[Symbol.asyncIterator]() { if (raw) yield raw; } };
        let status, out;
        await new Promise((resolve) => { app(req, { writeHead(s) { status = s; }, setHeader() {}, end(b) { out = b; resolve(); } }); });
        let parsed; try { parsed = JSON.parse(out); } catch { parsed = out; }
        return { status, body: parsed };
      };
      const lg = await call('POST', '/auth/login', { body: { store_id: 'S2', name: 'المالك', password: 'owner-pass-1' } });
      assert.equal(lg.status, 200, JSON.stringify(lg.body));
      assert.equal((await call('GET', '/state', { token: lg.body.token })).status, 200);
      const byName = await call('POST', '/auth/login', { body: { store_id: 'محل S1', name: 'المالك', password: 'owner-pass-1' } });
      assert.equal(byName.status, 200, 'the store found by its name: ' + JSON.stringify(byName.body));
      assert.equal(byName.body.store_id, 'S1');
      const pub = R.publicHandler(hApp);
      const pcall = async (p, headers = {}) => {
        const req = { method: 'GET', headers, async *[Symbol.asyncIterator]() {} };
        const res = { writeHead(s) { this.status = s; }, end(b) { this.body = b; } };
        assert.equal(await pub(req, res, new URL('http://local' + p)), true);
        return res;
      };
      const inv = await pcall('/api/v1/inventory', { 'x-api-key': 'dk_live_1' });
      assert.equal(inv.status, 200, String(inv.body).slice(0, 200));
      assert.equal(Number((await sql`SELECT last_used FROM api_keys WHERE id='K1'`)[0].last_used) > 0, true, 'the key is stamped in its store context');
      assert.equal((await pcall('/c/' + TOKEN_C)).status, 200);
      assert.equal((await pcall('/w/' + TOKEN_W)).status, 200);
      assert.equal((await pcall('/c/' + 'ab'.repeat(16))).status, 404);
      await sql`INSERT INTO invoices (id, store_id, no, type, t, by, lines, total, pay, received) VALUES ('inv-a', 'S2', 'S-1', 'sale', ${Date.UTC(2026, 0, 15)}, 'م', '[]', 0, 'cash', 1)`;
      await R.archiveMonths(hApp, dir, Date.UTC(2026, 3, 1));
      assert.ok(fs.existsSync(path.join(dir, 'S2', '2026-01.json')), 'the archive job lists the stores through its function');
      // a token without st, correctly signed: the server path refuses it (makeToken always sets st)
      const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const h = b64({ alg: 'HS256' }) + '.' + b64({ sub: uid, exp: Date.now() + 60e3 });
      const noSt = h + '.' + crypto.createHmac('sha256', process.env.JWT_SECRET).update(h).digest('base64url');
      assert.equal((await call('GET', '/state', { token: noSt })).status, 401);
      assert.equal((await U.resolveSession(hApp, { sub: uid })).id, uid, 'resolveSession itself keeps the test12 contract, through its function');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
