'use strict';
// المرحلة 0: محرك الاشتراكات والباقات والفرض في الخادم
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { open } = require('./db');
const { createApp } = require('./server');
const B = require('./billing');

const DAY = B.DAY, HOUR = 36e5, T0 = Date.UTC(2026, 5, 1, 9, 30, 0); // 2026-06-01 09:30 UTC
const S = B.DEFAULTS;
const mkStore = (db, name = 'متجر ' + crypto.randomUUID().slice(0, 6)) => { const id = crypto.randomUUID(); db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)').run(id, name, T0); db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('main',?,'الرئيسي',1)").run(id); return id; };
const planId = async (db, code) => (await B.getPlanByCode(db, code)).id;
const fails = (fn, code) => assert.throws(fn, (e) => e instanceof B.BillingError && e.code === code, 'expected ' + code);
const failsAsync = (fn, code) => assert.rejects(fn, (e) => e instanceof B.BillingError && e.code === code, 'expected ' + code);
const ev = (db, store) => db.prepare('SELECT type,actor,reason,before,after FROM subscription_events WHERE store_id=? ORDER BY id').all(store);

test('الأشهر الميلادية: قص نهاية الشهر وتجاوز السنة', () => {
  const d = (y, m, dd, h = 9) => Date.UTC(y, m - 1, dd, h, 30);
  assert.equal(B.addMonths(d(2026, 1, 31), 1), d(2026, 2, 28));
  assert.equal(B.addMonths(d(2028, 1, 31), 1), d(2028, 2, 29));
  assert.equal(B.addMonths(d(2026, 12, 15), 3), d(2027, 3, 15));
  assert.equal(B.addMonths(d(2028, 2, 29), 12), d(2029, 2, 28));
  assert.equal(B.addMonths(d(2026, 6, 1), 1), d(2026, 7, 1), 'time of day preserved');
  assert.equal(B.addMonths(d(2026, 8, 31), 1), d(2026, 9, 30));
});

test('computeStatus: كل الحالات وحدودها بالميلي ثانية', () => {
  const E = T0 + 14 * DAY, trial = { kind: 'trial', trial_ends_at: E };
  const c = (sub, now) => B.computeStatus(sub, S, now);
  assert.equal(c(trial, E - 1).status, 'trial'); assert.equal(c(trial, E - 1).can_write, true);
  assert.equal(c(trial, E).status, 'readonly'); assert.equal(c(trial, E).can_write, false); assert.equal(c(trial, E).readonly_since, E);
  assert.equal(c(trial, E + 90 * DAY).status, 'readonly'); assert.equal(c(trial, E + 90 * DAY + 1).status, 'expired');
  assert.equal(c(trial, E - 1).days_left, 1); assert.equal(c(trial, T0).days_left, 14);
  const P = T0 + 30 * DAY, G = P + 7 * DAY, paid = { kind: 'paid', period_end: P, grace_ends_at: G };
  assert.equal(c(paid, P - 1).status, 'active'); assert.equal(c(paid, P).status, 'grace'); assert.equal(c(paid, P).can_write, true);
  assert.equal(c(paid, G - 1).status, 'grace'); assert.equal(c(paid, G).status, 'readonly'); assert.equal(c(paid, G).readonly_since, G);
  const canc = { ...paid, cancel_at_period_end: true };
  assert.equal(c(canc, P - 1).status, 'cancelled_pending'); assert.equal(c(canc, P - 1).can_write, true);
  assert.equal(c(canc, P).status, 'readonly', 'cancelled subscriptions get no grace'); assert.equal(c(canc, P).readonly_since, P);
  assert.equal(c({ ...paid, suspended: true, suspended_at: 5 }, P - 1).status, 'suspended'); assert.equal(c({ ...paid, suspended: true }, P - 1).can_write, false);
  assert.equal(c({ kind: 'partner' }, 9e15).status, 'active'); assert.equal(c({ kind: 'partner' }, 9e15).days_left, null);
  assert.equal(c(null, T0).status, 'none');
});

test('البذور والترحيل: باقات افتراضية، شريك للمتاجر القديمة، تجربة 14 يوماً للجديدة', async () => {
  const db = await open(':memory:');
  const all = await B.listPlans(db), pub = await B.listPlans(db, { visibleOnly: true });
  assert.deepEqual(all.map((p) => p.code), ['trial', 'partner', 'basic', 'pro', 'advanced']);
  assert.deepEqual(pub.map((p) => p.code), ['basic', 'pro', 'advanced']);
  assert.ok(all.find((p) => p.code === 'trial').internal && Object.values(all.find((p) => p.code === 'trial').features).every(Boolean), 'trial = all features');
  assert.equal(all.find((p) => p.code === 'partner').max_branches, null);
  assert.deepEqual(pub.map((p) => [p.max_branches, p.max_users]), [[1, 3], [3, 10], [10, 50]]);
  assert.ok(pub.every((p) => p.prices.month > 0 && p.prices.quarter > 0 && p.prices.year > 0));
  B.bootstrap(db); assert.equal((await B.listPlans(db)).length, 5, 'seeding is idempotent');
  const legacy = mkStore(db); assert.equal(await B.getSubscription(db, legacy), null);
  B.bootstrap(db, T0); const sub = await B.getSubscription(db, legacy);
  assert.equal(sub.kind, 'partner'); assert.equal((await B.entitlement(db, legacy, T0 + 9e12)).status, 'active'); assert.ok(ev(db, legacy).some((e) => e.type === 'partner.assigned'));
  const fresh = mkStore(db); const t = await B.startTrial(db, fresh, { now: T0 });
  assert.equal(t.kind, 'trial'); assert.equal(t.trial_ends_at, T0 + 14 * DAY); await failsAsync(() => B.startTrial(db, fresh), 'EXISTS');
  assert.equal((await B.entitlement(db, fresh, T0)).days_left, 14);
});

