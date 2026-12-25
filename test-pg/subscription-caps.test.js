'use strict';
// P3-S.1 (docs/migration-plan.md «P3-S: PR plan»): capabilities() in lib/domain/capabilities.ts says what a store may do now, and the
// guards of the actions call it, so the answer and the guard cannot disagree. What it proves:
//  1. parity: in every state, for every action it covers, capabilities() says yes if and only if the real action succeeds on a store
//     of its own, and when it says no, the action throws its code, message and HTTP status, and writes nothing;
//  2. the pure function alone: no database and no clock, boundaries of undo (the last millisecond of the paid period) and of the grace
//     period, a missing subscription, and export always allowed;
//  3. d8 (the owner's explicit decision of 2026-12-25): no payment while the store is suspended, with the message to contact the
//     platform: the quote and the order (as before), and now the proof of an order opened before the suspension (refused, nothing
//     written); after the suspension is lifted the same proof goes through;
//  4. d7: an expired store may pay; a suspended one may not; neither may cancel or schedule.
// SQLite in memory, no database server needed; run with test:pg (separate from the 412).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open } = require('../db');
const B = require('../billing');
const P = require('../payments');
const { capabilities, ACTIONS } = require('../lib/domain/capabilities.ts');

const DAY = B.DAY, T0 = Date.UTC(2026, 5, 1, 9, 30, 0);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
let db, basic, pro, adv;
const mk = () => {
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)').run(id, 'م' + id.slice(0, 8), T0);
  db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('main',?,'الرئيسي',1)").run(id);
  return id;
};
const sub = (s) => B.getSubscription(db, s);
const capsOf = async (s, now) => { const x = await sub(s); return capabilities(x, B.computeStatus(x, await B.getSettings(db), now), now); };

const STATES = {
  trial: async (s) => { await B.startTrial(db, s, { now: T0 }); return T0 + DAY; },
  trial_readonly: async (s) => { await B.startTrial(db, s, { now: T0 }); return T0 + 15 * DAY; },
  trial_expired: async (s) => { await B.startTrial(db, s, { now: T0 }); return T0 + (14 + 91) * DAY; },
  partner: async (s) => { await B.ensureSubscription(db, s, T0); return T0 + DAY; },
  active: async (s) => { await B.startTrial(db, s, { now: T0 }); await B.activate(db, s, { planId: pro, period: 'month', now: T0 }); return T0 + DAY; },
  cancelled_pending: async (s) => { await STATES.active(s); await B.requestCancel(db, s, { reason: 'السعر', now: T0 + DAY }); return T0 + 2 * DAY; },
  grace: async (s) => { await STATES.active(s); return (await sub(s)).period_end + DAY; },
  paid_readonly: async (s) => { await STATES.active(s); return (await sub(s)).grace_ends_at + DAY; },
  paid_expired: async (s) => { await STATES.active(s); return (await sub(s)).grace_ends_at + 91 * DAY; },
  cancelled_readonly: async (s) => { await STATES.cancelled_pending(s); return (await sub(s)).period_end + DAY; },
  suspended: async (s) => { await STATES.active(s); await B.setSuspended(db, s, true, { now: T0 + DAY, reason: 'اختبار' }); return T0 + 2 * DAY; },
  scheduled: async (s) => { await STATES.active(s); await B.scheduleChange(db, s, { planId: basic, period: 'month', now: T0 + DAY }); return T0 + 2 * DAY; },
};
const RUN = {
  cancel: (s, now) => B.requestCancel(db, s, { reason: 'السعر', now }),
  undo_cancel: (s, now) => B.undoCancel(db, s, { now }),
  schedule: (s, now) => B.scheduleChange(db, s, { planId: basic, period: 'month', now }),
  cancel_schedule: (s, now) => B.cancelScheduled(db, s, { now }),
  upgrade: (s, now) => B.quoteUpgrade(db, s, adv, now),
  // the state gate of paying (SUSPENDED, PARTNER), with a request that the plan rules accept: renewing the current plan, or an
  // upgrade where a change is scheduled (a renewal there is PENDING_CHANGE, a rule of the plan asked for, not of the state)
  pay: async (s, now) => P.quote(db, s, (await sub(s)).pending_plan_id ? { kind: 'upgrade', plan_id: adv } : { plan_id: pro, period: 'month' }, now),
};

