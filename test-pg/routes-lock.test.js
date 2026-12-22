'use strict';
// M1.2b step 3b, PR 9: the writers of routes.js under the per-store write lock (decision 23) and the delayed monthly archive
// («أخّر الأرشفة», the owner's explicit approval 2026-12-22), on a real PostgreSQL 16 server with the migrated baseline.
// Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL. Helpers in ./lib/ops-pg.js. Production code runs as is
// through handles bound to two adapter clients (two "servers"); the HTTP layer is replaced by a fake request and response.
// What it proves:
//  1. the workshop portal and a receipt of the same work order from two servers: the receipt waits for the portal's lock, and a
//     received order never goes back to "ready" (the portal's update is guarded: a stale read is rejected as NOT_FOUND);
//  2. two parallel POS notifications for the same transaction from two servers: one row, linked once;
//  3. a month's archive with a parallel offline sale dated in that month: the sale waits for the archive's lock, and the archive
//     is one consistent snapshot (its invoices and audit agree);
//  4. the delay: a month that ended less than 7 days ago is not archived, then it is, and an offline sale dated in it that
//     arrives inside the delay is in the archive;
//  5. the store lock is the first statement of every transaction of /prices/source, /apikeys, /apikeys/revoke, the POS
//     notification, the workshop portal and the archive; keyAuth writes last_used with one statement and no transaction (L8-a).
// Mutations checked by hand for this PR are listed in its description.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bindClient } = require('../lib/db/client-of.ts');
const { LOCK_SQL } = require('../lib/db/store-lock.ts');
const O = require('../ops');
const routes = require('../routes');
const { gate, pendingAfter, withDb, wrapClient, count, stale, ctx } = require('./lib/ops-pg.js');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const TOKEN = 'ab'.repeat(16);
const T = 1_700_000_000_000;
const op = (op_id, type, payload, t = T) => ({ op_id, type, t, payload });
const woCreate = (id, ids) => op('op-' + id, 'workorder.create', { id, workshop_id: 'W1', due: '2026-12-31', item_ids: ids, w_expected: 1.9 });
const woReceive = (opId, id, itemId) => op(opId, 'workorder.receive', { id, fee: 1000, items: [{ id: itemId, name: 'خاتم', w: 1.9, k: 21, origin: 'عراقي' }] });
const sale = (opId, ids, t) => op(opId, 'sale', { item_ids: ids, pay: 'cash', received: true }, t);

// A fake HTTP exchange for publicHandler: returns { status, body }.
async function call(handler, method, p, { headers = {}, body } = {}) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = { method, headers, async *[Symbol.asyncIterator]() { if (raw) yield raw; } };
  const res = { writeHead(s) { this.status = s; }, end(b) { this.body = b; } };
  assert.equal(await handler(req, res, new URL('http://local' + p)), true);
  let parsed; try { parsed = JSON.parse(res.body); } catch { parsed = res.body; }
  return { status: res.status, body: parsed };
}
// The private routes of register(), keyed "METHOD path".
function privateRoutes(db, archiveDir = os.tmpdir()) {
  const out = {};
  class HttpErr extends Error { constructor(s, m, c) { super(m); this.status = s; this.code = c; } }
  const need = (c, m) => { if (!c) throw new HttpErr(400, m); };
  routes.register((method, p, fn) => { out[method + ' ' + p] = fn; }, { db, need, HttpErr, archiveDir });
  return out;
}
// A handle on `client` whose transactions hold right after the first scoped statement that matches `re`, until `release` opens.
function heldAfter(client, re) {
  const reached = gate(), release = gate();
  let seen = 0;
  const h = {};
  bindClient(h, wrapClient(client, (t) => {
    for (const m of ['one', 'all', 'run']) {
      const fn = t[m];
      t[m] = async (q, p) => { const r = await fn.call(t, q, p); if (re.test(q) && ++seen === 1) { reached.open(); await release.p; } return r; };
    }
    return t;
  }));
  return { h, reached: reached.p, release: release.open };
}
const portal = (h, id, status) => call(routes.publicHandler(h), 'POST', `/w/${TOKEN}/status`, { body: { id, status } });
const woStatus = async (sql, id) => (await sql`SELECT status FROM work_orders WHERE store_id='S1' AND id=${id}`)[0].status;

