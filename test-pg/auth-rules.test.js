'use strict';
// M1.5.0 (docs/migration-plan.md «M1.5: PR plan»): behavioural tests of the sign-in rules that no test pinned, found by mutations on
// users.js, google.js and the session token of server.js BEFORE any of them moves (the lesson of M1.4: every move found mutations that
// already survived before it). Each test kills named mutations; the plan records the run. They import the paths that stay valid after
// the moves (the shims), so the same tests prove M1.5.1 to M1.5.4.
// Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const U = require('../users.js');
const server = require('../server.js');
const google = require('../google.js');
const { withDb } = require('./lib/ops-pg.js');

const realNow = Date.now;
afterEach(() => { Date.now = realNow; });
const at = (t) => { Date.now = () => t; };
const rejectOf = async (fn) => { try { await fn(); } catch (e) { return e; } assert.fail('expected a Reject'); };

/** The same rule on SQLite (db.js in memory) and on PostgreSQL (the migrated baseline, adapter clients). */
async function both(fn) {
  const db = await dbjs.open(':memory:');
  await fn({ db, run: (s, p = []) => db.prepare(s).run(...p), one: (s, p = []) => db.prepare(s).get(...p), name: 'SQLite' });
  await withDb(async ({ ha, sql }) => {
    await sql`INSERT INTO plans (id, code, name, internal, features, created_at) VALUES ('PT', 'trial', 'تجربة', 1, '{}', 1)`; // a new store starts on the trial plan
    const pg = (s) => { let i = 0; return s.replace(/\?/g, () => '$' + ++i); };
    await fn({ db: ha, run: (s, p = []) => sql.unsafe(pg(s), p), one: async (s, p = []) => (await sql.unsafe(pg(s), p))[0], name: 'PostgreSQL' });
  }, { items: [] });
}
const PW = 'owner-pass-1';
const register = async (db, store, extra = {}) => (await U.register(db, { store_name: store, name: 'المالك', password: PW, password_confirm: PW, ...extra })).store_id;
const ownerOf = (one, sid) => one("SELECT id,store_id,name,role FROM users WHERE store_id=? AND role='owner'", [sid]);

