'use strict';
// M1.6.11 (docs/migration-plan.md «M1.6: PR plan», PERF-6): the inventory of every GET endpoint of the store routes, /admin/api, the
// public handler and the two portals, with what each does about the size of a list (a fixed LIMIT, a limit from the request, a cursor,
// pages, or nothing). The table is also a guard: a GET endpoint that is not in it fails the first test.
// M1.6.12: the seventeen endpoints that had no limit now have one, with a cursor (decision of the technical lead under the owner's
// delegation, 2026-12-23): the body keeps its shape, the header x-next-cursor carries an opaque cursor while a row is left after the page
// and is absent on the last page, ?after=<cursor> reads the next page, an invalid after is a 400 (INVALID). For each of them: the limit
// itself gives one page with no header, one row more gives two pages, the pages together return every row once, and an invalid after
// is refused. M1.6.11 pinned here that each returned every row; this file is the witness of the change.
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

// kind: what the endpoint does. 'none' = a list with no limit (none is left since M1.6.12), 'fixed' = a constant LIMIT, 'param' = a
// limit from the request with a maximum, 'cursor' (a page and x-next-cursor), 'page' (page/size, at most 200 a page), 'exempt' (stays whole on purpose), 'bounded'
// (a list whose size is fixed by the code, not by the data), 'single' (one object or an aggregate, not a list).
const INVENTORY = {
  store: {
    '/analytics': { kind: 'single', note: 'aggregates over the store' },
    '/apikeys': { kind: 'cursor', today: '200 a page, newest first (created_at DESC, id DESC)' },
    '/archive/get': { kind: 'single', note: 'one month' },
    '/invoice-info': { kind: 'single', note: 'the store\'s invoice info (INV.1)' },
    '/store-logo': { kind: 'single', note: 'the store\'s logo, one image of 100 KB at most (L.1)' },
    '/labels': { kind: 'cursor', today: 'the store settings and 1000 printed pieces a page, by item_id (M3.4c.0)' },
    '/archive/list': { kind: 'cursor', today: 'the newest 240 months in ascending order, the older ones by cursor (display only: the archives on disk are unchanged)' },
    '/audit': { kind: 'param', today: 'limit from 1 to 500, default 500' },
    '/audit/verify': { kind: 'single', note: 'the verdict of the hash chain' },
    '/auth/config': { kind: 'single' },
    '/conflicts': { kind: 'cursor', today: '500 a page, oldest first (id)' },
    '/customers/image': { kind: 'single' },
    '/customers/match': { kind: 'cursor', today: '200 customers a page (name, id), count stays the number of matches' },
    '/customers/profile': { kind: 'cursor', today: 'invoices LIMIT 30; amanat 200 a page (due, item_id)' },
    '/customers/stats': { kind: 'exempt', note: 'the second exemption of PERF-6, with /state (decision of the technical lead under the owner\'s delegation, 2026-12-23): one entry per customer, read beside the whole customer list of /state' },
    '/goaml': { kind: 'fixed', today: 'LIMIT 500' },
    '/goaml/export': { kind: 'single', note: 'one invoice' },
    '/health': { kind: 'single' },
    '/ready': { kind: 'single' }, // L13: SELECT 1, one row
    '/invoices': { kind: 'fixed', today: 'LIMIT 1000 in the from/to range' },
    '/legal/current': { kind: 'single' },
    '/reports/register': { kind: 'fixed', today: 'one month or one year, LIMIT 10001 a kind, and capped when reached (INV.8)' },
    '/returns': { kind: 'fixed', today: 'LIMIT 1000 in the from/to range, by return time (INV.4b)' },
    '/legal/status': { kind: 'bounded', note: 'at most one entry for each signup kind (a constant)' },
    '/messages': { kind: 'fixed', today: 'LIMIT 200 published messages live now (P4-S.2)' },
    '/ops/overview': { kind: 'cursor', today: 'work orders and purchase orders LIMIT 300, receipts LIMIT 500, supplier payments LIMIT 300; workshops and suppliers 500 a page each (name, id), one cursor for both' },
    '/payments/methods': { kind: 'cursor', today: '50 a page (sort, created_at, id)' },
    '/payments/order': { kind: 'single' },
    '/payments/orders': { kind: 'fixed', today: 'LIMIT 100' },
    '/payments/quote': { kind: 'single' },
    '/payments/receipt': { kind: 'single' },
    '/pos/tx': { kind: 'fixed', today: 'LIMIT 200' },
    '/prices/history': { kind: 'fixed', today: 'LIMIT 3000 in the days range' },
    '/refunds': { kind: 'cursor', today: '100 a page, newest first (created_at DESC, id DESC)' },
    '/reports/attempts': { kind: 'fixed', today: 'LIMIT 200' },
    '/reports/daily': { kind: 'single', note: 'aggregates over one day' },
    '/reports/large': { kind: 'fixed', today: 'LIMIT 1000 in the from/to range' },
    '/reports/unstamped': { kind: 'cursor', today: '2000 a page (added_at NULLS FIRST, id; display only: the items and their stamping are unchanged)' },
    '/state': { kind: 'exempt', note: 'PERF-6: the whole stock in hand stays (offline-first); its wa_queue part has a LIMIT' },
    '/export/data': { kind: 'exempt', note: 'the export of every store table, streamed table by table in keyset batches (decision 4: export is always available; P3-S.3)' },
    '/subscription': { kind: 'single', note: 'the store\'s subscription, with the plans the platform offers (visible, active, not internal; P3-S.2)' },
    '/subscription/entitlement': { kind: 'single' },
    '/subscription/history': { kind: 'cursor', today: '100 a page, newest first (t DESC, id DESC; P3-S.2)' },
    '/sync/pull': { kind: 'cursor', today: 'since, LIMIT 500' },
    '/users': { kind: 'cursor', today: '500 a page (rowid, seq on PostgreSQL)' },
  },
  admin: {
    '/admins': { kind: 'cursor', today: '200 a page (created_at, id)' },
    '/analytics/actions': { kind: 'fixed', today: 'the first 200 rows of each of the five lists, with every count (P5-S2.4)' },
    '/analytics/actions.csv': { kind: 'exempt', note: 'the export of one action list: export stays whole (decision 4; P5-S2.4)' },
    '/analytics/day': { kind: 'single', note: "counts over one day's snapshot (P5-S2.4)" },
    '/analytics/flows': { kind: 'single', note: 'counts over a period of 366 days at most (P5-S2.4)' },
    '/analytics/funnel': { kind: 'single', note: 'counts over a period of 366 days at most (P5-S2.4)' },
    '/analytics/health': { kind: 'page', today: 'pages over every store, the lowest score first (P5-S2.4)' },
    '/analytics/health.csv': { kind: 'exempt', note: 'the export of every store score: export stays whole (decision 4; P5-S2.4)' },
    '/analytics/retention': { kind: 'bounded', note: 'one cohort a month, twelve months at most (P5-S2.4)' },
    '/analytics/retention.csv': { kind: 'bounded', note: 'one cohort a month, twelve months at most (P5-S2.4)' },
    '/analytics/snapshots': { kind: 'page', today: "pages over one day's snapshot rows (P5-S2.4)" },
    '/audit': { kind: 'page', today: 'LIMIT 2000, then pages' },
    '/coupons': { kind: 'cursor', today: '100 a page, newest first (created_at DESC, id DESC; C.1)' },
    '/coupons/:id': { kind: 'single', note: 'uses LIMIT 200 (C.1)' },
    '/db-size': { kind: 'single', note: 'one size query (M1)' },
    '/legal': { kind: 'cursor', today: '200 documents a page (kind, version DESC)' },
    '/legal/:id': { kind: 'single' },
    '/me': { kind: 'single' },
    '/messages': { kind: 'cursor', today: '100 a page, newest first (created_at DESC, id DESC; P4-S.2)' },
    '/messages/:id': { kind: 'single' },
    '/overview': { kind: 'single', note: 'counts' },
    '/payment-methods': { kind: 'cursor', today: '50 a page (sort, created_at, id)' },
    '/payments': { kind: 'page', today: 'pages over every order (the text and flag filters run after the query, so a LIMIT in SQL would change them)' },
    '/payments/:id': { kind: 'single', note: 'other_orders LIMIT 5' },
    '/payments/:id/proof': { kind: 'single' },
    '/backups': { kind: 'exempt', note: 'the files of BACKUP_DIR, read from the folder, not the database: 14 daily ones and the few kept apart (BK.2)' },
    '/backups/:name': { kind: 'single', note: 'one backup file, streamed (BK.2)' },
    '/plans': { kind: 'cursor', today: '100 a page (sort, created_at, id)' },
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
    '/c/:token': { kind: 'cursor', today: 'shown items LIMIT 40; amanat 200 a page (due, item_id), a «المزيد» link to the next' },
    '/w/:token': { kind: 'cursor', today: 'open work orders 500 a page (due, id), a «المزيد» link to the next' },
  },
};