test('التفعيل والتجديد: التجربة، المبكر، المتأخر، والأخطاء', async () => {
  const db = await open(':memory:'), st = mkStore(db); await B.startTrial(db, st, { now: T0 });
  const pro = await planId(db, 'pro'), basic = await planId(db, 'basic'), adv = await planId(db, 'advanced');
  const a = await B.activate(db, st, { planId: pro, period: 'month', now: T0 + 3 * DAY, actor: 'admin' });
  assert.equal(a.kind, 'paid'); assert.equal(a.period_start, T0 + 3 * DAY); assert.equal(a.period_end, B.addMonths(T0 + 3 * DAY, 1)); assert.equal(a.grace_ends_at, a.period_end + 7 * DAY);
  assert.deepEqual([a.price_snapshot.plan_code, a.price_snapshot.price_iqd], ['pro', 50000]);
  const e1 = a.period_end, early = await B.activate(db, st, { planId: pro, period: 'month', now: T0 + 10 * DAY });
  assert.equal(early.period_start, e1); assert.equal(early.period_end, B.addMonths(e1, 1), 'early renewal extends from period end');
  await failsAsync(() => B.activate(db, st, { planId: adv, period: 'month', now: T0 + 11 * DAY }), 'USE_UPGRADE_OR_SCHEDULE');
  await B.scheduleChange(db, st, { planId: basic, now: T0 + 11 * DAY }); // يقبل: لا فروع زائدة
  await failsAsync(() => B.activate(db, st, { planId: pro, period: 'month', now: T0 + 12 * DAY }), 'PENDING_CHANGE');
  await B.cancelScheduled(db, st, { now: T0 + 12 * DAY });
  const lateNow = early.grace_ends_at + 5 * DAY, late = await B.activate(db, st, { planId: pro, period: 'quarter', now: lateNow });
  assert.equal(late.period_start, lateNow); assert.equal(late.period_end, B.addMonths(lateNow, 3)); assert.equal(late.price_snapshot.price_iqd, 140000);
  await failsAsync(async () => B.activate(db, st, { planId: await planId(db, 'trial'), period: 'month', now: lateNow }), 'BAD_PLAN');
  await failsAsync(async () => B.activate(db, st, { planId: await planId(db, 'partner'), period: 'month', now: lateNow }), 'BAD_PLAN');
  await failsAsync(() => B.activate(db, st, { planId: pro, period: 'week', now: lateNow }), 'BAD_PERIOD');
  db.prepare("UPDATE plan_prices SET active=0 WHERE plan_id=? AND period='year'").run(pro); await failsAsync(() => B.activate(db, st, { planId: pro, period: 'year', now: lateNow }), 'NO_PRICE');
  // حدود الباقة عند التفعيل
  db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('b2',?,'ف2',1),('b3',?,'ف3',1)").run(st, st);
  const lapsed = late.grace_ends_at + DAY;
  try { await B.activate(db, st, { planId: basic, period: 'month', now: lapsed }); assert.fail('should throw'); } catch (e) { assert.equal(e.code, 'LIMITS_EXCEEDED'); assert.deepEqual(e.details, [{ what: 'branches', have: 3, max: 1 }]); assert.match(e.message, /الفروع 3 من 1/); }
  assert.deepEqual(ev(db, st).map((x) => x.type).slice(0, 4), ['trial.started', 'activated', 'renewed.early', 'change.scheduled']);
});

