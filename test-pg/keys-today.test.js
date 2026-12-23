'use strict';
// M1.5.6 (docs/migration-plan.md «M1.5: PR plan»): characterization of how the key of each purpose is derived TODAY, before SEC-1
// (M1.5.7) changes it on purpose. Every value is recomputed here from the root secret by hand, so a change of derivation fails a named
// test and M1.5.7 has to rewrite it in the open. Three observations are pinned and NOT fixed here:
//   (a) prices.ts reads DATA_KEY before JWT_SECRET, so with both set the IQWealth key has another root than every other purpose;
//   (b) billing.ts falls back to 'dev-only-secret' when no provider was set (server.js not loaded) and neither variable is set;
//   (c) no token and no ciphertext carries a key id (kid), so no key can be rotated.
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
  root: withServer ? tok.secretKey() : null,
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
const sha = (s) => crypto.createHash('sha256').update(s).digest();
const json = (b64) => JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
function open(sealed, key) { // v1: base64(iv 12 | tag 16 | ciphertext), AES-256-GCM
  assert.match(sealed, /^v1:/, 'ciphertext prefix is v1: with no key id');
  const b = Buffer.from(sealed.slice(3), 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

/** Checks every purpose against a root S (and the IQWealth root separately), and that nothing carries a kid. */
function expectRoots(o, S, iqwRoot) {
  const [h, p, s] = o.session.split('.');
  assert.deepEqual(json(h), { alg: 'HS256' }, 'session header: alg only, no kid');
  assert.deepEqual(Object.keys(json(p)), ['sub', 'st', 'exp'], 'session payload: no kid');
  assert.equal(s, hmac(S, h + '.' + p), 'session: HMAC-SHA256 with the root itself');

  const [eb, em] = o.ent.split('.');
  assert.deepEqual(json(eb), { store_id: 's1', valid_until: 9e15 }, 'entitlement body as given, no kid');
  assert.equal(em, hmac(S + '|entitlement', eb), "entitlement: the root + '|entitlement'");

  const [ab, am] = o.admin.split('.');
  assert.deepEqual(Object.keys(json(ab)), ['aud', 'sub', 'role', 'exp'], 'admin session payload: no kid');
  assert.equal(am, hmac(S + '|admin-session', ab), "admin session: the root + '|admin-session'");

  assert.equal(open(o.pm, sha('pm|' + S)), REF, "payment method ref: sha256('pm|' + root)");
  if (iqwRoot === null) assert.equal(o.iqwError, 'NO_SECRET', 'IQWealth key refuses to encrypt without JWT_SECRET or DATA_KEY');
  else assert.equal(open(o.iqw, sha('dhahab-key|' + iqwRoot)), IQW, "IQWealth key: sha256('dhahab-key|' + (DATA_KEY || JWT_SECRET))");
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

test('(a) both set: JWT_SECRET is the root of sessions, entitlement, admin and payment methods, but DATA_KEY of the IQWealth key', () => {
  const o = run({ jwt: J, data: D });
  assert.equal(o.root, J);
  expectRoots(o, J, D);
});

test('neither set, server loaded: one random 64-hex root shared by every purpose, new on each start; IQWealth refuses', () => {
  const a = run({}), b = run({});
  assert.match(a.root, /^[0-9a-f]{64}$/);
  assert.notEqual(a.root, b.root, 'RANDOM_SECRET changes on each start');
  assert.equal(a.billingSecret, a.root, 'billing reads the same cached secret as the session token');
  expectRoots(a, a.root, null);
});

test("(b) neither set and server.js not loaded: billing falls back to 'dev-only-secret' for entitlement, admin and payment methods", () => {
  const o = run({ withServer: false });
  assert.equal(o.billingSecret, 'dev-' + 'only-secret');
  const S = o.billingSecret;
  const [eb, em] = o.ent.split('.'); assert.equal(em, hmac(S + '|entitlement', eb));
  const [ab, am] = o.admin.split('.'); assert.equal(am, hmac(S + '|admin-session', ab));
  assert.equal(open(o.pm, sha('pm|' + S)), REF);
  assert.equal(o.iqwError, 'NO_SECRET');
});

test('without server.js, billing reads JWT_SECRET before DATA_KEY, like the session root', () => {
  assert.equal(run({ jwt: J, data: D, withServer: false }).billingSecret, J);
  assert.equal(run({ data: D, withServer: false }).billingSecret, D);
});
