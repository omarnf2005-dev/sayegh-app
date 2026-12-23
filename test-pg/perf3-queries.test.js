'use strict';
// M1.4.10 (docs/migration-plan.md, M1.4, «PERF-3 في M1.4.10»): the proof the plan asks for before the N+1 price reads become one
// statement (part 1, #160), and the statement counts before and after (part 2 lowers each ceiling).
//  1. The coordinator's condition on the plan (#138): before one statement replaces the per-carat statement, a test shows that the row
//     it picks when two or more rows of one carat share the same t is the row the current statement picks, on SQLite and on
//     PostgreSQL, with data that has such ties. The current statement is
//       SELECT price,t FROM price_history WHERE store_id=? AND k=? ORDER BY t DESC,id DESC LIMIT 1
//     (the six places: /state, /api/v1/prices, the customer portal, analytics.compute and answer, prices.syncStore), and in the sale
//     loop the same with AND t<=?, falling back to the statement without it (ops.priceRow). The set statements are production's
//     LATEST_SQL and AT_SQL (lib/domain/latest-price.ts), compared raw and through latestPrices and pricesAt.
//  2. The number of statements on price_history and wages that /state, a sale of five items and analytics.compute send, on SQLite
//     (counted at the handle's prepare): before part 2, 6 (/state), 5 and 5 (sale), 6 (compute); now 1 each.
// Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const O = require('../ops');
const AN = require('../analytics');
const { clientOf } = require('../lib/db/client-of.ts');
const { withStore } = require('../lib/db/store-context.ts');
const { ctx, withDb } = require('./lib/ops-pg.js');

const KS = [9, 14, 18, 21, 22, 24];
const ONE = 'SELECT price,t FROM price_history WHERE store_id=? AND k=? ORDER BY t DESC,id DESC LIMIT 1';
const ONE_AT = 'SELECT price,t FROM price_history WHERE store_id=? AND k=? AND t<=? ORDER BY t DESC,id DESC LIMIT 1';
// The statements under test are production's (lib/domain/latest-price.ts, M1.4.10 part 2), chosen over ROW_NUMBER(): a window
// function reads every price row of the store, while these read one index entry per carat (the numbers are in the plan).
const { latestPrices, pricesAt, LATEST_SQL: LATEST, AT_SQL: LATEST_AT } = require('../lib/domain/latest-price.ts');
const { CARATS } = require('../lib/domain/engine.ts');

// Rows in insertion order (so the id grows down the list). Ties: several rows of one carat at the same t, a later row with an earlier
// t, a lower id with a later t, another store's later rows, and a carat with no row (9).
const ROWS = [
  ['S1', 100, 21, 1000], ['S1', 300, 21, 3001], ['S1', 300, 21, 3002], ['S1', 200, 21, 2000], ['S1', 300, 21, 3003], // 21: three at t=300, the last inserted wins
  ['S1', 500, 24, 5000], ['S1', 400, 24, 4001], ['S1', 400, 24, 4002], // 24: the latest t wins over later ids
  ['S1', 250, 18, 2501], ['S1', 250, 18, 2502], // 18: a tie of two
  ['S1', 50, 22, 500], // 22: one row
  ['S1', 700, 14, 7001], ['S1', 700, 14, 7002], ['S1', 600, 14, 6000], // 14: a tie at the latest t, then an earlier row inserted last
  ['S2', 900, 21, 9999], ['S2', 900, 24, 9998], // another store: never read
];
const CUTS = [0, 49, 50, 100, 199, 200, 249, 250, 299, 300, 399, 400, 499, 500, 600, 699, 700, 10_000];

