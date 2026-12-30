'use strict';
// M1.5.6 (docs/migration-plan.md «M1.5: PR plan»): characterization of how the key of each purpose is derived, recomputed here from
// the root secret by hand (node:crypto only, never lib/auth/keys.ts), so a change of derivation fails a named test in the open.
// M1.5.7 (SEC-1) rewrote it on purpose: one HKDF-SHA256 key per purpose (salt 'dhahab', info '<label>|<generation>'), a kid in every
// new token and ciphertext (HKDF, info 'dhahab/kid|<label>|<generation>', 9 bytes base64url), and the three observations of M1.5.6
// fixed, each pinned by its test below:
//   (a) the IQWealth key now has the root of every other purpose, JWT_SECRET before DATA_KEY (it read DATA_KEY first);
//   (b) without server.js, billing now reads the same root as the session token (it fell back to 'dev-only-secret');
//   (c) every token carries a kid in its signed payload, and every ciphertext is v2:<kid>:. The old ways are only read, in
//       test-pg/keys-sec1.test.js.
// Each case runs in its own child process, because the root secret is cached at first use (token.ts) and the billing provider is set
// once by server.js. No database: the purposes are pure functions of the root. Run with test:pg (separate from the 412).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const J = 'j'.repeat(40), D = 'd'.repeat(40); // built, not literal key-like strings (gitleaks)
const REF = 'ref-' + '12345';
const IQW = 'k-' + 'abcdef';

