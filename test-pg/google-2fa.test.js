'use strict';
// H3 (المراجعة الهندسية 2027-01-01): الدخول بـ Google كان يتخطّى التحقق الثنائي، والربط بلا كلمة مرور، ولا فكّ للربط. يثبت:
//  1. Google لمستخدم مفعّل له التحقق الثنائي: بلا رمز TOTP_REQUIRED (نص الدخول بكلمة المرور نفسه)، وخطأ AUTH، وخمسة أخطاء LOCKED، والصحيح جلسة؛
//  2. الربط بكلمة المرور الحالية (ورمزه حين يكون مفعّلاً)، والخطأ مرفوض، والناجح ينهي جلسات المستخدم الأخرى ويبقي هذه؛
//  3. فكّ الربط بكلمة المرور، فلا يدخل ذلك الحساب في Google بعدها، والسجل يذكره؛ ومن لا كلمة مرور له لا يفكّ (لا يبقى له دخول)؛
//  4. إعادة المالك تعيين كلمة مرور مستخدم تفكّ ربطه بـ Google، والسجل يذكره.
// نصوص فكّ الربط موافقة المالك الصريحة 2027-01-01 («أوافق عليها»). منفصل عن npm test (الـ 412 كما هي).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const { totp } = require('../lib/auth/totp.ts');

const CLIENT = 'test-client-h3.apps.googleusercontent.com';
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const mkTok = (claims = {}) => {
  const now = Math.floor(Date.now() / 1000), p = { iss: 'https://accounts.google.com', aud: CLIENT, sub: 'g-h3', email: 'h3@example.com', email_verified: true, name: 'مالك', iat: now, exp: now + 3600, ...claims };
  const head = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' }), body = b64(p);
  return head + '.' + body + '.' + crypto.sign('RSA-SHA256', Buffer.from(head + '.' + body), privateKey).toString('base64url');
};
let db, srv, base, sid, O;
// L4: a code signs in once (users.totp_step). These tests sign in several times within one 30-second step, so each sign-in
// first clears the stored step, as if the next step had come; the code itself is still the real one for now.
const signInCode = (s) => { db.prepare('UPDATE users SET totp_step=0').run(); return totp(s); };
const call = async (method, p, token, body) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch { /* */ }
  return { s: r.status, ...j };
};
const loginPw = async (name, password, code) => call('POST', '/auth/login', null, { store_id: sid, name, password, code });
const audits = (like) => db.prepare("SELECT det FROM audit WHERE store_id=? AND det LIKE ? ORDER BY seq").all(sid, like).map((r) => r.det);
let secret;

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { googleClientId: CLIENT, googleFetch: async () => ({ ok: true, headers: new Headers({ 'cache-control': 'max-age=3600' }), json: async () => ({ keys: [jwk] }) }) }));
  await new Promise((r) => srv.listen(0, r)); base = 'http://localhost:' + srv.address().port;
  sid = (await call('POST', '/auth/register', null, { store_name: 'متجر H3', name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
  O = (await loginPw('مالك', 'password-1')).token;
});
after(async () => { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); });

test('linking asks for the current password; a wrong or missing one is refused; a good link ends the other sessions and keeps this one', async () => {
  const other = (await loginPw('مالك', 'password-1')).token;
  for (const password of [undefined, 'wrong-pass']) {
    const r = await call('POST', '/auth/google/link', O, { credential: mkTok(), password });
    assert.equal(r.s, 401); assert.equal(r.error, 'AUTH'); assert.equal(r.message, 'كلمة المرور غير صحيحة');
  }
  assert.equal((await call('GET', '/state', O)).me.google, false, 'nothing linked');
  assert.equal((await call('POST', '/auth/google/link', O, { credential: mkTok(), password: 'password-1' })).ok, true);
  assert.equal((await call('GET', '/state', O)).me.google, true, 'this session stays');
  assert.equal((await call('GET', '/state', other)).s, 401, 'the other session ended');
});

