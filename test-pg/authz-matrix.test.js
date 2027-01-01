'use strict';
// P8a.1 (docs/migration-plan.md «14. FX ثم P8a»): the authorization matrix. Every store route × every role × every subscription state,
// on the live server, against the rule each route declares in the `sub` column of test-pg/fixtures/routes.json:
//  - "open": no token is needed, so no role and no state changes the answer;
//  - otherwise three gates, each "block" or "pass": `feature` (403 FEATURE_LOCKED when the plan has none of the route's features),
//    `readonly` (402 SUBSCRIPTION_READONLY when the subscription cannot write), `reaccept` (403 LEGAL_REACCEPT_REQUIRED for the owner
//    while a document published with a re-acceptance request waits); a role the route refuses gets 403 FORBIDDEN in every state.
// The states: trial, active, cancelled at period end, cancelled and ended (no grace), grace, read-only, expired, suspended, an active plan with no feature, and a
// trial with a document waiting for re-acceptance. The subscription row is set before every request, so a route that changes it
// (a cancellation with an empty body, say) cannot leak into the next one.
// A route with no rule fails (proved once by deleting one route's `sub` locally; not merged). The rules are written by hand or, on
// purpose only, from the live server: UPDATE_AUTHZ=1 node --test test-pg/authz-matrix.test.js, then review git diff.
// The cross-store half of the matrix (SEC-2) is test-pg/cross-store-matrix.test.js, which reads every authenticated route from the
// same sources. SQLite in memory: runs in test:pg with the rest of test-pg/ (the 412 stay untouched).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

const FIXTURE = path.join(__dirname, 'fixtures', 'routes.json');
const ROLES = ['owner', 'seller', 'accountant', 'manager'];
const DAY = 864e5;
const GATES = { FEATURE_LOCKED: 'feature', SUBSCRIPTION_READONLY: 'readonly', LEGAL_REACCEPT_REQUIRED: 'reaccept', FORBIDDEN: 'role' };
// each state: how to write the subscription row, whether it can write, whether the plan has its features, whether a document waits
// reaccept last: it publishes a document that no state after it may see
const STATES = {
  trial: { set: (now) => ({ kind: 'trial', plan: 'trial', trial_ends_at: now + 10 * DAY }), write: true, features: true },
  active: { set: (now) => ({ kind: 'paid', plan: 'trial', period_end: now + 20 * DAY, grace_ends_at: now + 27 * DAY }), write: true, features: true },
  cancelled_pending: { set: (now) => ({ kind: 'paid', plan: 'trial', period_end: now + 20 * DAY, grace_ends_at: now + 27 * DAY, cancel: 1 }), write: true, features: true },
  cancelled_ended: { set: (now) => ({ kind: 'paid', plan: 'trial', period_end: now - DAY, grace_ends_at: now + 6 * DAY, cancel: 1 }), write: false, features: true }, // a cancellation has no grace
  grace: { set: (now) => ({ kind: 'paid', plan: 'trial', period_end: now - DAY, grace_ends_at: now + 6 * DAY }), write: true, features: true },
  readonly: { set: (now) => ({ kind: 'trial', plan: 'trial', trial_ends_at: now - DAY }), write: false, features: true },
  expired: { set: (now) => ({ kind: 'trial', plan: 'trial', trial_ends_at: now - 200 * DAY }), write: false, features: true },
  suspended: { set: (now) => ({ kind: 'trial', plan: 'trial', trial_ends_at: now + 10 * DAY, suspended: 1 }), write: false, features: true },
  no_features: { set: (now) => ({ kind: 'paid', plan: 'bare', period_end: now + 20 * DAY, grace_ends_at: now + 27 * DAY }), write: true, features: false },
  reaccept: { set: (now) => ({ kind: 'trial', plan: 'trial', trial_ends_at: now + 10 * DAY }), write: true, features: true, reaccept: true },
};

/** What the declared rule says a role gets in a state: 'pass' or the gate that answers. */
function expected(route, role, state) {
  const s = STATES[state], sub = route.sub;
  if (sub === 'open') return 'pass';
  if (!route.roles.includes(role)) return 'role';
  if (sub.feature === 'block' && !s.features) return 'feature';
  if (sub.readonly === 'block' && !s.write) return 'readonly';
  if (sub.reaccept === 'block' && s.reaccept && role === 'owner') return 'reaccept';
  return 'pass';
}

