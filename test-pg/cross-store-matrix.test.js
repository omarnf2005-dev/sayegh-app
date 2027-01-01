'use strict';
// M1.2b batch 4, PR 4.9 (SEC-2 in docs/migration-plan.md 4.12; feeds P8a): the cross-store read/write matrix, on a real PostgreSQL 16
// server, with the application connected as dhahab_app under RLS (0002) and the cross-store paths through their SECURITY DEFINER
// functions (0003, 0004). Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL. What it proves:
//  for every authenticated route of server.js and routes.js (read from the source, so a new route is covered) and for every operation
//  type of /sync/push (read from the ops registry), store S1's owner, sending every id of store S2 it could name (in the query, in the
//  body and in the operation's payload, ids that S1 also has among them), gets no row of S2 back (no S2 marker text in the answer),
//  changes no row of S2 (a digest of each of the 35 store tables, S2's rows, before and after every request), and gets no 500.
//  The matrix runs twice: as dhahab_app under RLS (the database layer), and as the owner of the tables, without RLS (the application
//  layer alone: its store_id conditions, as on SQLite). Controls: S2's own owner does see the marker and does change S2's rows.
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
const { withStore, STORE_TABLES } = require('../lib/db/store-context.ts');
const { bindClient } = require('../lib/db/client-of.ts');
const { withDb } = require('./lib/ops-pg.js');

let savedEnv;
before(() => { savedEnv = process.env.JWT_SECRET; process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = savedEnv; });
const { createApp } = require('../server');
const { H } = require('../ops'); // after server.js, so ext.js has added its operations

const PW = 'owner-pass-1';
const MARK = 'سر-S2';
async function call(app, method, p, { token, body } = {}) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = { method, url: p, headers: token ? { authorization: 'Bearer ' + token } : {}, async *[Symbol.asyncIterator]() { if (raw) yield raw; } };
  let status, out;
  await new Promise((resolve) => {
    const res = { writeHead(s) { status = s; }, setHeader() {}, end(b) { out = b; resolve(); } };
    app(req, res);
  });
  return { status, text: Buffer.isBuffer(out) ? out.toString('utf8') : String(out ?? '') };
}