test('workshop portal and a receipt of the same work order from two servers: the receipt waits, and the order stays received', async () => {
  await withDb(async ({ a: client, hb, sql }) => {
    await sql`UPDATE workshops SET token=${TOKEN} WHERE store_id='S1' AND id='W1'`;
    assert.equal((await O.applyOp(hb, ctx(), woCreate('wo-0001', ['i1']))).status, 'applied');
    const slow = heldAfter(client, /^SELECT \* FROM work_orders WHERE id=\?/);
    const first = portal(slow.h, 'wo-0001', 'ready');
    await slow.reached; // the portal read the open order and has not updated it yet
    const second = O.applyOp(hb, ctx(), woReceive('rcv-0001', 'wo-0001', 'n-0001'));
    assert.equal(await pendingAfter(second, 400), 'pending', 'the receipt must wait for the store lock');
    slow.release();
    assert.equal((await first).status, 200);
    assert.equal((await second).status, 'applied');
    assert.equal(await woStatus(sql, 'wo-0001'), 'received', 'the receipt came last');
    assert.equal((await O.verifyAudit(hb, 'S1')).ok, true);
  });
});

test('the portal guard: a stale read of an order received since is rejected as NOT_FOUND, and the order stays received', async () => {
  await withDb(async ({ a: client, hb, sql }) => {
    await sql`UPDATE workshops SET token=${TOKEN} WHERE store_id='S1' AND id='W1'`;
    assert.equal((await O.applyOp(hb, ctx(), woCreate('wo-0002', ['i1']))).status, 'applied');
    const open = (await sql`SELECT * FROM work_orders WHERE store_id='S1' AND id='wo-0002'`)[0];
    assert.equal((await O.applyOp(hb, ctx(), woReceive('rcv-0002', 'wo-0002', 'n-0002'))).status, 'applied');
    const h = {};
    bindClient(h, stale(client, (q, p, r) => (/^SELECT \* FROM work_orders WHERE id=\?/.test(q) ? r || { ...open, w_in: Number(open.w_in) } : r)));
    const r = await portal(h, 'wo-0002', 'ready');
    assert.equal(r.status, 404);
    assert.deepEqual(r.body, { error: 'NOT_FOUND' });
    assert.equal(await woStatus(sql, 'wo-0002'), 'received');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM audit WHERE store_id='S1' AND det LIKE '%من بوابة الورشة%'"), 0, 'no audit line for a rejected update');
  });
});

test('two parallel POS notifications of one transaction from two servers: one row, linked to the invoice once', async () => {
  await withDb(async ({ a: client, hb, sql }) => {
    const key = 'dhs_live_' + crypto.randomBytes(20).toString('hex');
    await sql`INSERT INTO api_keys (id, store_id, name, prefix, key_hash, sandbox, scopes, created_at) VALUES ('k1', 'S1', 'POS', ${key.slice(0, 13)}, ${sha(key)}, 0, 'pos', 1)`;
    await sql`INSERT INTO invoices (id, store_id, no, type, t, by, lines, total, pay, card_no, received) VALUES ('inv-1', 'S1', 'S-00001', 'sale', 1, 'م', '[]', 500000, 'pos', 'tx-0001', 1)`;
    const slow = heldAfter(client, /^INSERT INTO pos_tx/);
    const body = { tx_id: 'tx-0001', amount: 500000 }, headers = { 'x-api-key': key };
    const first = call(routes.publicHandler(slow.h), 'POST', '/pos/webhook', { headers, body });
    await slow.reached;
    const second = call(routes.publicHandler(hb), 'POST', '/pos/webhook', { headers, body });
    assert.equal(await pendingAfter(second, 400), 'pending', 'the second notification must wait for the store lock');
    slow.release();
    for (const r of await Promise.all([first, second])) assert.deepEqual(r, { status: 200, body: { ok: true, matched_invoice: 'S-00001' } });
    const rows = await sql`SELECT used_by FROM pos_tx WHERE store_id='S1' AND tx_id='tx-0001'`;
    assert.deepEqual(rows.map((r) => r.used_by), ['S-00001']);
  });
});

