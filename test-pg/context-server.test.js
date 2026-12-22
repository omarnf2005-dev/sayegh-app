'use strict';
// M1.2b batch 4, PR 4.4: the store context in server.js and users.js ((س1) in docs/migration-plan.md «الدفعة 4: PR plan»), on a real
// PostgreSQL 16 server through the PostgreSQL adapter, whose closed list no longer holds the reads of server.js and of the
// store-bound paths of users.js: any of them sent without a context would be refused (STORE_CONTEXT_MISSING) and the request would
// answer 500. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL. What it proves:
//  1. createStore runs in the new store's context (its INSERT INTO stores is no longer listed) and login reads the candidate
//     store's user in that store's context;
//  2. an authenticated request runs in its user's store context: the reads of /state, /audit, /invoices, /sync/pull, /users,
//     /conflicts, /refunds and /reports/unstamped answer 200 on PostgreSQL;
//  3. resolveSession reads the session in the token's store (st) and refuses a user of another store as AUTH; a token without st
//     (the function's contract in test12.js, SQLite only since 4.8b) is AUTH on PostgreSQL.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const U = require('../users');
const { withStore } = require('../lib/db/store-context.ts');
const { caught, withDb } = require('./lib/ops-pg.js');

let savedEnv;
before(() => { savedEnv = process.env.JWT_SECRET; process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex'); });
after(() => { if (savedEnv === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = savedEnv; });
const { createApp } = require('../server');

const PW = 'owner-pass-1';
async function call(app, method, p, { token, body } = {}) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = { method, url: p, headers: token ? { authorization: 'Bearer ' + token } : {}, async *[Symbol.asyncIterator]() { if (raw) yield raw; } };
  let status, out;
  await new Promise((resolve) => {
    const res = { writeHead(s) { status = s; }, end(b) { out = b; resolve(); } };
    app(req, res);
  });
  return { status, body: JSON.parse(out) };
}

test('createStore and login run in the store context; an authenticated request reads its store on PostgreSQL with no listed site', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-server-'));
  try {
    await withDb(async ({ ha, sql }) => {
      const B = require('../billing'); // createStore starts a trial: the trial plan (withDb has only the partner plan)
      await sql`INSERT INTO plans (id, code, name, trial_eligible, features, created_at) VALUES ('PT', ${B.DEFAULTS.trial_plan_code}, 'تجربة', 1, ${JSON.stringify(Object.fromEntries(B.FEATURES.map((f) => [f, true])))}, 1)`;
      const sid = await U.createStore(ha, 'متجر السياق', 'المالك', PW);
      assert.equal((await sql`SELECT COUNT(*)::int n FROM users WHERE store_id=${sid}`)[0].n, 1, 'createStore wrote its owner');
      const app = createApp(ha, { uploadDir: dir, archiveDir: dir, googleClientId: '' });
      const lg = await call(app, 'POST', '/auth/login', { body: { store_id: sid, name: 'المالك', password: PW } });
      assert.equal(lg.status, 200, JSON.stringify(lg.body));
      const token = lg.body.token;
      for (const p of ['/state', '/audit', '/invoices', '/sync/pull?since=0', '/users', '/conflicts', '/refunds', '/reports/unstamped', '/audit/verify']) {
        const r = await call(app, 'GET', p, { token });
        assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.body)}`);
      }
      const push = await call(app, 'POST', '/sync/push', { token, body: { device: 'd', ops: [{ op_id: 'op-ctx-srv-1', type: 'origin.set', t: Date.now(), payload: { name: 'تركي', active: false } }] } });
      assert.equal(push.status, 200, JSON.stringify(push.body));
      assert.equal(push.body.results[0].status, 'applied', JSON.stringify(push.body.results[0]));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveSession: the session is read in the token store; a user of another store is AUTH; a token without st is AUTH on PostgreSQL', async () => {
  await withDb(async ({ ha }) => {
    const u = await withStore('S1', () => U.mkUser(ha, 'S1', 'المالك', 'owner', PW));
    assert.equal((await U.resolveSession(ha, { sub: u.id, st: 'S1' })).id, u.id);
    assert.equal((await caught(U.resolveSession(ha, { sub: u.id, st: 'S2' }))).code, 'AUTH', 'S1 user with an S2 token');
    assert.equal((await caught(U.resolveSession(ha, { sub: 'nobody', st: 'S1' }))).code, 'AUTH');
    // PR 4.8b (review of 4.8a): no function reads a user by id alone; the st-less contract of test12 holds on SQLite only
    assert.equal((await caught(U.resolveSession(ha, { sub: u.id }))).code, 'AUTH', 'a token without st on PostgreSQL');
    assert.equal((await caught(U.resolveSession(ha, null))).code, 'AUTH');
  });
});
