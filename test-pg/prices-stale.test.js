'use strict';
// Boundary test of the "stale price" rule in lib/domain/prices.ts, asked for by the coordinator's review of M1.4.6 (docs/migration-plan.md,
// M1.4). One mutation of prices.ts survived the 412 and a full test:pg run, on the moved file and on prices.js of main alike: the
// threshold after which syncStore applies again prices that have not changed. The rule (syncStore, block 2):
//   applied when a price changed, or when the newest of the last prices of 18, 21, 22 and 24 is MORE than six hours old.
// So unchanged prices are not applied when the newest last price is 6 h old or less (at exactly 6 h too), and are applied at 6 h + 1 min.
// The same assertions run on SQLite (db.js, in memory) and on PostgreSQL 16 (the migrated baseline, the application's adapter).
// Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const P = require('../prices');
const { withDb } = require('./lib/ops-pg.js');

let savedEnv;
before(() => { savedEnv = process.env.DATA_KEY; process.env.DATA_KEY = crypto.randomBytes(16).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.DATA_KEY; else process.env.DATA_KEY = savedEnv; });

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);
const H6 = 6 * 3600e3;
const PA = { 18: 90000, 21: 105000, 22: 110000, 24: 120000 };
const goldBody = { data: { gramByCarat: [24, 22, 21, 18].map((k) => ({ karat: k, iqd: PA[k] })) } };
const fetchImpl = async () => ({ status: 200, ok: true, json: async () => goldBody });
const ROWS = 'SELECT COUNT(*) n FROM price_history WHERE store_id=?';

/** SQLite: a fresh in-memory database through db.js, one store on the partner plan with the same prices dated `t`. */
async function sqliteEnv(t, fn) {
  const db = await dbjs.open(':memory:');
  const run = (q, ...p) => db.prepare(q).run(...p);
  const partner = db.prepare("SELECT id FROM plans WHERE code='partner'").get().id;
  run('INSERT INTO stores(id,name,created_at) VALUES(?,?,1)', 'S1', 'محل S1');
  run("INSERT INTO subscriptions(store_id,plan_id,kind,started_at,last_status,updated_at) VALUES('S1',?,'partner',1,'active',1)", partner);
  for (const [k, price] of Object.entries(PA)) run("INSERT INTO price_history(store_id,t,k,price,by) VALUES('S1',?,?,?,'م')", t, +k, price);
  run("UPDATE stores SET price_source='iqwealth', iqw_key=?, iqw_license=1 WHERE id='S1'", P.enc('key-sqlite'));
  await fn({ h: db, rows: async () => Number(db.prepare(ROWS).get('S1').n) });
}
/** PostgreSQL: a fresh migrated database (test-pg/lib/ops-pg.js withDb), the same prices dated `t`. */
async function pgEnv(t, fn) {
  await withDb(async ({ ha, sql }) => {
    await sql`DELETE FROM price_history WHERE store_id='S1'`;
    for (const [k, price] of Object.entries(PA)) await sql`INSERT INTO price_history (store_id, t, k, price, by) VALUES ('S1', ${t}, ${+k}, ${price}, 'م')`;
    await sql`UPDATE stores SET price_source='iqwealth', iqw_key=${P.enc('key-pg')}, iqw_license=1 WHERE id='S1'`;
    await fn({ h: ha, rows: async () => Number((await sql.unsafe(ROWS.replace('?', '$1'), ['S1']))[0].n) });
  }, { items: [] });
}
const ENVS = [['SQLite', sqliteEnv], ['PostgreSQL', pgEnv]];

for (const [name, env] of ENVS) {
  for (const [age, applied] of [[H6 - 60e3, false], [H6, false], [H6 + 60e3, true]]) {
    const label = `${Math.floor(age / 3600e3)} h ${Math.round((age % 3600e3) / 60e3)} min`;
    test(`${name}: unchanged prices whose newest is ${label} old are ${applied ? '' : 'not '}applied again`, async () => {
      await env(NOW - age, async ({ h, rows }) => {
        const before_ = await rows();
        const r = await P.syncStore(h, 'S1', { force: true, now: NOW, fetchImpl });
        assert.equal(r.ok, true, JSON.stringify(r));
        assert.equal(r.applied, applied, 'applied');
        assert.equal(await rows(), before_ + (applied ? 4 : 0), applied ? 'the four prices are written again' : 'no price is written');
      });
    });
  }
}
