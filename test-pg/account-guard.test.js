'use strict';
// FX.5c (docs/migration-plan.md «14. FX ثم P8a», part of SEC-3; the owner's explicit approval 2026-12-30): the per-account sign-in counter
// is in the database (login_guard, key «acct:<account>»), not in the process's memory, so a restart does not wipe it and two servers on
// one database share it. The rule stays as it was: the fifth failure locks the account for 60 seconds, then the count starts again, and
// a success clears it. What it proves:
//  1. store sign-in on SQLite and on PostgreSQL: failures counted with one Map and another (a restart) still lock at the fifth, with no
//     address too; the lock ends at its instant; a success clears the account row;
//  2. platform sign-in over HTTP: two servers on one database (two createApp) share the count: three failures on one and two on the
//     other lock the account on both (429 LOCKED, «انتظر دقيقة»), from any address; and a success clears it.
// Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) { console.error('test:pg needs DATABASE_URL'); process.exit(1); }
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const U = require('../lib/domain/users.ts');
const A = require('../lib/domain/admin.ts');
const { totp } = require('../lib/auth/totp.ts');
const { createApp } = require('../server.js');
const { withDb } = require('./lib/ops-pg.js');

const PW = 'owner-pass-1';
async function both(fn) {
  const db = await dbjs.open(':memory:');
  await fn({ db, one: (s, p = []) => db.prepare(s).get(...p), name: 'SQLite' });
  await withDb(async ({ ha, sql }) => {
    await sql`INSERT INTO plans (id, code, name, internal, features, created_at) VALUES ('PT', 'trial', 'تجربة', 1, '{}', 1)`; // a new store starts on the trial plan
    const pg = (s) => { let i = 0; return s.replace(/\?/g, () => '$' + ++i); };
    await fn({ db: ha, one: async (s, p = []) => (await sql.unsafe(pg(s), p))[0], name: 'PostgreSQL' });
  }, { items: [] });
}
const rejectOf = async (fn) => { try { await fn(); } catch (e) { return e; } throw new Error('expected a rejection'); };

test('FX.5c store sign-in: the account count is in the database, survives a new Map, locks with no address, and a success clears it', async () => {
  await both(async ({ db, one, name }) => {
    const sid = (await U.register(db, { store_name: 'متجر الحساب ' + name, name: 'المالك', password: PW, password_confirm: PW })).store_id;
    const k = 'acct:' + sid.toLowerCase() + '|المالك', row = () => one('SELECT fails, lock_until FROM login_guard WHERE k=?', [k]);
    const bad = { store_id: sid, name: 'المالك', password: 'wrong-password' }, good = { ...bad, password: PW };
    for (let i = 0; i < 3; i++) assert.equal((await rejectOf(() => U.login(db, new Map(), bad, '10.0.0.' + i))).code, 'AUTH', `${name}: try ${i + 1}`);
    assert.equal(Number((await row()).fails), 3, `${name}: three failures from three addresses, each with its own Map, all counted`);
    await rejectOf(() => U.login(db, new Map(), bad)); // no address: the account counter still counts
    const t5 = Date.now(); assert.equal((await rejectOf(() => U.login(db, new Map(), bad))).code, 'AUTH', `${name}: the fifth is still AUTH`);
    const r = await row(); assert.equal(Number(r.fails), 0, `${name}: the count starts again`); assert.ok(Number(r.lock_until) >= t5 + 60e3 && Number(r.lock_until) <= Date.now() + 60e3, `${name}: locked 60 s`);
    assert.equal((await rejectOf(() => U.login(db, new Map(), good, '10.9.9.9'))).code, 'LOCKED', `${name}: locked even with the right password, from a new address and a new Map`);
    await one('UPDATE login_guard SET lock_until=? WHERE k=?', [Date.now(), k]); // the lock ends at its instant
    assert.equal((await rejectOf(() => U.login(db, new Map(), bad))).code, 'AUTH', `${name}: free at the instant it ends`);
    assert.equal((await U.login(db, new Map(), good)).user.name, 'المالك');
    assert.equal(await row(), undefined, `${name}: a success clears the account row`);
  });
});

test('FX.5c platform sign-in: two servers on one database share the account count, from any address, and a success clears it', async () => {
  const db = await dbjs.open(':memory:');
  const a = await A.createAdmin(db, { name: 'owner-acct', password: 'admin-pass-12345', role: 'owner' });
  const srvs = [], bases = [];
  for (let i = 0; i < 2; i++) { const s = http.createServer(createApp(db, { googleClientId: '' })); await new Promise((r) => s.listen(0, '127.0.0.1', r)); srvs.push(s); bases.push(`http://127.0.0.1:${s.address().port}`); }
  const post = async (b, body) => { const r = await fetch(b + '/admin/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { s: r.status, ...(await r.json()) }; };
  try {
    const bad = { name: 'owner-acct', password: 'wrong-pass-1', code: '000000' }, good = () => ({ name: 'owner-acct', password: 'admin-pass-12345', code: totp(a.totp_secret) });
    for (let i = 0; i < 3; i++) assert.equal((await post(bases[0], bad)).s, 401, 'server 1, try ' + (i + 1));
    for (let i = 0; i < 2; i++) assert.equal((await post(bases[1], bad)).s, 401, 'server 2, try ' + (i + 1));
    for (const b of bases) {
      const locked = await post(b, good());
      assert.equal(locked.s, 429); assert.deepEqual({ error: locked.error, message: locked.message }, { error: 'LOCKED', message: 'محاولات كثيرة، انتظر دقيقة' }, 'locked on both servers');
    }
    assert.ok(db.prepare("SELECT lock_until FROM login_guard WHERE k='acct:admin:owner-acct'").get().lock_until > Date.now(), 'the account row is locked');
    db.prepare("UPDATE login_guard SET lock_until=? WHERE k LIKE '%admin:owner-acct'").run(Date.now()); // the account and its pair (same address here) end their lock
    const ok = await post(bases[1], good()); assert.equal(ok.s, 200); assert.ok(ok.token);
    assert.equal(db.prepare("SELECT 1 FROM login_guard WHERE k='acct:admin:owner-acct'").get(), undefined, 'a success clears the account row');
  } finally { for (const s of srvs) await new Promise((r) => s.close(r)); }
});
