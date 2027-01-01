'use strict';
// تسجيل الحسابات والدخول: تأكيد كلمة المرور، تفرّد أسماء المتاجر، الدخول مع أسماء مكررة قديمة، وGoogle
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open } = require('./db');
const { createApp, loadSecret } = require('./server');
const google = require('./google');

const CLIENT = 'test-client-123.apps.googleusercontent.com';
let srv, base, db, fetchCalls = 0, jwks;
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubJwk = (k, kid) => ({ ...k.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' });
const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const mkTok = (claims = {}, { key = privateKey, kid = 'k1', alg = 'RS256' } = {}) => {
  const now = Math.floor(Date.now() / 1000), p = { iss: 'https://accounts.google.com', aud: CLIENT, sub: 'g-111', email: 'omar@example.com', email_verified: true, name: 'عمر', iat: now, exp: now + 3600, ...claims };
  const head = b64({ alg, kid, typ: 'JWT' }), body = b64(p), sig = crypto.sign('RSA-SHA256', Buffer.from(head + '.' + body), key).toString('base64url');
  return head + '.' + body + '.' + sig;
};
const call = async (method, p, token, b) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, ...(await r.json()) }; };

before(async () => {
  jwks = [pubJwk(publicKey, 'k1')];
  db = await open(':memory:');
  srv = http.createServer(createApp(db, { googleClientId: CLIENT, googleFetch: async () => { fetchCalls++; return { ok: true, headers: new Headers({ 'cache-control': 'max-age=3600' }), json: async () => ({ keys: jwks }) }; } }));
  await new Promise((r) => srv.listen(0, r)); base = 'http://localhost:' + srv.address().port;
});
after(() => srv.close());

test('التسجيل: تأكيد كلمة المرور، تفرّد اسم المتجر، البريد، ثم الدخول بالاسم', async () => {
  const reg = (o = {}) => call('POST', '/auth/register', null, { store_name: 'متجر النور', name: 'مالك', password: 'password-1', password_confirm: 'password-1', ...o });
  assert.equal((await reg({ password_confirm: 'password-2' })).s, 400, 'confirmation must match');
  assert.equal((await reg({ password: 'short', password_confirm: 'short' })).s, 400);
  assert.equal((await reg({ email: 'not-an-email' })).s, 400);
  assert.equal((await reg({ store_name: ' ' })).s, 400);
  const ok = await reg({ email: 'Owner@Example.com' }); assert.equal(ok.s, 200); assert.ok(ok.store_id);
  assert.equal(db.prepare('SELECT email FROM users').get().email, 'owner@example.com');
  const dup = await reg({ store_name: '  متجر   النور ' }); assert.equal(dup.s, 409); assert.equal(dup.error, 'NAME_TAKEN');
  assert.equal((await reg({ store_name: 'متجر النور' })).s, 409);
  const byName = await call('POST', '/auth/login', null, { store_id: 'متجر النور', name: 'مالك', password: 'password-1' });
  assert.equal(byName.s, 200); assert.equal(byName.store_id, ok.store_id); assert.equal(byName.store_name, 'متجر النور'); assert.ok(byName.token);
  assert.equal((await call('POST', '/auth/login', null, { store_id: ok.store_id, name: 'مالك', password: 'password-1' })).s, 200, 'by id');
  assert.equal((await call('POST', '/auth/login', null, { store_id: 'متجر النور', name: 'مالك', password: 'خطأ-خطأ' })).s, 401);
  assert.equal((await call('GET', '/health')).ok, true);
});