test('التمديد اليدوي وتغيير التجربة وتغيير الباقة والإيقاف', async () => {
  const db = await open(':memory:'), st = mkStore(db); await B.startTrial(db, st, { now: T0 });
  await failsAsync(() => B.extend(db, st, { days: 5, now: T0, reason: 'x' }), 'REASON_REQUIRED');
  await failsAsync(() => B.extend(db, st, { now: T0, reason: 'سبب كافٍ' }), 'BAD_ARGS'); await failsAsync(() => B.extend(db, st, { days: 2, until: T0 + 9 * DAY, now: T0, reason: 'سبب كافٍ' }), 'BAD_ARGS');
  await failsAsync(() => B.extend(db, st, { days: 0, now: T0, reason: 'سبب كافٍ' }), 'BAD_DAYS'); await failsAsync(() => B.extend(db, st, { until: T0 - 1, now: T0, reason: 'سبب كافٍ' }), 'BAD_DATE');
  let s = await B.extend(db, st, { days: 5, now: T0 + 2 * DAY, reason: 'تجربة ممتدة', actor: 'owner@platform' });
  assert.equal(s.trial_ends_at, T0 + 19 * DAY, 'extends from the remaining end');
  s = await B.extend(db, st, { days: 3, now: T0 + 40 * DAY, reason: 'بعد الانتهاء' }); assert.equal(s.trial_ends_at, T0 + 43 * DAY, 'lapsed trial extends from now');
  s = await B.extend(db, st, { until: T0 + 100 * DAY, now: T0 + 41 * DAY, reason: 'تاريخ محدد' }); assert.equal(s.trial_ends_at, T0 + 100 * DAY);
  s = await B.setTrialDays(db, st, 30, { now: T0 + 41 * DAY, reason: 'عرض خاص' }); assert.equal(s.trial_ends_at, T0 + 30 * DAY);
  const last = ev(db, st).at(-1); assert.equal(last.type, 'admin.trial_changed'); assert.equal(JSON.parse(last.before).trial_ends_at, T0 + 100 * DAY); assert.equal(JSON.parse(last.after).trial_ends_at, T0 + 30 * DAY);
  const pro = await planId(db, 'pro'); await B.activate(db, st, { planId: pro, period: 'month', now: T0 + 5 * DAY });
  await failsAsync(() => B.setTrialDays(db, st, 9, { now: T0, reason: 'سبب كافٍ' }), 'NOT_TRIAL');
  const p0 = (await B.getSubscription(db, st)).period_end; s = await B.extend(db, st, { days: 10, now: T0 + 6 * DAY, reason: 'تعويض عطل' });
  assert.equal(s.period_end, p0 + 10 * DAY); assert.equal(s.grace_ends_at, p0 + 17 * DAY, 'grace recomputed');
  s = await B.changePlan(db, st, await planId(db, 'advanced'), { now: T0 + 7 * DAY, reason: 'ترقية هدية' }); assert.equal(s.plan_id, await planId(db, 'advanced')); assert.equal(s.price_snapshot.price_iqd, 100000);
  s = await B.setSuspended(db, st, true, { now: T0 + 8 * DAY, reason: 'مخالفة الشروط' }); assert.equal((await B.entitlement(db, st, T0 + 9 * DAY)).status, 'suspended');
  s = await B.setSuspended(db, st, false, { now: T0 + 9 * DAY, reason: 'سُوّيت' }); assert.equal((await B.entitlement(db, st, T0 + 10 * DAY)).status, 'active');
  const part = mkStore(db); B.bootstrap(db, T0); await failsAsync(() => B.extend(db, part, { days: 3, now: T0, reason: 'سبب كافٍ' }), 'NOT_EXTENDABLE');
});

test('الترقية: أرقام الاحتساب بالدينار والتقريب إلى 1 دينار (نصف لأعلى)', async () => {
  const db = await open(':memory:'), st = mkStore(db); await B.startTrial(db, st, { now: T0 });
  const pro = await planId(db, 'pro'), adv = await planId(db, 'advanced'), basic = await planId(db, 'basic'), start = Date.UTC(2026, 5, 1, 0, 0, 0);
  await B.activate(db, st, { planId: pro, period: 'month', now: start }); const end = Date.UTC(2026, 6, 1, 0, 0, 0);
  assert.equal((await B.getSubscription(db, st)).period_end, end);
  assert.equal((await B.quoteUpgrade(db, st, adv, start)).amount_iqd, 50000, 'full month difference on day 0');
  const q = await B.quoteUpgrade(db, st, adv, Date.UTC(2026, 5, 11, 0, 0, 0)); assert.equal(q.remaining_days, 20); assert.equal(q.amount_iqd, 33333, '(100000-50000)/30*20=33333.33 → 33333'); assert.equal(q.effective, 'now');
  assert.equal((await B.quoteUpgrade(db, st, adv, end - 1)).amount_iqd, 1667, 'last day: 1666.67 → 1667');
  await failsAsync(() => B.quoteUpgrade(db, st, pro, start), 'SAME_PLAN'); await failsAsync(() => B.quoteUpgrade(db, st, basic, start), 'NOT_AN_UPGRADE');
  const r = await B.applyUpgrade(db, st, adv, { now: Date.UTC(2026, 5, 11), actor: 'system', via: 'payment#1' });
  assert.equal(r.subscription.plan_id, adv); assert.equal(r.subscription.period_end, end, 'period unchanged'); assert.equal(r.subscription.price_snapshot.prorated_iqd, 33333);
  assert.equal(ev(db, st).at(-1).type, 'upgraded');
  const g = mkStore(db); await B.startTrial(db, g, { now: T0 }); await B.activate(db, g, { planId: pro, period: 'month', now: start });
  await failsAsync(() => B.quoteUpgrade(db, g, adv, end + 1 * DAY), 'NOT_UPGRADABLE'); // في السماح
  const tr = mkStore(db); await B.startTrial(db, tr, { now: T0 }); await failsAsync(() => B.quoteUpgrade(db, tr, adv, T0), 'NOT_UPGRADABLE');
});

