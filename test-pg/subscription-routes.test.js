'use strict';
// P3-S.2 (docs/migration-plan.md «P3-S: PR plan»): the subscription page of a store owner, over HTTP. What it proves:
//  1. GET /subscription: the status from entitlement (without the token fields), the usage, capabilities() as the guards see it, and
//     the plans the platform offers (visible, active, not internal) with their current prices, their violations from checkLimits and
//     selectable: false when the store does not fit; a hidden, inactive or internal plan is not offered;
//  2. the four actions (cancel, undo, schedule, unschedule) through the routes, each answering with the page as it is after; their
//     refusals keep the code, message and status of the action; in read-only and suspended they reach the action (not 402), which
//     refuses by capabilities();
//  3. GET /subscription/history: newest first, 100 a page by cursor (x-next-cursor and ?after=), ties on t broken by id, every event
//     once, an invalid after is a 400; who acted is the store, the system or the platform, never the admin's name; another store's
//     events never show.
// The roles (owner only, d4: the owner's explicit decision of 2026-12-25) are in test-pg/fixtures/routes.json.
// SQLite in memory, no database server needed; run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const B = require('../billing');
const { capabilities } = require('../lib/domain/capabilities.ts');

const DAY = B.DAY;
let db, srv, base, dir, n = 0;
const call = async (method, p, { token, body } = {}) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ }
  return { s: r.status, j, text, next: r.headers.get('x-next-cursor') };
};
const ok = async (method, p, token, body) => { const r = await call(method, p, { token, body }); assert.equal(r.s, 200, method + ' ' + p + ': ' + r.text.slice(0, 300)); return r.j; };
const refused = async (method, p, token, body, status, code) => { const r = await call(method, p, { token, body }); assert.equal(r.s, status, method + ' ' + p + ': ' + r.text.slice(0, 300)); assert.equal(r.j.error, code); return r.j; };
/** A new store by the real sign-up, and its owner's token. */
const newStore = async () => {
  const name = 'متجر الاشتراك ' + (++n), pw = 'owner-pass-1';
  const reg = await ok('POST', '/auth/register', null, { store_name: name, name: 'المالك', password: pw, password_confirm: pw, accept_legal: true });
  const login = await ok('POST', '/auth/login', null, { store_id: reg.store_id, name: 'المالك', password: pw });
  return { id: reg.store_id, token: login.token };
};
const planId = async (code) => (await B.getPlanByCode(db, code)).id;
const pay = async (s, code = 'pro') => B.activate(db, s.id, { planId: await planId(code), period: 'month' });

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3s2-'));
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), googleClientId: '' }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('GET /subscription: the status, the usage, capabilities() and the plans offered, each with its prices and violations', async () => {
  const s = await newStore();
  const v = await ok('GET', '/subscription', s.token);
  const ent = await B.entitlement(db, s.id, v.subscription.server_time);
  const { issued_at, valid_until, ...want } = ent; void issued_at; void valid_until;
  assert.deepEqual(v.subscription, want);
  assert.equal(v.subscription.status, 'trial');
  assert.ok(!('token' in v.subscription) && !('issued_at' in v.subscription) && !('valid_until' in v.subscription), 'the signed token stays in /subscription/entitlement');
  assert.deepEqual(v.usage, await B.usage(db, s.id));
  const sub = await B.getSubscription(db, s.id), now = v.subscription.server_time;
  assert.deepEqual(v.capabilities, capabilities(sub, B.computeStatus(sub, await B.getSettings(db), now), now));
  assert.equal(v.capabilities.cancel.code, 'NOT_PAID');
  assert.equal(v.cancel, null);
  const offered = (await B.listPlans(db)).filter((p) => p.visible && p.active && !p.internal);
  assert.deepEqual(v.plans.map((p) => p.code), offered.map((p) => p.code));
  assert.deepEqual(v.plans.map((p) => p.code), ['basic', 'pro', 'advanced']);
  for (const p of v.plans) {
    const o = offered.find((x) => x.code === p.code);
    assert.deepEqual(p.prices, o.prices);
    assert.deepEqual(p.violations, await B.checkLimits(db, s.id, o));
    assert.equal(p.selectable, p.violations.length === 0);
    assert.equal(p.current, false, 'the trial plan is internal, so no offered plan is current');
    assert.deepEqual(Object.keys(p.features).sort(), [...B.FEATURES].sort());
  }
  // a plan the platform hides or switches off is not offered; an internal one never is
  db.prepare("UPDATE plans SET visible=0 WHERE code='advanced'").run();
  try { assert.deepEqual((await ok('GET', '/subscription', s.token)).plans.map((p) => p.code), ['basic', 'pro']); }
  finally { db.prepare("UPDATE plans SET visible=1 WHERE code='advanced'").run(); }
  db.prepare("UPDATE plans SET active=0 WHERE code='basic'").run();
  try { assert.deepEqual((await ok('GET', '/subscription', s.token)).plans.map((p) => p.code), ['pro', 'advanced']); }
  finally { db.prepare("UPDATE plans SET active=1 WHERE code='basic'").run(); }
  db.prepare("UPDATE plans SET visible=1 WHERE code='partner'").run(); // internal even when shown
  try { assert.deepEqual((await ok('GET', '/subscription', s.token)).plans.map((p) => p.code), ['basic', 'pro', 'advanced']); }
  finally { db.prepare("UPDATE plans SET visible=0 WHERE code='partner'").run(); }
});