test('أسماء متاجر مكررة من بيانات قديمة: الدخول يطابق كلمة المرور بدل الرفض', async () => {
  const mk = (id, pw) => { const salt = crypto.randomBytes(16).toString('hex'); db.prepare("INSERT INTO stores(id,name,created_at) VALUES(?,?,?)").run(id, 'متجر مكرر', Date.now());
    db.prepare("INSERT INTO users(id,store_id,name,role,salt,hash) VALUES(?,?,?,?,?,?)").run('u-' + id, id, 'مدير', 'owner', salt, crypto.scryptSync(pw, salt, 64).toString('hex')); };
  mk('dup-store-a', 'pass-for-store-a'); mk('dup-store-b', 'pass-for-store-b'); mk('dup-store-c', 'same-password-1'); mk('dup-store-d', 'same-password-1');
  const L = (password, extra = {}) => call('POST', '/auth/login', null, { store_id: 'متجر مكرر', name: 'مدير', password, ...extra });
  assert.equal((await L('pass-for-store-a')).store_id, 'dup-store-a');
  assert.equal((await L('pass-for-store-b')).store_id, 'dup-store-b');
  assert.equal((await L('wrong-password')).s, 401);
  const amb = await L('same-password-1'); assert.equal(amb.s, 200); assert.equal(amb.token, undefined); assert.equal(amb.choose.length, 2);
  assert.deepEqual(amb.choose.map((c) => c.store_id).sort(), ['dup-store-c', 'dup-store-d']);
  const picked = await L('same-password-1', { pick: 'dup-store-d' }); assert.equal(picked.store_id, 'dup-store-d'); assert.ok(picked.token);
  assert.equal((await L('same-password-1', { pick: 'dup-store-a' })).choose.length, 2, 'invalid pick shows the choice again');
});

test('Google: الإعداد، التسجيل التلقائي، الدخول، وتعيين كلمة مرور لاحقاً', async () => {
  google._resetCache();
  assert.equal((await call('GET', '/auth/config')).google_client_id, CLIENT);
  const reg = await call('POST', '/auth/google/register', null, { credential: mkTok(), store_name: 'متجر قوقل' });
  assert.equal(reg.s, 200); assert.equal(reg.user.role, 'owner'); assert.equal(reg.user.name, 'عمر'); assert.equal(reg.store_name, 'متجر قوقل');
  const st = await call('GET', '/state', reg.token); assert.equal(st.s, 200); assert.equal(st.me.google, true); assert.equal(st.me.has_pw, false); assert.equal(st.me.email, 'omar@example.com');
  assert.equal(st.origins.length, 5, 'store seeded like a normal registration');
  assert.equal((await call('POST', '/auth/google/register', null, { credential: mkTok(), store_name: 'متجر قوقل' })).error, 'NAME_TAKEN');
  assert.equal((await call('POST', '/auth/google/register', null, { credential: mkTok(), store_name: '' })).s, 400);
  const lg = await call('POST', '/auth/google/login', null, { credential: mkTok() }); assert.equal(lg.s, 200); assert.equal(lg.store_id, reg.store_id);
  assert.equal((await call('POST', '/auth/google/login', null, { credential: mkTok({ sub: 'g-unknown' }) })).error, 'NO_ACCOUNT');
  assert.equal((await call('POST', '/auth/login', null, { store_id: 'متجر قوقل', name: 'عمر', password: 'anything-123' })).s, 401);
  assert.equal((await call('POST', '/auth/password', reg.token, { new: 'قصيرة' })).s, 400);
  assert.equal((await call('POST', '/auth/password', reg.token, { new: 'new-password-1' })).ok, true, 'no old password needed the first time');
  assert.equal((await call('POST', '/auth/login', null, { store_id: 'متجر قوقل', name: 'عمر', password: 'new-password-1' })).s, 200);
  assert.equal((await call('GET', '/state', reg.token)).me.has_pw, true);
  assert.equal((await call('POST', '/auth/password', reg.token, { new: 'third-password-1' })).s, 401, 'old password required afterwards');
});