test('التخفيض المجدول والإلغاء والتراجع عنه', async () => {
  const db = await open(':memory:'), st = mkStore(db); await B.startTrial(db, st, { now: T0 });
  const pro = await planId(db, 'pro'), basic = await planId(db, 'basic'); const start = Date.UTC(2026, 5, 1);
  await B.activate(db, st, { planId: pro, period: 'month', now: start }); const end = Date.UTC(2026, 6, 1);
  db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('b2',?,'ف2',1)").run(st);
  try { await B.scheduleChange(db, st, { planId: basic, now: start + DAY }); assert.fail('x'); } catch (e) { assert.equal(e.code, 'LIMITS_EXCEEDED'); }
  db.prepare("UPDATE branches SET active=0 WHERE id='b2'").run();
  const sch = await B.scheduleChange(db, st, { planId: basic, now: start + DAY }); assert.equal(sch.pending_plan_id, basic); assert.equal(sch.plan_id, pro, 'current plan unchanged until renewal');
  assert.equal((await B.entitlement(db, st, start + 2 * DAY)).pending.plan_id, basic);
  const ren = await B.activate(db, st, { now: end + 1 * DAY }); assert.equal(ren.plan_id, basic, 'renewal after period end uses the scheduled plan'); assert.equal(ren.pending_plan_id, null); assert.equal(ren.price_snapshot.price_iqd, 25000);
  // الإلغاء
  const c = mkStore(db); await B.startTrial(db, c, { now: T0 }); await failsAsync(() => B.requestCancel(db, c, { reason: 'غالٍ', now: T0 }), 'NOT_PAID');
  await B.activate(db, c, { planId: pro, period: 'month', now: start }); await failsAsync(() => B.requestCancel(db, c, { reason: '', now: start }), 'REASON_REQUIRED');
  const rc = await B.requestCancel(db, c, { reason: 'سعر مرتفع', note: 'x', now: start + 5 * DAY }); assert.equal(rc.cancel_at_period_end, true);
  assert.equal((await B.entitlement(db, c, end - 1)).status, 'cancelled_pending'); assert.equal((await B.entitlement(db, c, end - 1)).can_write, true);
  assert.equal((await B.entitlement(db, c, end)).status, 'readonly');
  assert.equal((await B.undoCancel(db, c, { now: end - 1 })).cancel_at_period_end, false); assert.equal((await B.entitlement(db, c, end)).status, 'grace');
  await B.requestCancel(db, c, { reason: 'سبب آخر', now: end - 10 }); await failsAsync(() => B.undoCancel(db, c, { now: end }), 'CANNOT_UNDO'); await failsAsync(() => B.undoCancel(db, st, { now: end }), 'NOT_CANCELLED');
  const gr = mkStore(db); await B.startTrial(db, gr, { now: T0 }); await B.activate(db, gr, { planId: pro, period: 'month', now: start });
  await failsAsync(() => B.requestCancel(db, gr, { reason: 'في السماح', now: end + DAY }), 'NOT_CANCELLABLE'); assert.equal((await B.entitlement(db, gr, end + DAY + 1)).status, 'grace', 'no cancel during grace: access lasts until grace ends'); // P3-S.1، د2
  await B.activate(db, c, { planId: pro, period: 'month', now: end + 40 * DAY }); assert.equal((await B.getSubscription(db, c)).cancel_at_period_end, false, 'renewal clears cancellation');
});

test('التصريح الموقّع: صحيح، ومزوَّر، ومنتهٍ', async () => {
  const db = await open(':memory:'), st = mkStore(db); await B.startTrial(db, st, { now: T0 });
  const ent = await B.entitlement(db, st, T0 + DAY), tok = B.signEntitlement(ent);
  assert.equal(ent.valid_until, T0 + DAY + 7 * DAY); assert.equal(ent.server_time, T0 + DAY); assert.equal(ent.status, 'trial'); assert.deepEqual(ent.limits, { max_branches: 10, max_users: 20 });
  assert.equal(B.verifyEntitlement(tok, T0 + 2 * DAY).store_id, st);
  const [body, mac] = tok.split('.'), forged = Buffer.from(JSON.stringify({ ...ent, status: 'active', can_write: true, valid_until: 9e15 })).toString('base64url');
  assert.equal(B.verifyEntitlement(forged + '.' + mac, T0), null, 'tampered payload'); assert.equal(B.verifyEntitlement(body + '.' + mac.slice(1) + 'A', T0), null, 'tampered mac');
  assert.equal(B.verifyEntitlement(tok, ent.valid_until + 1), null, 'expired token'); assert.equal(B.verifyEntitlement('', T0), null); assert.equal(B.verifyEntitlement('a.b', T0), null);
});

test('tick: تسجيل كل انتقال حالة مرة واحدة، والأحداث لا تُعدَّل', async () => {
  const db = await open(':memory:'), st = mkStore(db); await B.startTrial(db, st, { now: T0 });
  assert.deepEqual(await B.tick(db, T0 + DAY), []);
  const tr = await B.tick(db, T0 + 15 * DAY); assert.deepEqual(tr, [{ store_id: st, from: 'trial', to: 'readonly' }]);
  assert.deepEqual(await B.tick(db, T0 + 16 * DAY), [], 'idempotent'); assert.deepEqual((await B.tick(db, T0 + 15 * DAY + 91 * DAY)).map((x) => x.to), ['expired']);
  assert.ok(ev(db, st).some((e) => e.type === 'status.readonly') && ev(db, st).some((e) => e.type === 'status.expired'));
  assert.throws(() => db.prepare("UPDATE subscription_events SET actor='x'").run(), /append-only/); assert.throws(() => db.prepare('DELETE FROM subscription_events').run(), /append-only/);
});

