'use strict';
// Behavioural tests of the rules in lib/domain/ops.ts that no test pinned, asked for by the coordinator's review of M1.4.5
// (docs/migration-plan.md, M1.4). Five mutations of ops.ts survived the 412 and a full test:pg run, on the moved file and on ops.js
// of main alike (the strip diff shows the same code), and a sixth (the shortest id) was caught only by the export table. Each test
// below kills one of them:
//  1. needPos refuses zero: an item of 0 g is refused, 0.001 g is applied;
//  2. a sale holds at most 20 items (21 are refused, 20 are sold);
//  3. price.set: every price must be above zero, for a required carat and for an optional one;
//  4. amanah.add: a signature must be a data:image/ URL;
//  5. item.add refuses the scrap origin, even when the store has an active origin of that name;
//  6. an operation id is 6 to 80 characters: 5 is refused and not stored in ops, 6 is applied.
// The same assertions run on SQLite (db.js, in memory) and on PostgreSQL 16 (the migrated baseline, the application's adapter),
// both through applyOp, the path that /sync/push takes. Needs DATABASE_URL for the PostgreSQL half (npm run test:pg).
// Separate from `npm test` (the 412 stay untouched). The SQLite and PostgreSQL set-up is the one of ext-rules.test.js.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const dbjs = require('../db.js');
const O = require('../ops');
const { ctx, withDb } = require('./lib/ops-pg.js');

const T = 1_700_000_000_000;
let seq = 0;
const op = (type, payload) => ({ op_id: `op-orule-${++seq}`, type, t: T, payload });

/** SQLite: a fresh in-memory database through db.js, seeded like withDb (one store, since SQLite ids are global keys). */
async function sqliteEnv(fn) {
  const db = await dbjs.open(':memory:');
  const run = (q, ...p) => db.prepare(q).run(...p);
  const partner = db.prepare("SELECT id FROM plans WHERE code='partner'").get().id; // db.js seeds the partner plan with every feature
  run('INSERT INTO stores(id,name,created_at) VALUES(?,?,1)', 'S1', 'محل S1');
  run("INSERT INTO subscriptions(store_id,plan_id,kind,started_at,last_status,updated_at) VALUES('S1',?,'partner',1,'active',1)", partner);
  run("INSERT INTO price_history(store_id,t,k,price,by) VALUES('S1',1,21,100000,'م')");
  run("INSERT INTO workshops(id,store_id,name,token) VALUES('W1','S1','ورشة','tok-S1')");
  run("INSERT INTO suppliers(id,store_id,name) VALUES('SP1','S1','مورد')");
  for (const o of ['عراقي', 'تركي', 'كسر']) run('INSERT INTO origins(store_id,name) VALUES(?,?) ON CONFLICT DO NOTHING', 'S1', o);
  run("INSERT INTO branches(id,store_id,name) VALUES('main','S1','الرئيسي') ON CONFLICT DO NOTHING");
  await fn({
    h: db,
    item: async (id, w) => run("INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES(?,'S1',?,?,21,'عراقي',1)", id, 'قطعة ' + id, w),
    row: async (q, ...p) => db.prepare(q).get(...p),
  });
}
/** PostgreSQL: a fresh migrated database (test-pg/lib/ops-pg.js withDb), production calls through the application's adapter. */
async function pgEnv(fn) {
  await withDb(async ({ ha, sql }) => {
    await sql`INSERT INTO origins (store_id, name) VALUES ('S1', 'تركي'), ('S1', 'كسر')`;
    await fn({
      h: ha,
      item: async (id, w) => sql`INSERT INTO items (id, store_id, name, w, k, origin, updated_at) VALUES (${id}, 'S1', ${'قطعة ' + id}, ${w}, 21, 'عراقي', 1)`,
      row: async (q, ...p) => {
        let n = 0;
        const r = (await sql.unsafe(q.replace(/\?/g, () => '$' + ++n), p))[0];
        return r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v]));
      },
    });
  }, { items: [] });
}
const ENVS = [['SQLite', sqliteEnv], ['PostgreSQL', pgEnv]];

const apply = (h, type, payload) => O.applyOp(h, ctx(), op(type, payload));
const applied = async (h, type, payload) => {
  const r = await apply(h, type, payload);
  assert.equal(r.status, 'applied', `${type}: ${JSON.stringify(r)}`);
  return r;
};
const refused = async (h, type, payload, code, message) => {
  const r = await apply(h, type, payload);
  assert.deepEqual({ status: r.status, code: r.code, message: r.message }, { status: 'rejected', code, message }, `${type}: ${JSON.stringify(payload).slice(0, 120)}`);
};

const prices = (extra = {}) => ({ prices: { 18: 80000, 21: 100000, 24: 115000, ...extra } });
const opsRow = (row, id) => row('SELECT result FROM ops WHERE store_id=? AND op_id=?', 'S1', id);