let db, srv, base, dir, owner, admin, store;
const call = async (method, p, { token, headers = {} } = {}) => {
  const r = await fetch(base + p, { method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers } });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* HTML */ }
  return { s: r.status, j, text, next: r.headers.get('x-next-cursor'), expose: r.headers.get('access-control-expose-headers') };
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
      assert.notEqual(e.kind, 'none', `${part} ${p}: PERF-6 (M1.6.12): no list is left without a limit or a cursor, but the exemptions`);
      if (['fixed', 'param', 'cursor', 'page'].includes(e.kind)) assert.ok(e.today, `${part} ${p}: a limited endpoint says its limit`);
    }
  }
  assert.ok(TABLE.portals.customer && TABLE.portals.workshop, 'the two portals are in the route table');
});


// ---------- M1.6.12: the seventeen lists with a cursor ----------
const enc = (v) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url');
/** Every page of a list: [{ rows, next }], ?after= from the previous header; the last page has no header. */
async function walk(p, pick, { adminApi = false } = {}) {
  const pages = []; let after = null;
  for (let n = 0; n < 20; n++) {
    const url = (adminApi ? '/admin/api' : '') + p + (after ? (p.includes('?') ? '&' : '?') + 'after=' + after : '');
    const r = await call('GET', url, { token: adminApi ? admin : owner.token });
    assert.equal(r.s, 200, url + ': ' + r.text.slice(0, 200));
    pages.push({ rows: pick(r.j), next: r.next });
    if (!r.next) return pages;
    after = r.next;
  }
  throw new Error(p + ': more than 20 pages');
}
/**
 * The boundary checks of one list: at the limit one page and no header; one row more (add(1)) two pages, the first full with the header,
 * the second with that row and no header; every row once over the pages; an invalid after refused with 400 INVALID.
 */
