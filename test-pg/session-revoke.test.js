'use strict';
// FX.6 (docs/migration-plan.md «14. FX ثم P8a», SEC-4): what happens to a session token that already exists when its account changes.
// Characterization first: these tests record today's behaviour, before any change, so the diff of the next commit shows exactly
// which cases change. Each case signs in twice ("this device" and "another device") and then changes the account.
// Store users: own password change, own TOTP enable and disable, the owner resetting a seller's password or TOTP, deactivation, and
// the owner renaming a user; a user's role and branch have no route that changes them (/users/update ignores both fields).
// Platform admins: the owner changing another admin's password, TOTP, role, name or active flag, and the owner editing themselves.
// SQLite over HTTP; needs nothing from DATABASE_URL, but runs in npm run test:pg with the rest of test-pg/.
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

test('FX.6 today, own changes: a password change and enabling or disabling TOTP leave both devices signed in', async () => {
  const u = await seller(), here = await login(u.name, 'seller-pass-1'), there = await login(u.name, 'seller-pass-1');
  assert.equal((await call('POST', '/auth/password', here, { old: 'seller-pass-1', new: 'seller-pass-2' })).s, 200);
  assert.deepEqual([await alive(here), await alive(there)], [200, 200], 'own password change');
  const s = (await call('POST', '/auth/totp/setup', here, {})).secret;
  assert.equal((await call('POST', '/auth/totp/enable', here, { code: totp(s) })).s, 200);
  assert.deepEqual([await alive(here), await alive(there)], [200, 200], 'own TOTP enable');
  assert.equal((await call('POST', '/auth/totp/disable', here, { password: 'seller-pass-2', code: totp(s) })).s, 200);
  assert.deepEqual([await alive(here), await alive(there)], [200, 200], 'own TOTP disable');
});

test('FX.6 today, the owner\'s changes: resetting a seller\'s password or TOTP leaves their sessions; deactivation ends them', async () => {
  const u = await seller(), t1 = await login(u.name, 'seller-pass-1');
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, password: 'seller-pass-9' })).s, 200);
  assert.equal(await alive(t1), 200, 'password reset by the owner');
  const t2 = await login(u.name, 'seller-pass-9'), s = (await call('POST', '/auth/totp/setup', t2, {})).secret;
  assert.equal((await call('POST', '/auth/totp/enable', t2, { code: totp(s) })).s, 200);
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, totp_reset: true })).s, 200);
  assert.deepEqual([await alive(t1), await alive(t2)], [200, 200], 'TOTP reset by the owner');
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, active: false })).s, 200);
  assert.deepEqual([await alive(t1), await alive(t2)], [401, 401], 'deactivation ends every session (resolveSession reads active=1)');
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, active: true })).s, 200);
  assert.deepEqual([await alive(t1), await alive(t2)], [200, 200], 'and reactivation brings the old tokens back');
});

test('FX.6 today, rename: the token keeps working under the new name; role and branch have no route that changes them', async () => {
  const u = await seller(), t = await login(u.name, 'seller-pass-1');
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, name: u.name + 'ـج' })).s, 200);
  const st = await call('GET', '/state', t); assert.equal(st.s, 200); assert.equal(st.me.name, u.name + 'ـج', 'read fresh on every request');
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, role: 'owner', branch_id: 'b2' })).s, 200);
  const after = await call('GET', '/state', t); assert.deepEqual([after.role, after.branch], ['seller', 'main'], 'role and branch unchanged');
  const ownerRename = await call('POST', '/users/update', owner, { id: (await call('GET', '/users', owner)).users.find((x) => x.name === 'المالك').id, name: 'المالك2' });
  assert.equal(ownerRename.s, 200); assert.equal(await alive(owner), 200, 'the owner renaming themselves stays signed in');
});

test('FX.6 today, platform admins: password, TOTP, role and name changes leave the session; deactivation ends it', async () => {
  const me = await A.createAdmin(db, { name: 'owner-sess', password: 'admin-pass-12345', role: 'owner' });
  const other = await A.createAdmin(db, { name: 'support-sess', password: 'admin-pass-12345', role: 'support' });
  const alog = async (a) => (await call('POST', '/admin/api/login', null, { name: a.name, password: 'admin-pass-12345', code: totp(a.totp_secret) })).token;
  const ownTok = await alog(me), tok = await alog(other), meA = async (t) => (await call('GET', '/admin/api/me', t));
  const edit = (body) => call('POST', '/admin/api/admins/' + other.id, ownTok, body);
  assert.equal((await edit({ new_password: 'admin-pass-67890' })).s, 200); assert.equal((await meA(tok)).s, 200, 'password reset');
  assert.equal((await edit({ reset_totp: true })).s, 200); assert.equal((await meA(tok)).s, 200, 'TOTP reset');
  assert.equal((await edit({ role: 'finance' })).s, 200);
  const r = await meA(tok); assert.equal(r.s, 200); assert.equal(r.admin.role, 'finance', 'role read fresh on every request');
  assert.equal((await edit({ name: 'support-sess2' })).s, 200); assert.equal((await meA(tok)).admin.name, 'support-sess2', 'rename');
  assert.equal((await edit({ active: false })).s, 200); assert.equal((await meA(tok)).s, 401, 'deactivation ends it');
  assert.equal((await edit({ active: true })).s, 200); assert.equal((await meA(tok)).s, 200, 'and reactivation brings it back');
  assert.equal((await call('POST', '/admin/api/admins/' + me.id, ownTok, { new_password: 'admin-pass-55555' })).s, 200);
  assert.equal((await meA(ownTok)).s, 200, 'the owner editing themselves stays signed in');
});
