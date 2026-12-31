'use strict';
// P3-U.1 (docs/migration-plan.md «P3-U: PR plan»): the subscription pass on the device (web/src/client/entitlement.ts). What it proves:
//  1. parity: offlineStatus() on an entitlement the server issued gives what billing.computeStatus gives for the same subscription at the
//     same moment, in every state and at every boundary (the last millisecond of the trial, of the paid period, of the grace period),
//     and later too, offline, from the entitlement issued earlier (where only «expired» against «readonly» may differ: the retention is not
//     in the entitlement, and neither state can write);
//  2. writeVerdict() says yes exactly when billing.guardOp accepts an op made at that moment, with the server's message on a refusal,
//     including the five minutes after read-only starts;
//  3. the clock that cannot go back: turning the device clock back (before or after a reload) does not extend access, the server's time
//     plus the time elapsed since it arrived counts, and a new entitlement resets the time seen to the server's;
//  4. pullState() saves the entitlement of /state under its own key, for that store only, and dhahab_client_v1 is as it was;
//  5. the Arabic messages of the three refusals are the server's own, word for word.
// SQLite in memory, no database server needed; run with test:pg (separate from the 412).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { open } = require('../db');
const B = require('../billing');
const E = require('../web/src/client/entitlement.ts');
const C = require('../web/src/client/index.ts');

const DAY = B.DAY, MIN = 6e4, T0 = Date.UTC(2026, 5, 1, 9, 30, 0);
let db, basic, pro;
const mk = () => {
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)').run(id, 'م' + id.slice(0, 8), T0);
  db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('main',?,'الرئيسي',1)").run(id);
  return id;
};
const sub = (s) => B.getSubscription(db, s);
const memStorage = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), _m: m }; };
const pick = (x) => ({ status: x.status, can_write: !!x.can_write, readonly_since: x.readonly_since ?? null, access_ends_at: x.access_ends_at ?? null, days_left: x.days_left ?? null });

// Each state: set it up, and give the moments to check (each boundary, the millisecond before it, and one after).
const STATES = {
  trial: async (s) => { await B.startTrial(db, s, { now: T0 }); const e = (await sub(s)).trial_ends_at; return [T0, T0 + DAY, e - 1, e, e + 1, e + 5 * MIN, e + 5 * MIN + 1, e + 91 * DAY]; },
  partner: async (s) => { await B.ensureSubscription(db, s, T0); return [T0, T0 + 400 * DAY]; },
  active: async (s) => {
    await B.startTrial(db, s, { now: T0 }); await B.activate(db, s, { planId: pro, period: 'month', now: T0 });
    const x = await sub(s); return [T0 + DAY, x.period_end - 1, x.period_end, x.grace_ends_at - 1, x.grace_ends_at, x.grace_ends_at + 5 * MIN, x.grace_ends_at + 5 * MIN + 1, x.grace_ends_at + 200 * DAY];
  },
  cancelled: async (s) => {
    await STATES.active(s); await B.requestCancel(db, s, { reason: 'السعر', now: T0 + DAY });
    const x = await sub(s); return [T0 + 2 * DAY, x.period_end - 1, x.period_end, x.period_end + 5 * MIN, x.period_end + 5 * MIN + 1, x.grace_ends_at];
  },
  suspended: async (s) => { await STATES.active(s); await B.setSuspended(db, s, true, { now: T0 + DAY, reason: 'اختبار' }); return [T0 + DAY, T0 + DAY + 5 * MIN, T0 + DAY + 5 * MIN + 1, T0 + 9 * DAY]; },
  scheduled: async (s) => { await STATES.active(s); await B.scheduleChange(db, s, { planId: basic, period: 'month', now: T0 + DAY }); return [T0 + 2 * DAY]; },
};

test('setup', async () => {
  db = await open(':memory:');
  [basic, pro] = await Promise.all(['basic', 'pro'].map(async (c) => (await B.getPlanByCode(db, c)).id));
});