async function compare(client) {
  const byOne = {};
  for (const k of KS) { const r = await client.one(ONE, ['S1', k]); if (r) byOne[k] = { price: r.price, t: r.t }; }
  const bySet = {};
  for (const r of await client.all(LATEST, ['S1', 'S1'])) bySet[r.k] = { price: r.price, t: r.t };
  assert.deepEqual(bySet, byOne, 'latest price per carat');
  assert.deepEqual(Object.keys(byOne).map(Number), [14, 18, 21, 22, 24], 'not vacuous: five carats have a price, 9 has none');
  assert.deepEqual([byOne[21].price, byOne[24].price, byOne[18].price, byOne[14].price], [3003, 5000, 2502, 7002], 'the tie rule picks the larger id at the same t');
  assert.deepEqual(await latestPrices(client, 'S1'), byOne, 'latestPrices');
  for (const cut of CUTS) {
    const one = {}, set = {};
    for (const k of KS) {
      const r = (await client.one(ONE_AT, ['S1', k, cut])) || (await client.one(ONE, ['S1', k]));
      if (r) one[k] = { price: r.price, t: r.t };
    }
    for (const r of await client.all(LATEST_AT, ['S1', 'S1', cut, 'S1'])) set[r.k] = { price: r.price, t: r.t };
    assert.deepEqual(set, one, 'price at t=' + cut);
    assert.deepEqual(await pricesAt(client, 'S1', cut), one, 'pricesAt at t=' + cut);
  }
}

test('SQLite: the set statements pick the same row per carat as the per-carat statements, ties at the same t included', async () => {
  const db = await dbjs.open(':memory:');
  for (const [s, t, k, price] of ROWS) db.prepare("INSERT INTO price_history(store_id,t,k,price,by) VALUES(?,?,?,?,'م')").run(s, t, k, price);
  await compare(clientOf(db));
});

test('PostgreSQL: the set statements pick the same row per carat as the per-carat statements, ties at the same t included', async () => {
  await withDb(async ({ ha, sql }) => {
    await sql`DELETE FROM price_history`;
    for (const [s, t, k, price] of ROWS) await sql`INSERT INTO price_history (store_id, t, k, price, "by") VALUES (${s}, ${t}, ${k}, ${price}, 'م')`;
    await withStore('S1', () => compare(clientOf(ha)));
  }, { items: [] });
});

// ---- 2. statement counts on SQLite, before the change ----

/** Counts the statements a handle prepares while fn runs, by the table they read. */
async function counted(db, fn) {
  const prep = db.prepare, seen = [];
  db.prepare = function (q) { seen.push(q); return prep.call(this, q); };
  try { await fn(); } finally { db.prepare = prep; }
  const on = (re) => seen.filter((q) => re.test(q)).length;
  return { price: on(/FROM price_history/), wage: on(/FROM wages/), all: seen.length };
}

/** A store with prices for every carat, wages and five items of two carats and two origins. */
async function seeded() {
  const db = await dbjs.open(':memory:');
  const run = (q, ...p) => db.prepare(q).run(...p);
  const partner = db.prepare("SELECT id FROM plans WHERE code='partner'").get().id;
  run("INSERT INTO stores(id,name,created_at) VALUES('S1','محل',1)");
  run("INSERT INTO subscriptions(store_id,plan_id,kind,started_at,last_status,updated_at) VALUES('S1',?,'partner',1,'active',1)", partner);
  for (const k of KS) run("INSERT INTO price_history(store_id,t,k,price,by) VALUES('S1',1,?,?,'م')", k, 1000 * k);
  for (const o of ['عراقي', 'تركي']) {
    run('INSERT INTO origins(store_id,name) VALUES(?,?) ON CONFLICT DO NOTHING', 'S1', o);
    for (const k of [18, 21]) run('INSERT INTO wages(store_id,origin,k,fee) VALUES(?,?,?,?)', 'S1', o, k, 500);
  }
  run("INSERT INTO branches(id,store_id,name) VALUES('main','S1','الرئيسي') ON CONFLICT DO NOTHING");
  const items = [['i1', 21, 'عراقي'], ['i2', 21, 'عراقي'], ['i3', 18, 'تركي'], ['i4', 21, 'تركي'], ['i5', 18, 'عراقي']];
  for (const [id, k, o] of items) run("INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES(?,'S1',?,2.5,?,?,1)", id, 'قطعة ' + id, k, o);
  return db;
}

