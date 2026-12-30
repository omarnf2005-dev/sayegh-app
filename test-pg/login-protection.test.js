'use strict';
// FX.5b (docs/migration-plan.md «14. FX ثم P8a», part of SEC-3): failed sign-in counters in the database (login_guard), per IP and per
// IP + account pair, with a lock that doubles at each repeat. What it proves:
//  1. the rules on SQLite and on PostgreSQL: the pair locks at the fifth failure for a minute, then two, four… up to an hour; the IP
//     at the hundredth for five minutes, then ten… up to a day; the count starts again after each lock; a success clears the pair
//     alone; rows untouched for a day and not locked are deleted, a locked one stays; no address, no counter;
//  2. store sign-in over HTTP: an address past its limit is refused LOCKED even with the right password, another address signs in;
//     two failures then a success leave the address counted and the pair gone; (the per-account counter moved to the same table in FX.5c: test-pg/account-guard.test.js);
//  3. platform sign-in over HTTP: the same, with 429 LOCKED, from the client address behind the proxy;
//  4. on PostgreSQL the cleanup can use its index (EXPLAIN), and the table is written by dhahab_app outside any store context.
// Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) { console.error('test:pg needs DATABASE_URL'); process.exit(1); }
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const G = require('../lib/auth/guard.ts');
const { withDb } = require('./lib/ops-pg.js');

const MIN = 60e3, HOUR = 3600e3, T0 = Date.UTC(2026, 11, 30, 9, 0, 0);
async function both(fn) {
  const db = await dbjs.open(':memory:');
  await fn({ db, one: (s, p = []) => db.prepare(s).get(...p), name: 'SQLite' });
  await withDb(async ({ ha, sql }) => {
    const pg = (s) => { let i = 0; return s.replace(/\?/g, () => '$' + ++i); };
    await fn({ db: ha, one: async (s, p = []) => (await sql.unsafe(pg(s), p))[0], sql, name: 'PostgreSQL' });
  }, { items: [] });
}
const row = (one, k) => one('SELECT fails, locks, lock_until FROM login_guard WHERE k=?', [k]);

test('FX.5b the rules: the pair and the address, the doubling and its cap, the count after a lock, success and cleanup', async () => {
  await both(async ({ db, one, name }) => {
    assert.deepEqual(G.guardKeys('', 'R|أحمد'), []); assert.deepEqual(G.guardKeys(undefined, 'R|أحمد'), []);
    const [ip, pair] = G.guardKeys('10.0.0.7', 'r1|أحمد'); assert.equal(ip, 'ip:10.0.0.7'); assert.equal(pair, 'pair:10.0.0.7|r1|أحمد');
    for (let i = 0; i < 4; i++) await G.recordFail(db, [pair], T0);
    assert.equal(await G.isLocked(db, [pair], T0), false, `${name}: four failures do not lock`);
    await G.recordFail(db, [pair], T0);
    let r = await row(one, pair); assert.equal(Number(r.lock_until), T0 + MIN, `${name}: the fifth locks a minute`); assert.equal(Number(r.fails), 0); assert.equal(Number(r.locks), 1);
    assert.equal(await G.isLocked(db, [pair], T0 + MIN - 1), true); assert.equal(await G.isLocked(db, [pair], T0 + MIN), false, `${name}: free at the instant it ends`);
    let t = T0 + MIN;
    for (let n = 2; n <= 8; n++) { for (let i = 0; i < 5; i++) await G.recordFail(db, [pair], t); r = await row(one, pair); assert.equal(Number(r.lock_until), t + Math.min(MIN * 2 ** (n - 1), HOUR), `${name}: lock ${n}`); t = Number(r.lock_until); }
    assert.equal(Number(r.lock_until) - (t - HOUR), HOUR, `${name}: capped at an hour`);
    for (let i = 0; i < 99; i++) await G.recordFail(db, [ip], T0);
    assert.equal(await G.isLocked(db, [ip], T0), false, `${name}: 99 from one address do not lock`);
    await G.recordFail(db, [ip], T0); r = await row(one, ip); assert.equal(Number(r.lock_until), T0 + 5 * MIN, `${name}: the hundredth locks five minutes`);
    assert.equal(G.lockMs(G.RULES.ip, 2), 10 * MIN); assert.equal(G.lockMs(G.RULES.ip, 30), 24 * HOUR, 'the address is capped at a day');
    assert.equal(await G.isLocked(db, [ip, 'pair:x|y'], T0), true, 'any key locked locks the attempt');
    await G.clearPair(db, [ip, pair]);
    assert.equal(await row(one, pair), undefined, `${name}: success clears the pair`); assert.ok(await row(one, ip), `${name}: and keeps the address`);
    // cleanup: untouched for a day and not locked
    await G.recordFail(db, ['pair:old|a'], T0); await G.recordFail(db, ['pair:new|a'], T0 + 23 * HOUR);
    const later = T0 + 24 * HOUR + 1;
    await G.pruneGuard(db, later);
    assert.equal(await row(one, 'pair:old|a'), undefined, `${name}: a day untouched is deleted`);
    assert.ok(await row(one, 'pair:new|a'), `${name}: less than a day stays`);
    assert.equal(await row(one, ip), undefined, `${name}: the address, a day untouched and its lock over, is deleted too`);
  });
});

