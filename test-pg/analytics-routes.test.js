'use strict';
// P5-S2.4 (docs/migration-plan.md «P5-S2: PR plan»; phase-5.md items 4 and 6): the action lists of lib/domain/actions.ts and the
// routes /admin/api/analytics/* and /admin/api/snapshots/correct, with a fixed clock. What it proves:
//  1. the five action lists at their bounds: at-risk paid (a low score, or in grace), trials ending within 3 days with no open
//     payment order, grace, upgrade candidates at 800 of 1000 of a plan limit, and unpaid orders (pending, not expired);
//  2. every route answers what the domain function answers at the same clock, with the default period (the last 30 Baghdad days
//     to today, the last 12 months), and refuses a bad period, day or list;
//  3. the roles: the three platform roles read every analytics route, the owner alone corrects a snapshot, a store session is
//     refused;
//  4. CSV: a BOM, CRLF lines, the file name per table, and csvCell guarding a cell that starts like a formula;
//  5. the snapshot correction: a new revision, audited with the admin and the request's address, and its refusals;
//  6. on PostgreSQL as dhahab_app under RLS: the lists through the DEFINER functions.
// SQLite in memory for 1 to 5, and one case on PostgreSQL (needs DATABASE_URL); run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const B = require('../billing');
const A = require('../admin');
const Ac = require('../lib/domain/actions.ts');
const Mt = require('../lib/domain/metrics.ts');
const Sn = require('../lib/domain/snapshots.ts');
const Hm = require('../lib/domain/health.ts');

const DAY = 86400e3, NOW = Date.UTC(2026, 11, 20, 9);
const realNow = Date.now;
let db, srv, base, dir, PRO, ownerA, n = 0;

const mkPlan = () => db.prepare("INSERT INTO plans(id,code,name,max_branches,max_users,created_at) VALUES('p-tst','tst','تجريبية الحدود',5,10,1)").run();
const mkStore = (id, sub = {}, name = 'محل ' + id) => {
  db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,1)').run(id, name);
  db.prepare("INSERT INTO users(id,store_id,name,role,salt,hash,active) VALUES(?,?,'م','owner','s','h',1)").run('u-' + id, id);
  db.prepare("INSERT INTO branches(id,store_id,name) VALUES('main',?,'الرئيسي')").run(id);
  const s = { plan_id: PRO, kind: 'paid', period: 'month', trial_ends_at: null, period_end: NOW + 10 * DAY, grace_ends_at: NOW + 17 * DAY, ...sub };
  db.prepare("INSERT INTO subscriptions(store_id,plan_id,kind,period,price_snapshot,trial_ends_at,period_end,grace_ends_at,suspended,started_at,last_status,updated_at) VALUES(?,?,?,?,'{}',?,?,?,0,1,'active',1)")
    .run(id, s.plan_id, s.kind, s.period, s.trial_ends_at, s.period_end, s.grace_ends_at);
};
const trial = (id, ends) => mkStore(id, { kind: 'trial', trial_ends_at: ends, period_end: null, grace_ends_at: null });
const more = (id, branches, users) => {
  for (let i = 1; i < branches; i++) db.prepare("INSERT INTO branches(id,store_id,name) VALUES(?,?,'فرع')").run('b' + i, id);
  for (let i = 1; i < users; i++) db.prepare("INSERT INTO users(id,store_id,name,role,salt,hash,active) VALUES(?,?,?,'seller','s','h',1)").run(`u${i}-${id}`, id, 'ب' + i);
};
const healthy = (id) => {
  db.prepare('UPDATE users SET last_login_at=? WHERE store_id=?').run(NOW - 3600e3, id);
  db.prepare("INSERT INTO audit(store_id,t,type,user,det,prev,hash) VALUES(?,?,'x','م','d','p','h')").run(id, NOW - 1000);
  for (let i = 0; i < 60; i++) db.prepare("INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received) VALUES(?,?,?,'sale',?,'م','[]',0,'cash',1)").run(`${id}-inv${i}`, id, 'N' + i, NOW - DAY);
  for (let i = 0; i < 20; i++) db.prepare("INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES(?,?,'قطعة',1,21,'عراقي',?)").run(`${id}-it${i}`, id, NOW - DAY);
};
const order = (id, store, status, created, expires) => db.prepare("INSERT INTO payment_orders(id,store_id,kind,plan_id,period,amount_iqd,price_snapshot,status,created_at,expires_at,submitted_at) VALUES(?,?,'subscribe',?,'month',25000,'{}',?,?,?,?)")
  .run(id, store, PRO, status, created, expires, status === 'submitted' ? created : null);
