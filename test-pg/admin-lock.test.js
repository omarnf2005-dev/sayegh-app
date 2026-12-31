'use strict';
// M1.2b step 3b, PR 11: admin.js under the per-store write lock (decision 23) for the store routes, and row locks with guards for
// the platform writes (ح2-1, ح2-2), on a real PostgreSQL 16 server with the migrated baseline. Separate from `npm test` (the 412
// stay untouched). Needs DATABASE_URL. Helpers in ./lib/ops-pg.js. The admin handler runs as is through handles bound to two
// adapter clients (two "servers"); the HTTP layer is a fake request and response. What it proves:
//  1. two parallel publications of two drafts of one kind: the second waits for the kind's rows, and one document stays published;
//  2. two parallel publications of the same draft: one publishes it, the other is rejected IMMUTABLE (the guard);
//  3. two parallel plans with the same code: one is created, the other gets 409 EXISTS, not 500;
//  4. two parallel first drafts of a kind with no rows: one is created, the other gets 409 EXISTS, not 500;
//  5. two parallel price edits of one plan: the second waits for the plan's row, and the versions are consecutive with no repeat;
//  6. two parallel extensions of one store: the second waits for the store lock, and its `before` in the platform audit is the
//     first one's `after` (before and the change are one locked transaction);
//  7. the store lock is the first statement of the transactions of /meta, /extend, /trial, /plan and /suspend.
// Mutations checked by hand for this PR are listed in its description.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const { bindClient } = require('../lib/db/client-of.ts');
const { LOCK_SQL } = require('../lib/db/store-lock.ts');
const { gate, pendingAfter, withDb, wrapClient, count } = require('./lib/ops-pg.js');

let savedEnv;
before(() => { savedEnv = process.env.JWT_SECRET; process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = savedEnv; });
const A = require('../admin');

// One fake HTTP exchange with the admin handler: returns { status, body }.
async function call(h, method, p, { token, body } = {}) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = { method, headers: token ? { authorization: 'Bearer ' + token } : {}, socket: { remoteAddress: '127.0.0.1' }, async *[Symbol.asyncIterator]() { if (raw) yield Buffer.from(raw); } };
  let status, out;
  const res = { writeHead(s) { status = s; }, end(b) { out = b; } };
  assert.equal(await A.handler(h, { uploadDir: os.tmpdir() })(req, res, new URL('http://local' + p)), true);
  return { status, body: JSON.parse(out) };
}
async function admin(ha) {
  const a = await A.createAdmin(ha, { name: 'مدير المنصة', password: 'admin-pass-123', role: 'owner' });
  return A.makeToken(a, Date.now());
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
  return { h, reached: within(reached.p, 'the held statement ' + re), release: release.open };
}
// A promise that fails after 10 s instead of hanging when the statement it waits for never runs.
const within = (p, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('never reached: ' + label)), 10e3).unref())]);
async function draft(sql, kind, version) {
  const id = crypto.randomUUID();
  await sql`INSERT INTO legal_documents (id, kind, version, title, body, status, requires_reacceptance, created_by, created_at) VALUES (${id}, ${kind}, ${version}, 'شروط', 'نص الشروط والأحكام للمتجر', 'draft', 0, 'م', 1)`;
  return id;
}
const KIND_ROWS = /^SELECT id FROM legal_documents WHERE kind=\? ORDER BY id FOR UPDATE$/;

test('two parallel publications of two drafts of one kind from two servers: the second waits, one document stays published', async () => {
  await withDb(async ({ a: client, ha, hb, sql }) => {
    const token = await admin(ha), d1 = await draft(sql, 'terms', 1), d2 = await draft(sql, 'terms', 2);
    const slow = heldAfter(client, KIND_ROWS);
    const first = call(slow.h, 'POST', `/admin/api/legal/${d1}/publish`, { token });
    await slow.reached;
    const second = call(hb, 'POST', `/admin/api/legal/${d2}/publish`, { token });
    assert.equal(await pendingAfter(second, 400), 'pending', 'the second publication must wait for the kind\'s rows');
    slow.release();
    for (const r of await Promise.all([first, second])) assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual((await sql`SELECT version, status FROM legal_documents WHERE kind='terms' ORDER BY version`).map((r) => [r.version, r.status]), [[1, 'archived'], [2, 'published']]);
  });
});