for (const st of Object.keys(STATES)) {
  test(`parity in state ${st}: offlineStatus() is computeStatus at the moment of issue and later, and writeVerdict() is guardOp`, async () => {
    const s = mk(), times = await STATES[st](s), S = await B.getSettings(db);
    const x = await sub(s);
    for (const t of times) {
      const ent = await B.entitlement(db, s, t);
      assert.equal(ent.server_time, t);
      assert.deepEqual(pick(E.offlineStatus(ent, t)), pick(B.computeStatus(x, S, t)), `${st} at issue ${t - T0}`);
      assert.deepEqual(pick(E.offlineStatus(ent, t)), pick(ent), `${st}: the entitlement says the same at ${t - T0}`);
      const g = await B.guardOp(db, s, { type: 'sale' }, t, t), v = E.writeVerdict(ent, t);
      assert.equal(v.ok, g === null, `${st}: writeVerdict at ${t - T0}`);
      if (g) { assert.equal(v.code, g.code); assert.equal(v.message, g.message); }
    }
    // Offline: the entitlement issued at the first moment, read at every later one.
    const first = await B.entitlement(db, s, times[0]);
    for (const t of times) {
      const off = pick(E.offlineStatus(first, t)), on = pick(B.computeStatus(x, S, t));
      if (on.status === 'expired') assert.equal(off.status, 'readonly', `${st}: expired is read-only offline`); else assert.equal(off.status, on.status, `${st} offline at ${t - T0}`);
      assert.deepEqual({ ...off, status: 0 }, { ...on, status: 0 }, `${st} offline fields at ${t - T0}`);
      const g = await B.guardOp(db, s, { type: 'sale' }, t, t);
      assert.equal(E.writeVerdict(first, t).ok, g === null, `${st}: offline writeVerdict at ${t - T0}`);
    }
  });
}

test('a suspended pass blocks after five minutes from the suspension, and one without a time from its issue, never from now', async () => {
  const s = mk(); await STATES.active(s); const at = T0 + 3 * DAY;
  await B.setSuspended(db, s, true, { now: at, reason: 'اختبار' });
  const ent = await B.entitlement(db, s, at + DAY);
  assert.equal(ent.status, 'suspended'); assert.equal(ent.readonly_since, at);
  assert.equal(E.writeVerdict(ent, at + 5 * MIN).ok, true); assert.equal(E.writeVerdict(ent, at + 5 * MIN + 1).ok, false);
  // Not one the server issues (setSuspended always writes suspended_at): fail closed, counted from the pass's issue time.
  const odd = { ...ent, status: 'active', readonly_since: null, server_time: at + DAY };
  assert.equal(E.offlineStatus(odd, at + 9 * DAY).readonly_since, at + DAY);
  assert.equal(E.writeVerdict(odd, at + DAY + 5 * MIN).ok, true); assert.equal(E.writeVerdict(odd, at + 9 * DAY).ok, false, 'never open as time goes on');
});

test('an expired entitlement stays expired offline, and no entitlement blocks nothing (the server judges at sync)', async () => {
  const s = mk(); await B.startTrial(db, s, { now: T0 });
  const late = (await sub(s)).trial_ends_at + 200 * DAY, ent = await B.entitlement(db, s, late);
  assert.equal(ent.status, 'expired');
  assert.equal(E.offlineStatus(ent, late + DAY).status, 'expired');
  assert.deepEqual(E.writeVerdict(null, late), { ok: true });
});