test('setup', async () => {
  db = await open(':memory:');
  [basic, pro, adv] = await Promise.all(['basic', 'pro', 'advanced'].map(async (c) => (await B.getPlanByCode(db, c)).id));
  db.prepare("INSERT INTO payment_methods(id,kind,label,active,created_at) VALUES('M1','zaincash','زين كاش',1,1)").run();
  assert.deepEqual([...ACTIONS].sort(), [...Object.keys(RUN), 'export'].sort());
});

for (const st of Object.keys(STATES)) {
  test(`parity in state ${st}: capabilities() says yes exactly when the action succeeds, and its refusal is the action's own`, async () => {
    for (const [ac, run] of Object.entries(RUN)) {
      const s = mk(), now = await STATES[st](s), cap = (await capsOf(s, now))[ac], before = await sub(s);
      let err = null;
      try { await run(s, now); } catch (e) { err = e; }
      if (cap.ok) assert.equal(err, null, `${st}/${ac}: capabilities says yes, the action threw ${err && err.code}`);
      else {
        assert.ok(err, `${st}/${ac}: capabilities says ${cap.code}, the action succeeded`);
        assert.deepEqual([err.code, err.message, err.status], [cap.code, cap.message, cap.status], `${st}/${ac}`);
        assert.deepEqual(await sub(s), before, `${st}/${ac}: a refusal writes nothing`);
      }
    }
    const s = mk(), now = await STATES[st](s);
    assert.deepEqual((await capsOf(s, now)).export, { ok: true }, `${st}: export always`);
  });
}

test('the pure function: boundaries of undo and of grace, no subscription, partner, and no clock of its own', () => {
  const P_END = T0 + 30 * DAY, G_END = P_END + 7 * DAY;
  const paid = { kind: 'paid', period_end: P_END, grace_ends_at: G_END, cancel_at_period_end: 1 };
  const c = (s, status, now) => capabilities(s, { status }, now);
  assert.deepEqual(c(paid, 'cancelled_pending', P_END - 1).undo_cancel, { ok: true });
  assert.equal(c(paid, 'readonly', P_END).undo_cancel.code, 'CANNOT_UNDO');
  const live = { ...paid, cancel_at_period_end: 0 };
  assert.deepEqual(c(live, 'active', P_END - 1).cancel, { ok: true });
  assert.equal(c(live, 'grace', P_END).cancel.message, 'انتهت المدة المدفوعة، وينتهي الاشتراك وحده بعد مهلة السماح، فلا حاجة لإلغائه');
  assert.deepEqual(c(live, 'grace', P_END).schedule, { ok: true }, 'a downgrade may still be scheduled in grace (d3: it waits for the next payment)');
  assert.equal(c(live, 'grace', P_END).upgrade.code, 'NOT_UPGRADABLE');
  const none = capabilities(null, { status: 'none' }, T0);
  assert.deepEqual(Object.fromEntries(Object.entries(none).map(([k, v]) => [k, v.ok ? 'ok' : v.code])),
    { cancel: 'NOT_PAID', undo_cancel: 'NOT_CANCELLED', schedule: 'NOT_SCHEDULABLE', cancel_schedule: 'NO_PENDING', upgrade: 'NOT_UPGRADABLE', pay: 'ok', export: 'ok' });
  assert.deepEqual(capabilities({ kind: 'partner' }, { status: 'active' }, T0).pay, { ok: false, code: 'PARTNER', message: 'اشتراكك مجاني كشريك تجريبي ولا يحتاج دفعاً', status: 400 });
  const susp = { ...live, suspended: 1 };
  assert.deepEqual(capabilities(susp, { status: 'suspended' }, T0).pay, { ok: false, code: 'SUSPENDED', message: 'الاشتراك موقوف — تواصل مع إدارة المنصة', status: 403 });
  assert.equal(capabilities(susp, { status: 'suspended' }, T0).export.ok, true);
  // the same inputs give the same answer, whatever the real time is
  assert.deepEqual(c(live, 'active', T0), c(live, 'active', T0));
  assert.ok(!/Date\.now|new Date|import /.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'domain', 'capabilities.ts'), 'utf8').replace(/\/\/.*$/gm, '')), 'no clock and no import');
});

