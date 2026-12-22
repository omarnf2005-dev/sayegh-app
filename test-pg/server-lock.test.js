'use strict';
// M1.2b step 3b, PR 10: the writers of server.js under the per-store write lock (decision 23), and one backup at a time
// (ح2-6). PostgreSQL 16 with the migrated baseline for the routes, SQLite for the backup (VACUUM INTO is SQLite only). Separate
// from `npm test` (the 412 stay untouched). Needs DATABASE_URL. Helpers in ./lib/ops-pg.js. The app runs as is (createApp)
// through handles bound to two adapter clients (two "servers"); the HTTP layer is a fake request and response. What it proves:
//  1. two parallel acceptances of the legal documents from two servers: the second waits for the store lock, both are recorded,
//     and the audit hash chain stays valid;
//  2. two parallel resolutions of one conflict from two servers: one resolves it, the other is rejected, one audit line;
//  3. a payment submission and its audit line are one transaction: if the audit write fails, the submission is rolled back and
//     the order stays pending;
//  4. two parallel backups on SQLite: one file, both callers get its path, no "output file already exists";
//  5. the store lock is the first statement of each of those transactions.
// Mutations checked by hand for this PR are listed in its description.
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
const { bindClient } = require('../lib/db/client-of.ts');
const { LOCK_SQL } = require('../lib/db/store-lock.ts');
const O = require('../ops');
const U = require('../users');
const { withStore } = require('../lib/db/store-context.ts'); // batch 4 PR 4.3: setup writes of S1 run in its store context
const B = require('../billing');
const { gate, pendingAfter, withDb, wrapClient, count } = require('./lib/ops-pg.js');

let savedEnv;
before(() => { savedEnv = process.env.JWT_SECRET; process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = savedEnv; });
const { createApp, backup } = require('../server');

