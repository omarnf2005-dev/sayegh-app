'use strict';
// M1.6.11 (docs/migration-plan.md «M1.6: PR plan», PERF-6): the inventory of every GET endpoint of the store routes, /admin/api, the
// public handler and the two portals, with what each does today about the size of a list (a fixed LIMIT, a limit from the request, a
// cursor, pages, or nothing) and the limit proposed for M1.6.12. Tests only, behaviour as it is today: each endpoint that returns a list
// with no limit gets a test that seeds one row more than the proposed limit and pins that all of them come back, so that M1.6.12, which
// adds the limits, has a witness of the change. The table is also a guard: a GET endpoint that is not in it fails the first test.
// No database server is needed (SQLite in memory): run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const A = require('../admin.js');
const TABLE = require('./fixtures/routes.json');

// kind: what the endpoint does today. 'none' = a list with no limit (proposal and test below), 'fixed' = a constant LIMIT, 'param' = a
// limit from the request with a maximum, 'cursor', 'page' (page/size, at most 200 a page), 'exempt' (stays whole on purpose), 'bounded'
// (a list whose size is fixed by the code, not by the data), 'single' (one object or an aggregate, not a list).
const INVENTORY = {
  store: {
    '/analytics': { kind: 'single', note: 'aggregates over the store' },
    '/apikeys': { kind: 'none', propose: 'LIMIT 200, newest first' },
    '/archive/get': { kind: 'single', note: 'one month' },
    '/archive/list': { kind: 'none', propose: 'the newest 240 months (20 years)' },
    '/audit': { kind: 'param', today: 'limit from 1 to 500, default 500' },
    '/audit/verify': { kind: 'single', note: 'the verdict of the hash chain' },
    '/auth/config': { kind: 'single' },
    '/conflicts': { kind: 'none', propose: 'LIMIT 500, oldest first (the open ones to review)' },
    '/customers/image': { kind: 'single' },
    '/customers/match': { kind: 'none', propose: 'LIMIT 200 customers, count stays the number of matches' },
    '/customers/profile': { kind: 'none', today: 'invoices LIMIT 30; amanat with no limit', propose: 'amanat LIMIT 200' },
    '/customers/stats': { kind: 'none', propose: 'exempt with /state: one entry per customer, read beside the whole customer list of /state (decision of the coordinator)' },
    '/goaml': { kind: 'fixed', today: 'LIMIT 500' },
    '/goaml/export': { kind: 'single', note: 'one invoice' },
    '/health': { kind: 'single' },
    '/invoices': { kind: 'fixed', today: 'LIMIT 1000 in the from/to range' },
    '/legal/current': { kind: 'single' },
    '/legal/status': { kind: 'bounded', note: 'at most one entry for each signup kind (a constant)' },
    '/ops/overview': { kind: 'none', today: 'work orders and purchase orders LIMIT 300, receipts LIMIT 500, supplier payments LIMIT 300; workshops and suppliers with no limit', propose: 'workshops and suppliers LIMIT 500 each' },
    '/payments/methods': { kind: 'none', propose: 'LIMIT 50' },
    '/payments/order': { kind: 'single' },
    '/payments/orders': { kind: 'fixed', today: 'LIMIT 100' },
    '/payments/quote': { kind: 'single' },
    '/payments/receipt': { kind: 'single' },
    '/pos/tx': { kind: 'fixed', today: 'LIMIT 200' },
    '/prices/history': { kind: 'fixed', today: 'LIMIT 3000 in the days range' },
    '/refunds': { kind: 'none', propose: 'LIMIT 100, newest first (like /payments/orders)' },
    '/reports/attempts': { kind: 'fixed', today: 'LIMIT 200' },
    '/reports/daily': { kind: 'single', note: 'aggregates over one day' },
    '/reports/large': { kind: 'fixed', today: 'LIMIT 1000 in the from/to range' },
    '/reports/unstamped': { kind: 'none', propose: 'LIMIT 2000 (like /api/v1/inventory)' },
    '/state': { kind: 'exempt', note: 'PERF-6: the whole stock in hand stays (offline-first); its wa_queue part has a LIMIT' },
    '/subscription/entitlement': { kind: 'single' },
    '/sync/pull': { kind: 'cursor', today: 'since, LIMIT 500' },
    '/users': { kind: 'none', propose: 'LIMIT 500 (a plan caps users anyway)' },
  },
  admin: {
    '/admins': { kind: 'none', propose: 'LIMIT 200' },
    '/audit': { kind: 'page', today: 'LIMIT 2000, then pages' },
    '/legal': { kind: 'none', propose: 'LIMIT 200 documents' },
    '/legal/:id': { kind: 'single' },
    '/me': { kind: 'single' },
    '/overview': { kind: 'single', note: 'counts' },
    '/payment-methods': { kind: 'none', propose: 'LIMIT 50' },
    '/payments': { kind: 'page', today: 'pages over every order (the text and flag filters run after the query, so a LIMIT in SQL would change them)' },
    '/payments/:id': { kind: 'single', note: 'other_orders LIMIT 5' },
    '/payments/:id/proof': { kind: 'single' },
    '/plans': { kind: 'none', propose: 'LIMIT 100' },
    '/refunds': { kind: 'page', today: 'pages over every request' },
    '/refunds/:id': { kind: 'single' },
    '/settings': { kind: 'single' },
    '/subscribers': { kind: 'page', today: 'pages over every store' },
    '/subscribers.csv': { kind: 'exempt', note: 'the export of every subscriber: export stays whole (decision 4: export is always available)' },
    '/subscribers/:id': { kind: 'single', note: 'events LIMIT 200; legal grouped by kind' },
  },
  public: {
    '/api/v1/inventory': { kind: 'fixed', today: 'LIMIT 2000' },
    '/api/v1/openapi.json': { kind: 'single' },
    '/api/v1/prices': { kind: 'bounded', note: 'one price for each carat' },
    '/api/v1/reports/daily': { kind: 'single', note: 'aggregates over one day' },
    '/api/v1/sales': { kind: 'fixed', today: 'LIMIT 500 in the from/to range' },
  },
  portals: {
    '/c/:token': { kind: 'none', today: 'shown items LIMIT 40; amanat with no limit', propose: 'amanat LIMIT 200' },
    '/w/:token': { kind: 'none', propose: 'open work orders LIMIT 500' },
  },
};

