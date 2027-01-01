'use strict';
// H1, device side (eng-review 2027-01-01). The server refuses ops older than 72 hours in production (OP_TOO_OLD). The device stamped
// op.t with Date.now(), so a phone whose date is days behind would lose every sale it makes. enqueue now stamps the effective clock
// (clockNow: never below the server time of the last entitlement plus what elapsed since), the same clock the subscription guard
// uses. A device clock that is ahead is unchanged (the server caps op.t at its own time, as before).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../web/src/client/index.ts');

const memStorage = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), _m: m }; };
const DAY = 864e5;
const signedIn = (storage, store) => C.update(storage, (s) => { s.auth = { token: 't', store_id: store, user: { name: 'بائع', role: 'seller' } }; s.sid = store; });

test('a device whose clock is 5 days behind stamps its ops with the server-based time, not its own', () => {
  const storage = memStorage(), store = 'store-clock-1', server = Date.now() + 5 * DAY; // the server is 5 days ahead of this device
  signedIn(storage, store);
  // the entitlement came from the server at its time `server`, when the device clock read now
  assert.equal(C.saveEntitlement(storage, { store_id: store, status: 'active', kind: 'paid', can_write: true, readonly_since: null, access_ends_at: null, days_left: 30, plan: null, features: {}, limits: { max_branches: 1, max_users: 3 }, period: 'month', trial_ends_at: null, period_start: server - DAY, period_end: server + 30 * DAY, grace_ends_at: server + 37 * DAY, cancel_at_period_end: false, suspended: false, pending: null, server_time: server, valid_until: server + 30 * DAY }, Date.now()), true);
  const op = C.enqueue(storage, 'attempt.log', { kind: 'unstamped' });
  assert.ok(op.t >= server, `op.t ${op.t} is at least the server time ${server}`);
  assert.ok(op.t - server < 60e3, 'and not far past it');
});

test('without a saved entitlement, and with a device clock that is ahead, op.t is the device time as before', () => {
  const storage = memStorage(), store = 'store-clock-2';
  signedIn(storage, store);
  const before = Date.now(), op = C.enqueue(storage, 'attempt.log', { kind: 'unstamped' });
  assert.ok(op.t >= before && op.t <= Date.now());
});