const PW = 'owner-pass-1';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString('base64');
// One fake HTTP exchange with an app from createApp: returns { status, body }.
async function call(app, method, p, { token, body } = {}) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = { method, url: p, headers: token ? { authorization: 'Bearer ' + token } : {}, async *[Symbol.asyncIterator]() { if (raw) yield raw; } };
  let status, out;
  await new Promise((resolve) => {
    const res = { writeHead(s) { status = s; }, end(b) { out = b; resolve(); } };
    app(req, res);
  });
  return { status, body: JSON.parse(out) };
}
// The owner of S1 and a session token for them.
async function owner(ha, app, uploadDir) {
  await withStore('S1', () => U.mkUser(ha, 'S1', 'المالك', 'owner', PW));
  const r = await call(app, 'POST', '/auth/login', { body: { store_id: 'S1', name: 'المالك', password: PW } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.token;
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
const apps = (handles, uploadDir) => handles.map((h) => createApp(h, { uploadDir, archiveDir: uploadDir, googleClientId: '' }));
async function publish(sql, kind) {
  await sql`INSERT INTO legal_documents (id, kind, version, title, body, status, requires_reacceptance, published_at, created_by, created_at) VALUES (${crypto.randomUUID()}, ${kind}, 1, ${kind}, 'نص', 'published', 0, 1, 'system', 1)`;
}

test('two parallel acceptances of the legal documents from two servers: the second waits, both are recorded, the audit chain is valid', async () => {
  await withDb(async ({ a: client, ha, hb, sql }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srv-'));
    try {
      await publish(sql, 'terms');
      const slow = heldAfter(client, /^INSERT INTO legal_acceptances/);
      const [appA, appB] = apps([slow.h, hb], dir), token = await owner(ha, appB, dir);
      const body = { docs: [{ kind: 'terms', version: 1 }] };
      const first = call(appA, 'POST', '/legal/accept', { token, body });
      await slow.reached;
      const second = call(appB, 'POST', '/legal/accept', { token, body });
      assert.equal(await pendingAfter(second, 400), 'pending', 'the second acceptance must wait for the store lock');
      slow.release();
      for (const r of await Promise.all([first, second])) assert.deepEqual(r, { status: 200, body: { ok: true } });
      assert.equal(await count(sql, "SELECT COUNT(*) n FROM legal_acceptances WHERE store_id='S1'"), 2);
      assert.equal(await count(sql, "SELECT COUNT(*) n FROM audit WHERE store_id='S1' AND type='قانوني'"), 2);
      assert.equal((await O.verifyAudit(ha, 'S1')).ok, true);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

test('two parallel resolutions of one conflict from two servers: one resolves it, the other is rejected, one audit line', async () => {
  await withDb(async ({ a: client, ha, hb, sql }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srv-'));
    try {
      const id = Number((await sql`INSERT INTO conflicts (store_id, op_id, reason, op, t, status) VALUES ('S1', 'op-c0001', 'سبب', '{}', 1, 'open') RETURNING id`)[0].id);
      const slow = heldAfter(client, /^UPDATE conflicts SET status='resolved'/);
      const [appA, appB] = apps([slow.h, hb], dir), token = await owner(ha, appB, dir);
      const first = call(appA, 'POST', '/conflicts/resolve', { token, body: { id, note: 'أ' } });
      await slow.reached;
      const second = call(appB, 'POST', '/conflicts/resolve', { token, body: { id, note: 'ب' } });
      assert.equal(await pendingAfter(second, 400), 'pending', 'the second resolution must wait for the store lock');
      slow.release();
      const rs = await Promise.all([first, second]);
      assert.deepEqual(rs[0], { status: 200, body: { ok: true } });
      assert.equal(rs[1].status, 400); assert.equal(rs[1].body.message, 'تعارض غير موجود');
      assert.equal(await count(sql, "SELECT COUNT(*) n FROM audit WHERE store_id='S1' AND type='حل تعارض'"), 1);
      assert.equal((await sql`SELECT note FROM conflicts WHERE id=${id}`)[0].note, 'أ');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

test('a payment submission and its audit line are one transaction: a failed audit write rolls the submission back', async () => {
  await withDb(async ({ ha, sql }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srv-'));
    try {
      await sql`INSERT INTO plans (id, code, name, internal, features, created_at) VALUES ('PT', 'trial', 'تجربة', 1, '{}', 1), ('PP', 'pro', 'احترافية', 0, '{}', 1)`;
      await sql`DELETE FROM subscriptions WHERE store_id='S1'`; await B.startTrial(ha, 'S1', {}); // S1 is a partner in withDb, and a partner pays nothing
      await sql`INSERT INTO plan_prices (plan_id, period, price_iqd, active, version, created_at) VALUES ('PP', 'month', 50000, 1, 1, 1)`;
      await sql`INSERT INTO payment_methods (id, kind, label, active, created_at) VALUES ('M1', 'zaincash', 'زين كاش', 1, 1)`;
      const [app] = apps([ha], dir), token = await owner(ha, app, dir);
      const o = await call(app, 'POST', '/payments/orders', { token, body: { kind: 'subscribe', plan_id: 'PP', period: 'month' } });
      assert.equal(o.status, 200, JSON.stringify(o.body));
      await sql.unsafe(`CREATE FUNCTION no_sub_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type='اشتراك' THEN RAISE EXCEPTION 'forced audit failure'; END IF; RETURN NEW; END $$`);
      await sql.unsafe('CREATE TRIGGER no_sub_audit BEFORE INSERT ON audit FOR EACH ROW EXECUTE FUNCTION no_sub_audit()');
      const body = { order_id: o.body.order.id, method_id: 'M1', reference_no: 'REF-0001', paid_at: Date.now(), amount: o.body.order.amount_iqd, ack_refund_policy: true, proof: { data: PNG } };
      const r = await call(app, 'POST', '/payments/orders/submit', { token, body });
      assert.equal(r.status, 500, JSON.stringify(r.body));
      assert.equal(await count(sql, 'SELECT COUNT(*) n FROM payment_submissions'), 0, 'the submission was rolled back with its audit line');
      assert.equal((await sql`SELECT status FROM payment_orders WHERE id=${o.body.order.id}`)[0].status, 'pending');
      await sql.unsafe('DROP TRIGGER no_sub_audit ON audit');
      const ok = await call(app, 'POST', '/payments/orders/submit', { token, body });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal(await count(sql, "SELECT COUNT(*) n FROM audit WHERE store_id='S1' AND type='اشتراك'"), 1);
      assert.equal((await O.verifyAudit(ha, 'S1')).ok, true);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

test('two parallel backups on SQLite: one file, both callers get its path', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-'));
  const { open } = require('../db');
  const db = await open(path.join(dir, 'src.db'));
  try {
    const out = path.join(dir, 'backups');
    const rs = await Promise.allSettled([backup(db, out), backup(db, out), backup(db, out)]);
    assert.deepEqual(rs.map((r) => r.status), ['fulfilled', 'fulfilled', 'fulfilled'], JSON.stringify(rs.map((r) => r.reason && r.reason.message)));
    assert.equal(new Set(rs.map((r) => r.value)).size, 1);
    assert.deepEqual(fs.readdirSync(out).filter((x) => x.endsWith('.db')).length, 1);
    assert.equal(await backup(db, out), rs[0].value, 'a later backup on the same day reuses the file');
  } finally { if (typeof db.close === 'function') db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the store lock is the first statement of the transactions of /legal/accept, /conflicts/resolve and the submission', async () => {
  await withDb(async ({ a: client, ha, sql }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srv-'));
    try {
      await publish(sql, 'terms');
      await sql`INSERT INTO plans (id, code, name, internal, features, created_at) VALUES ('PT', 'trial', 'تجربة', 1, '{}', 1), ('PP', 'pro', 'احترافية', 0, '{}', 1)`;
      await sql`DELETE FROM subscriptions WHERE store_id='S1'`; await B.startTrial(ha, 'S1', {}); // S1 is a partner in withDb, and a partner pays nothing
      await sql`INSERT INTO plan_prices (plan_id, period, price_iqd, active, version, created_at) VALUES ('PP', 'month', 50000, 1, 1, 1)`;
      await sql`INSERT INTO payment_methods (id, kind, label, active, created_at) VALUES ('M1', 'zaincash', 'زين كاش', 1, 1)`;
      const cid = Number((await sql`INSERT INTO conflicts (store_id, op_id, reason, op, t, status) VALUES ('S1', 'op-c0002', 'سبب', '{}', 1, 'open') RETURNING id`)[0].id);
      const token = await owner(ha, createApp(ha, { uploadDir: dir }), dir);
      const firsts = [];
      const h = {}, root = Object.create(client);
      root.tx = (fn) => client.tx((t) => { // top-level transactions that write: their first statement must be the lock
        const w = Object.create(t);
        let first = true;
        for (const m of ['one', 'all', 'run']) w[m] = async (q, p) => { if (first) { first = false; firsts.push(q); } return t[m](q, p); };
        w.tx = (g) => { first = false; return t.tx(g); };
        return fn(w);
      });
      bindClient(h, root);
      const app = createApp(h, { uploadDir: dir, archiveDir: dir });
      assert.equal((await call(app, 'POST', '/legal/accept', { token, body: { docs: [{ kind: 'terms', version: 1 }] } })).status, 200);
      assert.equal((await call(app, 'POST', '/conflicts/resolve', { token, body: { id: cid } })).status, 200);
      const o = await call(app, 'POST', '/payments/orders', { token, body: { kind: 'subscribe', plan_id: 'PP', period: 'month' } });
      const s = await call(app, 'POST', '/payments/orders/submit', { token, body: { order_id: o.body.order.id, method_id: 'M1', reference_no: 'REF-0002', paid_at: Date.now(), amount: o.body.order.amount_iqd, ack_refund_policy: true, proof: { data: PNG } } });
      assert.equal(s.status, 200, JSON.stringify(s.body));
      assert.ok(firsts.length >= 5, 'transactions recorded: ' + firsts.length);
      for (const q of firsts) assert.equal(q, LOCK_SQL.postgres);
      assert.equal(await count(sql, "SELECT COUNT(*) n FROM audit WHERE store_id='S1' AND type='اشتراك'"), 1);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