test('the clock cannot go back: rewinding the device clock, before or after a reload, does not extend access', async () => {
  const s = mk(); await B.startTrial(db, s, { now: T0 });
  const end = (await sub(s)).trial_ends_at, storage = memStorage();
  assert.equal(E.saveEntitlement(storage, await B.entitlement(db, s, end - DAY), end - DAY), true);
  // Offline, a day passes on the device: read-only.
  let st = E.storeStatus(storage, s, end + MIN * 10);
  assert.equal(st.status, 'readonly'); assert.equal(E.writeVerdict(st.ent, st.now).ok, false);
  // The owner turns the clock back two days: still read-only (the time seen is kept).
  st = E.storeStatus(storage, s, end - 2 * DAY);
  assert.equal(st.status, 'readonly'); assert.equal(st.now, end + MIN * 10);
  // After a reload (a new storage object over the same saved text) the same.
  const again = memStorage(Object.fromEntries(storage._m));
  assert.equal(E.storeStatus(again, s, end - 3 * DAY).status, 'readonly');
  // Without ever moving forward: the clock set back right after the entitlement arrived counts from the server's time plus what elapsed.
  const fresh = memStorage();
  E.saveEntitlement(fresh, await B.entitlement(db, s, end - DAY), 1000);
  assert.equal(E.effectiveNow(E.readSaved(fresh), s, 1000 + DAY - 1), end - 1);
  assert.equal(E.storeStatus(fresh, s, 1000 + DAY).status, 'readonly', 'a device clock years behind still ends the trial on time');
  assert.equal(E.effectiveNow(E.readSaved(fresh), s, 500), end, 'a clock set back before arrival never counts less than seen');
  // A new entitlement from the server resets the time seen to the server's: a clock that ran ahead and was put right does not lock the device.
  const ahead = memStorage();
  E.saveEntitlement(ahead, await B.entitlement(db, s, end - 5 * DAY), end - 5 * DAY);
  E.clockNow(ahead, s, end + 30 * DAY); // the clock ran a month ahead
  assert.equal(E.readSaved(ahead).seen, end + 30 * DAY);
  E.saveEntitlement(ahead, await B.entitlement(db, s, end - 4 * DAY), end - 4 * DAY);
  assert.equal(E.readSaved(ahead).seen, end - 4 * DAY);
  assert.equal(E.storeStatus(ahead, s, end - 4 * DAY + MIN).status, 'trial');
  // Stale after valid_until, without blocking a write the subscription allows.
  const S = await B.getSettings(db), ent = await B.entitlement(db, s, end - 20 * DAY > T0 ? end - 20 * DAY : T0);
  const old = memStorage(); E.saveEntitlement(old, ent, ent.server_time);
  const later = ent.server_time + S.entitlement_ttl_days * DAY + 1;
  if (later < end) { const x = E.storeStatus(old, s, later); assert.equal(x.stale, true); assert.equal(E.writeVerdict(x.ent, x.now).ok, true); }
  // Not an entitlement: nothing is written.
  for (const bad of [null, 1, {}, { store_id: '', server_time: 1, valid_until: 2 }, { store_id: s, server_time: 'x', valid_until: 2 }, { store_id: s, server_time: 1 }]) {
    const m = memStorage(); assert.equal(E.saveEntitlement(m, bad, 1), false); assert.equal(m.getItem(E.ENT_KEY), null);
  }
  assert.deepEqual(E.readSaved(memStorage({ [E.ENT_KEY]: '{bad' })), { stores: {}, seen: 0 });
});

test('pullState saves the entitlement of /state under its own key, for its store only, and leaves dhahab_client_v1 as it was', async () => {
  const s = mk(); await B.startTrial(db, s, { now: T0 });
  const ent = { ...(await B.entitlement(db, s, T0)), token: 'tok' };
  const auth = { token: 't', store_id: s, user: { name: 'م', role: 'owner' } };
  const api = (other) => async (m, p) => {
    if (p === '/state') { if (other) C.update(other.storage, (x) => { x.auth = { ...auth, store_id: 'other-store' }; }); return { body: { entitlement: ent, items: [], store: {} }, next: null }; }
    return { body: { rows: [] }, next: null };
  };
  const storage = memStorage(); C.update(storage, (x) => { x.auth = auth; });
  await C.pullState(storage, api(null));
  const saved = E.readSaved(storage);
  assert.equal(saved.stores[s].ent.token, 'tok'); assert.equal(saved.stores[s].ent.status, 'trial'); assert.equal(saved.seen, T0);
  assert.equal('entitlement' in JSON.parse(storage.getItem(C.KEY)), false, 'not in the shared state');
  // The user signs in to another store while /state is on the way: nothing is saved for either.
  const other = memStorage(); C.update(other, (x) => { x.auth = auth; });
  await C.pullState(other, api({ storage: other }));
  assert.equal(other.getItem(E.ENT_KEY), null);
});