test('tick: فشل متجر في المنتصف يُبقي من سبقه مثبَّتاً ولا يلمس الفاشل ولا اللاحق', async () => {
  const db = await open(':memory:'), [s1, s2, s3] = [mkStore(db), mkStore(db), mkStore(db)]; for (const id of [s1, s2, s3]) await B.startTrial(db, id, { now: T0 });
  db.exec(`CREATE TRIGGER t_fail_tick BEFORE INSERT ON subscription_events WHEN NEW.store_id = '${s2}' AND NEW.type LIKE 'status.%' BEGIN SELECT RAISE(ABORT,'forced tick failure'); END`);
  const status = (id) => db.prepare('SELECT last_status FROM subscriptions WHERE store_id=?').get(id).last_status, changed = (id) => ev(db, id).filter((e) => e.type.startsWith('status.')).map((e) => e.type);
  await assert.rejects(() => B.tick(db, T0 + 15 * DAY), /forced tick failure/);
  assert.deepEqual([status(s1), changed(s1)], ['readonly', ['status.readonly']], 'the store before the failing one stays committed');
  assert.deepEqual([status(s2), changed(s2)], ['trial', []], 'the failing store is rolled back'); assert.deepEqual([status(s3), changed(s3)], ['trial', []], 'the store after is untouched');
});

test('الإعدادات: افتراضات، تحقق، وتطبيع', async () => {
  const db = await open(':memory:'); assert.equal((await B.getSettings(db)).trial_days, 14); assert.equal((await B.getSettings(db)).grace_days, 7);
  const s = await B.setSettings(db, { trial_days: 21, expiry_notice_days: [1, 7, 3, 7, 0] }); assert.equal(s.trial_days, 21); assert.deepEqual(s.expiry_notice_days, [7, 3, 1, 0]);
  const f = (p) => assert.rejects(() => B.setSettings(db, p), (e) => e instanceof B.BillingError);
  await f({ trial_days: -1 }); await f({ trial_days: 'abc' }); await f({ trial_days: 1.5 }); await f({ grace_days: 61 }); await f({ nope: 1 }); await f({ trial_plan_code: 'ghost' }); await f({ expiry_notice_days: [1, 'x'] }); await f({ review_days_min: 9, review_days_max: 5 });
  assert.equal((await B.getSettings(db)).review_days_min, 3, 'a rejected patch changes nothing'); const st = mkStore(db); assert.equal((await B.startTrial(db, st, { now: T0 })).trial_ends_at, T0 + 21 * DAY);
});

// ------------------------------- الفرض عبر HTTP -------------------------------
async function harness() {
  const db = await open(':memory:'), srv = http.createServer(createApp(db)); let base;
  const ready = new Promise((r) => srv.listen(0, () => { base = 'http://localhost:' + srv.address().port; r(); }));
  const call = async (method, p, token, b) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, ...(await r.json()) }; };
  const newStore = async (name) => { const reg = await call('POST', '/auth/register', null, { store_name: name, name: 'مالك', password: 'password-1', password_confirm: 'password-1' }); const lg = await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' }); return { id: reg.store_id, token: lg.token }; };
  const push = (tok, ops) => call('POST', '/sync/push', tok, { device: 'd', ops });
  const op = (type, payload, t) => ({ op_id: crypto.randomUUID(), type, payload, t: t == null ? Date.now() : t });
  return { db, srv, ready, call, newStore, push, op, close: () => srv.close() };
}

test('HTTP: متجر جديد = تجربة 14 يوماً بميزات كاملة، والتصريح في /state', async () => {
  const h = await harness(); await h.ready; const st = await h.newStore('متجر التجربة');
  const state = await h.call('GET', '/state', st.token); assert.equal(state.entitlement.status, 'trial'); assert.equal(state.entitlement.days_left, 14); assert.ok(Object.values(state.entitlement.features).every(Boolean));
  assert.equal(B.verifyEntitlement(state.entitlement.token).store_id, st.id);
  const e = await h.call('GET', '/subscription/entitlement', st.token); assert.equal(e.s, 200); assert.equal(e.kind, 'trial'); assert.equal((await h.call('GET', '/subscription/entitlement')).s, 401);
  assert.equal((await h.call('GET', '/analytics', st.token)).s, 200, 'full features during the trial'); h.close();
});

test('HTTP: وضع القراءة فقط يمنع الكتابة ويسمح بالقراءة وبمسارات الدفع والمصادقة', async () => {
  const h = await harness(); await h.ready; const st = await h.newStore('متجر القراءة'), now = Date.now();
  h.db.prepare("UPDATE subscriptions SET kind='paid',period='month',period_end=?,grace_ends_at=? WHERE store_id=?").run(now - 7 * DAY - HOUR, now - HOUR, st.id);
  const state = await h.call('GET', '/state', st.token); assert.equal(state.s, 200); assert.equal(state.entitlement.status, 'readonly'); assert.equal(state.entitlement.can_write, false);
  const u = await h.call('POST', '/users', st.token, { name: 'بائع', role: 'seller', password: 'seller-pass-1' }); assert.equal(u.s, 402); assert.equal(u.error, 'SUBSCRIPTION_READONLY'); assert.match(u.message, /القراءة فقط/);
  assert.equal((await h.call('GET', '/invoices', st.token)).s, 200, 'reads stay open'); assert.equal((await h.call('GET', '/audit', st.token)).s, 200);
  assert.equal((await h.call('POST', '/auth/password', st.token, { old: 'password-1', new: 'password-2' })).ok, true, 'auth routes stay open');
  assert.equal((await h.call('GET', '/subscription/entitlement', st.token)).status, 'readonly'); h.close();
});