test('GET /subscription: a plan the store does not fit is shown with its violations and not selectable, and the server refuses it', async () => {
  const s = await newStore(); await pay(s);
  for (let i = 0; i < 3; i++) db.prepare("INSERT INTO users(id,store_id,name,role,salt,hash,active) VALUES(?,?,?,'seller','00','00',1)").run(crypto.randomUUID(), s.id, 'بائع ' + i);
  const v = await ok('GET', '/subscription', s.token);
  const basic = v.plans.find((p) => p.code === 'basic'), pro = v.plans.find((p) => p.code === 'pro');
  assert.deepEqual(basic.violations, [{ what: 'users', have: 4, max: 3 }]);
  assert.equal(basic.selectable, false);
  assert.equal(pro.selectable, true); assert.equal(pro.current, true);
  const r = await refused('POST', '/subscription/schedule', s.token, { plan_id: basic.id, period: 'month' }, 409, 'LIMITS_EXCEEDED');
  assert.deepEqual(r.details, basic.violations);
  assert.equal((await B.getSubscription(db, s.id)).pending_plan_id, null);
});

test('the actions: cancel, undo, schedule and unschedule, each answering with the page as it is after', async () => {
  const s = await newStore(); await pay(s);
  let v = await ok('POST', '/subscription/cancel', s.token, { reason: 'السعر', note: 'نعود لاحقاً' });
  assert.equal(v.subscription.status, 'cancelled_pending');
  assert.equal(v.subscription.cancel_at_period_end, true);
  assert.equal(v.cancel.reason, 'السعر'); assert.equal(v.cancel.note, 'نعود لاحقاً'); assert.ok(Number.isSafeInteger(v.cancel.requested_at));
  assert.equal(v.capabilities.undo_cancel.ok, true); assert.equal(v.capabilities.cancel.ok, false);
  v = await ok('POST', '/subscription/cancel/undo', s.token, {});
  assert.equal(v.subscription.status, 'active'); assert.equal(v.cancel, null);
  const basic = await planId('basic');
  v = await ok('POST', '/subscription/schedule', s.token, { plan_id: basic, period: 'quarter' });
  assert.deepEqual(v.subscription.pending, { plan_id: basic, period: 'quarter' });
  assert.equal(v.capabilities.cancel_schedule.ok, true);
  v = await ok('POST', '/subscription/schedule', s.token, { plan_id: basic }); // no period: the current one (month)
  assert.deepEqual(v.subscription.pending, { plan_id: basic, period: 'month' });
  v = await ok('POST', '/subscription/schedule/cancel', s.token, {});
  assert.equal(v.subscription.pending, null);
  const h = await ok('GET', '/subscription/history', s.token);
  assert.deepEqual(h.events.slice(0, 5).map((e) => [e.type, e.by]),
    [['change.unscheduled', 'store'], ['change.scheduled', 'store'], ['change.scheduled', 'store'], ['cancel.undone', 'store'], ['cancel.requested', 'store']]);
  assert.equal(h.events[4].reason, 'السعر');
  assert.equal(h.events[4].before.cancel_at_period_end, false); assert.equal(h.events[4].after.cancel_at_period_end, true);
});

