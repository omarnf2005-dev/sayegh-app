'use strict';
// P5-S2.3 (docs/migration-plan.md «P5-S2: PR plan»; phase-5.md item 3): «آخر دخول» and the store health score of
// lib/domain/health.ts, with a fixed clock. What it proves:
//  1. each signal's score at its bounds (0 and 100, the 30-day recency, the targets, the conflicts, the grace days left), and the
//     weighted score rounded half up;
//  2. the weights are the setting health_weights: the six signals alone, integers from 0 to 100, summing to 100;
//  3. users.last_login_at is written on a successful password sign-in, a Google sign-in and a new Google store, and not on a
//     failed one, under the store's lock;
//  4. the score per store with its six components (value, score, weight, points), from 0 to 100: a busy healthy store, an idle
//     suspended one, a store in grace, and a new weight set changing the score;
//  5. on PostgreSQL as dhahab_app under RLS: the sign-in stamp and the score through the DEFINER functions.
// SQLite in memory, and one case on PostgreSQL (needs DATABASE_URL); run with test:pg (separate from the 412).
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const dbjs = require('../db.js');
const B = require('../billing');
const users = require('../lib/domain/users.ts');
const Hm = require('../lib/domain/health.ts');

const DAY = 86400e3, NOW = Date.UTC(2026, 11, 20, 9);
let db, PRO;
before(async () => { db = await dbjs.open(':memory:'); PRO = (await B.getPlanByCode(db, 'pro')).id; });

const mkStore = (id, sub = {}) => {
  db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,1)').run(id, 'محل ' + id);
  db.prepare("INSERT INTO users(id,store_id,name,role,salt,hash,active) VALUES(?,?,'م','owner','s','h',1)").run('u-' + id, id);
  db.prepare("INSERT INTO branches(id,store_id,name) VALUES('main',?,'الرئيسي')").run(id);
  const s = { plan_id: PRO, kind: 'paid', period: 'month', price_snapshot: '{}', period_end: NOW + 10 * DAY, grace_ends_at: NOW + 17 * DAY, suspended: 0, ...sub };
  db.prepare('INSERT INTO subscriptions(store_id,plan_id,kind,period,price_snapshot,period_end,grace_ends_at,suspended,started_at,last_status,updated_at) VALUES(?,?,?,?,?,?,?,?,1,?,1)')
    .run(id, s.plan_id, s.kind, s.period, s.price_snapshot, s.period_end, s.grace_ends_at, s.suspended, 'active');
};
const audit = (id, t) => db.prepare("INSERT INTO audit(store_id,t,type,user,det,prev,hash) VALUES(?,?,'x','م','d','p','h')").run(id, t);
const invoices = (id, n, t) => { for (let i = 0; i < n; i++) db.prepare("INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received) VALUES(?,?,?,'sale',?,'م','[]',0,'cash',1)").run(`${id}-inv${i}`, id, 'N' + i, t); };
const items = (id, n, t) => { for (let i = 0; i < n; i++) db.prepare("INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES(?,?,'قطعة',1,21,'عراقي',?)").run(`${id}-it${i}`, id, t); };
const conflicts = (id, n) => { for (let i = 0; i < n; i++) db.prepare("INSERT INTO conflicts(store_id,op_id,reason,op,status,t) VALUES(?,?,'r','{}','open',1)").run(id, 'op' + i); };
const login = (id, t) => db.prepare('UPDATE users SET last_login_at=? WHERE store_id=?').run(t, id);
const of = (rows, id) => rows.find((r) => r.store_id === id);

