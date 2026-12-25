'use strict';
// P3-S.0 (docs/migration-plan.md «P3-S: PR plan»): a characterization of what billing's subscription actions do today, before
// capabilities() (P3-S.1) takes over their guards. For every state × every action that exists in lib/domain/billing.ts, the code
// and Arabic message it throws, or what it leaves behind (the event it logs and the status after). Tests only: no production
// code changes. What P3-S.1 changes on purpose, by the owner's decisions d1, d2 and d7, shows here as a changed row, named in
// that PR. Each case runs on a store of its own (subscription_events is append-only, and the actions open their own transactions).
// SQLite in memory, no database server needed; run with test:pg (separate from the 412).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { open } = require('../db');
const B = require('../billing');

const DAY = B.DAY, T0 = Date.UTC(2026, 5, 1, 9, 30, 0);
let db, basic, pro, adv;
const mk = () => {
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)').run(id, 'م' + id.slice(0, 8), T0);
  db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('main',?,'الرئيسي',1)").run(id);
  return id;
};
const sub = (s) => B.getSubscription(db, s);
const lastEvent = (s) => db.prepare('SELECT type FROM subscription_events WHERE store_id=? ORDER BY id DESC LIMIT 1').get(s).type;

// Each state: set the store up, and return the moment («now») at which it is in that state.
const STATES = {
  trial: async (s) => { await B.startTrial(db, s, { now: T0 }); return T0 + DAY; },
  trial_readonly: async (s) => { await B.startTrial(db, s, { now: T0 }); return T0 + 15 * DAY; },
  trial_expired: async (s) => { await B.startTrial(db, s, { now: T0 }); return T0 + (14 + 91) * DAY; },
  partner: async (s) => { await B.ensureSubscription(db, s, T0); return T0 + DAY; },
  active: async (s) => { await B.startTrial(db, s, { now: T0 }); await B.activate(db, s, { planId: pro, period: 'month', now: T0 }); return T0 + DAY; },
  cancelled_pending: async (s) => { await STATES.active(s); await B.requestCancel(db, s, { reason: 'السعر', now: T0 + DAY }); return T0 + 2 * DAY; },
  grace: async (s) => { await STATES.active(s); return (await sub(s)).period_end + DAY; },
  paid_readonly: async (s) => { await STATES.active(s); return (await sub(s)).grace_ends_at + DAY; },
  cancelled_readonly: async (s) => { await STATES.cancelled_pending(s); return (await sub(s)).period_end + DAY; },
  suspended: async (s) => { await STATES.active(s); await B.setSuspended(db, s, true, { now: T0 + DAY, reason: 'اختبار' }); return T0 + 2 * DAY; },
  scheduled: async (s) => { await STATES.active(s); await B.scheduleChange(db, s, { planId: basic, period: 'month', now: T0 + DAY }); return T0 + 2 * DAY; },
};
const STATUS = { trial: 'trial', trial_readonly: 'readonly', trial_expired: 'expired', partner: 'active', active: 'active', cancelled_pending: 'cancelled_pending',
  grace: 'grace', paid_readonly: 'readonly', cancelled_readonly: 'readonly', suspended: 'suspended', scheduled: 'active' };