async function boundary(p, pick, idOf, limit, add, opts = {}) {
  const have = (await walk(p, pick, opts)).flatMap((x) => x.rows).length;
  await add(limit - have);
  const at = await walk(p, pick, opts);
  assert.equal(at.length, 1, p + ': at the limit, one page'); assert.equal(at[0].rows.length, limit); assert.equal(at[0].next, null, p + ': no header on the last page');
  await add(1);
  const over = await walk(p, pick, opts);
  assert.deepEqual(over.map((x) => x.rows.length), [limit, 1], p + ': one row more, two pages');
  assert.ok(over[0].next && /^[A-Za-z0-9_-]+$/.test(over[0].next), p + ': an opaque cursor in x-next-cursor');
  const ids = over.flatMap((x) => x.rows.map(idOf));
  assert.equal(new Set(ids).size, limit + 1, p + ': every row once over the pages');
  for (const bad of ['abc', '***', enc({ x: 1 }), enc(['x', 'y', 'z', 'w']), enc([1.5])]) {
    const r = await call('GET', (opts.adminApi ? '/admin/api' : '') + p + (p.includes('?') ? '&' : '?') + 'after=' + bad, { token: opts.adminApi ? admin : owner.token });
    assert.equal(r.s, 400, p + ': invalid after ' + bad); assert.equal(r.j.error, 'INVALID');
  }
  return over;
}
let n = 0; const uid = (pfx) => pfx + (++n);

