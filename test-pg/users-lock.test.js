'use strict';
// M1.2b step 3b, PR 7: account operations of users.js under the per-store write lock (decision 23), on a real PostgreSQL 16
// server with the migrated baseline. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL. Helpers in
// ./lib/ops-pg.js. Production code runs as is through handles bound to two adapter clients (two "servers"). What it proves:
//  1. two parallel user additions at the plan's user limit: one is added, the other gets LIMIT_USERS (the limit is checked
//     inside the locked insert transaction);
//  2. two parallel activations of inactive users at the limit: one is activated, the other gets LIMIT_USERS;
//  3. two parallel Google links of one Google account to two users of the store: one link, the other EXISTS (there is no
//     UNIQUE constraint on google_sub, so only the lock prevents both);
//  4. parallel account operations of one store keep the audit hash chain valid;
//  5. the store lock is the first statement of each account operation's transaction.
// Mutations checked by hand for this PR are listed in its description.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { bindClient } = require('../lib/db/client-of.ts');
const { LOCK_SQL } = require('../lib/db/store-lock.ts');
const O = require('../ops');
const U = require('../users');
const { withStore } = require('../lib/db/store-context.ts'); // batch 4 PR 4.3: setup writes of S1 run in its store context
const { gate, pendingAfter, withDb, wrapClient, count } = require('./lib/ops-pg.js');

const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));
const codes = (rs) => rs.map((r) => (r.ok ? 'OK' : r.e.code)).sort();
const PW = 'owner-pass-1';

// Store S1 on a plan with a limit of `max` active users, with an owner (password PW) and the main branch.
async function prep(sql, ha, max) {
  await sql`INSERT INTO plans (id, code, name, max_users, features, created_at) VALUES ('PL', 'limited', 'محدودة', ${max}, '{}', 1)`;
  await sql`UPDATE subscriptions SET plan_id='PL' WHERE store_id='S1'`;
  const owner = await withStore('S1', () => U.mkUser(ha, 'S1', 'المالك', 'owner', PW));
  return { store_id: 'S1', id: owner.id, name: 'المالك', role: 'owner' };
}
const seller = (name) => ({ name, role: 'seller', password: 'seller-pass-1' });
// A handle on `client` whose transactions hold right after they counted the store's active users (the limit check), until
// `release` opens: the second server's call then runs while the first one has checked the limit but not yet written.
function heldAfterLimitCheck(client) {
  const counted = gate(), release = gate();
  const h = {};
  bindClient(h, wrapClient(client, (t) => {
    const one = t.one;
    t.one = async (q, p) => { const r = await one.call(t, q, p); if (/^SELECT COUNT\(\*\) c FROM users WHERE store_id=\? AND active=1$/.test(q)) { counted.open(); await release.p; } return r; };
    return t;
  }));
  return { h, counted: counted.p, release: release.open };
}

test('two parallel user additions at the user limit from two servers: one added, the other LIMIT_USERS', async () => {
  await withDb(async ({ a: client, hb, ha, sql }) => {
    const a = await prep(sql, ha, 2);
    const slow = heldAfterLimitCheck(client);
    const first = settle(U.insertUser(slow.h, a, seller('سارة'), 'main'));
    await slow.counted;
    const second = settle(U.insertUser(hb, a, seller('علي'), 'main'));
    assert.equal(await pendingAfter(second, 400), 'pending', 'the second addition must wait for the store lock');
    slow.release();
    assert.deepEqual(codes(await Promise.all([first, second])), ['LIMIT_USERS', 'OK']);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM users WHERE store_id='S1' AND active=1"), 2);
    assert.equal((await O.verifyAudit(ha, 'S1')).ok, true);
  });
});

test('two parallel activations at the user limit from two servers: one activated, the other LIMIT_USERS', async () => {
  await withDb(async ({ a: client, ha, hb, sql }) => {
    const a = await prep(sql, ha, 2);
    const x = await withStore('S1', () => U.mkUser(ha, 'S1', 'سارة', 'seller', 'seller-pass-1')), y = await withStore('S1', () => U.mkUser(ha, 'S1', 'علي', 'seller', 'seller-pass-1'));
    await sql`UPDATE users SET active=0 WHERE id IN (${x.id}, ${y.id})`;
    const slow = heldAfterLimitCheck(client);
    const first = settle(U.updateUser(slow.h, a, { id: x.id, active: true }));
    await slow.counted;
    const second = settle(U.updateUser(hb, a, { id: y.id, active: true }));
    assert.equal(await pendingAfter(second, 400), 'pending', 'the second activation must wait for the store lock');
    slow.release();
    assert.deepEqual(codes(await Promise.all([first, second])), ['LIMIT_USERS', 'OK']);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM users WHERE store_id='S1' AND active=1"), 2);
  });
});

