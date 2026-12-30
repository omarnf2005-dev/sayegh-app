'use strict';
// M1.5.7 (SEC-1, docs/migration-plan.md «M1.5: PR plan»): the acceptance tests of SEC-1, and the backward compatibility of the old
// tokens and ciphertexts (rule 7). What it proves:
//  1. every new token (store session, entitlement, admin session) carries the kid of its purpose in its signed payload;
//  2. a token without kid (issued before M1.5.7, the old derivation) is refused since P8a.4 (it was accepted until its own expiry);
//  3. rotating one purpose (KEY_GEN_<PURPOSE>) does not invalidate another; a token of the generation before is refused after it;
//     a ciphertext of the generation before is still read (no data is lost);
//  4. a payment-method secret does not open with the session key;
//  5. a root in JWT_SECRET_PREVIOUS verifies and decrypts, but never signs; without it, nothing of the old root is accepted;
//  6. since P8a.4 a stored v1: ciphertext is no longer read (it was read and rewritten at its first write); the boot task rekeyV1
//     makes it v2:<kid>: with the same value: the payment-method ref (SQLite and PostgreSQL) and the IQWealth key;
//  7. KEY_GEN_<PURPOSE> must be a positive integer.
//  8. AES-GCM requires the full 16-byte tag on the three decryption paths (keys.open for v2, and openV1 in payments.ts and prices.ts):
//     Node accepts a tag cut to 4 bytes unless authTagLength is given, so each passes authTagLength 16 and refuses a text shorter
//     than iv + tag before deciphering.
// Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
// The root is fixed at first use, so it is set before any module is loaded.
const J = 'j'.repeat(40); // built, not a literal key-like string (gitleaks)
process.env.JWT_SECRET = J;
for (const k of ['DATA_KEY', 'JWT_SECRET_PREVIOUS', 'KEY_GEN_SESSION', 'KEY_GEN_ENTITLEMENT', 'KEY_GEN_ADMIN_SESSION', 'KEY_GEN_PAYMENT_METHOD', 'KEY_GEN_IQWEALTH_KEY']) delete process.env[k];

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const keys = require('../lib/auth/keys.ts');
const token = require('../lib/auth/token.ts');
const billing = require('../lib/domain/billing.ts');
const admin = require('../lib/domain/admin.ts');
const payments = require('../lib/domain/payments.ts');
const prices = require('../lib/domain/prices.ts');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const { withDb } = require('./lib/ops-pg.js');

const realNow = Date.now;
afterEach(() => { Date.now = realNow; for (const k of ['KEY_GEN_SESSION', 'KEY_GEN_ENTITLEMENT', 'KEY_GEN_PAYMENT_METHOD', 'JWT_SECRET_PREVIOUS']) delete process.env[k]; });
const at = (t) => { Date.now = () => t; };
const T0 = 1_800_000_000_000, H = 3600e3, DAY = 864e5;
const REF = 'ref-' + '98765';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest('base64url');
const json = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
/** The old v1: ciphertext, AES-256-GCM with sha256(prefix + root), as payments.ts and prices.ts wrote it before M1.5.7. */
function v1(text, prefix) {
  const key = crypto.createHash('sha256').update(prefix + J).digest(), iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}

test('1. every new token carries the kid of its purpose in its signed payload', () => {
  at(T0);
  const s = token.makeToken({ id: 'u1', store_id: 's1' }).split('.')[1];
  assert.equal(json(s).kid, keys.currentKid('session'));
  const e = billing.signEntitlement({ store_id: 's1', valid_until: T0 + DAY }).split('.')[0];
  assert.equal(json(e).kid, keys.currentKid('entitlement'));
  const a = admin.makeToken({ id: 'a1', role: 'owner' }, T0).split('.')[0];
  assert.equal(json(a).kid, keys.currentKid('admin-session'));
  assert.equal(new Set([json(s).kid, json(e).kid, json(a).kid]).size, 3, 'one kid per purpose');
  assert.equal(token.readToken(token.makeToken({ id: 'u1', store_id: 's1' })).sub, 'u1');
});

// P8a.4 (SEC-1): كانت الحالات الثلاث هنا تقبل الرمز بلا kid حتى صلاحيته (M1.5.7)؛ صار يُرفض في كل وقت، والرمز الجديد يُقبل
test('2. a store session token without kid is refused since P8a.4, even well before its own expiry', () => {
  const old = (exp) => { const h = b64({ alg: 'HS256' }) + '.' + b64({ sub: 'u1', st: 's1', exp }); return h + '.' + hmac(J, h); };
  at(T0);
  assert.equal(token.readToken(old(T0 + H)), null, 'the old derivation without kid');
  assert.equal(token.readToken(old(T0 + 12 * H)), null, 'the longest session issued before M1.5.7');
  const h = b64({ alg: 'HS256' }) + '.' + b64({ sub: 'u1', st: 's1', exp: T0 + H });
  assert.equal(token.readToken(h + '.' + hmac(keys.current('session').key, h)), null, 'the new key without kid');
  assert.equal(token.readToken(token.makeToken({ id: 'u1', store_id: 's1' })).sub, 'u1', 'a new token with kid');
});