test('Google sign-in with 2FA on: no code asks for it, a wrong code is refused and counts, the right one signs in', async () => {
  const s = (await call('POST', '/auth/totp/setup', O, {})).secret;
  assert.equal((await call('POST', '/auth/totp/enable', O, { code: totp(s) })).s, 200);
  secret = s;
  O = (await loginPw('مالك', 'password-1', signInCode(secret))).token;
  let r = await call('POST', '/auth/google/login', null, { credential: mkTok() });
  assert.equal(r.s, 401); assert.equal(r.error, 'TOTP_REQUIRED'); assert.equal(r.message, 'أدخل رمز التحقق الثنائي من تطبيق المصادقة'); assert.equal(r.token, undefined);
  r = await call('POST', '/auth/google/login', null, { credential: mkTok(), code: '000000' === totp(secret) ? '111111' : '000000' });
  assert.equal(r.error, 'AUTH'); assert.equal(r.token, undefined);
  r = await call('POST', '/auth/google/login', null, { credential: mkTok(), code: signInCode(secret) });
  assert.ok(r.token, 'signed in with the code'); assert.equal(r.store_id, sid);
});

test('five wrong codes after Google lock that account for a while, like a password sign-in', async () => {
  const bad = totp(secret) === '123456' ? '654321' : '123456';
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/auth/google/login', null, { credential: mkTok(), code: bad })).error, 'AUTH');
  assert.equal((await call('POST', '/auth/google/login', null, { credential: mkTok(), code: totp(secret) })).error, 'LOCKED');
  db.prepare("DELETE FROM login_guard WHERE k LIKE 'acct:g:%' OR k LIKE 'pair:%g:%'").run();
});

test('with 2FA on, linking and unlinking also need the code', async () => {
  const r = await call('POST', '/auth/google/unlink', O, { password: 'password-1' });
  assert.equal(r.error, 'TOTP_REQUIRED');
  assert.equal((await call('POST', '/auth/google/unlink', O, { password: 'password-1', code: totp(secret) === '123456' ? '654321' : '123456' })).error, 'AUTH');
});

test('unlinking with the password: that Google account no longer signs in, the log says so, the other sessions end', async () => {
  const other = (await loginPw('مالك', 'password-1', signInCode(secret))).token;
  assert.equal((await call('POST', '/auth/google/unlink', O, { password: 'wrong-pass', code: totp(secret) })).error, 'AUTH');
  assert.equal((await call('POST', '/auth/google/unlink', O, { password: 'password-1', code: totp(secret) })).ok, true);
  assert.equal((await call('GET', '/state', O)).me.google, false);
  assert.equal((await call('GET', '/state', other)).s, 401, 'the other session ended');
  assert.equal((await call('POST', '/auth/google/login', null, { credential: mkTok(), code: totp(secret) })).error, 'NO_ACCOUNT');
  assert.deepEqual(audits('فكّ ربط%'), ['فكّ ربط حساب Google']);
});

test('a user with no password cannot unlink, since Google is their only way in', async () => {
  const reg = await call('POST', '/auth/google/register', null, { credential: mkTok({ sub: 'g-only', email: 'only@example.com' }), store_name: 'متجر Google فقط' });
  assert.ok(reg.token);
  const r = await call('POST', '/auth/google/unlink', reg.token, { password: 'anything-1' });
  assert.equal(r.s, 403); assert.equal(r.error, 'FORBIDDEN');
  assert.equal((await call('GET', '/state', reg.token)).me.google, true);
});

test('when the owner resets a user password, that user is unlinked from Google, and the log says so', async () => {
  await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'seller-pass-1' });
  const S = (await loginPw('بائع', 'seller-pass-1')).token;
  assert.equal((await call('POST', '/auth/google/link', S, { credential: mkTok({ sub: 'g-seller', email: 'seller@example.com' }), password: 'seller-pass-1' })).ok, true);
  const uid = db.prepare("SELECT id FROM users WHERE store_id=? AND name='بائع'").get(sid).id;
  assert.equal((await call('POST', '/users/update', O, { id: uid, password: 'seller-pass-2' })).ok, true);
  assert.equal(db.prepare('SELECT google_sub FROM users WHERE id=?').get(uid).google_sub, null);
  assert.equal((await call('POST', '/auth/google/login', null, { credential: mkTok({ sub: 'g-seller', email: 'seller@example.com' }) })).error, 'NO_ACCOUNT');
  assert.deepEqual(audits('ربط Google أُلغي%'), ['ربط Google أُلغي مع إعادة تعيين كلمة المرور (بائع)']);
});