test('two parallel Google links of one Google account to two users: one link, the other EXISTS', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    const a = await prep(sql, ha, 10);
    const x = await withStore('S1', () => U.mkUser(ha, 'S1', 'سارة', 'seller', 'seller-pass-1'));
    const g = { sub: 'google-sub-1', email: 'shop@example.com' };
    const rs = await Promise.all([settle(U.googleLink(ha, a, g, { password: PW })), settle(U.googleLink(hb, { store_id: 'S1', id: x.id, name: 'سارة' }, g, { password: 'seller-pass-1' }))]); // H3: الربط بكلمة المرور
    assert.deepEqual(codes(rs), ['EXISTS', 'OK']);
    assert.equal(await count(sql, "SELECT COUNT(*) n FROM users WHERE store_id='S1' AND google_sub='google-sub-1'"), 1);
    assert.equal((await O.verifyAudit(ha, 'S1')).ok, true);
  });
});

test('parallel account operations of one store from two servers keep the audit hash chain valid', async () => {
  await withDb(async ({ ha, hb, sql }) => {
    const a = await prep(sql, ha, null);
    const fails = new Map();
    const jobs = [];
    for (let i = 0; i < 6; i++) jobs.push(U.insertUser(i % 2 ? ha : hb, a, seller('بائع ' + i), 'main'));
    jobs.push(U.changePassword(ha, fails, a, { old: PW, new: 'owner-pass-2' }));
    await Promise.all(jobs);
    const users = await sql`SELECT id FROM users WHERE store_id='S1' AND role='seller' ORDER BY id`;
    await Promise.all(users.map((u, i) => U.updateUser(i % 2 ? ha : hb, a, { id: u.id, totp_reset: true, password: 'reset-pass-' + i })));
    const v = await O.verifyAudit(ha, 'S1');
    assert.equal(v.ok, true);
    assert.equal(v.count, 6 + 1 + 6 * 2);
  });
});

test('account operations: the store lock is the first statement of each transaction', async () => {
  await withDb(async ({ a: client, ha, sql }) => {
    const a = await prep(sql, ha, null);
    const seen = [];
    const h = {};
    bindClient(h, wrapClient(client, (t) => {
      for (const m of ['one', 'all', 'run', 'query']) { const f = t[m]; t[m] = (q, p) => { seen.push(q); return f.call(t, q, p); }; }
      return t;
    }));
    const fails = new Map();
    const firsts = {};
    const step = async (name, fn) => { seen.length = 0; await fn(); firsts[name] = seen[0]; };
    let x;
    await step('insertUser', async () => { x = await U.insertUser(h, a, seller('سارة'), 'main'); });
    await step('updateUser.active', () => U.updateUser(h, a, { id: x.id, active: false }));
    await step('updateUser.totp_reset', () => U.updateUser(h, a, { id: x.id, totp_reset: true }));
    await step('updateUser.password', () => U.updateUser(h, a, { id: x.id, password: 'new-pass-123' }));
    await step('googleLink', () => U.googleLink(h, a, { sub: 'g-1', email: 'o@example.com' }, { password: PW }));
    await step('googleUnlink', () => U.googleUnlink(h, a, { password: PW })); // H3
    let setup;
    await step('totpSetup', async () => { setup = await U.totpSetup(h, fails, a, {}); });
    await step('totpEnable', () => U.totpEnable(h, a, { code: U.totp(setup.secret) }));
    await step('totpDisable', () => U.totpDisable(h, fails, a, { password: PW, code: U.totp(setup.secret) }));
    await step('changePassword', () => U.changePassword(h, fails, a, { old: PW, new: 'owner-pass-3' }));
    for (const [k, q] of Object.entries(firsts)) assert.equal(q, LOCK_SQL.postgres, k);
  });
});