test('two parallel publications of the same draft: one publishes it, the other is rejected IMMUTABLE', async () => {
  await withDb(async ({ a: client, ha, hb, sql }) => {
    const token = await admin(ha), d1 = await draft(sql, 'terms', 1);
    const slow = heldAfter(client, KIND_ROWS);
    const first = call(slow.h, 'POST', `/admin/api/legal/${d1}/publish`, { token });
    await slow.reached; // both read the draft before either publishes
    const second = call(hb, 'POST', `/admin/api/legal/${d1}/publish`, { token });
    assert.equal(await pendingAfter(second, 400), 'pending');
    slow.release();
    const rs = await Promise.all([first, second]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 400]);
    assert.equal(rs.find((r) => r.status === 400).body.error, 'IMMUTABLE');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM legal_documents WHERE kind='terms' AND status='published'"), 1);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM platform_audit WHERE action='legal.publish'"), 1);
  });
});

test('two parallel plans with the same code from two servers: one is created, the other gets 409 EXISTS', async () => {
  await withDb(async ({ a: client, ha, hb, sql }) => {
    const token = await admin(ha), body = { code: 'gold-plus', name: 'ذهبية', prices: { month: 25000 } };
    const slow = heldAfter(client, /^INSERT INTO plans/);
    const first = call(slow.h, 'POST', '/admin/api/plans', { token, body });
    await slow.reached; // the first inserted the code and has not committed yet; the second's check still finds nothing
    const second = call(hb, 'POST', '/admin/api/plans', { token, body });
    assert.equal(await pendingAfter(second, 400), 'pending', 'the second insert waits on the unique code');
    slow.release();
    const rs = await Promise.all([first, second]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409], JSON.stringify(rs.map((r) => r.body)));
    assert.deepEqual(rs.find((r) => r.status === 409).body, { error: 'EXISTS', message: 'رمز الباقة مستخدم', key: 'admin.plan_code_taken' }); // L.11: with the message key
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM plans WHERE code='gold-plus'"), 1);
  });
});

test('two parallel first drafts of a kind with no rows: one is created, the other gets 409 EXISTS', async () => {
  await withDb(async ({ a: ca, b: cb, ha, sql }) => {
    const token = await admin(ha), body = { kind: 'privacy', title: 'الخصوصية', body: 'نص سياسة الخصوصية للمتجر والمستخدمين' };
    const slowA = heldAfter(ca, /^INSERT INTO legal_documents/), slowB = heldAfter(cb, /^SELECT MAX\(version\) v FROM legal_documents/);
    const first = call(slowA.h, 'POST', '/admin/api/legal', { token, body });
    await slowA.reached; // the first inserted version 1 and has not committed
    const second = call(slowB.h, 'POST', '/admin/api/legal', { token, body });
    await slowB.reached; // the second read MAX(version) (no rows to lock, nothing committed yet: version 1 again)
    slowA.release();
    const ra = await first;
    slowB.release();
    const rs = [ra, await second];
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409], JSON.stringify(rs.map((r) => r.body)));
    assert.equal(rs.find((r) => r.status === 409).body.error, 'EXISTS');
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM legal_documents WHERE kind='privacy'"), 1);
  });
});