test('each signal at its bounds, and the weighted score rounded half up', () => {
  assert.deepEqual([0, 1, 15, 29, 30, 400].map((d) => Hm.recencyScore(NOW - d * DAY, NOW)), [100, 97, 50, 4, 0, 0]);
  assert.equal(Hm.recencyScore(NOW - DAY + 1, NOW), 100, 'within the first day');
  assert.deepEqual([Hm.recencyScore(null, NOW), Hm.recencyScore(NOW + DAY, NOW)], [0, 100], 'no time at all, and a clock ahead');
  assert.deepEqual([0, 1, 59, 60, 500].map((n) => Hm.countScore(n, 60)), [0, 1, 98, 100, 100]);
  assert.deepEqual([0, 1, 4, 5, 9].map(Hm.syncScore), [100, 80, 20, 0, 0]);
  assert.deepEqual([['active', null], ['trial', 1], ['cancelled_pending', 3], ['grace', 7], ['grace', 4], ['grace', 6], ['grace', 0], ['readonly', null], ['expired', null], ['suspended', null], ['none', null]].map(([s, d]) => Hm.paymentScore(s, d, 7)),
    [100, 100, 100, 100, 57, 85, 0, 0, 0, 0, 0], '6 of 7 days: 85.7 → 85, rounded down');
  const W = B.DEFAULTS.health_weights;
  assert.equal(Object.values(W).reduce((a, b) => a + b, 0), 100);
  const all = (v) => Object.fromEntries(Hm.SIGNALS.map((k) => [k, v]));
  assert.deepEqual([Hm.weighted(all(100), W), Hm.weighted(all(0), W)], [100, 0]);
  // 20·50 + 20·50 + 25·51 + 10·0 + 10·0 + 15·0 = 3275 → 32.75 → 33; and 3250 → 32.5 → 33 (half up), 3249 → 32
  assert.equal(Hm.weighted({ login: 50, activity: 50, invoices: 51, inventory: 0, sync: 0, payment: 0 }, W), 33);
  assert.equal(Hm.weighted({ login: 50, activity: 50, invoices: 50, inventory: 0, sync: 0, payment: 0 }, W), 33, '32.5 rounds up');
  assert.equal(Hm.weighted({ login: 0, activity: 0, invoices: 0, inventory: 0, sync: 0, payment: 0 }, { login: 1, activity: 0, invoices: 0, inventory: 0, sync: 0, payment: 99 }), 0);
});

test('the weights: the six signals alone, integers from 0 to 100, summing to 100', async () => {
  const bad = async (v) => assert.rejects(B.setSettings(db, { health_weights: v }), (e) => e.code === 'BAD_SETTING', JSON.stringify(v));
  const W = B.DEFAULTS.health_weights;
  for (const v of [null, [], 5, { ...W, extra: 0 }, { ...W, login: undefined }, { ...W, login: 21 }, { ...W, login: 19.5, activity: 20.5 }, { ...W, login: -1, activity: 41 }, { ...W, login: '20' }, { login: 100 }]) await bad(v);
  const mine = { login: 0, activity: 0, invoices: 100, inventory: 0, sync: 0, payment: 0 };
  assert.deepEqual((await B.setSettings(db, { health_weights: mine })).health_weights, mine);
  await B.setSettings(db, { health_weights: W });
  assert.deepEqual((await B.getSettings(db)).health_weights, W);
});