test('x-next-cursor: the store router sends no CORS expose header since P8a.3 (the app is same-origin and reads every header), and no cursor on a plain answer', async () => {
  const r = await call('GET', '/health');
  assert.equal(r.expose, null); assert.equal(r.next, null); // P8a.3 (SEC-5): كان 'x-next-cursor' لـ CORS بأي أصل
});
test('GET /apikeys: 200 a page, newest first, by cursor', async () => {
  const add = async (k) => seed((ins) => { for (let i = 0; i < k; i++) ins('INSERT INTO api_keys(id,store_id,name,prefix,key_hash,created_at) VALUES(?,?,?,?,?,?)', uid('k'), store, 'مفتاح', 'dhs_live_x', hex(), 5000); }); // one created_at: the id breaks the tie
  await boundary('/apikeys', (j) => j.rows, (r) => r.id, 200, add);
});
test('GET /labels (M3.4c.0): 1000 printed pieces a page, by item_id, by cursor; the settings on every page', async () => {
  const add = async (k) => seed((ins) => { for (let i = 0; i < k; i++) ins('INSERT INTO item_labels(store_id,item_id,t,by,n) VALUES(?,?,1,?,1)', store, uid('lb'), 'المالك'); });
  const pages = await boundary('/labels', (j) => j.printed, (r) => r.item_id, 1000, add);
  const ids = pages.flatMap((x) => x.rows.map((r) => r.item_id)); assert.deepEqual(ids, [...ids].sort(), 'ascending item_id over the pages');
  assert.deepEqual((await get('/labels')).settings, { on: false, size: '40x25', code: 'auto', dpi: 203, dx: 0 });
});
test('GET /conflicts: 500 a page, oldest first, by cursor', async () => {
  const add = async (k) => seed((ins) => { for (let i = 0; i < k; i++) ins("INSERT INTO conflicts(store_id,op_id,reason,op,status,t) VALUES(?,?,?,?,'open',?)", store, uid('op'), 'سبب', '{}', 1); });
  const pages = await boundary('/conflicts', (j) => j.rows, (r) => r.id, 500, add);
  const ids = pages.flatMap((x) => x.rows.map((r) => r.id)); assert.deepEqual(ids, [...ids].sort((a, b) => a - b), 'ascending ids over the pages');
});
test('GET /customers/match and /customers/profile: 200 a page by cursor, count stays every match; /customers/stats stays whole (exempt)', async () => {
  seed((ins) => { item(ins, 'match-item'); customer(ins, 'cp', 'زبون الأمانات'); });
  const addMatch = async (k) => seed((ins) => { for (let i = 0; i < k; i++) { const c = uid('cm'); customer(ins, c, 'زبون'); ins("INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received,cust_id) VALUES(?,?,?,'sale',1000,'المالك',?,1000,'cash',1,?)", uid('inv'), store, uid('S-'), JSON.stringify([{ item: { name: 'خاتم', w: 2.5, k: 21, origin: 'عراقي محلي' }, total: 1000 }]), c); } });
  const pages = await boundary('/customers/match?item_id=match-item', (j) => j.customers, (r) => r.id, 200, addMatch);
  assert.equal((await get('/customers/match?item_id=match-item')).count, 201, 'count is every match, not the page');
  assert.equal(Object.keys((await get('/customers/stats')).stats).length, 201, '/customers/stats: one entry for each customer, no limit');
  assert.ok(pages);
  const addAm = async (k) => seed((ins) => { for (let i = 0; i < k; i++) { const it = uid('am'); item(ins, it, { status: 'أمانة' }); ins("INSERT INTO amanat(item_id,store_id,customer,reason,due,t,cust_id) VALUES(?,?,'زبون الأمانات','إصلاح','2030-01-01',1,'cp')", it, store); } });
  await boundary('/customers/profile?id=cp', (j) => j.amanat, (r) => r.item_id, 200, addAm);
});
test('GET /ops/overview: workshops and suppliers 500 a page each, one cursor for both; a list that ended comes back empty', async () => {
  const addW = async (k) => seed((ins) => { for (let i = 0; i < k; i++) ins('INSERT INTO workshops(id,store_id,name,token) VALUES(?,?,?,?)', uid('ws'), store, 'ورشة', hex()); });
  await boundary('/ops/overview', (j) => j.workshops, (r) => r.id, 500, addW);
  const addS = async (k) => seed((ins) => { for (let i = 0; i < k; i++) ins('INSERT INTO suppliers(id,store_id,name) VALUES(?,?,?)', uid('sp'), store, 'مورد'); });
  await addS(502);
  const both = await walk('/ops/overview', (j) => ({ w: j.workshops.map((r) => r.id), s: j.suppliers.map((r) => r.id), orders: Array.isArray(j.orders) }));
  assert.deepEqual(both.map((x) => [x.rows.w.length, x.rows.s.length]), [[500, 500], [1, 2]]);
  assert.equal(new Set(both.flatMap((x) => x.rows.s)).size, 502); assert.ok(both.every((x) => x.rows.orders), 'the rest of the answer on every page');
  await addS(500);
  const third = await walk('/ops/overview', (j) => [j.workshops.length, j.suppliers.length]);
  assert.deepEqual(third.map((x) => x.rows), [[500, 500], [1, 500], [0, 2]], 'workshops ended on page 2: page 3 has none');
});
test('GET /payments/methods and /admin/api/payment-methods: 50 a page by cursor', async () => {
  const add = async (k) => seed((ins) => { for (let i = 0; i < k; i++) ins("INSERT INTO payment_methods(id,kind,label,sort,created_at) VALUES(?,'bank','حساب',1,1)", uid('pm')); });
  await boundary('/payments/methods', (j) => j.methods, (r) => r.id, 50, add);
  const r = await walk('/payment-methods', (j) => j.methods, { adminApi: true });
  assert.deepEqual(r.map((x) => x.rows.length), [50, 1]);
});
test('GET /refunds: 100 a page, newest first, by cursor', async () => {
  const add = async (k) => seed((ins) => { for (let i = 0; i < k; i++) ins("INSERT INTO refund_requests(id,store_id,order_id,reason,status,created_at,updated_at) VALUES(?,?,?,'duplicate','new',7,7)", uid('rf'), store, uid('ord')); });
  await boundary('/refunds', (j) => j.refunds, (r) => r.id, 100, add);
});
test('GET /reports/unstamped: 2000 a page by cursor, NULL added_at first; the limit is display only (every item stays unstamped in stock)', async () => {
  const add = async (k) => seed((ins) => { for (let i = 0; i < k; i++) { const id = uid('un'); ins('INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,updated_at,added_at) VALUES(?,?,?,?,?,?,?,0,1,?)', id, store, 'قطعة', 2.5, 21, 'عراقي محلي', 'جديد', i % 3 ? 100 + (i % 7) : null); } });
  const pages = await boundary('/reports/unstamped', (j) => j.items, (r) => r.id, 2000, add);
  const at = pages.flatMap((x) => x.rows.map((r) => r.added_at)); // itemOut shows a NULL added_at as updated_at (1 here)
  assert.equal(at[0], 1); assert.ok(at.every((v, i) => i === 0 || at[i - 1] <= v), 'NULL added_at first, then added_at, across the pages');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM items WHERE store_id=? AND stamped=0 AND status='جديد' AND id LIKE 'un%'").get(store).n, 2001, 'nothing stamped, moved or dropped by the listing');
});
test('GET /users: 500 a page by cursor, in creation order', async () => {
  const add = async (k) => seed((ins) => { for (let i = 0; i < k; i++) ins("INSERT INTO users(id,store_id,name,role,salt,hash) VALUES(?,?,?,'seller','00','00')", uid('u'), store, uid('بائع ')); });
  const pages = await boundary('/users', (j) => j.users, (r) => r.id, 500, add);
  assert.deepEqual(Object.keys(pages[0].rows[0]).sort(), ['active', 'branch_id', 'id', 'name', 'role', 'totp_on'], 'the body keeps its shape (no sort key)');
});
test('GET /archive/list: the newest 240 months, the older ones by cursor; the limit is display only (every archive stays and reads)', async () => {
  const d = path.join(dir, 'archives', store); fs.mkdirSync(d, { recursive: true });
  let m = 0; const month = () => { const x = m++; return `${2000 + Math.floor(x / 12)}-${String((x % 12) + 1).padStart(2, '0')}`; };
  const add = async (k) => { for (let i = 0; i < k; i++) { const mm = month(), b = JSON.stringify({ month: mm }); fs.writeFileSync(path.join(d, mm + '.json'), b); fs.writeFileSync(path.join(d, mm + '.json.sha256'), crypto.createHash('sha256').update(b).digest('hex')); } };
  const pages = await boundary('/archive/list', (j) => j.rows, (r) => r.month, 240, add);
  assert.equal(pages[0].rows[0].month, '2000-02', 'the first page is the newest 240, in ascending order');
  assert.equal(pages[1].rows[0].month, '2000-01', 'the oldest month on the next page');
  assert.equal(fs.readdirSync(d).filter((x) => x.endsWith('.json')).length, 241, 'every archive file stays on disk');
  const old = await get('/archive/get?m=2000-01'); assert.equal(old.intact, true); assert.deepEqual(old.data, { month: '2000-01' });
});