test('counts after PERF-3: a sale of five items reads price_history once and wages once (was 5 and 5)', async () => {
  const db = await seeded();
  const n = await counted(db, async () => {
    const r = await O.applyOp(db, ctx(), { op_id: 'perf3-sale-1', type: 'sale', t: 10_000, payload: { item_ids: ['i1', 'i2', 'i3', 'i4', 'i5'], pay: 'cash', received: true } });
    assert.equal(r.status, 'applied', JSON.stringify(r));
  });
  assert.deepEqual({ price: n.price, wage: n.wage }, { price: 1, wage: 1 }, JSON.stringify(n));
});

test('counts after PERF-3: analytics.compute reads the latest prices with one statement (was 6)', async () => {
  const db = await seeded();
  const n = await counted(db, () => AN.compute(db, 'S1', { now: 10_000 }));
  assert.equal(n.price, 1, JSON.stringify(n));
});

test('counts after PERF-3: GET /state reads the latest prices with one statement (was 6)', async () => {
  const { createApp } = require('../server');
  const db = await dbjs.open(':memory:'), srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const base = 'http://127.0.0.1:' + srv.address().port;
    const post = async (p, body, token) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) })).json();
    const reg = await post('/auth/register', { store_name: 'محل العدّ', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
    const { token } = await post('/auth/login', { store_id: reg.store_id, name: 'مالك', password: 'password-1' });
    assert.ok(token, JSON.stringify(reg));
    const n = await counted(db, async () => { const r = await fetch(base + '/state', { headers: { authorization: 'Bearer ' + token } }); assert.equal(r.status, 200); await r.json(); });
    assert.equal(n.price, 1, JSON.stringify(n));
  } finally { srv.close(); }
});

test('the carat list written in the statements is CARATS of the engine', () => {
  const list = (q) => [...q.matchAll(/VALUES ((?:\(\d+\),?)+)/g)].map((m) => m[1].match(/\d+/g).map(Number));
  for (const q of [LATEST, LATEST_AT]) { const l = list(q); assert.equal(l.length, 1, q); assert.deepEqual(l[0], [...CARATS]); }
});

// The two callers whose per-carat mapping no test pinned: with one statement for all carats, a wrong key (every carat read as 21)
// survived the 412 and test:pg. Each carat gets its own price here (1000 per carat point, so 18 -> 18,000 and 24 -> 24,000).
async function server(fn) {
  const { createApp } = require('../server');
  const db = await seeded(), srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { await fn(db, 'http://127.0.0.1:' + srv.address().port); } finally { srv.close(); }
}

test('GET /api/v1/prices gives each carat its own latest price', async () => {
  await server(async (db, base) => {
    const crypto = require('node:crypto');
    const key = 'dhs_live_' + 'ab'.repeat(20);
    db.prepare("INSERT INTO api_keys(id,store_id,name,prefix,key_hash,sandbox,scopes,created_at) VALUES('K1','S1','مفتاح',?,?,0,'read',1)").run(key.slice(0, 13), crypto.createHash('sha256').update(key).digest('hex'));
    const r = await fetch(base + '/api/v1/prices', { headers: { 'x-api-key': key } });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.deepEqual(Object.fromEntries(Object.entries(body.prices).map(([k, v]) => [k, v.price])), Object.fromEntries(KS.map((k) => [String(k), 1000 * k])));
  });
});

test('the customer portal estimates each shown item with the price of its own carat', async () => {
  await server(async (db, base) => {
    const token = 'cd'.repeat(16);
    db.prepare("INSERT INTO customers(id,store_id,name,phone,token,active,created_at) VALUES('C1','S1','زبون','07700000000',?,1,1)").run(token);
    db.prepare("UPDATE items SET pub=1, w=1 WHERE id IN ('i3','i1')").run(); // i3: 18, i1: 21
    const r = await fetch(base + '/c/' + token);
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.ok(html.includes('يبدأ من 18,000') && html.includes('يبدأ من 21,000'), html.slice(0, 400));
  });
});