test('users.last_login_at on a password, a Google and a new Google sign-in, not on a failed one', async () => {
  const reg = await users.register(db, { store_name: 'متجر الدخول', name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1', accept_legal: true });
  const stamp = () => db.prepare("SELECT last_login_at t FROM users WHERE store_id=? AND role='owner'").get(reg.store_id).t;
  assert.equal(stamp(), null, 'registering is not a sign-in');
  const fails = new Map();
  await assert.rejects(users.login(db, fails, { store_id: reg.store_id, name: 'المالك', password: 'wrong-pass-1' }));
  assert.equal(stamp(), null, 'a failed sign-in writes nothing');
  await users.mkUser(db, reg.store_id, 'بائع', 'seller', 'seller-pass-1');
  const t0 = Date.now();
  await users.login(db, fails, { store_id: reg.store_id, name: 'المالك', password: 'owner-pass-1' });
  const t1 = stamp(); assert.ok(t1 >= t0 && t1 <= Date.now(), 'the time of the sign-in');
  assert.equal(db.prepare("SELECT last_login_at t FROM users WHERE store_id=? AND role='seller'").get(reg.store_id).t, null, 'the user who signed in, not the others of the store');
  db.prepare("UPDATE users SET google_sub='g-1', last_login_at=1 WHERE store_id=? AND role='owner'").run(reg.store_id);
  await users.googleLogin(db, 'g-1', reg.store_id);
  assert.ok(stamp() >= t1, 'a Google sign-in');
  const g = await users.googleRegister(db, { sub: 'g-2', email: 'owner2@example.com', name: 'مالك جوجل' }, 'متجر جوجل', { accept_legal: true });
  assert.ok(db.prepare('SELECT last_login_at t FROM users WHERE id=?').get(g.user.id).t >= t1, 'a new Google store signs in');
});

test('the score per store with its six components, from 0 to 100', async () => {
  mkStore('H1'); login('H1', NOW - 2 * 3600e3); audit('H1', NOW - 1000); invoices('H1', 60, NOW - DAY); items('H1', 25, NOW - 5 * DAY);
  db.prepare("INSERT INTO conflicts(store_id,op_id,reason,op,status,t) VALUES('H1','done','r','{}','resolved',1)").run(); // a resolved conflict does not count
  mkStore('H2', { suspended: 1 }); conflicts('H2', 5); items('H2', 3, NOW - 31 * DAY); invoices('H2', 4, NOW - 31 * DAY);
  mkStore('H3', { period_end: NOW - 3 * DAY, grace_ends_at: NOW + 4 * DAY }); login('H3', NOW - 15 * DAY); audit('H3', NOW - 6 * DAY); invoices('H3', 30, NOW - 2 * DAY); items('H3', 10, NOW - DAY); conflicts('H3', 1);
  const rows = await Hm.healthScores(db, NOW);
  const h1 = of(rows, 'H1');
  assert.equal(h1.score, 100);
  assert.deepEqual(h1.components.map((c) => [c.key, c.score, c.weight]), [['login', 100, 20], ['activity', 100, 20], ['invoices', 100, 25], ['inventory', 100, 10], ['sync', 100, 10], ['payment', 100, 15]]);
  assert.deepEqual([h1.last_login_at, h1.last_activity], [NOW - 2 * 3600e3, NOW - 1000], '«آخر دخول» and «آخر نشاط» side by side');
  const h2 = of(rows, 'H2');
  assert.deepEqual([h2.status, h2.score], ['suspended', 0], 'outside the 30 days, five conflicts, suspended');
  assert.deepEqual(h2.components.map((c) => [c.key, c.value, c.score]), [['login', null, 0], ['activity', null, 0], ['invoices', 0, 0], ['inventory', 0, 0], ['sync', 5, 0], ['payment', 'suspended', 0]]);
  const h3 = of(rows, 'H3');
  // login 15 days → 50, activity 6 days → 80, invoices 30 → 50, inventory 10 → 50, sync 1 → 80, payment grace 4 of 7 days → 57
  assert.deepEqual(h3.components.map((c) => c.score), [50, 80, 50, 50, 80, 57]);
  // 20·50 + 20·80 + 25·50 + 10·50 + 10·80 + 15·57 = 1000 + 1600 + 1250 + 500 + 800 + 855 = 6005 → 60.05 → 60
  assert.equal(h3.score, 60);
  assert.deepEqual(h3.components.map((c) => c.points), [10, 16, 12.5, 5, 8, 8.55]);
  await B.setSettings(db, { health_weights: { login: 0, activity: 0, invoices: 0, inventory: 0, sync: 0, payment: 100 } });
  assert.equal(of(await Hm.healthScores(db, NOW), 'H3').score, 57, 'the weights change the score');
  await B.setSettings(db, { health_weights: B.DEFAULTS.health_weights });
  for (const r of rows) assert.ok(Number.isInteger(r.score) && r.score >= 0 && r.score <= 100, r.store_id);
});

const PG = !!process.env.DATABASE_URL;
test('on PostgreSQL as dhahab_app under RLS: the sign-in stamp and the score through the DEFINER functions', { skip: !PG && 'DATABASE_URL' }, async () => {
  const { withDb } = require('./lib/ops-pg.js');
  const { bindClient } = require('../lib/db/client-of.ts');
  const { withStore } = require('../lib/db/store-context.ts');
  const U = require('../users');
  await withDb(async ({ client, ha, sql }) => {
    await withStore('S1', () => U.mkUser(ha, 'S1', 'مالك', 'owner', 'owner-pass-1'));
    const h = {}; bindClient(h, client({ connection: { role: 'dhahab_app' } }));
    await users.login(h, new Map(), { store_id: 'S1', name: 'مالك', password: 'owner-pass-1' });
    assert.ok(Number((await sql`SELECT last_login_at FROM users WHERE store_id='S1'`)[0].last_login_at) > 0, 'stamped as dhahab_app under the store lock');
    await sql`UPDATE items SET updated_at=${Date.now()} WHERE store_id='S2' AND id IN ('i1','i2')`;
    await sql`INSERT INTO conflicts (store_id, op_id, reason, op, status, t) VALUES ('S2', 'o1', 'r', '{}', 'open', 1), ('S2', 'o2', 'r', '{}', 'resolved', 1)`;
    const rows = await Hm.healthScores(h, Date.now());
    const s1 = of(rows, 'S1'), s2 = of(rows, 'S2');
    assert.equal(s1.components.find((c) => c.key === 'login').score, 100);
    assert.equal(s2.components.find((c) => c.key === 'login').value, null);
    assert.deepEqual(s2.components.filter((c) => ['inventory', 'sync'].includes(c.key)).map((c) => [c.value, c.score]), [[2, 10], [1, 80]]);
  });
});
