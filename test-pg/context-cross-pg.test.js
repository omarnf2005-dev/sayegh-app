'use strict';
// Fix after M1.2b batch 4 PR 4.4 (#127), on a real PostgreSQL 16 server through the PostgreSQL adapter: the same two routes and
// the same sweep as test-pg/context-cross-sqlite.test.js. Since PR 4.4 an authenticated request runs in its store's context, and
// GET /payments/orders and POST /archive/run touched every store from inside it ("سياق المتجر يخالف", 500 as soon as another store
// had data). Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL. What it proves:
//  1. GET /payments/orders answers 200 and expires the caller's orders only;
//  2. POST /archive/run answers 200 and archives the caller's closed months only;
//  3. no route of server.js and routes.js answers 500 to store S1's owner while store S2 has data (503 is a deliberate
//     'service not configured' answer and is not counted).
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
const U = require('../users');
const { withStore } = require('../lib/db/store-context.ts');
const { withDb } = require('./lib/ops-pg.js');

let savedEnv;
before(() => { savedEnv = process.env.JWT_SECRET; process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = savedEnv; });
const { createApp } = require('../server');

const PW = 'owner-pass-1';
async function call(app, method, p, { token, body } = {}) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = { method, url: p, headers: token ? { authorization: 'Bearer ' + token } : {}, async *[Symbol.asyncIterator]() { if (raw) yield raw; } };
  let status, out;
  await new Promise((resolve) => {
    const res = { writeHead(s) { status = s; }, end(b) { out = b; resolve(); } };
    app(req, res);
  });
  let parsed; try { parsed = JSON.parse(out); } catch { parsed = out; }
  return { status, body: parsed };
}
// Two stores (S1, S2 from withDb), an owner in each, a session token for each.
async function twoStores(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-cross-pg-'));
  try {
    await withDb(async (env) => {
      const app = createApp(env.ha, { uploadDir: dir, archiveDir: dir, googleClientId: '' });
      const tok = {};
      for (const s of ['S1', 'S2']) {
        await withStore(s, () => U.mkUser(env.ha, s, 'المالك', 'owner', PW));
        const lg = await call(app, 'POST', '/auth/login', { body: { store_id: s, name: 'المالك', password: PW } });
        assert.equal(lg.status, 200, JSON.stringify(lg.body));
        tok[s] = lg.body.token;
      }
      await fn({ ...env, app, tok, dir });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const order = (sql, id, store) => sql`INSERT INTO payment_orders (id, store_id, kind, plan_id, period, amount_iqd, status, created_at, expires_at)
  VALUES (${id}, ${store}, 'subscribe', 'P0', 'month', 1000, 'pending', ${Date.now() - 1000}, ${Date.now() - 5})`;

test('GET /payments/orders with an expired pending order in each store: 200, and only the caller\'s order is expired', async () => {
  await twoStores(async ({ sql, app, tok }) => {
    await order(sql, 'po-1', 'S1');
    await order(sql, 'po-2', 'S2');
    const r = await call(app, 'GET', '/payments/orders', { token: tok.S1 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.orders.find((o) => o.id === 'po-1').status, 'expired');
    assert.equal((await sql`SELECT status FROM payment_orders WHERE id='po-2'`)[0].status, 'pending', 'the other store is left alone');
    const r2 = await call(app, 'GET', '/payments/orders', { token: tok.S2 });
    assert.equal(r2.status, 200, JSON.stringify(r2.body));
    assert.equal(r2.body.orders.find((o) => o.id === 'po-2').status, 'expired');
  });
});

test('POST /archive/run with a closed month in each store: 200, and only the caller\'s month is archived', async () => {
  await twoStores(async ({ sql, app, tok, dir }) => {
    const t = Date.UTC(2020, 0, 15);
    for (const s of ['S1', 'S2']) {
      await sql`INSERT INTO invoices (id, store_id, no, type, t, by, lines, total, pay, received) VALUES (${'inv-' + s}, ${s}, ${'S-' + s}, 'sale', ${t}, 'م', '[]', 0, 'cash', 1)`;
    }
    const r = await call(app, 'POST', '/archive/run', { token: tok.S1 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(fs.existsSync(path.join(dir, 'S1', '2020-01.json')));
    assert.ok(!fs.existsSync(path.join(dir, 'S2')), 'no archive of the other store from this request');
  });
});

// M1.6.2: the store routes are read from every file that registers them (server.js, routes.js and lib/api/**, test-pg/lib/route-table.cjs),
// so that a route moved to lib/api/ stays in the sweep
const ROUTES = () => {
  const out = [];
  for (const f of require('./lib/route-table.cjs').sources().store) {
    for (const m of fs.readFileSync(path.join(__dirname, '..', f), 'utf8').matchAll(/\bR\('(GET|POST)', '(\/[^']*)'/g)) out.push([m[1], m[2]]);
  }
  return out;
};
const SKIP = new Set(['POST /auth/register', 'POST /auth/login']); // open routes that would only add accounts

test('sweep: no route answers 500 to store S1 while store S2 has data, on PostgreSQL', async () => {
  await twoStores(async ({ sql, app, tok }) => {
    const routes = ROUTES().filter(([m, p]) => !SKIP.has(`${m} ${p}`));
    assert.ok(routes.length >= 55, `routes found in the source: ${routes.length}`);
    await sql`INSERT INTO invoices (id, store_id, no, type, t, by, lines, total, pay, received) VALUES ('inv-S2', 'S2', 'S-2', 'sale', ${Date.UTC(2020, 1, 10)}, 'م', '[]', 0, 'cash', 1)`;
    await sql`INSERT INTO customers (id, store_id, name, token, created_at) VALUES ('cu-2', 'S2', 'زبون', ${'cd'.repeat(16)}, 1)`;
    await order(sql, 'po-2', 'S2');
    const broken = [];
    for (const [m, p] of routes) {
      const r = await call(app, m, p, { token: tok.S1, body: m === 'POST' ? {} : undefined });
      if (r.status >= 500 && r.status !== 503) broken.push(`${m} ${p}: ${r.status} ${r.body && r.body.error || ''}`);
    }
    assert.deepEqual(broken, []);
  });
});