// Two sales of S1 dated in November 2026 (month end 2026-12-01T00:00Z).
const NOV = Date.UTC(2026, 10, 10), DEC1 = Date.UTC(2026, 11, 1), DAY = 864e5;
test('a month archive with a parallel offline sale dated in that month: the sale waits, and the archive is one consistent snapshot', async () => {
  await withDb(async ({ a: client, hb, sql }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-'));
    try {
      assert.equal((await O.applyOp(hb, ctx(), sale('sale-0001', ['i1'], NOV))).status, 'applied');
      const slow = heldAfter(client, /^SELECT \* FROM invoices WHERE store_id=\? AND t>=\?/);
      const first = routes.archiveMonths(slow.h, dir, DEC1 + 8 * DAY);
      await slow.reached; // the archive read November's invoices and has not read its audit yet
      const second = O.applyOp(hb, ctx(), sale('sale-0002', ['i2'], NOV + 1000));
      assert.equal(await pendingAfter(second, 400), 'pending', 'the sale must wait for the archive\'s lock');
      slow.release();
      const made = await first;
      assert.equal((await second).status, 'applied');
      const f = made.find((x) => x.endsWith(path.join('S1', '2026-11.json')));
      assert.ok(f, 'November of S1 was archived');
      const data = JSON.parse(fs.readFileSync(f, 'utf8'));
      const nos = data.invoices.map((i) => i.no);
      assert.equal(nos.length, 1, 'the sale that waited is not in the snapshot');
      for (const a of data.audit.filter((x) => /^بيع/.test(x.type))) assert.ok(nos.some((n) => a.det.startsWith(n + ' ')), 'every sale audit line has its invoice: ' + a.det);
      assert.equal(data.audit.filter((x) => /^بيع/.test(x.type)).length, 1, 'invoices and audit agree');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

test('the archive delay: a month that ended less than 7 days ago is not archived, then it is, with an offline sale that arrived inside the delay', async () => {
  await withDb(async ({ ha, sql }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-'));
    try {
      assert.equal((await O.applyOp(ha, ctx(), sale('sale-0011', ['i1'], NOV))).status, 'applied');
      assert.deepEqual(await routes.archiveMonths(ha, dir, DEC1 - 1), [], 'the current month is never archived');
      assert.deepEqual(await routes.archiveMonths(ha, dir, DEC1 + 7 * DAY - 1), [], 'one millisecond before the end of the delay: not yet');
      // an offline sale dated in November that arrives inside the delay
      assert.equal((await O.applyOp(ha, ctx(), sale('sale-0012', ['i2'], DEC1 - 60e3))).status, 'applied');
      const made = await routes.archiveMonths(ha, dir, DEC1 + 7 * DAY);
      assert.deepEqual(made.map((x) => path.relative(dir, x)), [path.join('S1', '2026-11.json')], 'at the end of the delay exactly: archived');
      const data = JSON.parse(fs.readFileSync(made[0], 'utf8'));
      assert.equal(data.invoices.length, 2, 'the sale that arrived inside the delay is in the archive');
      assert.ok(routes.listArchives(dir, 'S1')[0].intact);
      assert.equal(await count(sql, "SELECT COUNT(*) n FROM invoices WHERE store_id='S1'"), 2);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

test('the store lock is the first statement of every routes.js transaction; keyAuth stamps last_used with one statement and no transaction', async () => {
  await withDb(async ({ a: client, sql }) => {
    await sql`UPDATE workshops SET token=${TOKEN} WHERE store_id='S1' AND id='W1'`;
    const key = 'dhs_live_' + crypto.randomBytes(20).toString('hex');
    await sql`INSERT INTO api_keys (id, store_id, name, prefix, key_hash, sandbox, scopes, created_at) VALUES ('k1', 'S1', 'POS', ${key.slice(0, 13)}, ${sha(key)}, 0, 'pos', 1)`;
    const firsts = [], roots = [];
    const h = {}, root = Object.create(client);
    root.tx = (fn) => client.tx((t) => { // top-level transactions only
      const w = Object.create(t);
      let first = true;
      for (const m of ['one', 'all', 'run']) w[m] = async (q, p) => { if (first) { first = false; firsts.push(q); } return t[m](q, p); };
      w.tx = (g) => { first = false; return t.tx(g); };
      return fn(w);
    });
    root.run = async (q, p) => { roots.push(q); return client.run(q, p); };
    bindClient(h, root);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-'));
    try {
      const R = privateRoutes(h, dir), a = { store_id: 'S1', name: 'المالك', role: 'owner' };
      assert.deepEqual(await R['POST /prices/source']({}, { source: 'manual' }, a), { ok: true });
      const k = await R['POST /apikeys']({}, { name: 'تجربة' }, a);
      assert.deepEqual(await R['POST /apikeys/revoke']({}, { id: k.id }, a), { ok: true });
      assert.equal((await O.applyOp(h, ctx(), woCreate('wo-0003', ['i1']))).status, 'applied');
      assert.equal((await portal(h, 'wo-0003', 'in_production')).status, 200);
      assert.equal((await call(routes.publicHandler(h), 'POST', '/pos/webhook', { headers: { 'x-api-key': key }, body: { tx_id: 'tx-0003', amount: 1000 } })).status, 200);
      assert.equal((await O.applyOp(h, ctx(), sale('sale-0021', ['i2'], NOV))).status, 'applied');
      assert.equal((await routes.archiveMonths(h, dir, DEC1 + 7 * DAY)).length, 1);
      assert.ok(firsts.length >= 8, 'transactions recorded: ' + firsts.length);
      for (const q of firsts) assert.equal(q, LOCK_SQL.postgres);
      assert.deepEqual(roots, ['UPDATE api_keys SET last_used=? WHERE id=?'], 'the only root write is keyAuth\'s stamp');
      assert.ok(Number((await sql`SELECT last_used FROM api_keys WHERE id='k1'`)[0].last_used) > 0);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
