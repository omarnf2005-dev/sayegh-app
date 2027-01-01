'use strict';
// FX.6 (docs/migration-plan.md «14. FX ثم P8a», SEC-4): what happens to a session token that already exists when its account changes.
// The first commit of FX.6 recorded the behaviour before the change (only deactivation ended a session); this file now holds the
// new one. Each case signs in twice ("this device" and "another device") and then changes the account:
//  1. own changes (password, TOTP enable, TOTP disable): the device that made the change stays signed in, every other device is
//     signed out, and a new sign-in works;
//  2. the owner's changes (a seller's password reset, TOTP reset, deactivation): every session of that seller ends, and a
//     reactivation does not bring the old tokens back;
//  3. rename by the owner ends the renamed user's sessions; the owner renaming themselves keeps their own device; a user's role
//     and branch still have no route that changes them;
//  4. platform admins: password, TOTP, role and name changes and deactivation end the admin's sessions; the owner editing
//     themselves keeps their own device and signs out their others; a rejected weak password after a TOTP reset still ends them;
//  5. tokens signed before FX.6 (no sv, no sid) read as version 0: they work until the account's first change, then end;
//  6. on PostgreSQL the version rises in the store's context through the adapter, dhahab_app may write both columns under RLS, and
//     the version and the kept session do not leave with the authenticated user.
// SQLite over HTTP (1 to 5); the PostgreSQL half needs DATABASE_URL (npm run test:pg).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const A = require('../admin');
const { totp } = require('../lib/auth/totp.ts');