for (const [name, env] of ENVS) {
  test(`${name}: a weight of zero is refused and the smallest positive weight is applied`, async () => {
    await env(async ({ h, row }) => {
      await refused(h, 'item.add', { item: { id: 'it-zero', name: 'خاتم', w: 0, k: 21, origin: 'عراقي' } }, 'INVALID', 'الوزن غير صالح');
      assert.equal(await row('SELECT id FROM items WHERE id=? AND store_id=?', 'it-zero', 'S1'), undefined, 'no item is added');
      await applied(h, 'item.add', { item: { id: 'it-zero', name: 'خاتم', w: 0.001, k: 21, origin: 'عراقي' } });
    });
  });

  test(`${name}: a sale holds at most 20 items`, async () => {
    await env(async ({ h, item, row }) => {
      const ids = Array.from({ length: 21 }, (_, i) => `sl-${String(i + 1).padStart(2, '0')}`);
      for (const id of ids) await item(id, 1);
      await refused(h, 'sale', { item_ids: ids, pay: 'cash', received: true }, 'INVALID', 'قائمة القطع غير صالحة');
      assert.equal((await row("SELECT COUNT(*) n FROM items WHERE store_id=? AND status='مباع'", 'S1')).n, 0, 'nothing is sold');
      const r = await applied(h, 'sale', { item_ids: ids.slice(0, 20), pay: 'cash', received: true });
      assert.equal(r.lines.length, 20);
      assert.equal((await row("SELECT COUNT(*) n FROM items WHERE store_id=? AND status='مباع'", 'S1')).n, 20);
    });
  });

  test(`${name}: every gold price must be above zero, for a required carat and for an optional one`, async () => {
    await env(async ({ h, row }) => {
      await refused(h, 'price.set', prices({ 21: 0 }), 'INVALID', 'سعر عيار 21 إلزامي');
      await refused(h, 'price.set', prices({ 9: 0 }), 'INVALID', 'سعر عيار 9 غير صالح');
      assert.equal((await row('SELECT COUNT(*) n FROM price_history WHERE store_id=? AND k=9', 'S1')).n, 0, 'no price is stored');
      await applied(h, 'price.set', prices({ 9: 1 }));
      assert.equal((await row('SELECT price FROM price_history WHERE store_id=? AND k=9', 'S1')).price, 1);
    });
  });

  test(`${name}: a deposit signature must be a data:image/ URL`, async () => {
    await env(async ({ h, row }) => {
      const am = (id, signature) => ({ item_id: id, customer: 'زبون', w: 3, k: 21, due: '2030-01-01', reason: 'فحص', signature });
      for (const sig of ['data:text/html;base64,PGI+', 'https://example.invalid/sig.png', 'iVBORw0KGgo=']) {
        await refused(h, 'amanah.add', am('am-sign1', sig), 'INVALID', 'التوقيع غير صالح');
      }
      assert.equal(await row('SELECT item_id FROM amanat WHERE item_id=? AND store_id=?', 'am-sign1', 'S1'), undefined, 'no deposit is recorded');
      await applied(h, 'amanah.add', am('am-sign1', 'data:image/png;base64,iVBORw0KGgo='));
      assert.equal((await row('SELECT signature FROM amanat WHERE item_id=? AND store_id=?', 'am-sign1', 'S1')).signature, 'data:image/png;base64,iVBORw0KGgo=');
    });
  });

  test(`${name}: an item cannot be added with the scrap origin, even when the store has an active origin of that name`, async () => {
    await env(async ({ h, row }) => {
      assert.equal((await row('SELECT active FROM origins WHERE store_id=? AND name=?', 'S1', 'كسر')).active, 1, 'the set-up has the active row');
      await refused(h, 'item.add', { item: { id: 'it-scrap', name: 'كسر', w: 2, k: 21, origin: 'كسر' } }, 'INVALID', 'منشأ غير معرَّف أو معطَّل');
      assert.equal(await row('SELECT id FROM items WHERE id=? AND store_id=?', 'it-scrap', 'S1'), undefined, 'no item is added');
    });
  });

  test(`${name}: an operation id has 6 to 80 characters (5 is refused and not stored, 6 is applied)`, async () => {
    await env(async ({ h, row }) => {
      const r5 = await O.applyOp(h, ctx(), { op_id: 'op-05', type: 'price.set', t: T, payload: prices() });
      assert.deepEqual({ status: r5.status, code: r5.code, message: r5.message }, { status: 'rejected', code: 'INVALID', message: 'معرّف العملية غير صالح' });
      assert.equal(await opsRow(row, 'op-05'), undefined, 'a refused id is not stored in ops');
      assert.equal((await O.applyOp(h, ctx(), { op_id: 'op-006', type: 'price.set', t: T, payload: prices() })).status, 'applied');
      assert.ok(await opsRow(row, 'op-006'), 'the result is stored under its id');
      const r81 = await O.applyOp(h, ctx(), { op_id: 'o'.repeat(81), type: 'price.set', t: T, payload: prices() });
      assert.equal(r81.code, 'INVALID', '81 characters are refused');
    });
  });
}
