'use strict';
// FX.7 (docs/migration-plan.md «14. FX ثم P8a», SEC-6 and the boot checks of SEC-1): TOTP seeds encrypted at rest. What it proves:
//  1. the seal: v2:<kid>: with the totp-secret purpose key, never the seed itself; a seed written before FX.7 (plain base32) still
//     reads; a seal that does not open (tampered, or a key no longer known) reads as no seed, and seedOk refuses an empty seed (fail
//     closed: b32dec skips every character outside the alphabet, so a ciphertext read as base32 would be a key of its own); a seal
//     of generation 1 still opens after KEY_GEN_TOTP_SECRET moves to 2, and a new one takes the new kid;
//  2. store users over HTTP: setup writes a seal, enable, sign-in and disable read it; a plain seed signs in and is rewritten sealed
//     at that sign-in; a tampered seal refuses the code;
//  3. platform admins: creation and TOTP reset write a seal, sign-in reads it; a plain seed is sealed at the first sign-in (the backup
//     restore check reads the seal too: backup-restore.test.js restores with the code of an admin created sealed);
//  4. on PostgreSQL the same through the adapter, in the store's context;
//  5. the boot checks in production: an unknown KEY_GEN_ name, a KEY_GEN_ value that is not a positive whole number, an empty or
//     short root in JWT_SECRET_PREVIOUS; the message names the variable and never prints its value; nothing outside production.
// Needs DATABASE_URL for the PostgreSQL part (npm run test:pg). Separate from `npm test` (the 412 stay untouched but for test14.js).
if (!process.env.DATABASE_URL) { console.error('test:pg needs DATABASE_URL'); process.exit(1); }
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const keys = require('../lib/auth/keys.ts');
const T = require('../lib/auth/totp.ts');
const { withDb } = require('./lib/ops-pg.js');
const RFC = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const withEnv = (vars, fn) => { const was = {}; for (const k of Object.keys(vars)) { was[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; } try { return fn(); } finally { for (const k of Object.keys(was)) { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; } } };

test('FX.7 the seal: v2:<kid>:, the old plain seed reads, a seal that does not open is no seed, and the generation moves', () => {
  const s = T.sealSeed(RFC);
  assert.ok(s.startsWith('v2:' + keys.currentKid('totp-secret') + ':')); assert.ok(!s.includes(RFC)); assert.notEqual(T.sealSeed(RFC), s, 'a new iv each time');
  assert.equal(T.isSealed(s), true); assert.equal(T.isSealed(RFC), false); assert.equal(T.isSealed(null), false);
  assert.equal(T.openSeed(s), RFC); assert.equal(T.openSeed(RFC), RFC, 'a seed written before FX.7'); assert.equal(T.openSeed(null), ''); assert.equal(T.openSeed(''), '');
  assert.notEqual(keys.currentKid('totp-secret'), keys.currentKid('session'), 'its own key');
  const code = T.totp(RFC);
  assert.equal(T.seedOk(s, code), true); assert.equal(T.seedOk(RFC, code), true);
  const bad = s.slice(0, -4) + (s.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  assert.equal(T.openSeed(bad), '', 'tampered'); assert.equal(T.seedOk(bad, code), false);
  assert.equal(T.seedOk('v2:unknownkid0:' + s.split(':')[2], code), false, 'an unknown kid');
  for (const empty of ['', null, undefined]) assert.equal(T.seedOk(empty, T.totp('')), false, 'no seed: refused even with the code of the empty key');
  assert.equal(T.verifyTotp(s, T.totp(s)), true, 'why seedOk exists: the ciphertext read as base32 is a key of its own');
  assert.equal(T.seedOk(s, T.totp(s)), false, 'and seedOk never reads it so');
  withEnv({ KEY_GEN_TOTP_SECRET: '2' }, () => {
    assert.equal(T.openSeed(s), RFC, 'generation 1 still opens');
    const s2 = T.sealSeed(RFC); assert.notEqual(s2.split(':')[1], s.split(':')[1], 'a new seal takes the new kid'); assert.equal(T.openSeed(s2), RFC);
  });
  assert.equal(keys.RESERVED.length, 0, 'the label reserved in M1.5.7 is now a purpose'); assert.equal(keys.LABELS['totp-secret'], 'dhahab/totp-secret');
});

// ---- over HTTP, SQLite ----
const { createApp } = require('../server.js');
const A = require('../admin');
let db, srv, base, sid, owner;
const PW = 'owner-pass-1';
const call = async (m, p, tok, body) => {
  const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { s: r.status, ...(await r.json().catch(() => ({}))) };
};
// L4: a code signs in once (users.totp_step); these tests sign the same user in several times within one 30-second step, so each
// sign-in first clears the stored step, as if the next step had come
const login = (name, password, code) => { db.prepare('UPDATE users SET totp_step=0').run(); return call('POST', '/auth/login', null, { store_id: sid, name, password, code }); };
const col = (name) => db.prepare('SELECT totp_secret FROM users WHERE store_id=? AND name=?').get(sid, name).totp_secret;
before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { googleClientId: '' })); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}`;
  sid = (await call('POST', '/auth/register', null, { store_name: 'متجر البذور', name: 'المالك', password: PW, password_confirm: PW, accept_legal: true })).store_id;
  owner = (await login('المالك', PW)).token;
});
after(() => new Promise((r) => srv.close(r)));

test('FX.7 store users: setup seals, enable, sign-in and disable read the seal; a plain seed is sealed at sign-in; a tampered one fails', async () => {
  await call('POST', '/users', owner, { name: 'بائع', role: 'seller', password: 'seller-pass-1' });
  const t = (await login('بائع', 'seller-pass-1')).token, su = await call('POST', '/auth/totp/setup', t, {});
  assert.equal(su.s, 200); const c = col('بائع');
  assert.ok(T.isSealed(c) && !c.includes(su.secret), 'setup writes a seal, and the seed only in the answer'); assert.equal(T.openSeed(c), su.secret);
  assert.equal((await call('POST', '/auth/totp/enable', t, { code: '000000' })).s, 400);
  assert.equal((await call('POST', '/auth/totp/enable', t, { code: T.totp(su.secret) })).s, 200);
  assert.equal((await login('بائع', 'seller-pass-1')).error, 'TOTP_REQUIRED');
  const ok = await login('بائع', 'seller-pass-1', T.totp(su.secret)); assert.equal(ok.s, 200);
  assert.equal(col('بائع'), c, 'a sealed seed is not rewritten at sign-in');
  // re-setup asks for the current code, read from the seal
  const re = await call('POST', '/auth/totp/setup', ok.token, { code: T.totp(su.secret) }); assert.equal(re.s, 200);
  assert.equal(T.openSeed(col('بائع')), re.secret); assert.equal((await call('POST', '/auth/totp/enable', ok.token, { code: T.totp(re.secret) })).s, 200);
  // a seed written before FX.7: signs in, then is sealed
  db.prepare('UPDATE users SET totp_secret=? WHERE store_id=? AND name=?').run(RFC, sid, 'بائع');
  const old = await login('بائع', 'seller-pass-1', T.totp(RFC)); assert.equal(old.s, 200, 'the plain seed still signs in');
  assert.ok(T.isSealed(col('بائع')), 'and is sealed at that sign-in'); assert.equal(T.openSeed(col('بائع')), RFC, 'the same seed');
  assert.equal((await login('بائع', 'seller-pass-1', T.totp(RFC))).s, 200, 'and signs in sealed');
  // tampered
  const sealed = col('بائع'); db.prepare('UPDATE users SET totp_secret=? WHERE store_id=? AND name=?').run(sealed.slice(0, -4) + (sealed.endsWith('AAAA') ? 'BBBB' : 'AAAA'), sid, 'بائع');
  assert.equal((await login('بائع', 'seller-pass-1', T.totp(RFC))).error, 'AUTH', 'a seal that does not open: the code is refused');
  db.prepare('UPDATE users SET totp_secret=? WHERE store_id=? AND name=?').run(sealed, sid, 'بائع');
  const t2 = (await login('بائع', 'seller-pass-1', T.totp(RFC))).token;
  assert.equal((await call('POST', '/auth/totp/disable', t2, { password: 'seller-pass-1', code: '000000' })).s, 401);
  assert.equal((await call('POST', '/auth/totp/disable', t2, { password: 'seller-pass-1', code: T.totp(RFC) })).s, 200, 'disable reads the seal');
  assert.equal(col('بائع'), null);
});

test('FX.7 platform admins: creation and TOTP reset seal, sign-in reads the seal, a plain seed is sealed', async () => {
  const me = await A.createAdmin(db, { name: 'owner-seed', password: 'admin-pass-12345', role: 'owner' });
  const raw = () => db.prepare('SELECT totp_secret FROM platform_admins WHERE id=?').get(me.id).totp_secret;
  assert.ok(T.isSealed(raw()) && !raw().includes(me.totp_secret)); assert.equal(T.openSeed(raw()), me.totp_secret, 'creation answers the seed once and stores the seal');
  const alog = async (sec) => { db.prepare('UPDATE platform_admins SET totp_step=0').run(); return call('POST', '/admin/api/login', null, { name: 'owner-seed', password: 'admin-pass-12345', code: T.totp(sec) }); }; // L4, as login above
  const l = await alog(me.totp_secret); assert.equal(l.s, 200);
  const other = await A.createAdmin(db, { name: 'fin-seed', password: 'admin-pass-12345', role: 'finance' });
  const rt = await call('POST', '/admin/api/admins/' + other.id, l.token, { reset_totp: true }); assert.equal(rt.s, 200);
  const oraw = db.prepare('SELECT totp_secret FROM platform_admins WHERE id=?').get(other.id).totp_secret;
  assert.ok(T.isSealed(oraw) && !oraw.includes(rt.totp_secret)); assert.equal(T.openSeed(oraw), rt.totp_secret, 'the reset answers the new seed and stores the seal');
  db.prepare('UPDATE platform_admins SET totp_secret=? WHERE id=?').run(RFC, me.id);
  assert.equal((await alog(RFC)).s, 200, 'a plain seed still signs in'); assert.ok(T.isSealed(raw()), 'and is sealed at that sign-in'); assert.equal(T.openSeed(raw()), RFC);
  const bad = raw().slice(0, -4) + (raw().endsWith('AAAA') ? 'BBBB' : 'AAAA'); db.prepare('UPDATE platform_admins SET totp_secret=? WHERE id=?').run(bad, me.id);
  assert.equal((await alog(RFC)).s, 401, 'a seal that does not open: refused');
});

test('FX.7 PostgreSQL: setup seals and enable reads the seal through the adapter, in the store\'s context', async () => {
  const U = require('../lib/domain/users.ts');
  await withDb(async ({ ha, sql }) => {
    await sql`INSERT INTO users (id, store_id, name, role, salt, hash) VALUES ('U1', 'S1', 'المالك', 'owner', 's', 'h')`;
    const a = { id: 'U1', store_id: 'S1', name: 'المالك' };
    const su = await U.totpSetup(ha, new Map(), a, {});
    const [r] = await sql`SELECT totp_secret FROM users WHERE id='U1'`;
    assert.ok(T.isSealed(r.totp_secret) && !r.totp_secret.includes(su.secret)); assert.equal(T.openSeed(r.totp_secret), su.secret);
    assert.deepEqual(await U.totpEnable(ha, a, { code: T.totp(su.secret) }), { ok: true });
    assert.equal((await sql`SELECT totp_on FROM users WHERE id='U1'`)[0].totp_on, 1);
  }, { items: [] });
});

test('FX.7 boot checks in production: KEY_GEN_ names and values, and every root in JWT_SECRET_PREVIOUS', () => {
  const J = 'j'.repeat(40), P = { NODE_ENV: 'production', JWT_SECRET: J };
  assert.equal(keys.bootProblem(P), null);
  assert.equal(keys.bootProblem({ ...P, KEY_GEN_SESSION: '2', KEY_GEN_TOTP_SECRET: '3', KEY_GEN_IQWEALTH_KEY: '' }), null, 'known names, whole positive numbers, or empty');
  assert.equal(keys.bootProblem({ ...P, KEY_GEN_SESION: '2' }), 'لا يُقلع الخادم في الإنتاج: KEY_GEN_SESION ليس اسماً يعرفه الخادم. الأسماء المعروفة: KEY_GEN_SESSION، KEY_GEN_ENTITLEMENT، KEY_GEN_ADMIN_SESSION، KEY_GEN_PAYMENT_METHOD، KEY_GEN_IQWEALTH_KEY، KEY_GEN_TOTP_SECRET');
  for (const v of ['0', '-1', '1.5', 'x', ' 2', '9007199254740993'])
    assert.equal(keys.bootProblem({ ...P, KEY_GEN_ADMIN_SESSION: v }), 'لا يُقلع الخادم في الإنتاج: KEY_GEN_ADMIN_SESSION يجب أن يكون عدداً صحيحاً موجباً', JSON.stringify(v));
  assert.equal(keys.bootProblem({ ...P, JWT_SECRET_PREVIOUS: 'p'.repeat(32) + ',' + 'q'.repeat(40) }), null, 'two long roots');
  assert.equal(keys.bootProblem({ ...P, JWT_SECRET_PREVIOUS: 'p'.repeat(32) + ', short' }), 'لا يُقلع الخادم في الإنتاج: الجذر رقم 2 في JWT_SECRET_PREVIOUS أقصر من 32 حرفاً');
  assert.equal(keys.bootProblem({ ...P, JWT_SECRET_PREVIOUS: 'p'.repeat(32) + ',,' }), 'لا يُقلع الخادم في الإنتاج: الجذر رقم 2 في JWT_SECRET_PREVIOUS فارغ');
  assert.equal(keys.bootProblem({ ...P, JWT_SECRET_PREVIOUS: 'p'.repeat(31) }), 'لا يُقلع الخادم في الإنتاج: الجذر رقم 1 في JWT_SECRET_PREVIOUS أقصر من 32 حرفاً');
  assert.equal(keys.bootProblem({ ...P, JWT_SECRET_PREVIOUS: '' }), null, 'empty means none');
  const msg = keys.bootProblem({ ...P, JWT_SECRET_PREVIOUS: 'secret-value-xyz' }); assert.ok(!msg.includes('secret-value-xyz'), 'the value is never printed');
  assert.equal(keys.bootProblem({ JWT_SECRET: J, KEY_GEN_SESION: 'x', JWT_SECRET_PREVIOUS: 'short' }), null, 'outside production nothing changes');
  assert.match(keys.bootProblem({ NODE_ENV: 'production', KEY_GEN_SESION: '2' }), /JWT_SECRET غير مضبوط/, 'the root is checked first');
});