test('HTTP: العمليات المعلّقة قبل القطع تُقبل، وبعده أو الأقدم من حد الأوفلاين تُرفض', async () => {
  const h = await harness(); await h.ready; const st = await h.newStore('متجر الأوفلاين'), now = Date.now(), cutoff = now - HOUR;
  h.db.prepare("UPDATE subscriptions SET kind='paid',period='month',period_end=?,grace_ends_at=? WHERE store_id=?").run(cutoff - 7 * DAY, cutoff, st.id);
  const price = (t, v) => h.op('price.set', { prices: { 18: v, 21: v + 10000, 24: v + 20000 } }, t);
  const r = await h.push(st.token, [price(cutoff - HOUR, 80000), price(cutoff + 4 * 60e3, 81000), price(cutoff + 6 * 60e3, 82000), price(now, 83000), price(now - 8 * DAY, 70000)]);
  assert.deepEqual(r.results.map((x) => x.status), ['applied', 'applied', 'rejected', 'rejected', 'rejected']);
  assert.deepEqual(r.results.slice(2).map((x) => x.code), ['SUBSCRIPTION_READONLY', 'SUBSCRIPTION_READONLY', 'SUBSCRIPTION_READONLY']);
  const rows = h.db.prepare("SELECT price FROM price_history WHERE store_id=? AND k=18 ORDER BY id").all(st.id).map((x) => x.price); assert.deepEqual(rows, [80000, 81000]);
  h.close();
});

test('HTTP: بوابات الميزات وحدود الفروع والمستخدمين حسب الباقة', async () => {
  const h = await harness(); await h.ready; const st = await h.newStore('متجر الباقات');
  const setPlan = async (code, period = 'month') => { const pid = await planId(h.db, code); const now = Date.now(); h.db.prepare("UPDATE subscriptions SET plan_id=?,kind='paid',period=?,period_start=?,period_end=?,grace_ends_at=? WHERE store_id=?").run(pid, period, now, now + 30 * DAY, now + 37 * DAY, st.id); };
  await setPlan('basic');
  assert.equal((await h.call('GET', '/analytics', st.token)).error, 'FEATURE_LOCKED'); assert.equal((await h.call('GET', '/ops/overview', st.token)).s, 403); assert.equal((await h.call('POST', '/apikeys', st.token, { name: 'k' })).s, 403);
  const w = await h.push(st.token, [h.op('workshop.set', { id: crypto.randomUUID(), name: 'ورشة', phone: '' })]); assert.deepEqual([w.results[0].status, w.results[0].code], ['rejected', 'FEATURE_LOCKED']);
  const br = (id) => h.op('branch.set', { id, name: 'فرع ' + id });
  assert.equal((await h.push(st.token, [br('b2')])).results[0].code, 'LIMIT_BRANCHES', 'basic allows a single branch');
  const u1 = await h.call('POST', '/users', st.token, { name: 'بائع1', role: 'seller', password: 'seller-pass-1' }), u2 = await h.call('POST', '/users', st.token, { name: 'بائع2', role: 'seller', password: 'seller-pass-1' });
  assert.equal(u1.s, 200); assert.equal(u2.s, 200); const u3 = await h.call('POST', '/users', st.token, { name: 'بائع3', role: 'seller', password: 'seller-pass-1' }); assert.equal(u3.s, 403); assert.equal(u3.error, 'LIMIT_USERS');
  assert.equal((await h.call('POST', '/users/update', st.token, { id: u2.id, active: false })).s, 200); assert.equal((await h.call('POST', '/users', st.token, { name: 'بائع3', role: 'seller', password: 'seller-pass-1' })).s, 200);
  assert.equal((await h.call('POST', '/users/update', st.token, { id: u2.id, active: true })).error, 'LIMIT_USERS', 'reactivation counts too');
  await setPlan('pro'); assert.equal((await h.call('GET', '/analytics', st.token)).s, 200); assert.equal((await h.call('GET', '/ops/overview', st.token)).s, 200); assert.equal((await h.call('POST', '/apikeys', st.token, { name: 'k' })).error, 'FEATURE_LOCKED');
  assert.equal((await h.push(st.token, [br('b2'), br('b3'), br('b4')])).results.map((x) => x.status === 'applied' ? 'ok' : x.code).join(), 'ok,ok,LIMIT_BRANCHES');
  assert.equal((await h.push(st.token, [h.op('branch.set', { id: 'b3', name: 'تعديل اسم', active: true })])).results[0].status, 'applied', 'editing an active branch is not blocked');
  await setPlan('advanced'); const key = await h.call('POST', '/apikeys', st.token, { name: 'k' }); assert.equal(key.s, 200);
  const pub = (k) => fetch(`http://localhost:${h.srv.address().port}/api/v1/prices`, { headers: { 'x-api-key': k } });
  assert.equal((await pub(key.key)).status, 200);
  await setPlan('pro'); const denied = await pub(key.key); assert.equal(denied.status, 403); assert.equal((await denied.json()).error, 'FEATURE_LOCKED', 'public API follows the plan');
  h.db.prepare("UPDATE subscriptions SET plan_id=?,period_end=?,grace_ends_at=? WHERE store_id=?").run(await planId(h.db, 'advanced'), Date.now() - 9 * DAY, Date.now() - 2 * DAY, st.id);
  assert.equal((await h.call('GET', '/state', st.token)).entitlement.status, 'readonly'); h.close();
});