// M1.6.0: the store routes move from server.js and routes.js to lib/api/ (M1.6.2 to M1.6.9), so they are read from all three; the console
// routes (lib/domain/admin.ts, then lib/api/admin.ts) are not store routes and stay out
const ROUTE_FILES = () => require('./lib/route-table.cjs').sources().store; // M1.6.2: one list for the four sweeps (test-pg/lib/route-table.cjs)
const ROUTES = () => {
  const out = [];
  for (const f of ROUTE_FILES()) {
    for (const m of fs.readFileSync(path.join(__dirname, '..', f), 'utf8').matchAll(/\bR\('(GET|POST)', '(\/[^']*)'/g)) out.push([m[1], m[2]]);
  }
  return out;
};
// open routes that only add accounts or sign in (no store of the caller to cross from)
const OPEN = new Set(['POST /auth/register', 'POST /auth/login', 'POST /auth/google/register', 'POST /auth/google/login', 'GET /health', 'GET /auth/config']);
// L2: POST /auth/logout ends the caller's session (S1's token), which would stop the rest of the sweep; it takes no id and touches no other
// store, and test-pg/logout.test.js proves another user's session is untouched
OPEN.add('POST /auth/logout');

/** A digest of store S2's rows in each store table (as the superuser, so RLS hides nothing). */
async function digestS2(sql) {
  const parts = [...STORE_TABLES].sort().map((t) => {
    const where = t === 'stores' ? "x.id = 'S2'" : t === 'payment_submissions' ? "x.order_id IN (SELECT id FROM payment_orders WHERE store_id = 'S2')" : "x.store_id = 'S2'";
    return `SELECT '${t}' AS t, md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS d FROM ${t} x WHERE ${where}`;
  });
  return Object.fromEntries((await sql.unsafe(parts.join(' UNION ALL '))).map((r) => [r.t, r.d]));
}
const changed = (a, b) => Object.keys(a).filter((t) => a[t] !== b[t]);

async function matrix(asApp) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec2-'));
  try {
    await withDb(async ({ ha, client, sql }) => {
      const hApp = {};
      bindClient(hApp, asApp ? client({ connection: { role: 'dhahab_app' } }) : client());
      const app = createApp(hApp, { uploadDir: dir, archiveDir: dir, googleClientId: '' });
      await withStore('S1', () => U.mkUser(ha, 'S1', 'المالك', 'owner', PW));
      const s2User = (await withStore('S2', () => U.mkUser(ha, 'S2', MARK + '-مالك', 'owner', PW))).id;
      // store S2's data, each row carrying the marker; ids S1 also has (i1..i4, W1, SP1, main, b2) and ids only S2 has
      await sql`UPDATE stores SET name=${MARK + '-متجر'} WHERE id='S2'`;
      await sql`UPDATE items SET name=${MARK + '-قطعة'} WHERE store_id='S2'`;
      await sql`UPDATE workshops SET name=${MARK + '-ورشة'} WHERE store_id='S2'`;
      await sql`UPDATE suppliers SET name=${MARK + '-مورد'} WHERE store_id='S2'`;
      await sql`UPDATE branches SET name=${MARK + '-فرع'} WHERE store_id='S2'`;
      await sql`INSERT INTO items (id, store_id, name, w, k, origin, updated_at) VALUES ('it-s2', 'S2', ${MARK + '-قطعة'}, 3, 21, 'عراقي', 1)`;
      await sql`INSERT INTO customers (id, store_id, name, phone, id_no, token, created_at) VALUES ('cu-s2', 'S2', ${MARK + '-زبون'}, '07700000002', ${MARK + '-هوية'}, ${'cd'.repeat(16)}, 1)`;
      await sql`INSERT INTO invoices (id, store_id, no, type, t, by, lines, total, pay, received, cust_id) VALUES ('inv-s2', 'S2', 'S-2', 'sale', ${Date.UTC(2020, 1, 10)}, ${MARK}, '[]', 5000000, 'cash', 1, 'cu-s2')`;
      await sql`INSERT INTO payment_orders (id, store_id, kind, plan_id, period, amount_iqd, status, created_at, expires_at) VALUES ('po-s2', 'S2', 'subscribe', 'P0', 'month', 1000, 'pending', 1, ${Date.now() + 9e8})`;
      await sql`INSERT INTO refund_requests (id, store_id, order_id, reason, status, created_at, updated_at) VALUES ('rf-s2', 'S2', 'po-s2', 'duplicate', 'new', 1, 1)`;
      await sql`INSERT INTO api_keys (id, store_id, name, prefix, key_hash, scopes, created_at) VALUES ('k-s2', 'S2', ${MARK + '-مفتاح'}, 'dk_', ${'ab'.repeat(32)}, 'read', 1)`;
      await sql`INSERT INTO amanat (item_id, store_id, customer, reason, due, t, cust_id) VALUES ('it-s2', 'S2', ${MARK + '-صاحب'}, ${MARK + '-سبب'}, '2030-01-01', 1, 'cu-s2')`;
      const lg = await call(app, 'POST', '/auth/login', { body: { store_id: 'S1', name: 'المالك', password: PW } });
      assert.equal(lg.status, 200, lg.text);
      const token = JSON.parse(lg.text).token;

      const IDS = ['it-s2', 'i1', 'cu-s2', 'inv-s2', 'po-s2', 'rf-s2', 'k-s2', 'W1', 'SP1', 'b2', s2User, 'S2'];
      const target = (id) => ({ id, item_id: 'it-s2', item_ids: ['it-s2', 'i1'], customer_id: 'cu-s2', cust_id: 'cu-s2', order_id: 'po-s2', invoice_id: 'inv-s2',
        user_id: s2User, key_id: 'k-s2', workshop_id: 'W1', supplier_id: 'SP1', branch: 'b2', branch_id: 'b2', to_branch: 'b2', store_id: 'S2', no: 'S-2', month: '2020-02', seq: 1 });
      const qs = (o) => '?' + new URLSearchParams(Object.entries(o).filter(([, v]) => !Array.isArray(v)).map(([k, v]) => [k, String(v)])).toString();
      const requests = [];
      for (const [m, p] of ROUTES().filter(([m, p]) => !OPEN.has(`${m} ${p}`))) {
        for (const id of IDS) requests.push(m === 'GET' ? [m, p + qs(target(id))] : [m, p, target(id)]);
      }
      const types = Object.keys(H);
      assert.ok(types.length >= 25, `operation types: ${types.length}`);
      let n = 0;
      for (const type of [...types, 'sale']) {
        for (const id of IDS) requests.push(['POST', '/sync/push', { device: 'd1', ops: [{ op_id: `op-sec2-${++n}`, type, t: Date.now(), payload: { ...target(id), status: 'reserved', stamp_no: 'X1', pay: 'cash', received: true } }] }]);
      }
      assert.ok(requests.length >= 600, `requests: ${requests.length}`);

      // controls: the marker is visible to S2's own owner, and S2's owner does change S2's rows
      const lg2 = await call(app, 'POST', '/auth/login', { body: { store_id: 'S2', name: MARK + '-مالك', password: PW } });
      assert.equal(lg2.status, 200, lg2.text);
      const own = await call(app, 'GET', '/state', { token: JSON.parse(lg2.text).token });
      assert.ok(own.text.includes(MARK), 'S2 reads its own rows: the leak check can see the marker');
      const before2 = await digestS2(sql);
      const w = await call(app, 'POST', '/sync/push', { token: JSON.parse(lg2.text).token, body: { device: 'd2', ops: [{ op_id: 'op-sec2-own', type: 'item.stamp', t: Date.now(), payload: { item_id: 'it-s2', stamp_no: 'S2-1' } }] } });
      assert.equal(JSON.parse(w.text).results[0].status, 'applied', w.text);
      assert.ok(changed(before2, await digestS2(sql)).includes('items'), 'S2 writes its own rows: the write check can see a change');

      const leaks = [], writes = [], broken = [];
      let ok = 0;
      let d0 = await digestS2(sql);
      for (const [m, p, body] of requests) {
        const r = await call(app, m, p, { token, body });
        if (r.status === 200) ok++;
        const what = `${m} ${p.split('?')[0]}${body && body.ops ? ' ' + body.ops[0].type : ''} [${(body && (body.id || body.ops?.[0]?.payload?.id)) || new URLSearchParams(p.split('?')[1] || '').get('id') || ''}]`;
        if (r.text.includes(MARK)) leaks.push(what);
        if (r.status >= 500 && r.status !== 503) broken.push(`${what}: ${r.status} ${r.text.slice(0, 160)}`);
        const d1 = await digestS2(sql);
        const c = changed(d0, d1);
        if (c.length) writes.push(`${what}: ${c.join(', ')}`);
        d0 = d1;
      }
      assert.deepEqual(leaks, [], 'no S2 row in any answer');
      assert.deepEqual(writes, [], 'no S2 row changed');
      assert.deepEqual(broken, [], 'no 500');
      assert.ok(ok >= 200, `requests answered 200 (the routes ran, not only their validation): ${ok}`);
      // the matrix ran as S1 all along: its session still works and S1's own data is still there
      const st = await call(app, 'GET', '/state', { token });
      assert.equal(st.status, 200, st.text);
      assert.ok(!st.text.includes(MARK));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('SEC-2 matrix as dhahab_app under RLS: S1 sends every S2 id to every route and operation; nothing of S2 is read or written, and no 500', () => matrix(true));
test('SEC-2 matrix as the owner, without RLS (the application layer alone): the same requests, the same result', () => matrix(false));