let db, srv, base, dir, owner, admin, store;
const call = async (method, p, { token, headers = {} } = {}) => {
  const r = await fetch(base + p, { method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers } });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* HTML */ }
  return { s: r.status, j, text };
};
const get = async (p, token = owner.token) => { const r = await call('GET', p, { token }); assert.equal(r.s, 200, p + ': ' + r.text.slice(0, 200)); return r.j; };
const adminGet = async (p) => { const r = await call('GET', '/admin/api' + p, { token: admin }); assert.equal(r.s, 200, p + ': ' + r.text.slice(0, 200)); return r.j; };
const hex = () => crypto.randomBytes(16).toString('hex');
/** Runs fn(insert) in one transaction, insert(sql, ...args) being a prepared statement run. */
const seed = (fn) => {
  db.exec('BEGIN');
  try { const cache = new Map(); fn((sql, ...args) => { if (!cache.has(sql)) cache.set(sql, db.prepare(sql)); cache.get(sql).run(...args); }); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
};
const item = (ins, id, extra = {}) => ins('INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,updated_at,added_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
  id, store, extra.name || 'قطعة ' + id, 2.5, 21, 'عراقي محلي', extra.status || 'جديد', extra.stamped ?? 1, 1, 1);
const customer = (ins, id, name) => ins('INSERT INTO customers(id,store_id,name,token,created_at) VALUES(?,?,?,?,1)', id, store, name, hex());

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf6-'));
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), googleClientId: '' }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const reg = await fetch(base + '/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ store_name: 'متجر القوائم', name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1', accept_legal: true }) }).then((r) => r.json());
  store = reg.store_id;
  const login = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ store_id: store, name: 'المالك', password: 'owner-pass-1' }) }).then((r) => r.json());
  owner = { token: login.token };
  db.prepare("INSERT INTO platform_admins(id,name,role,salt,hash,totp_secret,active,created_at) VALUES('adm-owner','مدير المنصة','owner','00','00','',1,1)").run();
  admin = A.makeToken({ id: 'adm-owner', role: 'owner' });
});
after(async () => { await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('PERF-6 inventory: every GET endpoint of the route table is classified, and every entry is a live endpoint', () => {
  const live = {
    store: TABLE.store.filter((r) => r.method === 'GET').map((r) => r.path),
    admin: TABLE.admin.filter((r) => r.method === 'GET').map((r) => r.pattern),
    public: TABLE.public.filter((r) => r.method === 'GET').map((r) => r.path),
    portals: ['/c/:token', '/w/:token'],
  };
  for (const [part, paths] of Object.entries(live)) {
    assert.deepEqual(Object.keys(INVENTORY[part]).sort(), [...paths].sort(), part + ': the inventory lists exactly the GET endpoints of the route table');
    for (const [p, e] of Object.entries(INVENTORY[part])) {
      assert.ok(['none', 'fixed', 'param', 'cursor', 'page', 'exempt', 'bounded', 'single'].includes(e.kind), `${part} ${p}: kind`);
      if (e.kind === 'none') assert.ok(e.propose, `${part} ${p}: an endpoint with no limit carries a proposal`);
      if (['fixed', 'param', 'cursor', 'page'].includes(e.kind)) assert.ok(e.today, `${part} ${p}: a limited endpoint says its limit`);
    }
  }
  assert.ok(TABLE.portals.customer && TABLE.portals.workshop, 'the two portals are in the route table');
});

// ---------- the store routes with no limit: one row more than the proposal, all of them come back ----------
test('GET /apikeys today: 201 keys, all 201 listed (proposal: 200)', async () => {
  seed((ins) => { for (let i = 0; i < 201; i++) ins('INSERT INTO api_keys(id,store_id,name,prefix,key_hash,created_at) VALUES(?,?,?,?,?,?)', 'k' + i, store, 'مفتاح ' + i, 'dhs_live_' + i, hex(), 1000 + i); });
  assert.equal((await get('/apikeys')).rows.length, 201);
});
test('GET /archive/list today: 241 monthly archives, all 241 listed (proposal: 240)', async () => {
  const d = path.join(dir, 'archives', store); fs.mkdirSync(d, { recursive: true });
  for (let i = 0; i < 241; i++) { const m = `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`, b = '{}'; fs.writeFileSync(path.join(d, m + '.json'), b); fs.writeFileSync(path.join(d, m + '.json.sha256'), crypto.createHash('sha256').update(b).digest('hex')); }
  assert.equal((await get('/archive/list')).rows.length, 241);
});
test('GET /conflicts today: 501 open conflicts, all 501 listed (proposal: 500)', async () => {
  seed((ins) => { for (let i = 0; i < 501; i++) ins("INSERT INTO conflicts(store_id,op_id,reason,op,status,t) VALUES(?,?,?,?,'open',?)", store, 'op' + i, 'سبب', '{}', i); });
  assert.equal((await get('/conflicts')).rows.length, 501);
});
test('GET /customers/stats, /customers/match and /customers/profile today: 201 customers with a sale, all of them in each list (proposal: 200 for match and the amanat of profile)', async () => {
  seed((ins) => {
    item(ins, 'match-item');
    for (let i = 0; i < 201; i++) {
      customer(ins, 'cm' + i, 'زبون ' + String(i).padStart(3, '0'));
      ins("INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received,cust_id) VALUES(?,?,?,'sale',?,'المالك',?,1000,'cash',1,?)",
        'inv' + i, store, 'S-' + i, 1000 + i, JSON.stringify([{ item: { name: 'خاتم', w: 2.5, k: 21, origin: 'عراقي محلي' }, total: 1000 }]), 'cm' + i);
    }
    customer(ins, 'cp', 'زبون الأمانات');
    for (let i = 0; i < 201; i++) {
      item(ins, 'am' + i, { status: 'أمانة' });
      ins("INSERT INTO amanat(item_id,store_id,customer,reason,due,t,cust_id) VALUES(?,?,'زبون الأمانات','إصلاح','2030-01-01',1,'cp')", 'am' + i, store);
    }
  });
  assert.equal(Object.keys((await get('/customers/stats')).stats).length, 201);
  const m = await get('/customers/match?item_id=match-item');
  assert.equal(m.count, 201); assert.equal(m.customers.length, 201);
  assert.equal((await get('/customers/profile?id=cp')).amanat.length, 201);
});
test('GET /ops/overview today: 501 workshops and 501 suppliers, all of them listed (proposal: 500 each)', async () => {
  seed((ins) => {
    for (let i = 0; i < 501; i++) ins('INSERT INTO workshops(id,store_id,name,token) VALUES(?,?,?,?)', 'ws' + i, store, 'ورشة ' + i, hex());
    for (let i = 0; i < 501; i++) ins('INSERT INTO suppliers(id,store_id,name) VALUES(?,?,?)', 'sp' + i, store, 'مورد ' + i);
  });
  const o = await get('/ops/overview');
  assert.equal(o.workshops.length, 501); assert.equal(o.suppliers.length, 501);
});
test('GET /payments/methods and /admin/api/payment-methods today: 51 active methods, all 51 listed (proposal: 50)', async () => {
  seed((ins) => { for (let i = 0; i < 51; i++) ins("INSERT INTO payment_methods(id,kind,label,sort,created_at) VALUES(?,'bank',?,?,?)", 'pm' + i, 'حساب ' + i, i, 1000 + i); });
  assert.equal((await get('/payments/methods')).methods.length, 51);
  assert.equal((await adminGet('/payment-methods')).methods.length, 51);
});
test('GET /refunds today: 101 refund requests, all 101 listed (proposal: 100)', async () => {
  seed((ins) => { for (let i = 0; i < 101; i++) ins("INSERT INTO refund_requests(id,store_id,order_id,reason,status,created_at,updated_at) VALUES(?,?,?,'duplicate','new',?,?)", 'rf' + i, store, 'ord' + i, 1000 + i, 1000 + i); });
  assert.equal((await get('/refunds')).refunds.length, 101);
});
test('GET /reports/unstamped today: 2001 unstamped items in stock, all 2001 listed (proposal: 2000)', async () => {
  seed((ins) => { for (let i = 0; i < 2001; i++) item(ins, 'un' + i, { stamped: 0 }); });
  assert.equal((await get('/reports/unstamped')).items.length, 2001);
});
test('GET /users today: 501 users, all 501 listed (proposal: 500)', async () => {
  seed((ins) => { for (let i = 0; i < 500; i++) ins("INSERT INTO users(id,store_id,name,role,salt,hash) VALUES(?,?,?,'seller','00','00')", 'u' + i, store, 'بائع ' + i); });
  assert.equal((await get('/users')).users.length, 501, 'the owner and 500 sellers');
});

// ---------- /admin/api with no limit ----------
test('GET /admin/api/admins today: 201 platform admins, all 201 listed (proposal: 200)', async () => {
  seed((ins) => { for (let i = 0; i < 200; i++) ins("INSERT INTO platform_admins(id,name,role,salt,hash,totp_secret,active,created_at) VALUES(?,?,'support','00','00','',1,?)", 'adm' + i, 'مدير ' + i, 2 + i); });
  assert.equal((await adminGet('/admins')).admins.length, 201, 'the owner admin and 200 more');
});
test('GET /admin/api/legal today: every legal document listed, over 200 (proposal: 200)', async () => {
  const before_ = (await adminGet('/legal')).docs.length;
  seed((ins) => { for (let i = 0; i < 201; i++) ins("INSERT INTO legal_documents(id,kind,version,title,body,status,created_at) VALUES(?,'privacy',?,?,'نص','draft',?)", 'ld' + i, 1000 + i, 'مسودة ' + i, 1000 + i); });
  assert.equal((await adminGet('/legal')).docs.length, before_ + 201);
});
test('GET /admin/api/plans today: every plan listed, over 100 (proposal: 100)', async () => {
  const before_ = (await adminGet('/plans')).plans.length;
  seed((ins) => { for (let i = 0; i < 101; i++) ins('INSERT INTO plans(id,code,name,sort,created_at) VALUES(?,?,?,?,?)', 'pl' + i, 'plan_' + i, 'باقة ' + i, 100 + i, 1000 + i); });
  assert.equal((await adminGet('/plans')).plans.length, before_ + 101);
});

// ---------- the two portals with no limit ----------
test('GET /c/:token today: 201 open amanat of the customer, all 201 on the page (proposal: 200)', async () => {
  const token = hex();
  seed((ins) => {
    ins('INSERT INTO customers(id,store_id,name,token,created_at) VALUES(?,?,?,?,1)', 'cportal', store, 'زبون البوابة', token);
    for (let i = 0; i < 201; i++) {
      item(ins, 'cpa' + i, { status: 'أمانة' });
      ins("INSERT INTO amanat(item_id,store_id,customer,reason,due,t,cust_id) VALUES(?,?,'زبون البوابة','حفظ','2030-02-02',1,'cportal')", 'cpa' + i, store);
    }
  });
  const r = await call('GET', '/c/' + token);
  assert.equal(r.s, 200);
  assert.equal(r.text.split('موعد الاستلام 2030-02-02').length - 1, 201);
});
test('GET /w/:token today: 501 open work orders of the workshop, all 501 on the page (proposal: 500)', async () => {
  const token = hex();
  seed((ins) => {
    ins('INSERT INTO workshops(id,store_id,name,token) VALUES(?,?,?,?)', 'wportal', store, 'ورشة البوابة', token);
    for (let i = 0; i < 501; i++) ins("INSERT INTO work_orders(id,store_id,no,workshop_id,t_sent,due,w_in,k,w_expected,gp_in,by) VALUES(?,?,?,'wportal',1,'2030-03-03',3,21,3,100,'المالك')", 'wo' + i, store, 'WP-' + i);
  });
  const r = await call('GET', '/w/' + token);
  assert.equal(r.s, 200);
  assert.equal(r.text.split('<b>WP-').length - 1, 501);
});