// ---- توصيف (قبل M1.2.11-H3): مسارات النتيجة المستعملة في billing.js — اختبارات توصيف فقط، لا تغيير في شيفرة الإنتاج ----
test('توصيف: أحداث الاشتراك تحمل لقطتي before/after كاملتين لكل انتقال في billing', async () => {
  const db = await open(':memory:'), st = mkStore(db);
  const pro = await planId(db, 'pro'), adv = await planId(db, 'advanced'), basic = await planId(db, 'basic'), trialP = await planId(db, 'trial');
  // نفس حقول brief() في billing.js، تُقرأ من الاشتراك الفعلي
  const pick = (s) => s && { plan_id: s.plan_id, kind: s.kind, period: s.period, trial_ends_at: s.trial_ends_at, period_start: s.period_start, period_end: s.period_end, grace_ends_at: s.grace_ends_at, suspended: !!s.suspended, cancel_at_period_end: !!s.cancel_at_period_end, pending_plan_id: s.pending_plan_id, pending_period: s.pending_period };
  // ينفّذ الانتقال ثم يقارن آخر حدث بالاشتراك الفعلي قبل الاستدعاء (before) وبعده (after)
  const step = async (type, fn) => {
    const before = pick(await B.getSubscription(db, st)); await fn(); const sub = await B.getSubscription(db, st);
    const row = ev(db, st).at(-1), e = { before: row.before == null ? null : JSON.parse(row.before), after: JSON.parse(row.after) };
    assert.equal(row.type, type); assert.deepEqual(e.before, before, type + ': before = الاشتراك قبل الاستدعاء'); assert.deepEqual(e.after, pick(sub), type + ': after = الاشتراك بعد الاستدعاء');
    return { e, sub };
  };
  let r = await step('trial.started', () => B.startTrial(db, st, { now: T0 }));
  assert.equal(r.e.before, null); assert.equal(r.e.after.plan_id, trialP); assert.equal(r.e.after.kind, 'trial'); assert.equal(r.e.after.trial_ends_at, T0 + S.trial_days * DAY);
  const t1 = T0 + 3 * DAY;
  r = await step('activated', () => B.activate(db, st, { planId: pro, period: 'month', now: t1 }));
  assert.equal(r.e.before.kind, 'trial'); assert.equal(r.e.after.plan_id, pro); assert.equal(r.e.after.kind, 'paid'); assert.equal(r.e.after.period, 'month'); assert.equal(r.e.after.period_start, t1); assert.equal(r.e.after.period_end, B.addMonths(t1, 1));
  r = await step('renewed.early', () => B.activate(db, st, { planId: pro, period: 'month', now: T0 + 10 * DAY }));
  assert.equal(r.e.after.plan_id, pro); assert.equal(r.e.after.period, 'month'); assert.equal(r.e.after.period_start, r.e.before.period_end); assert.equal(r.e.after.period_end, B.addMonths(r.e.before.period_end, 1));
  r = await step('admin.extended', () => B.extend(db, st, { days: 5, now: T0 + 11 * DAY, reason: 'تمديد توصيفي' }));
  assert.equal(r.e.after.period_end, r.e.before.period_end + 5 * DAY); assert.equal(r.e.after.grace_ends_at, r.e.after.period_end + S.grace_days * DAY);
  r = await step('admin.plan_changed', () => B.changePlan(db, st, adv, { now: T0 + 12 * DAY, reason: 'ترقية توصيفية' }));
  assert.equal(r.e.before.plan_id, pro); assert.equal(r.e.after.plan_id, adv);
  r = await step('admin.suspended', () => B.setSuspended(db, st, true, { now: T0 + 13 * DAY, reason: 'إيقاف توصيفي' }));
  assert.equal(r.e.before.suspended, false); assert.equal(r.e.before.kind, 'paid'); assert.equal(r.e.after.suspended, true); assert.equal(r.e.after.plan_id, adv);
  r = await step('admin.unsuspended', () => B.setSuspended(db, st, false, { now: T0 + 14 * DAY, reason: 'رفع الإيقاف' }));
  assert.equal(r.e.before.suspended, true); assert.equal(r.e.after.suspended, false);
  r = await step('change.scheduled', () => B.scheduleChange(db, st, { planId: basic, now: T0 + 15 * DAY }));
  assert.equal(r.e.before.pending_plan_id, null); assert.equal(r.e.after.pending_plan_id, basic); assert.equal(r.e.after.pending_period, 'month'); assert.equal(r.e.after.plan_id, adv, 'الباقة الحالية لا تتغير قبل التجديد');
  r = await step('change.unscheduled', () => B.cancelScheduled(db, st, { now: T0 + 16 * DAY }));
  assert.equal(r.e.before.pending_plan_id, basic); assert.equal(r.e.before.pending_period, 'month'); assert.equal(r.e.after.pending_plan_id, null); assert.equal(r.e.after.pending_period, null);
  r = await step('cancel.requested', () => B.requestCancel(db, st, { reason: 'سعر مرتفع', now: T0 + 17 * DAY }));
  assert.equal(r.e.before.cancel_at_period_end, false); assert.equal(r.e.after.cancel_at_period_end, true); assert.equal(r.e.after.plan_id, adv);
  r = await step('cancel.undone', () => B.undoCancel(db, st, { now: T0 + 18 * DAY }));
  assert.equal(r.e.before.cancel_at_period_end, true); assert.equal(r.e.after.cancel_at_period_end, false);
  const cnAt = T0 + 19 * DAY;
  r = await step('cancel.now', () => B.cancelNow(db, st, { reason: 'قرار إداري', now: cnAt }));
  assert.equal(r.e.before.cancel_at_period_end, false); assert.equal(r.e.after.cancel_at_period_end, true); assert.equal(r.e.after.period_end, cnAt); assert.ok(r.e.before.period_end > cnAt);
  r = await step('renewed', () => B.activate(db, st, { planId: adv, period: 'month', now: cnAt + DAY }));
  assert.equal(r.e.before.cancel_at_period_end, true); assert.equal(r.e.after.cancel_at_period_end, false); assert.equal(r.e.after.plan_id, adv); assert.equal(r.e.after.period_start, cnAt + DAY); assert.equal(r.e.after.period_end, B.addMonths(cnAt + DAY, 1));
});