// ---- TOTP (RFC 6238) ----
// The RFC's secret (ASCII "12345678901234567890", SHA-1) and the last six digits of its test values (Appendix B). The secret is built
// from the RFC's ASCII text, not written out in base32, so the CI secret scan does not take the public test value for a key.
const RFC_SECRET = U.b32enc(Buffer.from('12345678901234567890'));
const RFC = [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']];

test('TOTP: the test values of RFC 6238, through users.js and server.js (the same function)', () => {
  // base32 itself: the test vectors of RFC 4648 (section 10), no padding written
  for (const [plain, enc] of [['f', 'MY'], ['fo', 'MZXQ'], ['foo', 'MZXW6'], ['foob', 'MZXW6YQ'], ['fooba', 'MZXW6YTB'], ['foobar', 'MZXW6YTBOI']]) assert.equal(U.b32enc(Buffer.from(plain)), enc);
  assert.equal(server.totp, U.totp, 'server.js re-exports the function of users.js');
  assert.equal(server.verifyTotp, U.verifyTotp);
  assert.equal(server.b32enc, U.b32enc);
  // kills: the 30-second step (30001), the zero padding to six digits (081804 and 005924)
  for (const [s, code] of RFC) assert.equal(U.totp(RFC_SECRET, s * 1000), code, `T=${s}`);
});

test('TOTP: the window is the step before and the step after, no more; the code is trimmed; the secret is read in any case', () => {
  const t = 1234567890 * 1000 + 15000, code = U.totp(RFC_SECRET, t); // the middle of a step, so ±30 s lands in the next steps
  assert.equal(U.verifyTotp(RFC_SECRET, code, t), true);
  // kills: a window of the current step only ([0] instead of [-1, 0, 1])
  assert.equal(U.verifyTotp(RFC_SECRET, code, t - 30000), true, 'the code of the step before');
  assert.equal(U.verifyTotp(RFC_SECRET, code, t + 30000), true, 'the code of the step after');
  assert.equal(U.verifyTotp(RFC_SECRET, code, t - 60000), false);
  assert.equal(U.verifyTotp(RFC_SECRET, code, t + 60000), false);
  assert.equal(U.verifyTotp(RFC_SECRET, ` ${code} `, t), true, 'spaces around the code');
  assert.equal(U.verifyTotp(RFC_SECRET, code.slice(1), t), false, 'five digits');
  assert.equal(U.verifyTotp(RFC_SECRET, code + '0', t), false, 'seven digits');
  // kills: reading the secret without upper-casing it (an authenticator app may show or store it in lower case)
  assert.equal(U.totp(RFC_SECRET.toLowerCase(), t), code);
  assert.equal(U.totp(RFC_SECRET + '====', t), code, 'base32 padding is ignored');
  const raw = crypto.randomBytes(20);
  assert.deepEqual(U.b32dec(U.b32enc(raw)), raw, 'base32 there and back');
});

// ---- the sign-in lock (5 failures, then 60 seconds) ----
test('login lock: exactly 60 seconds, unlocked at the instant it ends, and the count starts again after it', async () => {
  await both(async ({ db, one, name }) => {
    const acct = async (sid) => one('SELECT fails, lock_until FROM login_guard WHERE k=?', ['acct:' + sid + '|المالك']); // FX.5c: the count is in the database
    const sid = await register(db, 'متجر القفل ' + name), fails = new Map(), T = realNow();
    const bad = { store_id: sid, name: 'المالك', password: 'wrong-password' }, good = { ...bad, password: PW };
    at(T);
    for (let i = 0; i < 5; i++) assert.equal((await rejectOf(() => U.login(db, fails, bad))).code, 'AUTH');
    assert.equal(Number((await acct(sid)).lock_until), T + 60000, `${name}: the lock ends 60 s after the fifth failure`);
    at(T + 59999);
    assert.equal((await rejectOf(() => U.login(db, fails, good))).code, 'LOCKED', `${name}: still locked a millisecond before`);
    at(T + 60000);
    // kills: a lock of 30 s (the line above), and "until >= now" (locked at the very instant it ends)
    assert.equal((await rejectOf(() => U.login(db, fails, bad))).code, 'AUTH', `${name}: unlocked at the instant the lock ends`);
    // kills: the count not reset when the lock is set (one more failure would lock again at once)
    assert.equal((await rejectOf(() => U.login(db, fails, bad))).code, 'AUTH', `${name}: the count started again from zero`);
    assert.equal(Number((await acct(sid)).fails), 2);
    assert.equal((await U.login(db, fails, good)).user.name, 'المالك');
  });
});

test('TOTP re-setup: five wrong current codes lock it like a sign-in', async () => {
  await both(async ({ db, run, one, name }) => {
    const sid = await register(db, 'متجر إعادة الإعداد ' + name), a = await ownerOf(one, sid), fails = new Map();
    await run('UPDATE users SET totp_on=1, totp_secret=? WHERE id=?', [RFC_SECRET, a.id]);
    for (let i = 0; i < 5; i++) assert.equal((await rejectOf(() => U.totpSetup(db, fails, a, { code: '000000' }))).code, 'AUTH', `${name}: try ${i + 1}`);
    // kills: a wrong code on re-setup not counted (no failLock)
    assert.equal((await rejectOf(() => U.totpSetup(db, fails, a, { code: U.totp(RFC_SECRET) }))).code, 'LOCKED', `${name}: locked even with the right code`);
  });
});

// ---- FX.1 (docs/migration-plan.md «14. FX ثم P8a», part of SEC-6): disabling TOTP asks for the password AND the current code ----
const totpOn = async (one, a) => (await one('SELECT totp_on FROM users WHERE id=?', [a.id])).totp_on;
test('FX.1 TOTP disable: the password and the current code together; each refusal leaves it on', async () => {
  await both(async ({ db, run, one, name }) => {
    const sid = await register(db, 'متجر الإيقاف ' + name), a = await ownerOf(one, sid), fails = new Map();
    await run('UPDATE users SET totp_on=1, totp_secret=? WHERE id=?', [RFC_SECRET, a.id]);
    const missing = await rejectOf(() => U.totpDisable(db, fails, a, { password: PW }));
    assert.equal(missing.code, 'TOTP_REQUIRED'); assert.equal(missing.message, 'أدخل رمز التحقق الثنائي الحالي لإيقافه');
    assert.equal((await rejectOf(() => U.totpDisable(db, fails, a, { password: PW, code: '' }))).code, 'TOTP_REQUIRED', `${name}: an empty code`);
    const wrong = await rejectOf(() => U.totpDisable(db, fails, a, { password: PW, code: '000000' }));
    assert.equal(wrong.code, 'AUTH'); assert.equal(wrong.message, 'رمز التحقق غير صحيح');
    const pw = await rejectOf(() => U.totpDisable(db, fails, a, { password: 'wrong-pass-1', code: U.totp(RFC_SECRET) }));
    assert.equal(pw.code, 'AUTH'); assert.equal(pw.message, 'كلمة المرور غير صحيحة', `${name}: the right code does not stand for the password`);
    assert.equal(Number(await totpOn(one, a)), 1, `${name}: still on`);
    assert.deepEqual(await U.totpDisable(db, fails, a, { password: PW, code: U.totp(RFC_SECRET) }), { ok: true });
    const u = await one('SELECT totp_on,totp_secret FROM users WHERE id=?', [a.id]);
    assert.equal(Number(u.totp_on), 0); assert.equal(u.totp_secret, null);
    assert.equal(fails.has('totp|' + a.id), false, `${name}: a success clears the count`);
  });
});

test('FX.1 TOTP disable: wrong codes and wrong passwords share the re-setup count, five lock it, and a setup never confirmed needs the password only', async () => {
  await both(async ({ db, run, one, name }) => {
    const sid = await register(db, 'متجر قفل الإيقاف ' + name), a = await ownerOf(one, sid), fails = new Map();
    await run('UPDATE users SET totp_on=1, totp_secret=? WHERE id=?', [RFC_SECRET, a.id]);
    for (let i = 0; i < 2; i++) assert.equal((await rejectOf(() => U.totpDisable(db, fails, a, { password: PW, code: '000000' }))).code, 'AUTH');
    for (let i = 0; i < 2; i++) assert.equal((await rejectOf(() => U.totpDisable(db, fails, a, { password: 'wrong-pass-1', code: U.totp(RFC_SECRET) }))).code, 'AUTH');
    assert.equal((await rejectOf(() => U.totpSetup(db, fails, a, { code: '000000' }))).code, 'AUTH', `${name}: the fifth, on re-setup`);
    assert.equal((await rejectOf(() => U.totpDisable(db, fails, a, { password: PW, code: U.totp(RFC_SECRET) }))).code, 'LOCKED', `${name}: locked even when both are right`);
    assert.equal(Number(await totpOn(one, a)), 1);
    // a setup that was never confirmed (totp_on 0): nothing to protect, the password alone clears it
    const sid2 = await register(db, 'متجر إعداد معلّق ' + name), b = await ownerOf(one, sid2);
    await run('UPDATE users SET totp_on=0, totp_secret=? WHERE id=?', [RFC_SECRET, b.id]);
    assert.deepEqual(await U.totpDisable(db, fails, b, { password: PW }), { ok: true });
    assert.equal((await one('SELECT totp_secret FROM users WHERE id=?', [b.id])).totp_secret, null);
  });
});

test('FX.5a change own password: a wrong current password is refused and changes nothing (the check awaits the hash)', async () => {
  await both(async ({ db, one, name }) => {
    const sid = await register(db, 'متجر تغيير كلمة المرور ' + name), a = await ownerOf(one, sid), fails = new Map(), was = await one('SELECT hash FROM users WHERE id=?', [a.id]);
    const r = await rejectOf(() => U.changePassword(db, fails, a, { old: 'wrong-pass-1', new: 'owner-pass-9' }));
    assert.equal(r.code, 'AUTH'); assert.equal(r.message, 'كلمة المرور الحالية غير صحيحة');
    assert.equal((await one('SELECT hash FROM users WHERE id=?', [a.id])).hash, was.hash, `${name}: unchanged`);
    assert.deepEqual(await U.changePassword(db, fails, a, { old: PW, new: 'owner-pass-9' }), { ok: true });
    assert.equal((await U.login(db, fails, { store_id: sid, name: 'المالك', password: 'owner-pass-9' })).user.id, a.id, `${name}: the new password signs in`);
  });
});

// ---- the limits of sign-up and of passwords ----
test('sign-up: user name 60 characters at most, password 8 at least, the e-mail domain ends in two letters at least', async () => {
  await both(async ({ db, name }) => {
    const reg = (n, body) => U.register(db, { store_name: 'متجر الحدود ' + name + n, name: 'المالك', password: PW, password_confirm: PW, ...body });
    assert.ok((await reg(1, { name: 'م'.repeat(60) })).store_id);
    assert.equal((await rejectOf(() => reg(2, { name: 'م'.repeat(61) }))).message, 'اسم المستخدم من 2 إلى 60 حرفاً');
    assert.ok((await reg(3, { password: '12345678', password_confirm: '12345678' })).store_id);
    assert.equal((await rejectOf(() => reg(4, { password: '1234567', password_confirm: '1234567' }))).message, 'كلمة المرور 8 أحرف على الأقل');
    assert.ok((await reg(5, { email: 'owner@example.co' })).store_id);
    assert.equal((await rejectOf(() => reg(6, { email: 'owner@example.c' }))).message, 'البريد الإلكتروني غير صالح');
  });
});

test('sign-in: a missing password is the empty password, never the text "undefined"', async () => {
  await both(async ({ db, name }) => {
    const sid = (await U.register(db, { store_name: 'متجر بلا كلمة ' + name, name: 'المالك', password: 'undefined', password_confirm: 'undefined' })).store_id;
    // kills: String(pw) instead of String(pw || ''), which would let a request with no password in as the owner whose password is "undefined"
    assert.equal((await rejectOf(() => U.login(db, new Map(), { store_id: sid, name: 'المالك' }))).code, 'AUTH');
    assert.equal((await U.login(db, new Map(), { store_id: sid, name: 'المالك', password: 'undefined' })).user.name, 'المالك');
  });
});

test('Google sign-up: store name 80 characters at most, the owner name cut at 60', async () => {
  await both(async ({ db, one, name }) => {
    const g = (sub) => ({ sub, email: sub + '@example.com', name: 'ق'.repeat(61) });
    const ok = await U.googleRegister(db, g('g-' + name + '-1'), 'م'.repeat(79) + (name === 'SQLite' ? 'س' : 'ب'), {});
    assert.equal(ok.user.name, 'ق'.repeat(60), `${name}: the name Google gives is cut at 60`);
    assert.equal((await ownerOf(one, ok.user.store_id)).name, 'ق'.repeat(60));
    assert.equal((await rejectOf(() => U.googleRegister(db, g('g-' + name + '-2'), 'ن'.repeat(81), {}))).message, 'اسم المتجر من 2 إلى 80 حرفاً');
  });
});

test('passwords set later: 8 characters at least when the owner resets a user and when a user changes their own', async () => {
  await both(async ({ db, one, name }) => {
    const sid = await register(db, 'متجر التغيير ' + name), a = await ownerOf(one, sid);
    assert.equal((await rejectOf(() => U.updateUser(db, a, { id: a.id, password: '1234567' }))).message, 'كلمة المرور 8 أحرف على الأقل');
    assert.equal((await U.updateUser(db, a, { id: a.id, password: '12345678' })).ok, true);
    assert.equal((await rejectOf(() => U.changePassword(db, new Map(), a, { old: '12345678', new: '1234567' }))).message, 'كلمة المرور الجديدة 8 أحرف على الأقل');
    assert.equal((await U.changePassword(db, new Map(), a, { old: '12345678', new: '87654321' })).ok, true);
    assert.equal((await U.login(db, new Map(), { store_id: sid, name: 'المالك', password: '87654321' })).user.name, 'المالك');
  });
});

// ---- Google ID tokens (google.js verifyIdToken, with a fake key endpoint and a fixed clock) ----
const CLIENT = 'test-client-123.apps.googleusercontent.com';
const K1 = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }), K2 = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwkOf = (k, kid) => ({ ...k.publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' });
const NOW = 1_800_000_000_000, S = NOW / 1000;
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function idToken(claims = {}, { key = K1, kid = 'k1', alg = 'RS256' } = {}) {
  const h = b64u({ alg, kid, typ: 'JWT' });
  const p = b64u({ iss: 'https://accounts.google.com', aud: CLIENT, sub: 'g-1', email: 'Owner@Example.com', email_verified: true, name: ' عمر ', iat: S, exp: S + 3600, ...claims });
  return h + '.' + p + '.' + crypto.sign('RSA-SHA256', Buffer.from(h + '.' + p), key.privateKey).toString('base64url');
}
/** A fake https://www.googleapis.com/oauth2/v3/certs: serves `keys` (read at each call), counts the calls. */
function endpoint(keys, { ok = true, cacheControl = 'max-age=3600' } = {}) {
  const e = { calls: 0, keys };
  e.fetchImpl = async () => { e.calls++; return { ok, headers: new Headers(cacheControl ? { 'cache-control': cacheControl } : {}), json: async () => ({ keys: e.keys }) }; };
  return e;
}
const verify = (tok, e, now = NOW) => google.verifyIdToken(tok, { clientId: CLIENT, fetchImpl: e.fetchImpl, now });
const failure = async (p) => { try { await p; } catch (err) { return err.message; } assert.fail('expected the token to be refused'); };

test('Google: what a valid token gives (e-mail in lower case, name trimmed, no picture is null)', async () => {
  google._resetCache();
  const e = endpoint([jwkOf(K1, 'k1')]);
  // kills: no lower-casing of the e-mail, no trim of the name, picture left undefined
  assert.deepEqual(await verify(idToken(), e), { sub: 'g-1', email: 'owner@example.com', name: 'عمر', picture: null });
  assert.equal((await verify(idToken({ picture: 'https://example.com/p.png' }), e)).picture, 'https://example.com/p.png');
});

test('Google: both issuers, an audience list, and email_verified as the string "true"', async () => {
  google._resetCache();
  const e = endpoint([jwkOf(K1, 'k1')]);
  // kills: only "https://accounts.google.com" accepted; aud read as a single value; only the boolean true accepted
  assert.equal((await verify(idToken({ iss: 'accounts.google.com' }), e)).sub, 'g-1');
  assert.equal(await failure(verify(idToken({ iss: 'https://evil.example.com' }), e)), 'جهة إصدار الرمز غير صحيحة');
  assert.equal((await verify(idToken({ aud: ['other-client', CLIENT] }), e)).sub, 'g-1');
  assert.equal(await failure(verify(idToken({ aud: ['other-client'] }), e)), 'الرمز صادر لتطبيق آخر (تحقق من GOOGLE_CLIENT_ID)');
  assert.equal((await verify(idToken({ email_verified: 'true' }), e)).sub, 'g-1');
  assert.equal(await failure(verify(idToken({ email_verified: 'false' }), e)), 'بريد Google غير مؤكَّد');
  // kills: an account with no e-mail let through
  assert.equal(await failure(verify(idToken({ email: '' }), e)), 'بيانات الحساب ناقصة');
});

test('Google: 60 seconds of grace after expiry, and an issue time at most 300 seconds ahead', async () => {
  google._resetCache();
  const e = endpoint([jwkOf(K1, 'k1')]);
  // kills: no grace after expiry; a tolerance of 600 s instead of 300 s for a clock ahead
  assert.equal((await verify(idToken({ exp: S - 59 }), e)).sub, 'g-1', 'expired 59 s ago');
  assert.equal(await failure(verify(idToken({ exp: S - 60 }), e)), 'انتهت صلاحية الرمز');
  assert.equal((await verify(idToken({ iat: S + 300 }), e)).sub, 'g-1', 'issued 300 s ahead');
  assert.equal(await failure(verify(idToken({ iat: S + 301 }), e)), 'وقت الرمز غير صحيح (تحقق من ساعة الجهاز)');
});

test('Google: only RS256, and a key set that is not served is an error', async () => {
  google._resetCache();
  const e = endpoint([jwkOf(K1, 'k1')]);
  // kills: any algorithm but "none" accepted (an HS256 header must be refused before any key is looked at)
  assert.equal(await failure(verify(idToken({}, { alg: 'HS256' }), e)), 'خوارزمية توقيع غير مدعومة');
  assert.equal(e.calls, 0, 'refused before fetching keys');
  google._resetCache();
  // kills: a failed answer of the key endpoint read as an empty key set
  assert.equal(await failure(verify(idToken(), endpoint([jwkOf(K1, 'k1')], { ok: false }))), 'تعذّر جلب مفاتيح التحقق من Google');
});

test('Google: the keys are cached for max-age (one hour without it), and an unknown kid fetches them once more', async () => {
  // the cache reads the clock itself (Date.now), not the now the token is checked at, so both move together here
  const verify = (tok, e, t) => { at(t); return google.verifyIdToken(tok, { clientId: CLIENT, fetchImpl: e.fetchImpl, now: t }); };
  google._resetCache();
  const e = endpoint([jwkOf(K1, 'k1')], { cacheControl: 'max-age=120' });
  await verify(idToken(), e, NOW);
  await verify(idToken(), e, NOW + 119_999);
  assert.equal(e.calls, 1, 'within max-age: from the cache');
  // kills: max-age ignored (one hour), and the cache never expiring
  await verify(idToken(), e, NOW + 120_000);
  assert.equal(e.calls, 2, 'max-age passed: fetched again');
  google._resetCache();
  const d = endpoint([jwkOf(K1, 'k1')], { cacheControl: null });
  await verify(idToken(), d, NOW);
  await verify(idToken(), d, NOW + 3_599_999);
  assert.equal(d.calls, 1, 'no cache-control: one hour');
  // kills: a default of 60 s
  await verify(idToken(), d, NOW + 3_600_000);
  assert.equal(d.calls, 2);
  // Google rotates its keys: a token signed by a key the cache does not hold fetches the set again, once
  d.keys = [jwkOf(K2, 'k2'), jwkOf(K1, 'k1')];
  const before = d.calls;
  // kills: the second look at the keys made from the cache instead of a new fetch
  assert.equal((await verify(idToken({}, { key: K2, kid: 'k2' }), d, NOW + 3_600_001)).sub, 'g-1');
  assert.equal(d.calls, before + 1);
  assert.equal(await failure(verify(idToken({}, { kid: 'k9' }), d, NOW + 3_600_002)), 'مفتاح التوقيع غير معروف');
  assert.equal(d.calls, before + 2, 'an unknown kid: one more fetch, then refused');
});

// ---- the session token and its secret (server.js) ----
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..');

test('session token: valid for exactly 12 hours; a cut signature is refused, not an error', async () => {
  const db = await dbjs.open(':memory:');
  const srv = http.createServer(server.createApp(db));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, p, body, tok) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { s: r.status, ...(await r.json()) };
  };
  try {
    const sid = await register(db, 'متجر الجلسة'), T = realNow();
    at(T);
    const { token } = await call('POST', '/auth/login', { store_id: sid, name: 'المالك', password: PW });
    assert.equal(JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).exp, T + 12 * 3600e3, 'exp = the instant of sign-in + 12 h');
    at(T + 12 * 3600e3 - 1);
    assert.equal((await call('GET', '/state', null, token)).s, 200, 'a millisecond before the end');
    // kills: 13 h instead of 12 h (the exp above), and "exp >= now" (still valid at the instant it ends)
    at(T + 12 * 3600e3);
    assert.equal((await call('GET', '/state', null, token)).s, 401, 'not valid at the instant it ends');
    at(T);
    // kills: the length check before timingSafeEqual (a cut signature would throw, and the request would end in 500)
    assert.equal((await call('GET', '/state', null, token.slice(0, -2))).s, 401);
    assert.equal((await call('GET', '/state', null, token + 'AA')).s, 401);
  } finally { Date.now = realNow; await new Promise((r) => srv.close(r)); }
});