// ---------- /admin/api ----------
test('GET /admin/api/admins: 200 a page by cursor', async () => {
  const add = async (k) => seed((ins) => { for (let i = 0; i < k; i++) ins("INSERT INTO platform_admins(id,name,role,salt,hash,totp_secret,active,created_at) VALUES(?,?,'support','00','00','',1,9)", uid('adm'), uid('مدير ')); });
  await boundary('/admins', (j) => j.admins, (r) => r.id, 200, add, { adminApi: true });
});
test('GET /admin/api/legal: 200 documents a page by cursor', async () => {
  let v = 1000; const add = async (k) => seed((ins) => { for (let i = 0; i < k; i++) ins("INSERT INTO legal_documents(id,kind,version,title,body,status,created_at) VALUES(?,'privacy',?,'مسودة','نص','draft',1)", uid('ld'), v++); });
  await boundary('/legal', (j) => j.docs, (r) => r.id, 200, add, { adminApi: true });
});
test('GET /admin/api/plans: 100 a page by cursor', async () => {
  const add = async (k) => seed((ins) => { for (let i = 0; i < k; i++) { const id = uid('pl'); ins('INSERT INTO plans(id,code,name,sort,created_at) VALUES(?,?,?,500,1)', id, 'code_' + id, 'باقة'); } });
  await boundary('/plans', (j) => j.plans, (r) => r.id, 100, add, { adminApi: true });
});

