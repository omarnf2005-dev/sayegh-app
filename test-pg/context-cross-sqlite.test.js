'use strict';
// Fix after M1.2b batch 4 PR 4.4 (#127): two authenticated routes that touched OTHER stores from inside the caller's store context. Since PR 4.4 an
// authenticated request runs in withStore(its store), and withStoreTx/withStore refuse another store ("سياق المتجر يخالف"), so these
// routes answered 500 as soon as a second store had data for them, on SQLite in production too:
//  - GET /payments/orders: ordersFor() expired the pending orders of EVERY store (expireOrders(db, now)) before listing its own;
//  - POST /archive/run: archiveMonths() archived the closed months of EVERY store.
// Both now act on the caller's store only (the background jobs of server.js still run the all-store sweeps, outside any context).
// These tests run the real routes through the real server on an in-memory SQLite database with two stores. Needs no PostgreSQL.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const B = require('../billing');

let db, srv, base, archiveDir, A, Bs;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function newStore(name) {
  const reg = await call('POST', '/auth/register', null, { store_name: name, name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  const lg = await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' });
  return { id: reg.store_id, token: lg.token };
}

before(async () => {
  db = await dbjs.open(':memory:');
  archiveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-cross-'));
  srv = http.createServer(createApp(db, { uploadDir: archiveDir, archiveDir }));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  A = await newStore('متجر أ');
  Bs = await newStore('متجر ب');
});
after(() => { srv.close(); fs.rmSync(archiveDir, { recursive: true, force: true }); });

test('GET /payments/orders while another store has an expired pending order: 200, and only the caller\'s orders are expired', async () => {
  const plan = (await B.getPlanByCode(db, 'pro')).id;
  const ins = db.prepare("INSERT INTO payment_orders(id,store_id,kind,plan_id,period,amount_iqd,status,created_at,expires_at) VALUES(?,?,'subscribe',?,'month',1000,'pending',?,?)");
  const ob = { order: { id: 'po-b-1' } }, oa = { order: { id: 'po-a-1' } };
  ins.run(ob.order.id, Bs.id, plan, Date.now() - 1000, Date.now() - 5);
  ins.run(oa.order.id, A.id, plan, Date.now() - 1000, Date.now() - 5);
  const ra = await call('GET', '/payments/orders', A.token);
  assert.equal(ra.s, 200, JSON.stringify(ra));
  assert.equal(ra.orders.find((o) => o.id === oa.order.id).status, 'expired', 'the caller\'s own expired order is shown expired');
  assert.equal(db.prepare('SELECT status FROM payment_orders WHERE id=?').get(ob.order.id).status, 'pending', 'the other store is left to its own request or to the background sweep');
  const rb = await call('GET', '/payments/orders', Bs.token);
  assert.equal(rb.s, 200);
  assert.equal(rb.orders.find((o) => o.id === ob.order.id).status, 'expired');
});

test('POST /archive/run with two stores: 200, and only the caller\'s closed months are archived', async () => {
  const t = Date.UTC(2020, 0, 15);
  for (const [s, no] of [[A.id, 'S-A1'], [Bs.id, 'S-B1']]) {
    db.prepare("INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received) VALUES(?,?,?,'sale',?,'م','[]',0,'cash',1)").run('inv-' + no, s, no, t);
  }
  const r = await call('POST', '/archive/run', A.token);
  assert.equal(r.s, 200, JSON.stringify(r));
  assert.ok(fs.existsSync(path.join(archiveDir, A.id, '2020-01.json')));
  assert.ok(!fs.existsSync(path.join(archiveDir, Bs.id)), 'no archive of the other store from this request');
});

// Every route of server.js and routes.js (read from their source), called by store A's owner with an empty query and body while
// store B has data of its own. A 4xx answer is fine (missing input), and so is 503 (service not configured); a 500 means a route broke, e.g. by touching another store
// from inside the request's store context. The list is read from the source so that a new route is covered without editing here.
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

test('sweep: no route answers 500 to store A while store B has data', async () => {
  const routes = ROUTES().filter(([m, p]) => !SKIP.has(`${m} ${p}`));
  assert.ok(routes.length >= 55, `routes found in the source: ${routes.length}`);
  const t = Date.UTC(2020, 1, 10);
  db.prepare("INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received) VALUES('inv-S-B2',?,'S-B2','sale',?,'م','[]',0,'cash',1)").run(Bs.id, t);
  db.prepare("INSERT INTO customers(id,store_id,name,token,created_at) VALUES('cu-b',?,'زبون ب',?,1)").run(Bs.id, 'cd'.repeat(16));
  const plan = (await B.getPlanByCode(db, 'pro')).id;
  db.prepare("INSERT INTO payment_orders(id,store_id,kind,plan_id,period,amount_iqd,status,created_at,expires_at) VALUES('po-b-2',?,'subscribe',?,'month',1000,'pending',?,?)").run(Bs.id, plan, Date.now() - 1000, Date.now() - 5);
  const broken = [];
  for (const [m, p] of routes) {
    const r = await call(m, p, A.token, m === 'POST' ? {} : undefined);
    // 503 is a deliberate 'service not configured' answer (no payment method, Google sign-in off), not a crash
    if (r.s >= 500 && r.s !== 503) broken.push(`${m} ${p}: ${r.s} ${r.error || ''}`);
  }
  assert.deepEqual(broken, []);
});