const ACTIONS = {
  cancel: (s, now) => B.requestCancel(db, s, { reason: 'السعر', now }),
  undo_cancel: (s, now) => B.undoCancel(db, s, { now }),
  schedule: (s, now) => B.scheduleChange(db, s, { planId: basic, period: 'month', now }),
  cancel_schedule: (s, now) => B.cancelScheduled(db, s, { now }),
  upgrade: (s, now) => B.quoteUpgrade(db, s, adv, now),
  renew: (s, now) => B.activate(db, s, { planId: pro, period: 'month', now }),
  subscribe_other: (s, now) => B.activate(db, s, { planId: basic, period: 'month', now }),
};
const MSG = {
  NOT_PAID: ['لا يوجد اشتراك مدفوع لإلغائه', 400],
  NOT_CANCELLED: ['لا يوجد إلغاء مجدول', 400],
  NOT_SCHEDULABLE: ['التغيير المجدول متاح للاشتراك المدفوع فقط', 400],
  NO_PENDING: ['لا يوجد تغيير مجدول', 400],
  NOT_UPGRADABLE: ['الترقية متاحة للاشتراك المدفوع الفعّال فقط', 400],
  USE_UPGRADE_OR_SCHEDULE: ['لتغيير الباقة قبل انتهاء الفترة استخدم الترقية أو جدول التغيير لنهاية الفترة', 400],
  NOT_CANCELLABLE: ['لا يمكن الإلغاء في الحالة الحالية', 400],
  CANNOT_UNDO: ['انتهت الفترة؛ جدّد الاشتراك بدل التراجع عن الإلغاء', 400],
  PENDING_CHANGE: ['لديك تغيير باقة مجدول؛ ألغِه أو انتظر نهاية الفترة قبل التجديد', 409],
};
// What each action does in each state today. A code is a refusal (with MSG); «event → status» is a success that logged that event
// and left the store in that status; «quote» is a successful upgrade quote (it writes nothing).
const NO_PAID = { cancel: 'NOT_PAID', undo_cancel: 'NOT_CANCELLED', schedule: 'NOT_SCHEDULABLE', cancel_schedule: 'NO_PENDING', upgrade: 'NOT_UPGRADABLE',
  renew: 'activated → active', subscribe_other: 'activated → active' };
const LAPSED = { cancel: 'NOT_CANCELLABLE', undo_cancel: 'NOT_CANCELLED', schedule: 'NOT_SCHEDULABLE', cancel_schedule: 'NO_PENDING', upgrade: 'NOT_UPGRADABLE',
  renew: 'renewed → active', subscribe_other: 'renewed → active' };
const TODAY = {
  trial: NO_PAID, trial_readonly: NO_PAID, trial_expired: NO_PAID, partner: NO_PAID,
  active: { cancel: 'cancel.requested → cancelled_pending', undo_cancel: 'NOT_CANCELLED', schedule: 'change.scheduled → active', cancel_schedule: 'NO_PENDING',
    upgrade: 'quote', renew: 'renewed.early → active', subscribe_other: 'USE_UPGRADE_OR_SCHEDULE' },
  cancelled_pending: { cancel: 'NOT_CANCELLABLE', undo_cancel: 'cancel.undone → active', schedule: 'NOT_SCHEDULABLE', cancel_schedule: 'NO_PENDING',
    upgrade: 'NOT_UPGRADABLE', renew: 'renewed.early → active', subscribe_other: 'USE_UPGRADE_OR_SCHEDULE' },
  // d2: a cancel in the grace period leaves the store read-only at once (the paid period has already ended).
  grace: { cancel: 'cancel.requested → readonly', undo_cancel: 'NOT_CANCELLED', schedule: 'change.scheduled → grace', cancel_schedule: 'NO_PENDING',
    upgrade: 'NOT_UPGRADABLE', renew: 'renewed → active', subscribe_other: 'renewed → active' },
  paid_readonly: LAPSED,
  cancelled_readonly: { ...LAPSED, undo_cancel: 'CANNOT_UNDO' },
  // d7: renewing a suspended store succeeds and leaves it suspended (the platform owner lifts a suspension).
  suspended: { ...LAPSED, renew: 'renewed → suspended', subscribe_other: 'renewed → suspended' },
  scheduled: { cancel: 'cancel.requested → cancelled_pending', undo_cancel: 'NOT_CANCELLED', schedule: 'change.scheduled → active', cancel_schedule: 'change.unscheduled → active',
    upgrade: 'quote', renew: 'PENDING_CHANGE', subscribe_other: 'USE_UPGRADE_OR_SCHEDULE' },
};