test('the refusals keep the code, message and status of the action, and write nothing', async () => {
  const s = await newStore();
  const events = () => db.prepare('SELECT COUNT(*) c FROM subscription_events WHERE store_id=?').get(s.id).c;
  const e0 = events();
  let r = await refused('POST', '/subscription/cancel', s.token, { reason: 'السعر' }, 400, 'NOT_PAID'); // a trial has nothing to cancel
  assert.equal(r.message, 'لا يوجد اشتراك مدفوع لإلغائه');
  await pay(s); const e1 = events();
  r = await refused('POST', '/subscription/cancel', s.token, {}, 400, 'REASON_REQUIRED'); assert.equal(r.message, 'اختر سبب الإلغاء');
  await refused('POST', '/subscription/cancel', s.token, { reason: { x: 'السعر' } }, 400, 'REASON_REQUIRED'); // not text
  await refused('POST', '/subscription/cancel', s.token, { reason: ' ' }, 400, 'REASON_REQUIRED');
  await refused('POST', '/subscription/cancel/undo', s.token, {}, 400, 'NOT_CANCELLED');
  await refused('POST', '/subscription/schedule/cancel', s.token, {}, 400, 'NO_PENDING');
  await refused('POST', '/subscription/schedule', s.token, { plan_id: 'لا-توجد', period: 'month' }, 400, 'BAD_PLAN');
  await refused('POST', '/subscription/schedule', s.token, { plan_id: await planId('basic'), period: 'week' }, 400, 'BAD_PERIOD');
  await refused('POST', '/subscription/schedule', s.token, { plan_id: await planId('basic'), period: 7 }, 400, 'BAD_PERIOD');
  await refused('POST', '/subscription/schedule', s.token, { plan_id: await planId('pro'), period: 'month' }, 400, 'SAME_PLAN');
  await refused('POST', '/subscription/schedule', s.token, { plan_id: await planId('partner'), period: 'month' }, 400, 'BAD_PLAN'); // internal
  assert.equal(e1, e0 + 1, 'only the activation wrote an event'); assert.equal(events(), e1);
  const sub = await B.getSubscription(db, s.id);
  assert.equal(sub.cancel_at_period_end, false); assert.equal(sub.pending_plan_id, null);
});

test('read-only, grace and suspended: the routes reach the action (no 402), which refuses by capabilities(); the page still reads', async () => {
  const ro = await newStore();
  db.prepare('UPDATE subscriptions SET trial_ends_at=? WHERE store_id=?').run(Date.now() - DAY, ro.id);
  let v = await ok('GET', '/subscription', ro.token);
  assert.equal(v.subscription.status, 'readonly'); assert.equal(v.capabilities.pay.ok, true); assert.equal(v.capabilities.export.ok, true);
  await refused('POST', '/subscription/cancel', ro.token, { reason: 'السعر' }, 400, 'NOT_PAID');
  await refused('POST', '/subscription/schedule', ro.token, { plan_id: await planId('basic'), period: 'month' }, 400, 'NOT_SCHEDULABLE');
  const gr = await newStore(); await pay(gr);
  db.prepare('UPDATE subscriptions SET period_end=?, grace_ends_at=? WHERE store_id=?').run(Date.now() - DAY, Date.now() + 6 * DAY, gr.id);
  v = await ok('GET', '/subscription', gr.token);
  assert.equal(v.subscription.status, 'grace');
  const r = await refused('POST', '/subscription/cancel', gr.token, { reason: 'السعر' }, 400, 'NOT_CANCELLABLE'); // d2
  assert.equal(r.message, v.capabilities.cancel.message);
  const su = await newStore(); await pay(su); await B.setSuspended(db, su.id, true, { reason: 'اختبار الإيقاف' });
  v = await ok('GET', '/subscription', su.token);
  assert.equal(v.subscription.status, 'suspended'); assert.equal(v.capabilities.pay.code, 'SUSPENDED'); assert.equal(v.capabilities.pay.status, 403);
  await refused('POST', '/subscription/schedule', su.token, { plan_id: await planId('basic'), period: 'month' }, 400, 'NOT_SCHEDULABLE');
  await refused('POST', '/subscription/cancel', su.token, { reason: 'السعر' }, 400, 'NOT_CANCELLABLE');
});