test('2. an entitlement token without kid is refused since P8a.4, even well before valid_until', () => {
  const old = (valid_until) => { const body = b64({ store_id: 's1', valid_until }); return body + '.' + hmac(J + '|entitlement', body); };
  assert.equal(billing.verifyEntitlement(old(T0 + DAY), T0), null);
  assert.equal(billing.verifyEntitlement(old(T0 + 30 * DAY), T0), null);
  const body = b64({ store_id: 's1', valid_until: T0 + DAY });
  assert.equal(billing.verifyEntitlement(body + '.' + hmac(keys.current('entitlement').key, body), T0), null, 'the new key without kid');
  assert.equal(billing.verifyEntitlement(billing.signEntitlement({ store_id: 's1', valid_until: T0 + DAY }), T0).store_id, 's1', 'a new token with kid');
});

test('2. an admin session token without kid is refused since P8a.4, even well before its own expiry', () => {
  const old = (exp) => { const body = b64({ aud: 'admin', sub: 'a1', role: 'owner', exp }); return body + '.' + hmac(J + '|admin-session', body); };
  assert.equal(admin.readToken(old(T0 + H), T0), null);
  assert.equal(admin.readToken(old(T0 + 8 * H), T0), null);
  const body = b64({ aud: 'admin', sub: 'a1', role: 'owner', exp: T0 + H });
  assert.equal(admin.readToken(body + '.' + hmac(keys.current('admin-session').key, body), T0), null, 'the new key without kid');
  assert.equal(admin.readToken(admin.makeToken({ id: 'a1', role: 'owner' }, T0), T0).sub, 'a1', 'a new token with kid');
});

test('3. rotating the session generation refuses its old tokens and leaves the entitlement and admin tokens valid', () => {
  at(T0);
  const s1 = token.makeToken({ id: 'u1', store_id: 's1' }), e1 = billing.signEntitlement({ store_id: 's1', valid_until: T0 + DAY });
  const a1 = admin.makeToken({ id: 'a1', role: 'owner' }, T0), kid1 = keys.currentKid('session');
  process.env.KEY_GEN_SESSION = '2';
  assert.equal(token.readToken(s1), null, 'a token of the generation before is refused after the rotation');
  assert.equal(billing.verifyEntitlement(e1, T0).store_id, 's1', 'entitlement untouched');
  assert.equal(admin.readToken(a1, T0).sub, 'a1', 'admin session untouched');
  const s2 = token.makeToken({ id: 'u1', store_id: 's1' });
  assert.notEqual(json(s2.split('.')[1]).kid, kid1);
  assert.equal(token.readToken(s2).sub, 'u1');
  process.env.KEY_GEN_ENTITLEMENT = '2';
  assert.equal(billing.verifyEntitlement(e1, T0), null);
  assert.equal(token.readToken(s2).sub, 'u1', 'the entitlement rotation does not touch the sessions');
});

test('3. a ciphertext of the generation before is still read after the rotation, and the new one carries the new kid', () => {
  const sealed = payments.seal(REF), kid1 = keys.currentKid('payment-method');
  process.env.KEY_GEN_PAYMENT_METHOD = '3';
  assert.equal(payments.unseal(sealed), REF);
  const again = payments.seal(REF);
  assert.ok(again.startsWith('v2:' + keys.currentKid('payment-method') + ':'));
  assert.notEqual(keys.currentKid('payment-method'), kid1);
  assert.equal(payments.unseal(again), REF);
});