test('setup: the seeded plans and the states as computeStatus names them', async () => {
  db = await open(':memory:');
  [basic, pro, adv] = await Promise.all(['basic', 'pro', 'advanced'].map(async (c) => (await B.getPlanByCode(db, c)).id));
  assert.ok(basic && pro && adv);
  assert.deepEqual(Object.keys(TODAY).sort(), Object.keys(STATES).sort());
  for (const [st, set] of Object.entries(STATES)) {
    const s = mk(), now = await set(s);
    assert.equal((await B.entitlement(db, s, now)).status, STATUS[st], st);
  }
});

for (const st of Object.keys(STATES)) {
  test(`today, in state ${st}: every action's refusal (code, message, HTTP status) or its event and the status after`, async () => {
    for (const [ac, run] of Object.entries(ACTIONS)) {
      const want = TODAY[st][ac], s = mk(), now = await STATES[st](s), before = await sub(s);
      let got;
      try {
        const r = await run(s, now);
        got = ac === 'upgrade' ? (Number.isSafeInteger(r.amount_iqd) && r.amount_iqd > 0 ? 'quote' : 'bad quote') : lastEvent(s) + ' → ' + (await B.entitlement(db, s, now)).status;
      } catch (e) {
        assert.ok(e instanceof B.BillingError, `${st}/${ac}: ${e && e.message}`);
        got = e.code;
        assert.deepEqual([e.message, e.status], MSG[e.code], `${st}/${ac}: message of ${e.code}`);
        assert.deepEqual(await sub(s), before, `${st}/${ac}: a refusal writes nothing`);
      }
      assert.equal(got, want, `${st}/${ac}`);
    }
  });
}

test('d2 today in detail: cancelling in grace makes the store read-only from the end of the paid period, with no undo', async () => {
  const s = mk(), now = await STATES.grace(s), { period_end } = await sub(s);
  await B.requestCancel(db, s, { reason: 'السعر', now });
  const e = await B.entitlement(db, s, now);
  assert.equal(e.status, 'readonly'); assert.equal(e.can_write, false); assert.equal(e.readonly_since, period_end);
  await assert.rejects(() => B.undoCancel(db, s, { now }), (x) => x.code === 'CANNOT_UNDO');
});

test('d3 today in detail: a scheduled change waits for the next renewal payment; with no payment the subscription lapses as before', async () => {
  const s = mk(); await STATES.scheduled(s);
  const { period_end, grace_ends_at } = await sub(s);
  assert.equal((await sub(s)).plan_id, pro, 'still on the current plan');
  assert.equal((await B.entitlement(db, s, period_end + DAY)).status, 'grace');
  assert.equal((await B.entitlement(db, s, grace_ends_at + DAY)).status, 'readonly');
  const after = await B.activate(db, s, { now: period_end + DAY }); // a renewal with no plan named takes the scheduled one
  assert.equal(after.plan_id, basic); assert.equal(after.pending_plan_id, null);
  // and scheduling clears a cancel; cancelling clears a schedule
  const c = mk(); await STATES.cancelled_pending(c);
  await assert.rejects(() => B.scheduleChange(db, c, { planId: basic, period: 'month', now: T0 + 2 * DAY }), (x) => x.code === 'NOT_SCHEDULABLE');
  const d = mk(); await STATES.scheduled(d);
  const x = await B.requestCancel(db, d, { reason: 'السعر', now: T0 + 2 * DAY });
  assert.equal(x.pending_plan_id, null); assert.equal(!!x.cancel_at_period_end, true);
});

test('cancel needs a reason of two characters at least, before any state check', async () => {
  for (const reason of [undefined, '', ' ', 'x', '  y ']) {
    const s = mk(); await STATES.active(s);
    await assert.rejects(() => B.requestCancel(db, s, { reason, now: T0 + DAY }), (e) => e.code === 'REASON_REQUIRED' && e.message === 'اختر سبب الإلغاء', JSON.stringify(reason));
  }
  const t = mk(); await STATES.trial(t);
  await assert.rejects(() => B.requestCancel(db, t, { reason: '', now: T0 + DAY }), (e) => e.code === 'REASON_REQUIRED', 'the reason before NOT_PAID');
});
