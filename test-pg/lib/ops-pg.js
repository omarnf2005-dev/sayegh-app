'use strict';
// Shared helpers for the 3b PostgreSQL tests that run ops.js/ext.js handlers through applyOp (ops-lock.test.js, ext-lock.test.js).
// Not a test file. A scratch database with the migrated baseline; production code gets handles bound (bindClient, the PR 2
// test seam) to PostgreSQL adapter clients, two clients standing for two server processes.
const { after } = require('node:test');
const assert = require('node:assert/strict');
const postgres = require('postgres').default;
const { migrate } = require('../../lib/db/migrate.ts');
const { createPostgresClient } = require('../../lib/db/adapters/postgres.ts');
const { bindClient } = require('../../lib/db/client-of.ts');

const URL_ = process.env.DATABASE_URL;
const admin = postgres(URL_, { max: 1, onnotice: () => {} });
let seqNo = 0;
after(async () => { await admin.end({ timeout: 5 }); });

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const gate = () => { let open_; const p = new Promise((r) => { open_ = r; }); return { p, open: open_ }; };
const pendingAfter = async (p, ms) => Promise.race([p.then(() => 'settled', () => 'settled'), delay(ms).then(() => 'pending')]);
const caught = async (p) => { try { await p; } catch (e) { return e; } assert.fail('expected a rejection'); };

const OWNER = { name: 'المالك', role: 'owner', branch_id: 'main' };
const ctx = (store = 'S1') => ({ store, user: OWNER });

// A scratch database with the baseline, two stores (each on the partner plan, so guardOp lets writes through), a gold price
// and items. `a` and `b` are two adapter clients bound to two handles `ha` and `hb` (two "servers"); `raw()` opens a plain
// Postgres.js connection.
async function withDb(fn, { items = ['i1', 'i2', 'i3', 'i4'] } = {}) {
  const name = `t_ops_${process.pid}_${++seqNo}`;
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const opts = { database: name, max: 4, onnotice: () => {} };
  const clients = [];
  // adapter: PR 4.10 { allowContextFree: true } for a client the test itself sends statements through without a store context
  const client = (extra = {}, adapter = {}) => { const c = createPostgresClient(URL_, { ...opts, ...extra }, adapter); clients.push(c); return c; };
  const raws = [];
  const raw = () => { const r = postgres(URL_, { database: name, max: 1, onnotice: () => {} }); raws.push(r); return r; };
  const a = client(), b = client();
  const ha = {}, hb = {};
  bindClient(ha, a);
  bindClient(hb, b);
  try {
    const setup = raw();
    await migrate(setup);
    const features = JSON.stringify(Object.fromEntries(require('../../billing').FEATURES.map((f) => [f, true])));
    await setup`INSERT INTO plans (id, code, name, features, created_at) VALUES ('P0', 'partner', 'شريك', ${features}, 1)`;
    for (const s of ['S1', 'S2']) {
      await setup`INSERT INTO stores (id, name, created_at) VALUES (${s}, ${'محل ' + s}, 1)`;
      await setup`INSERT INTO subscriptions (store_id, plan_id, kind, started_at, last_status, updated_at) VALUES (${s}, 'P0', 'partner', 1, 'active', 1)`;
      await setup`INSERT INTO price_history (store_id, t, k, price, by) VALUES (${s}, 1, 21, 100000, 'م')`;
      await setup`INSERT INTO workshops (id, store_id, name, token) VALUES ('W1', ${s}, 'ورشة', ${'tok-' + s})`;
      await setup`INSERT INTO suppliers (id, store_id, name) VALUES ('SP1', ${s}, 'مورد')`;
      await setup`INSERT INTO origins (store_id, name) VALUES (${s}, 'عراقي')`;
      await setup`INSERT INTO branches (id, store_id, name) VALUES ('main', ${s}, 'الرئيسي'), ('b2', ${s}, 'فرع 2')`;
      for (const id of items) await setup`INSERT INTO items (id, store_id, name, w, k, origin, updated_at) VALUES (${id}, ${s}, ${'قطعة ' + id}, 2, 21, 'عراقي', 1)`;
    }
    return await fn({ a, b, ha, hb, raw, client, sql: setup, name });
  } finally {
    for (const c of clients) await c.end({ timeout: 5 });
    for (const r of raws) await r.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
  }
}

// A client that behaves like `inner` except that every scoped client it hands out is passed through `wrapScope` first
// (recursively, for nested scopes too). Used to watch statements or to feed a stale read to a guard.
function wrapClient(inner, wrapScope) {
  const wrapTx = (t) => {
    const out = wrapScope(Object.create(t));
    out.tx = (fn) => t.tx((i) => fn(wrapTx(i)));
    return out;
  };
  const root = Object.create(inner);
  root.tx = (fn) => inner.tx((t) => fn(wrapTx(t)));
  return root;
}

const count = async (sql, q, ...p) => Number((await sql.unsafe(q, p))[0].n);

function stale(inner, rewrite) {
  return wrapClient(inner, (t) => {
    const one = t.one;
    t.one = async (q, p) => rewrite(q, p, await one.call(t, q, p));
    return t;
  });
}
module.exports = { URL_, delay, gate, pendingAfter, caught, OWNER, ctx, withDb, wrapClient, count, stale };