test('4. a payment-method secret does not open with the session key', () => {
  const sealed = payments.seal(REF);
  assert.equal(keys.open('session', sealed), '', 'its kid is not a session kid');
  const b = Buffer.from(sealed.split(':')[2], 'base64'), d = crypto.createDecipheriv('aes-256-gcm', keys.current('session').key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  assert.throws(() => Buffer.concat([d.update(b.subarray(28)), d.final()]), /authenticate/);
  assert.notDeepEqual(keys.current('session').key, keys.current('payment-method').key);
});

// A child process per root, since the root is fixed at first use.
const ROOT = path.resolve(__dirname, '..');
const CHILD = `
const token = require('./lib/auth/token.ts'), billing = require('./lib/domain/billing.ts'), admin = require('./lib/domain/admin.ts');
const payments = require('./lib/domain/payments.ts'), prices = require('./lib/domain/prices.ts');
const given = JSON.parse(process.env.KS_GIVEN || 'null'), T = ${T0};
const out = given ? {
  session: token.readToken(given.session), ent: billing.verifyEntitlement(given.ent, T), admin: admin.readToken(given.admin, T),
  pm: payments.unseal(given.pm), iqw: prices.dec(given.iqw),
} : {};
Object.assign(out, {
  newSession: token.makeToken({ id: 'u1', store_id: 's1' }), newEnt: billing.signEntitlement({ store_id: 's1', valid_until: T + 864e5 }),
  newAdmin: admin.makeToken({ id: 'a1', role: 'owner' }, T), newPm: payments.seal(${JSON.stringify(REF)}), newIqw: prices.enc('k-' + 'abcdef'),
});
process.stdout.write(JSON.stringify(out));
`;
function child(env, given) {
  const e = { ...process.env, ...env, KS_GIVEN: given ? JSON.stringify(given) : '' };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete e[k];
  return JSON.parse(execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', CHILD], { cwd: ROOT, env: e }).toString());
}

test('5. a previous root verifies and decrypts but never signs; without it nothing of the old root is accepted', () => {
  const R1 = 'a'.repeat(40), R2 = 'b'.repeat(40);
  const one = child({ JWT_SECRET: R1, DATA_KEY: undefined, JWT_SECRET_PREVIOUS: undefined });
  const given = { session: one.newSession, ent: one.newEnt, admin: one.newAdmin, pm: one.newPm, iqw: one.newIqw };
  const kidOf = (t, i = 0) => json(t.split('.')[i]).kid;

  const two = child({ JWT_SECRET: R2, DATA_KEY: undefined, JWT_SECRET_PREVIOUS: R1 }, given);
  assert.equal(two.session.sub, 'u1'); assert.equal(two.ent.store_id, 's1'); assert.equal(two.admin.sub, 'a1');
  assert.equal(two.pm, REF); assert.equal(two.iqw, 'k-abcdef');
  assert.notEqual(kidOf(two.newSession, 1), kidOf(one.newSession, 1), 'signs with the current root, never the previous one');
  assert.notEqual(kidOf(two.newEnt), kidOf(one.newEnt)); assert.notEqual(kidOf(two.newAdmin), kidOf(one.newAdmin));
  assert.notEqual(two.newPm.split(':')[1], one.newPm.split(':')[1]); assert.notEqual(two.newIqw.split(':')[1], one.newIqw.split(':')[1]);

  const three = child({ JWT_SECRET: R2, DATA_KEY: undefined, JWT_SECRET_PREVIOUS: undefined }, given);
  assert.deepEqual([three.session, three.ent, three.admin, three.pm, three.iqw], [null, null, null, '', '']);
});

// P8a.4 (SEC-1): كان نص v1: القائم يُقرأ ويصير v2 عند أول كتابة لطريقته أو لمصدر الأسعار (M1.5.7)؛ صار لا يُقرأ، وتعيد مهمة
// الإقلاع rekeyV1 (lib/domain/rekey.ts) تشفيره بـ v2 قبل أي طلب. وتفصيلها (الكتابة المقارنة، والتشغيل مرتين، والنص الذي لا يُفكّ)
// في test-pg/rekey-v1.test.js
test('6. SQLite and PostgreSQL: a stored v1: payment-method ref is no longer read since P8a.4; rekeyV1 makes it v2:<kid>: and it reads again', async () => {
  const rekey = require('../lib/domain/rekey.ts');
  const check = async (h, run, one, name) => {
    const m = await payments.saveMethod(h, { kind: 'visa', label: 'بطاقة', account_ref: REF });
    await run('UPDATE payment_methods SET account_ref=? WHERE id=?', [v1(REF, 'pm|'), m.id]);
    assert.ok((await one('SELECT account_ref FROM payment_methods WHERE id=?', [m.id])).account_ref.startsWith('v1:'));
    assert.equal((await payments.listMethods(h, { reveal: true })).find((x) => x.id === m.id).account_ref, '', name + ': v1 not read');
    assert.equal((await rekey.rekeyV1(h)).methods, 1, name);
    const stored = (await one('SELECT account_ref FROM payment_methods WHERE id=?', [m.id])).account_ref;
    assert.ok(stored.startsWith('v2:' + keys.currentKid('payment-method') + ':'), name + ': ' + stored.slice(0, 20));
    assert.equal(payments.unseal(stored), REF);
    assert.equal((await payments.listMethods(h, { reveal: true })).find((x) => x.id === m.id).account_ref, REF);
  };
  const db = await dbjs.open(':memory:');
  await check(db, (s, p) => db.prepare(s).run(...p), (s, p) => db.prepare(s).get(...p), 'SQLite');
  await withDb(async ({ ha, sql }) => {
    const pg = (s) => { let i = 0; return s.replace(/\?/g, () => '$' + ++i); };
    await check(ha, (s, p) => sql.unsafe(pg(s), p), async (s, p) => (await sql.unsafe(pg(s), p))[0], 'PostgreSQL');
  }, { items: [] });
});

test('6. a stored v1: IQWealth key is no longer read since P8a.4, and a save of the price source no longer rewrites it; rekeyV1 does', async () => {
  const rekey = require('../lib/domain/rekey.ts');
  const db = await dbjs.open(':memory:');
  const srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, p, body, tok) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { s: r.status, ...(await r.json()) };
  };
  try {
    const reg = await call('POST', '/auth/register', { store_name: 'متجر المفتاح', name: 'مالك', password: 'password-1', password_confirm: 'password-1', accept_legal: true });
    assert.equal(reg.s, 200, JSON.stringify(reg));
    const KEY = 'iqw-' + 'abcdefgh123', old = v1(KEY, 'dhahab-key|');
    db.prepare('UPDATE stores SET iqw_key=? WHERE id=?').run(old, reg.store_id);
    assert.equal(prices.dec(old), '', 'v1 not read');
    const login = await call('POST', '/auth/login', { store_id: reg.store_id, name: 'مالك', password: 'password-1' });
    assert.equal(login.s, 200, JSON.stringify(login));
    const r = await call('POST', '/prices/source', { source: 'manual' }, login.token);
    assert.equal(r.s, 200, JSON.stringify(r));
    assert.equal(db.prepare('SELECT iqw_key FROM stores WHERE id=?').get(reg.store_id).iqw_key, old, 'the save keeps the stored text as it is');
    assert.equal((await rekey.rekeyV1(db)).stores, 1);
    const stored = db.prepare('SELECT iqw_key FROM stores WHERE id=?').get(reg.store_id).iqw_key;
    assert.ok(stored.startsWith('v2:' + keys.currentKid('iqwealth-key') + ':') && !stored.includes(KEY), stored.slice(0, 20));
    assert.equal(prices.dec(stored), KEY);
  } finally { await new Promise((r) => srv.close(r)); }
});