const ids = (rows) => rows.map((r) => r.store_id);

const call = async (method, p, { token, body } = {}) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = Buffer.from(await r.arrayBuffer()).toString('utf8'); let j = null; /* the bytes as sent: fetch's text() drops a BOM */ try { j = JSON.parse(text); } catch { /* CSV */ }
  return { s: r.status, j, text, type: r.headers.get('content-type'), disp: r.headers.get('content-disposition') };
};
const own = () => A.makeToken(ownerA, Date.now());
const ok = async (p, token = own()) => { const r = await call('GET', p, { token }); assert.equal(r.s, 200, p + ': ' + r.text.slice(0, 300)); return r; };
const refused = async (method, p, token, body, status, code) => { const r = await call(method, p, { token, body }); assert.equal(r.s, status, method + ' ' + p + ': ' + r.text.slice(0, 300)); if (code) assert.equal(r.j.error, code, r.text); };

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p5s24-'));
  db = await dbjs.open(':memory:');
  PRO = (await B.getPlanByCode(db, 'pro')).id;
  mkPlan();
  // P1 healthy paid; P2 idle paid, named like a formula; G1 in grace, otherwise healthy
  mkStore('P1'); healthy('P1');
  mkStore('P2', {}, '=HYPERLINK("x")');
  mkStore('G1', { period_end: NOW - 2 * DAY, grace_ends_at: NOW + 5 * DAY }); healthy('G1');
  mkStore('PT1', { kind: 'partner', period_end: null, grace_ends_at: null }); // a partner store, active and idle, pays nothing
  // trials: within 3 days with nothing open, with a submitted order, exactly 3 days, 3 days and 1 ms, with only an expired pending order
  trial('T1', NOW + 2 * DAY); trial('T2', NOW + 2 * DAY); trial('T3', NOW + 3 * DAY); trial('T4', NOW + 3 * DAY + 1); trial('T5', NOW + DAY);
  // limits 5 branches and 10 users: 4 branches (800), 8 users (800), 3 and 7 (under), and a readonly store over both
  mkStore('U1', { plan_id: 'p-tst' }); more('U1', 4, 7);
  mkStore('U2', { plan_id: 'p-tst' }); more('U2', 3, 8);
  mkStore('U3', { plan_id: 'p-tst' }); more('U3', 3, 7);
  mkStore('U4', { plan_id: 'p-tst', period_end: NOW - 30 * DAY, grace_ends_at: NOW - 20 * DAY }); more('U4', 5, 10);
  order('O1', 'P1', 'pending', NOW - 2 * DAY, NOW + DAY);
  order('O2', 'P2', 'pending', NOW - 3 * DAY, NOW + 2 * DAY);
  order('O3', 'T5', 'pending', NOW - 5 * DAY, NOW);
  order('O4', 'T2', 'submitted', NOW - DAY, NOW + 6 * DAY);
  srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), googleClientId: '' }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  ownerA = await A.createAdmin(db, { name: 'owner-admin', password: 'admin-pass-12345', role: 'owner' });
  await Sn.takeDailySnapshots(db, NOW);
});
after(async () => { Date.now = realNow; await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('the five action lists at their bounds', async () => {
  const L = await Ac.actionLists(db, NOW);
  assert.equal(L.at, NOW);
  // P2 idle: 0 + 0 + 0 + 0 + 10·100 + 15·100 → 25, under 40; G1 in grace although its score is high; P1 and U1 to U3 healthy enough or not paid-idle
  const p2 = L.at_risk.find((r) => r.store_id === 'P2'), g1 = L.at_risk.find((r) => r.store_id === 'G1');
  assert.deepEqual([p2.score, p2.reason, g1.reason], [25, 'low_score', 'grace']);
  assert.ok(g1.score >= Ac.AT_RISK_SCORE, 'grace alone puts a healthy store on the list');
  assert.ok(!ids(L.at_risk).includes('P1') && !ids(L.at_risk).some((s) => s.startsWith('T')), 'neither a healthy paid store nor a trial');
  assert.ok(!ids(L.at_risk).includes('PT1') && (await Hm.healthScores(db, NOW)).find((r) => r.store_id === 'PT1').score < Ac.AT_RISK_SCORE, 'an idle partner store is not a paying store at risk');
  assert.deepEqual(L.at_risk.map((r) => r.score), [...L.at_risk.map((r) => r.score)].sort((a, b) => a - b), 'the lowest score first');
  // T1 and T5 (an expired pending order is not open) and T3 at exactly 3 days; not T2 (submitted), not T4 (1 ms past)
  assert.deepEqual(ids(L.ending_trials), ['T5', 'T1', 'T3']);
  assert.equal(L.ending_trials[0].access_ends_at, NOW + DAY);
  assert.deepEqual(L.grace.map((r) => [r.store_id, r.days_left, r.open_order]), [['G1', 5, false]]);
  assert.deepEqual(L.upgrade.map((r) => [r.store_id, r.over, r.branches, r.max_branches, r.users, r.max_users]), [['U1', ['branches'], 4, 5, 7, 10], ['U2', ['users'], 3, 5, 8, 10]]);
  assert.deepEqual([Ac.nearLimit(4, 5), Ac.nearLimit(3, 5), Ac.nearLimit(99, null), Ac.nearLimit(1, 0), Ac.nearLimit(8, 10), Ac.nearLimit(7, 10)], [true, false, false, false, true, false]);
  // pending and not expired, the oldest first; not the expired O3 nor the submitted O4
  assert.deepEqual(L.unpaid_orders.map((o) => [o.order_id, o.store_id, o.amount_iqd]), [['O2', 'P2', 25000], ['O1', 'P1', 25000]]);
  assert.equal(L.unpaid_orders[0].name, '=HYPERLINK("x")');
});

test('every route answers what the domain function answers, with the default period, and refuses a bad one', async (t) => {
  Date.now = () => NOW; t.after(() => { Date.now = realNow; });
  const L = JSON.parse(JSON.stringify(await Ac.actionLists(db, NOW))), got = (await ok('/admin/api/analytics/actions')).j;
  assert.deepEqual(got, { ...L, counts: Object.fromEntries(Ac.LISTS.map((k) => [k, L[k].length])) });
  const day = (await ok('/admin/api/analytics/day')).j;
  assert.deepEqual([day.day, day.taken], ['2026-12-20', true], "today's Baghdad day by default");
  assert.deepEqual(day, await Mt.dayMetrics(db, '2026-12-20'));
  assert.equal((await ok('/admin/api/analytics/day?day=2026-12-19')).j.taken, false);
  const fl = (await ok('/admin/api/analytics/flows')).j;
  assert.deepEqual([fl.from, fl.to], ['2026-11-21', '2026-12-20'], 'the last 30 days to today');
  assert.deepEqual(fl, JSON.parse(JSON.stringify(await Mt.flowMetrics(db, '2026-11-21', '2026-12-20'))));
  assert.deepEqual((await ok('/admin/api/analytics/flows?from=2026-12-01&to=2026-12-05')).j, JSON.parse(JSON.stringify(await Mt.flowMetrics(db, '2026-12-01', '2026-12-05'))));
  assert.deepEqual((await ok('/admin/api/analytics/funnel?to=2026-12-10')).j, await Mt.trialFunnel(db, '2026-11-11', '2026-12-10', NOW), 'from defaults to 29 days before to');
  const re = (await ok('/admin/api/analytics/retention')).j;
  assert.deepEqual([re.from, re.to], ['2026-01', '2026-12'], 'the last 12 months to this month');
  assert.deepEqual(re.cohorts, await Mt.retention(db, '2026-01', '2026-12', NOW));
  const he = (await ok('/admin/api/analytics/health?size=200')).j, all = await Hm.healthScores(db, NOW);
  assert.deepEqual(he.weights, B.DEFAULTS.health_weights);
  assert.deepEqual(he.rows.map((r) => r.score), [...he.rows.map((r) => r.score)].sort((a, b) => a - b), 'the lowest score first');
  assert.deepEqual([new Set(he.rows.map((r) => r.store_id)), he.total], [new Set(all.map((r) => r.store_id)), all.length]);
  const h2 = (await ok('/admin/api/analytics/health?size=5&page=2')).j;
  assert.deepEqual([h2.rows.map((r) => r.store_id), h2.page, h2.pages], [he.rows.slice(5, 10).map((r) => r.store_id), 2, Math.ceil(all.length / 5)], 'pages as the subscribers list');
  const sn = (await ok('/admin/api/analytics/snapshots?day=2026-12-20&size=200')).j;
  assert.deepEqual(sn.rows, JSON.parse(JSON.stringify(await Sn.snapshotsFor(db, '2026-12-20'))));
  assert.equal((await ok('/admin/api/analytics/snapshots?size=2')).j.rows.length, 2);
  // a list longer than 200: the first 200 and the whole count; CSV keeps every row
  for (let i = 0; i < 201; i++) order('X' + String(i).padStart(3, '0'), 'P1', 'pending', NOW - DAY + i, NOW + DAY);
  const big = (await ok('/admin/api/analytics/actions')).j;
  assert.deepEqual([big.unpaid_orders.length, big.counts.unpaid_orders, big.unpaid_orders[0].order_id, big.unpaid_orders[199].order_id], [200, 203, 'O2', 'X197']);
  assert.equal((await ok('/admin/api/analytics/actions.csv?list=unpaid_orders')).text.split('\r\n').length - 2, 203);
  for (const p of ['/admin/api/analytics/day?day=2026-02-30', '/admin/api/analytics/flows?from=2026-12-05&to=2026-12-01', '/admin/api/analytics/flows?from=2025-01-01&to=2026-12-20',
    '/admin/api/analytics/funnel?to=nope', '/admin/api/analytics/retention?from=2026-13', '/admin/api/analytics/retention?from=2024-01&to=2026-12', '/admin/api/analytics/snapshots?day=20261220'])
    await refused('GET', p, own(), undefined, 400, 'BAD_PERIOD');
  for (const p of ['/admin/api/analytics/actions.csv', '/admin/api/analytics/actions.csv?list=nope']) await refused('GET', p, own(), undefined, 400, 'BAD_LIST');
});

const READS = ['/analytics/day', '/analytics/flows', '/analytics/funnel', '/analytics/retention', '/analytics/retention.csv', '/analytics/health', '/analytics/health.csv', '/analytics/actions', '/analytics/actions.csv?list=grace', '/analytics/snapshots'];
test('the roles: every platform role reads, the owner alone corrects, a store session is refused', async () => {
  const pw = 'owner-pass-1', reg = (await call('POST', '/auth/register', { body: { store_name: 'متجر التحليلات', name: 'المالك', password: pw, password_confirm: pw, accept_legal: true } })).j;
  const store = (await call('POST', '/auth/login', { body: { store_id: reg.store_id, name: 'المالك', password: pw } })).j.token;
  for (const role of ['support', 'finance']) {
    const tok = A.makeToken(await A.createAdmin(db, { name: role + '-admin-' + (++n), password: 'admin-pass-12345', role }), Date.now());
    for (const p of READS) await ok('/admin/api' + p, tok);
    await refused('POST', '/admin/api/snapshots/correct', tok, { day: '2026-12-20', store_id: 'P1', fields: { users: 2 }, reason: 'س' }, 403, 'FORBIDDEN');
  }
  for (const p of READS) { await ok('/admin/api' + p); await refused('GET', '/admin/api' + p, store, undefined, 401, 'UNAUTHENTICATED'); await refused('GET', '/admin/api' + p, null, undefined, 401, 'UNAUTHENTICATED'); }
  await refused('POST', '/admin/api/snapshots/correct', store, {}, 401, 'UNAUTHENTICATED');
});

test('CSV: a BOM, CRLF lines, the file name per table, and formula-like cells guarded', async (t) => {
  Date.now = () => NOW; t.after(() => { Date.now = realNow; });
  const lines = (r) => { assert.ok(r.text.startsWith('\ufeff'), 'BOM'); assert.ok(r.text.endsWith('\r\n')); return r.text.slice(1).split('\r\n').slice(0, -1); };
  const h = await ok('/admin/api/analytics/health.csv');
  assert.match(h.type, /^text\/csv/); assert.equal(h.disp, 'attachment; filename="health.csv"');
  const hl = lines(h);
  assert.equal(hl[0], 'store_id,name,plan,status,score,last_login_at,last_activity,login,activity,invoices,inventory,sync,payment');
  const he = (await ok('/admin/api/analytics/health?size=200')).j.rows;
  assert.equal(hl.length, he.length + 1);
  assert.ok(hl.includes(`P2,"'=HYPERLINK(""x"")",pro,active,25,,,0,0,0,0,100,100`), 'the formula-like name is quoted and prefixed: ' + hl.find((l) => l.startsWith('P2')));
  assert.ok(hl.some((l) => l.startsWith('P1,') && l.includes(',2026-12-20T08:00:00.000Z,2026-12-20T08:59:59.000Z,') && l.endsWith(',100,100,100,100,100,100')), 'times in ISO, the six scores: ' + hl.find((l) => l.startsWith('P1,')));
  for (const list of Ac.LISTS) {
    const r = await ok('/admin/api/analytics/actions.csv?list=' + list);
    assert.equal(r.disp, `attachment; filename="${list}.csv"`);
    assert.equal(lines(r).length, (await Ac.actionLists(db, NOW))[list].length + 1, list);
  }
  assert.deepEqual(lines(await ok('/admin/api/analytics/actions.csv?list=upgrade')).slice(1), ['U1,محل U1,tst,active,4,5,7,10,branches', 'U2,محل U2,tst,active,3,5,8,10,users']);
  assert.deepEqual(lines(await ok('/admin/api/analytics/actions.csv?list=unpaid_orders'))[1], `P2,"'=HYPERLINK(""x"")",O2,subscribe,pro,month,25000,2026-12-17T09:00:00.000Z,2026-12-22T09:00:00.000Z`);
  assert.deepEqual(lines(await ok('/admin/api/analytics/actions.csv?list=grace')).slice(1), ['G1,محل G1,pro,grace,2026-12-25T09:00:00.000Z,5,0']);
  const rt = await ok('/admin/api/analytics/retention.csv');
  assert.equal(rt.disp, 'attachment; filename="retention.csv"');
  assert.equal(lines(rt)[0], 'month,size,m1_due,m1_retained,m1_rate,m3_due,m3_retained,m3_rate,m6_due,m6_retained,m6_rate');
  assert.equal((await ok('/admin/api/subscribers.csv')).disp, 'attachment; filename="subscribers.csv"', 'the subscribers export keeps its name');
});

test('the snapshot correction: a new revision, audited with the admin and the address, and its refusals', async () => {
  const before = (await Sn.snapshotsFor(db, '2026-12-20')).find((r) => r.store_id === 'P1');
  const r = await call('POST', '/admin/api/snapshots/correct', { token: own(), body: { day: '2026-12-20', store_id: 'P1', fields: { users: 9 }, reason: 'عدد خاطئ' } });
  assert.equal(r.s, 200, r.text);
  assert.deepEqual([r.j.rev, r.j.before.users, r.j.after.users], [Number(before.rev) + 1, before.users, 9]);
  assert.equal((await Sn.snapshotsFor(db, '2026-12-20')).find((x) => x.store_id === 'P1').users, 9, 'the latest revision is read');
  const a = db.prepare("SELECT * FROM platform_audit WHERE action='snapshot.correct' ORDER BY id DESC LIMIT 1").get();
  assert.deepEqual([a.admin_name, a.role, a.store_id, a.target, a.reason], ['owner-admin', 'owner', 'P1', '2026-12-20:' + r.j.rev, 'عدد خاطئ']);
  assert.match(a.ip, /127\.0\.0\.1/, 'the address of the request');
  const bad = [
    [{ day: '2026-12-32', store_id: 'P1', fields: { users: 1 }, reason: 'س' }, 400, 'BAD_PERIOD'],
    [{ day: 20261220, store_id: 'P1', fields: { users: 1 }, reason: 'س' }, 400, 'BAD_PERIOD'],
    [{ day: '2026-12-20', fields: { users: 1 }, reason: 'س' }, 400, 'BAD_STORE'],
    [{ day: '2026-12-20', store_id: 'x'.repeat(81), fields: { users: 1 }, reason: 'س' }, 400, 'BAD_STORE'],
    [{ day: '2026-12-20', store_id: 'P1', fields: { users: 1 }, reason: '' }, 400, 'BAD_REASON'],
    [{ day: '2026-12-20', store_id: 'P1', fields: { users: 1.5 }, reason: 'س' }, 400, 'BAD_AMOUNT'],
    [{ day: '2026-12-20', store_id: 'P1', fields: { store_id: 'P2' }, reason: 'س' }, 400, 'BAD_FIELDS'],
    [{ day: '2026-12-19', store_id: 'P1', fields: { users: 1 }, reason: 'س' }, 404, 'NOT_FOUND'],
  ];
  const count = () => db.prepare("SELECT COUNT(*) c FROM platform_audit WHERE action='snapshot.correct'").get().c, c0 = count();
  for (const [body, status, code] of bad) await refused('POST', '/admin/api/snapshots/correct', own(), body, status, code);
  assert.equal(count(), c0, 'a refused correction writes no audit row');
});

const PG = !!process.env.DATABASE_URL;
test('on PostgreSQL as dhahab_app under RLS: the action lists through the DEFINER functions', { skip: !PG && 'DATABASE_URL' }, async () => {
  const { withDb } = require('./lib/ops-pg.js');
  const { bindClient } = require('../lib/db/client-of.ts');
  await withDb(async ({ client, sql }) => {
    const now = Date.now();
    await sql`UPDATE subscriptions SET kind='trial', trial_ends_at=${now + DAY} WHERE store_id='S1'`;
    await sql`INSERT INTO payment_orders (id, store_id, kind, plan_id, period, amount_iqd, price_snapshot, status, created_at, expires_at) VALUES ('PG1', 'S2', 'subscribe', 'P0', 'month', 25000, '{}', 'pending', ${now - DAY}, ${now + DAY})`;
    const h = {}; bindClient(h, client({ connection: { role: 'dhahab_app' } }));
    const L = await Ac.actionLists(h, now);
    assert.ok(ids(L.ending_trials).includes('S1'), 'a trial ending tomorrow with nothing open');
    assert.deepEqual(L.unpaid_orders.map((o) => [o.order_id, o.store_id, o.amount_iqd]), [['PG1', 'S2', 25000]]);
  });
});