// The child loads the modules as production does (server.js first when withServer) and prints what each purpose produced.
const CHILD = `
const withServer = process.env.KT_SERVER === '1';
if (withServer) require('./server.js');
const tok = require('./lib/auth/token.ts'), billing = require('./lib/domain/billing.ts'), admin = require('./lib/domain/admin.ts');
const payments = require('./lib/domain/payments.ts'), prices = require('./lib/domain/prices.ts');
const out = {
  root: tok.secretKey(),
  billingSecret: billing.getSecret(),
  session: tok.makeToken({ id: 'u1', store_id: 's1' }),
  ent: billing.signEntitlement({ store_id: 's1', valid_until: 9e15 }),
  admin: admin.makeToken({ id: 'a1', role: 'owner' }, 1000),
  pm: payments.seal(${JSON.stringify(REF)}),
};
try { out.iqw = prices.enc(${JSON.stringify(IQW)}); } catch (e) { out.iqwError = e.code; }
process.stdout.write(JSON.stringify(out));
`;
function run({ jwt, data, withServer = true }) {
  const env = { ...process.env, KT_SERVER: withServer ? '1' : '0' };
  delete env.JWT_SECRET; delete env.DATA_KEY;
  if (jwt) env.JWT_SECRET = jwt;
  if (data) env.DATA_KEY = data;
  env.DB_FILE = path.join(require('node:os').tmpdir(), 'kt-' + process.pid + '-' + Math.random().toString(36).slice(2), 'x.db'); // never next to the repo's db
  return JSON.parse(execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', CHILD], { cwd: ROOT, env }).toString());
}

const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest('base64url');
const json = (b64) => JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
const hk = (r, label, len, gen = 1) => Buffer.from(crypto.hkdfSync('sha256', r, 'dhahab', label + '|' + gen, len));
const keyOf = (r, purpose, gen = 1) => hk(r, 'dhahab/' + purpose, 32, gen);
const kidOf = (r, purpose, gen = 1) => hk(r, 'dhahab/kid|dhahab/' + purpose, 9, gen).toString('base64url');
function open(sealed, key, kid) { // v2:<kid>:base64(iv 12 | tag 16 | ciphertext), AES-256-GCM
  assert.ok(sealed.startsWith('v2:' + kid + ':'), 'ciphertext prefix is v2:<kid>:');
  const b = Buffer.from(sealed.slice(3 + kid.length + 1), 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

/** Checks every purpose against a root S (and the IQWealth root separately): its own HKDF key, and its kid in the token or ciphertext. */
function expectRoots(o, S, iqwRoot) {
  const [h, p, s] = o.session.split('.');
  assert.deepEqual(json(h), { alg: 'HS256' }, 'session header: alg only');
  assert.deepEqual(Object.keys(json(p)), ['sub', 'st', 'exp', 'kid', 'sv', 'sid'], 'session payload: kid signed with it (sv and sid: FX.6, SEC-4)');
  assert.equal(json(p).kid, kidOf(S, 'session'));
  assert.equal(s, hmac(keyOf(S, 'session'), h + '.' + p), "session: HMAC-SHA256 with HKDF(root, 'dhahab/session|1')");

  const [eb, em] = o.ent.split('.');
  assert.deepEqual(json(eb), { store_id: 's1', valid_until: 9e15, kid: kidOf(S, 'entitlement') }, 'entitlement body as given, plus its kid');
  assert.equal(em, hmac(keyOf(S, 'entitlement'), eb), "entitlement: HKDF(root, 'dhahab/entitlement|1')");

  const [ab, am] = o.admin.split('.');
  assert.deepEqual(Object.keys(json(ab)), ['aud', 'sub', 'role', 'exp', 'kid', 'sv', 'sid'], 'admin session payload: kid signed with it (sv and sid: FX.6, SEC-4)');
  assert.equal(json(ab).kid, kidOf(S, 'admin-session'));
  assert.equal(am, hmac(keyOf(S, 'admin-session'), ab), "admin session: HKDF(root, 'dhahab/admin-session|1')");

  assert.equal(open(o.pm, keyOf(S, 'payment-method'), kidOf(S, 'payment-method')), REF, "payment method ref: HKDF(root, 'dhahab/payment-method|1')");
  if (iqwRoot === null) assert.equal(o.iqwError, 'NO_SECRET', 'IQWealth key refuses to encrypt without JWT_SECRET or DATA_KEY');
  else assert.equal(open(o.iqw, keyOf(iqwRoot, 'iqwealth-key'), kidOf(iqwRoot, 'iqwealth-key')), IQW, "IQWealth key: HKDF((JWT_SECRET || DATA_KEY), 'dhahab/iqwealth-key|1')");
  for (const k of new Set([kidOf(S, 'session'), kidOf(S, 'entitlement'), kidOf(S, 'admin-session'), kidOf(S, 'payment-method')])) assert.equal(k.length, 12);
  assert.equal(new Set(['session', 'entitlement', 'admin-session', 'payment-method'].map((x) => kidOf(S, x))).size, 4, 'one kid per purpose');
}

test('JWT_SECRET alone is the root of every purpose', () => {
  const o = run({ jwt: J });
  assert.equal(o.root, J); assert.equal(o.billingSecret, J);
  expectRoots(o, J, J);
});

test('DATA_KEY alone is the root of every purpose', () => {
  const o = run({ data: D });
  assert.equal(o.root, D); assert.equal(o.billingSecret, D);
  expectRoots(o, D, D);
});

test('(a) fixed by SEC-1: with both set, JWT_SECRET is the root of every purpose, the IQWealth key included', () => {
  const o = run({ jwt: J, data: D });
  assert.equal(o.root, J);
  expectRoots(o, J, J);
});

test('neither set, server loaded: one random 64-hex root shared by every purpose, new on each start; IQWealth refuses', () => {
  const a = run({}), b = run({});
  assert.match(a.root, /^[0-9a-f]{64}$/);
  assert.notEqual(a.root, b.root, 'RANDOM_SECRET changes on each start');
  assert.equal(a.billingSecret, a.root, 'billing reads the same cached secret as the session token');
  expectRoots(a, a.root, null);
});

test("(b) fixed by SEC-1: neither set and server.js not loaded, billing reads the session root (random), never 'dev-only-secret'", () => {
  const o = run({ withServer: false });
  assert.match(o.root, /^[0-9a-f]{64}$/);
  assert.equal(o.billingSecret, o.root);
  assert.notEqual(o.billingSecret, 'dev-' + 'only-secret');
  expectRoots(o, o.root, null);
});

test('without server.js, billing reads JWT_SECRET before DATA_KEY, like the session root', () => {
  assert.equal(run({ jwt: J, data: D, withServer: false }).billingSecret, J);
  assert.equal(run({ data: D, withServer: false }).billingSecret, D);
});