test('FX.5b cleanup: a locked address stays until a day after its last failure (a lock is never longer than that day)', async () => {
  await both(async ({ db, one, name }) => {
    for (let i = 0; i < 100; i++) await G.recordFail(db, ['ip:1.2.3.4'], T0);
    assert.equal(await G.isLocked(db, ['ip:1.2.3.4'], T0 + 1), true);
    await G.pruneGuard(db, T0 + 5 * MIN - 1); assert.ok(await row(one, 'ip:1.2.3.4'), `${name}: kept while locked`);
    await G.pruneGuard(db, T0 + 24 * HOUR); assert.ok(await row(one, 'ip:1.2.3.4'), `${name}: kept until a full day has passed`);
    await G.pruneGuard(db, T0 + 24 * HOUR + 1); assert.equal(await row(one, 'ip:1.2.3.4'), undefined, `${name}: then deleted`);
  });
});

// ---- over HTTP, SQLite ----
const { createApp } = require('../server.js');
const A = require('../admin');
const { totp } = require('../lib/auth/totp.ts');
let db, srv, base, sid, envWas;
const PW = 'owner-pass-1';
const post = async (p, body, ip) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) }); return { s: r.status, ...(await r.json()) }; };
before(async () => {
  envWas = { tp: process.env.TRUST_PROXY, hops: process.env.TRUST_PROXY_HOPS }; process.env.TRUST_PROXY = '1'; process.env.TRUST_PROXY_HOPS = '1';
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { googleClientId: '' })); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}`;
  sid = (await post('/auth/register', { store_name: 'متجر الحماية', name: 'المالك', password: PW, password_confirm: PW, accept_legal: true }, '10.9.9.9')).store_id;
});
after(async () => { await new Promise((r) => srv.close(r)); for (const [k, v] of [['TRUST_PROXY', envWas.tp], ['TRUST_PROXY_HOPS', envWas.hops]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

test('FX.5b store sign-in: an address past its limit is refused even with the right password, another address signs in', async () => {
  const good = { store_id: sid, name: 'المالك', password: PW }, bad = { ...good, password: 'wrong-pass-1' };
  db.prepare("INSERT INTO login_guard(k,fails,locks,lock_until,t) VALUES('ip:10.1.1.1',99,0,0,?)").run(Date.now());
  const one = await post('/auth/login', bad, '10.1.1.1'); assert.equal(one.s, 401); assert.equal(one.error, 'AUTH');
  const locked = await post('/auth/login', good, '10.1.1.1');
  assert.equal(locked.s, 429); assert.deepEqual({ error: locked.error, message: locked.message }, { error: 'LOCKED', message: 'محاولات كثيرة، انتظر قليلاً' });
  const other = await post('/auth/login', good, '10.2.2.2'); assert.equal(other.s, 200); assert.ok(other.token);
  // two failures then a success: the address keeps its count, the pair is gone
  for (let i = 0; i < 2; i++) assert.equal((await post('/auth/login', bad, '10.3.3.3')).s, 401);
  const pairK = 'pair:10.3.3.3|' + sid.toLowerCase() + '|المالك';
  assert.equal(db.prepare('SELECT fails FROM login_guard WHERE k=?').get(pairK).fails, 2);
  assert.equal((await post('/auth/login', good, '10.3.3.3')).s, 200);
  assert.equal(db.prepare('SELECT 1 FROM login_guard WHERE k=?').get(pairK), undefined, 'the pair cleared');
  assert.equal(db.prepare("SELECT fails FROM login_guard WHERE k='ip:10.3.3.3'").get().fails, 2, 'the address kept');
});

test('FX.5b platform sign-in: the same, 429 LOCKED, from the client address behind the proxy', async () => {
  const a = await A.createAdmin(db, { name: 'owner-guard', password: 'admin-pass-12345', role: 'owner' });
  db.prepare("INSERT INTO login_guard(k,fails,locks,lock_until,t) VALUES('ip:10.4.4.4',99,0,0,?)").run(Date.now());
  assert.equal((await post('/admin/api/login', { name: 'owner-guard', password: 'wrong-pass-1', code: '000000' }, '10.4.4.4')).s, 401);
  const locked = await post('/admin/api/login', { name: 'owner-guard', password: 'admin-pass-12345', code: totp(a.totp_secret) }, '10.4.4.4');
  assert.equal(locked.s, 429); assert.deepEqual({ error: locked.error, message: locked.message }, { error: 'LOCKED', message: 'محاولات كثيرة، انتظر قليلاً' });
  assert.equal((await post('/admin/api/login', { name: 'owner-guard', password: 'wrong-pass-1', code: '000000' }, '10.5.5.5')).s, 401);
  assert.equal(db.prepare("SELECT fails FROM login_guard WHERE k='pair:10.5.5.5|admin:owner-guard'").get().fails, 1, 'the pair counted');
  const ok = await post('/admin/api/login', { name: 'owner-guard', password: 'admin-pass-12345', code: totp(a.totp_secret) }, '10.5.5.5'); assert.equal(ok.s, 200); assert.ok(ok.token);
  assert.equal(db.prepare("SELECT 1 FROM login_guard WHERE k='pair:10.5.5.5|admin:owner-guard'").get(), undefined, 'a success clears the pair');
});

test('FX.5b PostgreSQL: the cleanup can use its index, and dhahab_app writes the table outside any store context', async () => {
  await withDb(async ({ ha, sql }) => {
    await sql`SET enable_seqscan = off`;
    const plan = (await sql.unsafe('EXPLAIN DELETE FROM login_guard WHERE t < $1 AND lock_until <= $2', [1, 2])).map((r) => r['QUERY PLAN']).join('\n');
    assert.match(plan, /ix_login_guard_t/, plan);
    await sql`RESET enable_seqscan`;
    await sql.begin(async (tx) => {
      await tx`SET LOCAL ROLE dhahab_app`;
      await tx`INSERT INTO login_guard(k,fails,locks,lock_until,t) VALUES('ip:app',1,0,0,1) ON CONFLICT(k) DO UPDATE SET fails=login_guard.fails+1`;
      assert.equal((await tx`SELECT fails FROM login_guard WHERE k='ip:app'`)[0].fails, 1);
      await tx`DELETE FROM login_guard WHERE k='ip:app'`;
    });
    await G.recordFail(ha, ['ip:adapter'], T0); assert.equal(await G.isLocked(ha, ['ip:adapter'], T0), false, 'through the adapter, no store context');
  }, { items: [] });
});