test('Google: رفض كل رمز غير صالح بسبب واضح', async () => {
  google._resetCache();
  const R = (credential) => call('POST', '/auth/google/login', null, { credential });
  const now = Math.floor(Date.now() / 1000), msg = async (t) => (await R(t)).message;
  assert.match(await msg(mkTok({ aud: 'someone-else' })), /تطبيق آخر/);
  assert.match(await msg(mkTok({ iss: 'https://evil.example.com' })), /جهة إصدار/);
  assert.match(await msg(mkTok({ exp: now - 7200, iat: now - 10800 })), /انتهت/);
  assert.match(await msg(mkTok({}, { key: other.privateKey })), /التوقيع/);
  assert.match(await msg(mkTok({ email_verified: false })), /غير مؤكَّد/);
  assert.match(await msg(mkTok({}, { kid: 'unknown' })), /مفتاح التوقيع/);
  assert.match(await msg(mkTok({}, { alg: 'none' })), /خوارزمية/);
  assert.match(await msg('not.a.jwt'), /غير صالح|التوقيع/); assert.match(await msg(''), /غير صالح/);
  assert.equal((await R(mkTok({}, { kid: 'unknown' }))).s, 401);
  google._resetCache(); jwks = [pubJwk(other.publicKey, 'k2'), pubJwk(publicKey, 'k1')]; const before = fetchCalls;
  assert.equal((await R(mkTok({ sub: 'g-rot', email: 'rot@example.com' }, { key: other.privateKey, kid: 'k2' }))).error, 'NO_ACCOUNT', 'valid token for an unlinked account, signature accepted after refetch');
  assert.ok(fetchCalls > before); jwks = [pubJwk(publicKey, 'k1')]; google._resetCache();
});

test('Google: غير مُفعَّل بلا GOOGLE_CLIENT_ID، وربط الحساب بعد الدخول، وعدة متاجر لحساب واحد', async () => {
  const db2 = await open(':memory:'), s2 = http.createServer(createApp(db2, { googleClientId: '' })); await new Promise((r) => s2.listen(0, r));
  const r2 = await fetch(`http://localhost:${s2.address().port}/auth/google/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ credential: mkTok() }) });
  assert.equal(r2.status, 503); assert.equal((await r2.json()).error, 'GOOGLE_OFF');
  assert.equal((await (await fetch(`http://localhost:${s2.address().port}/auth/config`)).json()).google_client_id, null); s2.close();
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الربط', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  const tok = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' })).token;
  const link = await call('POST', '/auth/google/link', tok, { credential: mkTok({ sub: 'g-link', email: 'link@example.com' }), password: 'password-1' }); assert.equal(link.ok, true);
  assert.equal((await call('POST', '/auth/google/login', null, { credential: mkTok({ sub: 'g-link', email: 'link@example.com' }) })).store_id, reg.store_id);
  assert.equal((await call('GET', '/state', tok)).me.google, true);
  assert.equal((await call('POST', '/auth/google/link', null, { credential: mkTok() })).s, 401, 'link requires a session');
  await call('POST', '/users', tok, { name: 'بائع', role: 'seller', password: 'seller-pass-1' });
  const stok = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'بائع', password: 'seller-pass-1' })).token;
  assert.equal((await call('POST', '/auth/google/link', stok, { credential: mkTok({ sub: 'g-link', email: 'link@example.com' }), password: 'seller-pass-1' })).error, 'EXISTS', 'same Google account cannot link two users of one store');
  const g = (n) => call('POST', '/auth/google/register', null, { credential: mkTok({ sub: 'g-multi', email: 'multi@example.com', name: 'متعدد' }), store_name: n });
  const a = await g('متجر متعدد ١'), b = await g('متجر متعدد ٢'); assert.ok(a.token && b.token);
  const ch = await call('POST', '/auth/google/login', null, { credential: mkTok({ sub: 'g-multi', email: 'multi@example.com' }) }); assert.equal(ch.choose.length, 2);
  assert.equal((await call('POST', '/auth/google/login', null, { credential: mkTok({ sub: 'g-multi', email: 'multi@example.com' }), store_id: b.store_id })).store_id, b.store_id);
});

test('سر الجلسات يُحفظ في ملف فلا تسقط الجلسات عند إعادة التشغيل', () => {
  const f = path.join(os.tmpdir(), 'dh-secret-' + crypto.randomUUID(), '.dhahab-secret');
  const s1 = loadSecret(f), s2 = loadSecret(f); assert.equal(s1, s2); assert.ok(s1.length >= 64);
  assert.equal(fs.readFileSync(f, 'utf8'), s1);
  fs.writeFileSync(f, 'short'); const s3 = loadSecret(f); assert.notEqual(s3, 'short'); assert.ok(s3.length >= 64);
});