test('two parallel price edits of one plan from two servers: the second waits, versions consecutive and unrepeated', async () => {
  await withDb(async ({ a: client, ha, hb, sql }) => {
    const token = await admin(ha);
    const created = await call(hb, 'POST', '/admin/api/plans', { token, body: { code: 'silver', name: 'فضية', prices: { month: 10000 } } });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = created.body.plan.id;
    const slow = heldAfter(client, /^SELECT id FROM plans WHERE id=\? ORDER BY id FOR UPDATE$/);
    const first = call(slow.h, 'POST', `/admin/api/plans/${id}`, { token, body: { prices: { month: 11000 } } });
    await slow.reached;
    const second = call(hb, 'POST', `/admin/api/plans/${id}`, { token, body: { prices: { month: 12000 } } });
    assert.equal(await pendingAfter(second, 400), 'pending', 'the second edit must wait for the plan\'s row');
    slow.release();
    for (const r of await Promise.all([first, second])) assert.equal(r.status, 200, JSON.stringify(r.body));
    const rows = await sql`SELECT version, price_iqd FROM plan_prices WHERE plan_id=${id} AND period='month' ORDER BY version, id`;
    assert.deepEqual(rows.map((r) => [r.version, Number(r.price_iqd)]), [[1, 10000], [2, 11000], [3, 12000]]);
  });
});

test('two parallel extensions of one store from two servers: the second waits, and its before is the first one\'s after', async () => {
  await withDb(async ({ a: client, ha, hb, sql }) => {
    const token = await admin(ha);
    await sql`UPDATE subscriptions SET kind='trial', trial_ends_at=${Date.now() + 3 * 864e5} WHERE store_id='S1'`;
    const slow = heldAfter(client, /^SELECT \* FROM subscriptions WHERE store_id=\?$/);
    const body = { days: 10, reason: 'تمديد للاختبار' };
    const first = call(slow.h, 'POST', '/admin/api/subscribers/S1/extend', { token, body });
    await slow.reached; // the first read before and has not extended yet
    const second = call(hb, 'POST', '/admin/api/subscribers/S1/extend', { token, body });
    assert.equal(await pendingAfter(second, 400), 'pending', 'the second extension must wait for the store lock');
    slow.release();
    const rs = await Promise.all([first, second]);
    for (const r of rs) assert.equal(r.status, 200, JSON.stringify(r.body));
    const audits = (await sql`SELECT before, after FROM platform_audit WHERE action='subscription.extend' ORDER BY id`).map((r) => [JSON.parse(r.before), JSON.parse(r.after)]);
    assert.equal(audits.length, 2);
    assert.equal(audits[1][0].trial_ends_at, audits[0][1].trial_ends_at, 'the second before is the first after');
    assert.equal(audits[1][1].trial_ends_at - audits[0][1].trial_ends_at, 10 * 864e5);
  });
});

test('the store lock is the first statement of the transactions of /meta, /extend, /trial, /plan and /suspend', async () => {
  await withDb(async ({ a: client, ha, sql }) => {
    const token = await admin(ha);
    await sql`UPDATE subscriptions SET kind='trial', trial_ends_at=${Date.now() + 3 * 864e5} WHERE store_id='S1'`;
    const firsts = [];
    const h = {}, root = Object.create(client);
    root.tx = (fn) => client.tx((t) => {
      const w = Object.create(t);
      let first = true;
      for (const m of ['one', 'all', 'run']) w[m] = async (q, p) => { if (first) { first = false; firsts.push(q); } return t[m](q, p); };
      w.tx = (g) => { first = false; return t.tx(g); };
      return fn(w);
    });
    bindClient(h, root);
    const reason = 'سبب الاختبار';
    for (const [p, body] of [['meta', { tags: ['ذهب'] }], ['extend', { days: 5, reason }], ['trial', { days: 20, reason }], ['plan', { plan_id: 'P0', reason, force: true }], ['suspend', { on: true, reason }]]) {
      const r = await call(h, 'POST', `/admin/api/subscribers/S1/${p}`, { token, body });
      assert.equal(r.status, 200, p + ': ' + JSON.stringify(r.body));
    }
    assert.equal(firsts.length, 5, 'one transaction per route');
    for (const q of firsts) assert.equal(q, LOCK_SQL.postgres);
  });
});