test('توصيف: applyUpgrade يخزّن سعر الباقة الجديدة وإصدار سعرها في price_snapshot', async () => {
  const db = await open(':memory:'), st = mkStore(db); await B.startTrial(db, st, { now: T0 });
  const pro = await planId(db, 'pro'), adv = await planId(db, 'advanced'), start = Date.UTC(2026, 5, 1, 0, 0, 0), at = Date.UTC(2026, 5, 11, 0, 0, 0);
  await B.activate(db, st, { planId: pro, period: 'month', now: start });
  // إصدار سعر ثانٍ للمتقدمة (النسخة 2) كي يختلف عن النسخة الأولى 100000
  db.prepare("INSERT INTO plan_prices(plan_id,period,price_iqd,active,version,created_at) VALUES(?,'month',120000,1,2,?)").run(adv, T0);
  const price = await B.getPrice(db, adv, 'month'); assert.deepEqual([price.price_iqd, price.version], [120000, 2]);
  const r = await B.applyUpgrade(db, st, adv, { now: at, actor: 'system', via: 'payment#9' });
  const sub = await B.getSubscription(db, st);
  for (const snap of [r.subscription.price_snapshot, sub.price_snapshot]) {
    assert.equal(snap.price_iqd, price.price_iqd, 'سعر الباقة الجديدة (لا undefined)'); assert.equal(snap.version, price.version); assert.equal(snap.plan_code, 'advanced'); assert.equal(snap.period, 'month');
    assert.equal(snap.via, 'payment#9'); assert.equal(snap.upgraded_from, pro); assert.equal(snap.prorated_iqd, 46667, '(120000-50000)×20÷30 = 46666.67 → 46667');
  }
  assert.equal(sub.plan_id, adv); assert.equal(r.quote.amount_iqd, 46667);
  const e = ev(db, st).at(-1); assert.equal(e.type, 'upgraded'); assert.equal(JSON.parse(e.before).plan_id, pro); assert.equal(JSON.parse(e.after).plan_id, adv);
});

test('توصيف: scheduleChange يرفض مدة بلا سعر فعّال بالرمز NO_PRICE ولا يحفظ تغييراً معلّقاً', async () => {
  const db = await open(':memory:'), st = mkStore(db); await B.startTrial(db, st, { now: T0 });
  const pro = await planId(db, 'pro'), basic = await planId(db, 'basic'), start = Date.UTC(2026, 5, 1);
  await B.activate(db, st, { planId: pro, period: 'month', now: start }); const nEv = ev(db, st).length;
  db.prepare("UPDATE plan_prices SET active=0 WHERE plan_id=? AND period='quarter'").run(basic);
  try {
    await failsAsync(() => B.scheduleChange(db, st, { planId: basic, period: 'quarter', now: start + DAY }), 'NO_PRICE');
    const s = await B.getSubscription(db, st);
    assert.equal(s.pending_plan_id, null, 'لا باقة معلّقة'); assert.equal(s.pending_period, null); assert.equal(s.plan_id, pro); assert.equal(ev(db, st).length, nEv, 'لا حدث change.scheduled');
  } finally { db.prepare("UPDATE plan_prices SET active=1 WHERE plan_id=? AND period='quarter'").run(basic); }
  // شاهد: بعد إعادة تفعيل السعر ينجح الطلب نفسه، أي أن الرفض كان بسبب السعر وحده
  const ok = await B.scheduleChange(db, st, { planId: basic, period: 'quarter', now: start + DAY }); assert.equal(ok.pending_plan_id, basic); assert.equal(ok.pending_period, 'quarter');
});