test('d7: an expired store may pay, export and nothing else of these; a suspended store may only export', async () => {
  const want = (caps) => Object.fromEntries(Object.entries(caps).map(([k, v]) => [k, v.ok]));
  const e = mk(), en = await STATES.paid_expired(e);
  assert.equal((await B.entitlement(db, e, en)).status, 'expired');
  assert.deepEqual(want(await capsOf(e, en)), { cancel: false, undo_cancel: false, schedule: false, cancel_schedule: false, upgrade: false, pay: true, export: true });
  const s = mk(), sn = await STATES.suspended(s);
  assert.deepEqual(want(await capsOf(s, sn)), { cancel: false, undo_cancel: false, schedule: false, cancel_schedule: false, upgrade: false, pay: false, export: true });
});

test('d8: no payment while suspended — the quote, the order, and the proof of an order opened before the suspension; lifted, the proof goes through', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caps-'));
  try {
    const s = mk(); await B.startTrial(db, s, { now: T0 });
    const now = T0 + DAY, body = { plan_id: pro, period: 'month' };
    const order = await P.createOrder(db, s, null, body, now);
    assert.equal(order.status, 'pending');
    await B.setSuspended(db, s, true, { now, reason: 'اختبار' });
    const refused = (e) => e.code === 'SUSPENDED' && e.status === 403 && e.message === 'الاشتراك موقوف — تواصل مع إدارة المنصة';
    await assert.rejects(() => P.quote(db, s, body, now), refused);
    await assert.rejects(() => P.createOrder(db, s, null, { plan_id: basic, period: 'month' }, now), refused);
    const proof = { order_id: order.id, method_id: 'M1', reference_no: 'REF-1001', paid_at: now, amount: order.amount_iqd, proof: { data: PNG.toString('base64') }, ack_refund_policy: true };
    await assert.rejects(() => P.submitProof(db, s, null, proof, { uploadDir: dir, now }), refused);
    assert.equal(db.prepare('SELECT status FROM payment_orders WHERE id=?').get(order.id).status, 'pending', 'the order is untouched');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM payment_submissions WHERE order_id=?').get(order.id).n, 0, 'no submission');
    assert.equal(fs.readdirSync(dir).length, 0, 'no file written');
    await B.setSuspended(db, s, false, { now, reason: 'اختبار' });
    const done = await P.submitProof(db, s, null, proof, { uploadDir: dir, now });
    assert.equal((done.order || done).status, 'submitted');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('d8 inside the write transaction (P3-S.2, the coordinator\'s note on #310): a suspension between the first check and the write refuses the proof, writes nothing and removes the file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caps-'));
  const write = fs.writeFileSync;
  try {
    const s = mk(); await B.startTrial(db, s, { now: T0 });
    const now = T0 + DAY, order = await P.createOrder(db, s, null, { plan_id: pro, period: 'month' }, now);
    const proof = { order_id: order.id, method_id: 'M1', reference_no: 'REF-2002', paid_at: now, amount: order.amount_iqd, proof: { data: PNG.toString('base64') }, ack_refund_policy: true };
    let hit = 0;
    // the proof file is written after the first check and before the write transaction: the store is suspended right then
    fs.writeFileSync = function (file, ...rest) {
      if (String(file).startsWith(path.join(dir, 'payments'))) { hit++; db.prepare('UPDATE subscriptions SET suspended=1 WHERE store_id=?').run(s); }
      return write.call(this, file, ...rest);
    };
    await assert.rejects(() => P.submitProof(db, s, null, proof, { uploadDir: dir, now }), (e) => e.code === 'SUSPENDED' && e.status === 403 && e.message === 'الاشتراك موقوف — تواصل مع إدارة المنصة');
    fs.writeFileSync = write;
    assert.equal(hit, 1, 'the file was written once, after the first check');
    assert.equal(db.prepare('SELECT status FROM payment_orders WHERE id=?').get(order.id).status, 'pending', 'the order is untouched');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM payment_submissions WHERE order_id=?').get(order.id).n, 0, 'no submission');
    assert.deepEqual(fs.readdirSync(path.join(dir, 'payments')), [], 'the file is removed');
  } finally { fs.writeFileSync = write; fs.rmSync(dir, { recursive: true, force: true }); }
});