/** The live matrix: for every store route of the fixture, role and state, 'pass' or the gate that answered. */
async function liveMatrix(routes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'authz-'));
  const db = await dbjs.open(':memory:');
  const srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), backupDir: path.join(dir, 'backups'), googleClientId: '' }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, p, token, body) => {
    const r = await fetch(base + p, { method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* not JSON */ }
    return { s: r.status, error: j && j.error };
  };
  try {
    const reg = await call('POST', '/auth/register', null, { store_name: 'متجر المصفوفة', name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1', accept_legal: true });
    const sid = db.prepare('SELECT id FROM stores ORDER BY created_at DESC LIMIT 1').get().id;
    assert.ok(reg.s === 200, 'registered');
    const login = async (name, password) => { const r = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ store_id: sid, name, password }) }); return (await r.json()).token; };
    const tokens = { owner: await login('المالك', 'owner-pass-1') };
    for (const role of ROLES.slice(1)) { await call('POST', '/users', tokens.owner, { name: 'مستخدم ' + role, role, password: role + '-pass-1' }); tokens[role] = await login('مستخدم ' + role, role + '-pass-1'); }
    const trialPlan = db.prepare('SELECT plan_id FROM subscriptions WHERE store_id=?').get(sid).plan_id;
    db.prepare("INSERT INTO plans(id,code,name,features,max_branches,max_users,created_at) VALUES('bare','bare','بلا ميزات','{}',NULL,NULL,1)").run();
    const users = db.prepare('SELECT id FROM users WHERE store_id=?').all(sid).map((u) => u.id);
    const reset = (state) => {
      const now = Date.now(), v = STATES[state].set(now);
      db.prepare(`UPDATE subscriptions SET kind=?, plan_id=?, trial_ends_at=?, period_start=?, period_end=?, grace_ends_at=?, cancel_at_period_end=?, suspended=?, suspended_at=?,
        pending_plan_id=NULL, pending_period=NULL WHERE store_id=?`).run(v.kind, v.plan === 'bare' ? 'bare' : trialPlan, v.trial_ends_at ?? null, v.kind === 'paid' ? now - 10 * DAY : null,
        v.period_end ?? null, v.grace_ends_at ?? null, v.cancel || 0, v.suspended || 0, v.suspended ? now - DAY : null, sid);
      db.prepare("UPDATE users SET active=1 WHERE store_id=?").run(sid); // an empty body never deactivates anyone, but the matrix does not rely on it
      for (const id of users) db.prepare('UPDATE users SET sess_ver=0, sess_keep=NULL WHERE id=?').run(id);
      db.prepare("DELETE FROM login_guard WHERE k LIKE 'rev:%'").run(); // L2: POST /auth/logout revokes the calling session; each cell starts with it live
    };
    const out = {};
    for (const state of Object.keys(STATES)) {
      // published documents are append-only, so the waiting document comes in the last state and stays
      if (STATES[state].reaccept) db.prepare("INSERT INTO legal_documents(id,kind,version,title,body,status,requires_reacceptance,published_at,created_at) VALUES('authz-reaccept','terms',999,'شروط','نص','published',1,?,?)").run(Date.now(), Date.now());
      for (const r of routes) {
        for (const role of ROLES) {
          reset(state);
          const x = await call(r.method, r.path, r.open ? undefined : tokens[role], r.method === 'POST' ? {} : undefined);
          out[`${r.method} ${r.path} | ${role} | ${state}`] = GATES[x.error] && !(x.error === 'FORBIDDEN' && r.open) ? GATES[x.error] : 'pass';
          if (r.open) break; // an open route reads no token
        }
      }
    }
    return out;
  } finally {
    await new Promise((r) => srv.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The rule a route's live answers show: what UPDATE_AUTHZ=1 writes. */
function ruleOf(r, live) {
  if (r.open) return 'open';
  const at = (state) => live[`${r.method} ${r.path} | ${r.roles[0]} | ${state}`];
  return { feature: at('no_features') === 'feature' ? 'block' : 'pass', readonly: at('readonly') === 'readonly' ? 'block' : 'pass',
    reaccept: r.roles.includes('owner') && live[`${r.method} ${r.path} | owner | reaccept`] === 'reaccept' ? 'block' : 'pass' };
}

test('P8a.1 every store route declares its subscription rule (a route with no rule fails here)', () => {
  const fx = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const missing = fx.store.filter((r) => r.sub === undefined).map((r) => r.method + ' ' + r.path);
  if (process.env.UPDATE_AUTHZ !== '1') assert.deepEqual(missing, [], 'routes with no rule in the sub column of test-pg/fixtures/routes.json');
  for (const r of fx.store.filter((x) => x.sub !== undefined)) {
    if (r.open) { assert.equal(r.sub, 'open', r.path + ': an open route is "open"'); continue; }
    assert.deepEqual(Object.keys(r.sub).sort(), ['feature', 'reaccept', 'readonly'], r.path);
    for (const v of Object.values(r.sub)) assert.ok(v === 'block' || v === 'pass', r.path);
    if (r.method === 'GET') assert.deepEqual([r.sub.readonly, r.sub.reaccept], ['pass', 'pass'], r.path + ': a read is never blocked for writing');
  }
});

test('P8a.1 the live matrix: every store route × every role × every subscription state is what its rule says', async () => {
  const fx = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const live = await liveMatrix(fx.store);
  if (process.env.UPDATE_AUTHZ === '1') {
    for (const r of fx.store) r.sub = ruleOf(r, live);
    fs.writeFileSync(FIXTURE, JSON.stringify(fx, null, 2) + '\n');
  }
  const diff = [];
  for (const r of fx.store) for (const role of r.open ? [ROLES[0]] : ROLES) for (const state of Object.keys(STATES)) {
    const k = `${r.method} ${r.path} | ${role} | ${state}`, want = expected(r, role, state);
    if (live[k] !== want) diff.push(`${k}: live ${live[k]}, rule ${want}`);
  }
  assert.deepEqual(diff, []);
  const cells = Object.keys(live).length;
  assert.equal(cells, fx.store.filter((r) => !r.open).length * ROLES.length * 10 + fx.store.filter((r) => r.open).length * 10, 'every cell was probed');
  // the matrix is not trivial: each gate answers somewhere, and every state lets something through
  const seen = new Set(Object.values(live));
  for (const g of ['pass', 'role', 'feature', 'readonly', 'reaccept']) assert.ok(seen.has(g), 'some cell answers ' + g);
  for (const state of Object.keys(STATES)) assert.ok(Object.entries(live).some(([k, v]) => k.endsWith('| ' + state) && v === 'pass'), state + ': something passes');
});