test('loadSecret: keeps a secret file of 32 characters, replaces a shorter one with 96 hex characters readable by its owner only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-secret-')), f = path.join(dir, 'sub', '.dhahab-secret');
  try {
    const s = server.loadSecret(f);
    // kills: 24 random bytes instead of 48; a file readable by others (0o644)
    assert.match(s, /^[0-9a-f]{96}$/);
    assert.equal(fs.statSync(f).mode & 0o777, 0o600);
    // kills: a minimum of 33 characters (a 32-character secret written by hand would be thrown away, and every session with it)
    fs.writeFileSync(f, 'x'.repeat(32));
    assert.equal(server.loadSecret(f), 'x'.repeat(32));
    fs.writeFileSync(f, 'x'.repeat(31));
    assert.match(server.loadSecret(f), /^[0-9a-f]{96}$/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('session secret: JWT_SECRET before DATA_KEY when both are set (the order SEC-1 keeps for its root)', () => {
  // in a child process: the secret is fixed at its first use, once per process
  const src = "const s = require('./server.js'); process.stdout.write(require('./lib/domain/billing.ts').getSecret());";
  const out = (env) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', src], { cwd: ROOT, env: { ...process.env, ...env } }).toString();
  // two stand-in values, built here so that no key-like literal is in the file (the CI secret scan)
  const J = 'j'.repeat(40), D = 'd'.repeat(40);
  // kills: DATA_KEY read first
  assert.equal(out({ JWT_SECRET: J, DATA_KEY: D }), J);
  assert.equal(out({ JWT_SECRET: '', DATA_KEY: D }), D);
});

test('node server.js with DATA_KEY and no JWT_SECRET: no secret file is written beside the database', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-boot-key-'));
  const port = await new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const env = { ...process.env, DB_FILE: path.join(dir, 'boot.db'), BACKUP_DIR: path.join(dir, 'b'), ARCHIVE_DIR: path.join(dir, 'a'), PORT: String(port), DATA_KEY: 'd'.repeat(40) };
  delete env.JWT_SECRET; delete env.BACKUP_MIRROR_DIR;
  let out = '', exited = null;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server.js')], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('exit', (code, sig) => { exited = { code, sig }; });
  try {
    let res = null; const deadline = realNow() + 20000;
    while (!res) {
      assert.equal(exited, null, 'the server exited before it was ready\n' + out);
      assert.ok(realNow() < deadline, 'the server was not ready in 20 s\n' + out);
      try { res = await fetch(`http://127.0.0.1:${port}/legal/current?kind=refund`); } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    assert.equal(res.status, 200, out);
    // kills: the boot block ignoring DATA_KEY (it would write .dhahab-secret and sign sessions with it instead of DATA_KEY)
    assert.equal(fs.existsSync(path.join(dir, '.dhahab-secret')), false);
  } finally {
    child.kill('SIGKILL'); if (exited === null) await new Promise((r) => child.once('exit', r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- M1.5.3: the store sign-in and the platform sign-in use the same verifyTotp (lib/auth/totp.ts) ----
// lib/domain/admin.ts took b32enc and verifyTotp from server.js lazily until M1.5.3, and imports them from lib/auth/totp.ts since.
// Each mutation of verifyTotp in lib/auth/totp.ts (a window of one step; a code of more than six digits whose first six match)
// must fail both tests below, which shows that both sign-ins go through that one function (the coordinator's review of the plan).
const A = require('../admin.js');
async function adminCall(handler, body) {
  const payload = Buffer.from(JSON.stringify(body));
  const req = { method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' }, async *[Symbol.asyncIterator]() { yield payload; } };
  let status;
  const res = { writeHead(s) { status = s; }, end() {} };
  assert.equal(await handler(req, res, new URL('http://local/admin/api/login')), true);
  return status;
}

test('store sign-in with TOTP: the code of the step before is accepted; two steps before, and seven digits, are refused', async () => {
  await both(async ({ db, run, one, name }) => {
    const sid = await register(db, 'متجر الرمز ' + name), a = await ownerOf(one, sid), T = 1234567890 * 1000 + 15000;
    await run('UPDATE users SET totp_on=1, totp_secret=? WHERE id=?', [RFC_SECRET, a.id]);
    const login = (code) => U.login(db, new Map(), { store_id: sid, name: 'المالك', password: PW, code });
    at(T);
    assert.equal((await login(U.totp(RFC_SECRET, T - 30000))).user.name, 'المالك', `${name}: the step before`);
    assert.equal((await rejectOf(() => login(U.totp(RFC_SECRET, T - 60000)))).code, 'AUTH', `${name}: two steps before`);
    assert.equal((await rejectOf(() => login(U.totp(RFC_SECRET, T) + '0'))).code, 'AUTH', `${name}: seven digits`);
  });
});

test('platform sign-in with TOTP: the same rule, through the admin handler', async () => {
  const saved = process.env.JWT_SECRET;
  process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex');
  try {
    const run = async (h, name) => {
      const admin = await A.createAdmin(h, { name: 'adm-' + crypto.randomUUID().slice(0, 8), password: 'admin-pass-123', role: 'owner' });
      const handler = A.handler(h, { uploadDir: os.tmpdir() }), T = 1234567890 * 1000 + 15000;
      const login = (code) => adminCall(handler, { name: admin.name, password: 'admin-pass-123', code });
      at(T);
      assert.equal(await login(U.totp(admin.totp_secret, T - 30000)), 200, `${name}: the step before`);
      assert.equal(await login(U.totp(admin.totp_secret, T - 60000)), 401, `${name}: two steps before`);
      assert.equal(await login(U.totp(admin.totp_secret, T) + '0'), 401, `${name}: seven digits`);
      Date.now = realNow;
    };
    await run(await dbjs.open(':memory:'), 'SQLite');
    await withDb(({ ha }) => run(ha, 'PostgreSQL'), { items: [] });
  } finally { if (saved === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = saved; }
});