test('P3-U.5: writeVerdict with an op type is guardOp on a plan without the feature, and OP_FEATURES is the server\'s', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib/domain/billing.ts'), 'utf8');
  const m = src.match(/const OP_FEATURES: \[RegExp, string\]\[\] = (\[.*\]);/); assert.ok(m);
  assert.equal(String(E.OP_FEATURES.map(([re, f]) => [re.source, f])), String(eval(m[1]).map(([re, f]) => [re.source, f])), 'the same table');
  const s = mk(); await STATES.active(s);
  await B.changePlan(db, s, basic, { reason: 'اختبار', now: T0 + DAY }); // الأساسية: الزبائن وحدها
  const t = T0 + 2 * DAY, ent = await B.entitlement(db, s, t);
  assert.equal(ent.features.customers, true); assert.equal(ent.features.workshop, false);
  for (const type of ['sale', 'item.add', 'customer.set', 'workshop.set', 'workorder.create', 'supplier.set', 'po.create', 'amanah.add', 'amanah.return', 'wa.queue']) {
    const g = await B.guardOp(db, s, { type, payload: {} }, t, t), v = E.writeVerdict(ent, t, type);
    assert.equal(v.ok, g === null, type);
    if (g) { assert.equal(v.code, g.code, type); assert.equal(v.message, g.message, type); }
  }
  assert.equal(E.hasFeature(null, 'workshop'), true, 'no pass: the server judges');
  // Read-only first, as guardOp: a locked feature in a read-only store gives the read-only refusal.
  const late = (await sub(s)).grace_ends_at + DAY, ro = await B.entitlement(db, s, late);
  assert.equal(E.writeVerdict(ro, late, 'workshop.set').code, (await B.guardOp(db, s, { type: 'workshop.set', payload: {} }, late, late)).code);
});

test('the three refusals carry the server\'s Arabic message, word for word, and a bare reply falls back to the same text', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const lit = (f, name) => { const m = src(f).match(new RegExp(`const ${name} = '([^']+)'`)); assert.ok(m, name); return m[1]; };
  assert.equal(E.RO_MSG, require('../lib/i18n/srv-ar.ts').SRV['billing.readonly']); // L.11: نص الخادم في قاموسه
  assert.equal(E.REACCEPT_MSG, require('../lib/i18n/srv-ar.ts').SRV['http.reaccept']); // L.11: نص الخادم في قاموسه
  assert.equal(E.FEATURE_MSG, require('../lib/i18n/srv-ar.ts').SRV['billing.feature_locked_upgrade']); // L.11: نص الخادم في قاموسه
  const err = (code, msg = 'خطأ', st = 402) => new C.ApiError(msg, st, code);
  assert.equal(E.subscriptionMessage(err('SUBSCRIPTION_READONLY', 'نص الخادم')), 'نص الخادم');
  assert.equal(E.subscriptionMessage(err('SUBSCRIPTION_READONLY')), E.RO_MSG);
  assert.equal(E.subscriptionMessage(err('FEATURE_LOCKED', 'خطأ', 403)), E.FEATURE_MSG);
  assert.equal(E.subscriptionMessage(err('LEGAL_REACCEPT_REQUIRED', '', 403)), E.REACCEPT_MSG);
  assert.equal(E.subscriptionMessage(err('INVALID', 'x', 400)), null);
  assert.equal(E.subscriptionMessage(new Error('x')), null);
});