test('GET /subscription/history: who acted, without the admin name; only the store\'s own events', async () => {
  const a = await newStore(), b = await newStore();
  await pay(a);
  await B.extend(db, a.id, { days: 3, reason: 'تعويض عن انقطاع', actor: 'مدير المنصة السري' });
  await pay(b); await ok('POST', '/subscription/cancel', b.token, { reason: 'السعر' });
  const r = await call('GET', '/subscription/history', { token: a.token });
  assert.equal(r.s, 200); assert.equal(r.next, null);
  // trial.started is written with the owner's name at sign-up: still the store, by its type
  assert.deepEqual(r.j.events.map((e) => [e.type, e.by]), [['admin.extended', 'platform'], ['activated', 'system'], ['trial.started', 'store']]);
  assert.ok(!r.text.includes('مدير المنصة السري'), 'the admin name never reaches the store');
  // the reason of a platform event is the admin's own note: never sent to the store; the store's and the system's reasons are
  assert.equal(r.j.events[0].reason, null); assert.ok(!r.text.includes('تعويض عن انقطاع'), 'the admin note never reaches the store');
  assert.equal(r.j.events[1].reason, 'pro/month'); assert.equal(r.j.events[2].reason, '14 يوماً');
  await B.setSuspended(db, a.id, true, { reason: 'اشتباه احتيال داخلي', actor: 'مدير المنصة السري' });
  const s2 = await call('GET', '/subscription/history', { token: a.token });
  assert.equal(s2.j.events[0].by, 'platform'); assert.equal(s2.j.events[0].reason, null); assert.ok(!s2.text.includes('اشتباه احتيال داخلي'));
  for (const e of r.j.events) assert.deepEqual(Object.keys(e).sort(), ['after', 'before', 'by', 'reason', 't', 'type']);
  assert.ok(!r.j.events.some((e) => e.type === 'cancel.requested'), 'another store\'s events never show');
});

test('GET /subscription/history: 100 a page, newest first, ties on t broken by id, every event once; an invalid after is a 400', async () => {
  const s = await newStore(); // trial.started
  const ins = db.prepare("INSERT INTO subscription_events(store_id,t,type,actor,reason) VALUES(?,?,'test.event','system',?)");
  const at = (await B.getSubscription(db, s.id)).started_at;
  const fill = (k, from) => { for (let i = 0; i < k; i++) ins.run(s.id, at + 1000 + Math.floor((from + i) / 3), 'حدث ' + (from + i)); }; // three events share each t
  fill(99, 0); // 100 with trial.started: one page, no header
  let r = await call('GET', '/subscription/history', { token: s.token });
  assert.equal(r.j.events.length, 100); assert.equal(r.next, null);
  fill(1, 99); // 101: two pages
  const seen = [], ts = [];
  r = await call('GET', '/subscription/history', { token: s.token });
  assert.equal(r.j.events.length, 100); assert.ok(r.next);
  seen.push(...r.j.events.map((e) => e.reason)); ts.push(...r.j.events.map((e) => e.t));
  r = await call('GET', '/subscription/history?after=' + r.next, { token: s.token });
  assert.equal(r.s, 200); assert.equal(r.j.events.length, 1); assert.equal(r.next, null);
  seen.push(...r.j.events.map((e) => e.reason)); ts.push(...r.j.events.map((e) => e.t));
  assert.equal(new Set(seen).size, 101, 'every event once');
  assert.deepEqual(seen.slice(0, 4), ['حدث 99', 'حدث 98', 'حدث 97', 'حدث 96'], 'newest first, and the later id first on a tie');
  assert.equal(seen[100], '14 يوماً', 'the oldest: trial.started');
  assert.deepEqual(ts, [...ts].sort((x, y) => y - x));
  for (const bad of ['xyz', Buffer.from('[1]').toString('base64url'), Buffer.from('["a",1]').toString('base64url')]) await refused('GET', '/subscription/history?after=' + bad, s.token, undefined, 400, 'INVALID');
});