let db, srv, base, sid;
const PW = 'owner-pass-1';
const call = async (m, p, tok, body) => {
  const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { s: r.status, ...(await r.json().catch(() => ({}))) };
};
const login = async (name, password, code) => (await call('POST', '/auth/login', null, { store_id: sid, name, password, code })).token;
const alive = async (tok) => (await call('GET', '/state', tok)).s;
let owner, n = 0;
const seller = async () => { const name = 'بائع' + ++n; await call('POST', '/users', owner, { name, role: 'seller', password: 'seller-pass-1' }); const u = (await call('GET', '/users', owner)).users.find((x) => x.name === name); return { name, id: u.id }; };

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { googleClientId: '' })); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}`;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الجلسات', name: 'المالك', password: PW, password_confirm: PW, accept_legal: true });
  sid = reg.store_id; owner = await login('المالك', PW);
});
after(() => new Promise((r) => srv.close(r)));

test('FX.6 own changes: the device that changed stays signed in, every other device is signed out', async () => {
  const u = await seller(), here = await login(u.name, 'seller-pass-1'), there = await login(u.name, 'seller-pass-1');
  assert.equal((await call('POST', '/auth/password', here, { old: 'seller-pass-1', new: 'seller-pass-2' })).s, 200);
  assert.deepEqual([await alive(here), await alive(there)], [200, 401], 'own password change');
  const there2 = await login(u.name, 'seller-pass-2'); assert.equal(await alive(there2), 200, 'a new sign-in works');
  const s = (await call('POST', '/auth/totp/setup', here, {})).secret;
  assert.equal(await alive(there2), 200, 'setup alone changes nothing');
  assert.equal((await call('POST', '/auth/totp/enable', here, { code: totp(s) })).s, 200);
  assert.deepEqual([await alive(here), await alive(there2)], [200, 401], 'own TOTP enable');
  const there3 = await login(u.name, 'seller-pass-2', totp(s));
  assert.equal((await call('POST', '/auth/totp/disable', here, { password: 'seller-pass-2', code: totp(s) })).s, 200);
  assert.deepEqual([await alive(here), await alive(there3)], [200, 401], 'own TOTP disable');
  // the other device now changes the password itself: it stays, and the first device is signed out
  const there4 = await login(u.name, 'seller-pass-2');
  assert.equal((await call('POST', '/auth/password', there4, { old: 'seller-pass-2', new: 'seller-pass-3' })).s, 200);
  assert.deepEqual([await alive(there4), await alive(here)], [200, 401], 'the kept session moves to the device that changed last');
  assert.equal((await call('POST', '/auth/password', here, { old: 'seller-pass-3', new: 'seller-pass-4' })).s, 401, 'a signed-out device changes nothing');
});

test('FX.6 the owner\'s changes: a password reset, a TOTP reset and deactivation end every session of that seller', async () => {
  const u = await seller(), t1 = await login(u.name, 'seller-pass-1'), t1b = await login(u.name, 'seller-pass-1');
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, password: 'seller-pass-9' })).s, 200);
  assert.deepEqual([await alive(t1), await alive(t1b)], [401, 401], 'password reset by the owner');
  assert.equal(db.prepare('SELECT sess_keep FROM users WHERE id=?').get(u.id).sess_keep, null, 'someone else changed it: no session kept');
  assert.equal(await alive(owner), 200, 'the owner stays signed in');
  const t2 = await login(u.name, 'seller-pass-9'), s = (await call('POST', '/auth/totp/setup', t2, {})).secret;
  assert.equal((await call('POST', '/auth/totp/enable', t2, { code: totp(s) })).s, 200);
  const t3 = await login(u.name, 'seller-pass-9', totp(s));
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, totp_reset: true })).s, 200);
  assert.deepEqual([await alive(t2), await alive(t3)], [401, 401], 'TOTP reset by the owner, the device that enabled it too');
  const t4 = await login(u.name, 'seller-pass-9');
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, active: false })).s, 200);
  assert.equal(await alive(t4), 401, 'deactivation');
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, active: true })).s, 200);
  assert.equal(await alive(t4), 401, 'a reactivation does not bring the old token back');
  const t5 = await login(u.name, 'seller-pass-9'); assert.equal(await alive(t5), 200, 'a new sign-in after reactivation works');
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, active: true })).s, 200);
  assert.equal(await alive(t5), 200, 'activating an active user changes nothing');
});

test('FX.6 rename: ends the renamed user\'s sessions; the owner renaming themselves keeps their device; role and branch have no route', async () => {
  const u = await seller(), t = await login(u.name, 'seller-pass-1');
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, name: u.name + 'ـج' })).s, 200);
  assert.equal(await alive(t), 401, 'renamed by the owner');
  const t2 = await login(u.name + 'ـج', 'seller-pass-1'); assert.equal(await alive(t2), 200);
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, role: 'owner', branch_id: 'b2' })).s, 200);
  const after = await call('GET', '/state', t2); assert.equal(after.s, 200, 'fields the route ignores change nothing');
  assert.deepEqual([after.role, after.branch], ['seller', 'main'], 'role and branch unchanged');
  const ownerB = await login('المالك', PW);
  const ownerRename = await call('POST', '/users/update', owner, { id: (await call('GET', '/users', owner)).users.find((x) => x.name === 'المالك').id, name: 'المالك2' });
  assert.equal(ownerRename.s, 200); assert.deepEqual([await alive(owner), await alive(ownerB)], [200, 401], 'the owner renaming themselves');
  assert.equal((await call('POST', '/users/update', owner, { id: (await call('GET', '/users', owner)).users.find((x) => x.name === 'المالك2').id, name: 'المالك' })).s, 200);
});

test('FX.6 platform admins: each change ends the admin\'s sessions; the owner editing themselves keeps their device', async () => {
  const me = await A.createAdmin(db, { name: 'owner-sess', password: 'admin-pass-12345', role: 'owner' });
  const other = await A.createAdmin(db, { name: 'support-sess', password: 'admin-pass-12345', role: 'support' });
  let secret = other.totp_secret, pw = 'admin-pass-12345', nm = 'support-sess';
  // L4: a code signs in once (platform_admins.totp_step); this test signs the same admins in several times within one 30-second
  // step, so each sign-in first clears the stored step, as if the next step had come
  const alog = async (name, password, sec) => { db.prepare('UPDATE platform_admins SET totp_step=0').run(); return (await call('POST', '/admin/api/login', null, { name, password, code: totp(sec) })).token; };
  const ownTok = await alog('owner-sess', 'admin-pass-12345', me.totp_secret), meA = async (t) => (await call('GET', '/admin/api/me', t));
  const edit = (body) => call('POST', '/admin/api/admins/' + other.id, ownTok, body);
  let tok = await alog(nm, pw, secret);
  const ver = () => db.prepare('SELECT sess_ver, sess_keep FROM platform_admins WHERE id=?').get(other.id);
  const v0 = ver().sess_ver;
  assert.equal((await edit({ new_password: 'admin-pass-67890' })).s, 200); pw = 'admin-pass-67890';
  assert.deepEqual([ver().sess_ver, ver().sess_keep], [v0 + 1, null], 'one step up, no session kept (the owner changed it)');
  assert.equal((await meA(tok)).s, 401, 'password reset'); tok = await alog(nm, pw, secret); assert.equal((await meA(tok)).s, 200);
  const v1 = ver().sess_ver, rt = await edit({ reset_totp: true, new_password: 'admin-pass-67891' }); assert.equal(rt.s, 200); secret = rt.totp_secret; pw = 'admin-pass-67891';
  assert.equal(ver().sess_ver, v1 + 1, 'two changes in one request: one step up');
  assert.equal((await meA(tok)).s, 401, 'TOTP reset'); tok = await alog(nm, pw, secret);
  assert.equal((await edit({ role: 'finance' })).s, 200); assert.equal((await meA(tok)).s, 401, 'role change'); tok = await alog(nm, pw, secret);
  assert.equal((await meA(tok)).admin.role, 'finance');
  assert.equal((await edit({ role: 'finance', active: true })).s, 200); assert.equal((await meA(tok)).s, 200, 'the same role and active change nothing');
  assert.equal((await edit({ name: 'support-sess2' })).s, 200); nm = 'support-sess2'; assert.equal((await meA(tok)).s, 401, 'rename'); tok = await alog(nm, pw, secret);
  const weak = await edit({ reset_totp: true, new_password: 'short' }); assert.equal(weak.s, 400); assert.equal(weak.error, 'WEAK_PASSWORD');
  assert.equal((await meA(tok)).s, 401, 'a weak password is refused, and the TOTP reset written before it still ends the session');
  const s2 = require('../lib/domain/admin.ts').newTotpSecret(); db.prepare('UPDATE platform_admins SET totp_secret=? WHERE id=?').run(s2, other.id); secret = s2; tok = await alog(nm, pw, secret);
  assert.equal((await edit({ active: false })).s, 200); assert.equal((await meA(tok)).s, 401, 'deactivation');
  const v2 = ver().sess_ver; assert.equal((await edit({ active: false })).s, 200); assert.equal(ver().sess_ver, v2, 'deactivating an inactive admin changes nothing');
  assert.equal((await edit({ active: true })).s, 200); assert.equal((await meA(tok)).s, 401, 'and a reactivation does not bring it back');
  const ownB = await alog('owner-sess', 'admin-pass-12345', me.totp_secret);
  assert.equal((await call('POST', '/admin/api/admins/' + me.id, ownTok, { new_password: 'admin-pass-55555' })).s, 200);
  assert.deepEqual([(await meA(ownTok)).s, (await meA(ownB)).s], [200, 401], 'the owner editing themselves');
});

test('FX.6 tokens signed before FX.6 (no sv, no sid) work until the account\'s first change, then end', async () => {
  const keys = require('../lib/auth/keys.ts');
  const u = await seller(), id = (await call('GET', '/users', owner)).users.find((x) => x.name === u.name).id;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'), { kid, key } = keys.current('session');
  const h = b64({ alg: 'HS256' }) + '.' + b64({ sub: id, st: sid, exp: Date.now() + 3600e3, kid }), old = h + '.' + keys.mac(key, h);
  assert.equal(await alive(old), 200, 'version 0 matches an account never changed');
  assert.equal((await call('POST', '/auth/password', old, { old: 'seller-pass-1', new: 'seller-pass-2' })).s, 200);
  assert.equal(await alive(old), 401, 'with no sid it cannot be the kept session, so its own change signs it out too');
  const ah = b64({ aud: 'admin', sub: 'x', role: 'owner', exp: Date.now() + 3600e3, kid: keys.current('admin-session').kid, sv: 0 });
  assert.equal((await call('GET', '/admin/api/me', ah + '.' + keys.mac(keys.current('admin-session').key, ah))).s, 401, 'an admin token for no admin');
});

test('FX.6 PostgreSQL: the version rises in the store\'s context, dhahab_app may write it, and it does not leave with the user', async () => {
  if (!process.env.DATABASE_URL) { console.error('test:pg needs DATABASE_URL'); process.exit(1); }
  const { withDb } = require('./lib/ops-pg.js');
  const users = require('../lib/domain/users.ts');
  await withDb(async ({ ha, sql }) => {
    const store = 'S1';
    await sql`INSERT INTO users (id, store_id, name, role, salt, hash) VALUES ('U1', ${store}, 'المالك', 'owner', 's', 'h')`;
    const [u] = await sql`SELECT id, sess_ver FROM users WHERE id='U1'`;
    assert.equal(Number(u.sess_ver), 0, 'the column default');
    const a = await users.resolveSession(ha, { sub: 'U1', st: store, sid: 'D1' });
    assert.equal(a.sid, 'D1'); assert.ok(!('sess_ver' in a) && !('sess_keep' in a), 'the version and the kept session stay on the server');
    await users.updateUser(ha, a, { id: 'U1', totp_reset: true });
    const [v] = await sql`SELECT sess_ver, sess_keep FROM users WHERE id='U1'`;
    assert.equal(Number(v.sess_ver), 1, 'risen'); assert.equal(v.sess_keep, 'D1', 'kept for the device that changed itself');
    await assert.rejects(users.resolveSession(ha, { sub: 'U1', st: store, sid: 'D2' }), { code: 'AUTH' });
    assert.equal((await users.resolveSession(ha, { sub: 'U1', st: store, sid: 'D1' })).id, 'U1');
    assert.equal((await users.resolveSession(ha, { sub: 'U1', st: store, sv: 1, sid: 'D3' })).id, 'U1', 'a token of the new version');
    assert.equal(await users.sessVerOf(ha, { id: 'U1', store_id: store }), 1);
    assert.equal(await users.sessVerOf(ha, { id: 'U1', store_id: 'S2' }), 0, 'another store has no such user');
    await sql.begin(async (tx) => {
      await tx`SET LOCAL ROLE dhahab_app`; await tx`SELECT set_config('app.store_id', 'S1', true)`;
      await tx`UPDATE users SET sess_ver=sess_ver+1, sess_keep=NULL WHERE id='U1' AND store_id='S1'`;
      assert.deepEqual((await tx`SELECT sess_ver, sess_keep FROM users WHERE id='U1'`).map((r) => [Number(r.sess_ver), r.sess_keep]), [[2, null]]);
      await tx`SELECT set_config('app.store_id', 'S2', true)`;
      assert.equal((await tx`UPDATE users SET sess_ver=sess_ver+1 WHERE id='U1'`).count, 0, 'RLS: another store cannot raise it');
    });
  }, { items: [] });
});