// ---------- the two portals (HTML): a «المزيد» link to ?after= ----------
async function walkHtml(p, count) {
  const pages = []; let url = p;
  for (let k = 0; k < 20; k++) {
    const r = await call('GET', url); assert.equal(r.s, 200, url);
    const m = /<a class="b" href="\?after=([A-Za-z0-9_-]+)">المزيد<\/a>/.exec(r.text);
    pages.push(count(r.text)); if (!m) return pages; url = p + '?after=' + m[1];
  }
  throw new Error(p + ': more than 20 pages');
}
test('GET /c/:token: 200 amanat a page and a «المزيد» link; an invalid after is a 400 page', async () => {
  const token = hex();
  seed((ins) => ins('INSERT INTO customers(id,store_id,name,token,created_at) VALUES(?,?,?,?,1)', 'cportal', store, 'زبون البوابة', token));
  const add = (k) => seed((ins) => { for (let i = 0; i < k; i++) { const it = uid('cpa'); item(ins, it, { status: 'أمانة' }); ins("INSERT INTO amanat(item_id,store_id,customer,reason,due,t,cust_id) VALUES(?,?,'زبون البوابة','حفظ','2030-02-02',1,'cportal')", it, store); } });
  const count = (h) => h.split('موعد الاستلام 2030-02-02').length - 1;
  add(200); assert.deepEqual(await walkHtml('/c/' + token, count), [200]);
  add(1); assert.deepEqual(await walkHtml('/c/' + token, count), [200, 1]);
  assert.equal((await call('GET', '/c/' + token + '?after=abc')).s, 400);
});
test('GET /w/:token: 500 open work orders a page and a «المزيد» link; an invalid after is a 400 page', async () => {
  const token = hex();
  seed((ins) => ins('INSERT INTO workshops(id,store_id,name,token) VALUES(?,?,?,?)', 'wportal', store, 'ورشة البوابة', token));
  const add = (k) => seed((ins) => { for (let i = 0; i < k; i++) ins("INSERT INTO work_orders(id,store_id,no,workshop_id,t_sent,due,w_in,k,w_expected,gp_in,by) VALUES(?,?,?,'wportal',1,'2030-03-03',3,21,3,100,'المالك')", uid('wo'), store, uid('WP-')); });
  const count = (h) => h.split('<b>WP-').length - 1;
  add(500); assert.deepEqual(await walkHtml('/w/' + token, count), [500]);
  add(1); assert.deepEqual(await walkHtml('/w/' + token, count), [500, 1]);
  assert.equal((await call('GET', '/w/' + token + '?after=abc')).s, 400);
});