test('7. KEY_GEN_<PURPOSE> must be a positive integer', () => {
  for (const bad of ['0', '-1', '1.5', 'x', '01x']) {
    process.env.KEY_GEN_SESSION = bad;
    assert.throws(() => keys.currentKid('session'), /KEY_GEN_SESSION/, bad);
  }
  process.env.KEY_GEN_SESSION = '1';
  assert.equal(keys.currentKid('session').length, 12);
});

test('8. GCM: a tag cut to 4 bytes is refused, and every decryption path asks for the full 16-byte tag before deciphering', () => {
  // A text of iv + the first 4 bytes of the genuine tag of the empty plaintext: Node accepts such a tag when authTagLength is not set.
  const cut = (purpose) => {
    const { kid, key } = keys.current(purpose), iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv); c.final();
    return 'v2:' + kid + ':' + Buffer.concat([iv, c.getAuthTag().subarray(0, 4)]).toString('base64');
  };
  const short = 'v1:' + crypto.randomBytes(16).toString('base64');
  assert.equal(payments.unseal(cut('payment-method')), '');
  assert.equal(prices.dec(cut('iqwealth-key')), '');
  // The cut text deciphers to the empty plaintext, which is also what a refusal returns, so the guards are seen at createDecipheriv.
  const real = crypto.createDecipheriv, seen = [];
  crypto.createDecipheriv = (...a) => { seen.push(a[3]); return real.apply(crypto, a); };
  try {
    const KEY = 'iqw-' + 'abcdefgh123';
    // P8a.4: v1 يُفكّ بـ openV1 وحده (لمهمة rekeyV1)، وdec وunseal يعيدان '' لنص v1
    assert.equal(payments.unseal(payments.seal(REF)), REF); assert.equal(payments.openV1(v1(REF, 'pm|')), REF);
    assert.equal(prices.dec(prices.enc(KEY)), KEY); assert.equal(prices.openV1(v1(KEY, 'dhahab-key|')), KEY);
    assert.equal(payments.unseal(v1(REF, 'pm|')), ''); assert.equal(prices.dec(v1(KEY, 'dhahab-key|')), '');
    assert.equal(seen.length, 4);
    for (const o of seen) assert.equal(o && o.authTagLength, 16, 'authTagLength 16 on every path');
    seen.length = 0;
    for (const t of [cut('payment-method')]) assert.equal(payments.unseal(t), '');
    for (const t of [cut('iqwealth-key')]) assert.equal(prices.dec(t), '');
    assert.equal(payments.openV1(short), ''); assert.equal(prices.openV1(short), '');
    assert.equal(seen.length, 0, 'a text shorter than iv + tag is refused before deciphering');
  } finally { crypto.createDecipheriv = real; }
});
