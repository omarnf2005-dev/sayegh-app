'use strict';
// L5 (المراجعة الهندسية 2027-01-01): كلفة scrypt الأعلى (N=2^17) محفوظة مع الملح، في الإنتاج وحده، وتُرفع التجزئة القديمة عند الدخول الناجح. يثبت:
//  1. القرار: الإنتاج أو PW_SCRYPT=strong يفعّلانها، وPW_SCRYPT=legacy يعطّلها، وخارج الإنتاج بلا متغير كما كان؛
//  2. التجزئة القديمة (ملح بلا بادئة) هي scrypt بالافتراضي نفسه بايتاً ببايت، والجديدة (n17$) بـ N=2^17 وr=8 وp=1؛
//  3. مفعّلة: كلمة مرور جديدة تُكتب بالبادئة، ودخول ناجح بتجزئة قديمة يعيد حسابها فيعمل الدخول بعده، ودخول فاشل لا يمسّها، ولا تُنهى الجلسة.
// منفصل عن npm test (الـ 412 كما هي).
process.env.PW_SCRYPT = 'strong';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const P = require('../lib/auth/password.ts');

let db, srv, base, SID;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
const login = (name, password) => call('POST', '/auth/login', null, { store_id: SID, name, password });
const row = (name) => db.prepare('SELECT salt, hash FROM users WHERE store_id=? AND name=?').get(SID, name);

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  SID = (await call('POST', '/auth/register', null, { store_name: 'متجر التجزئة', name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
});
after(() => { srv.closeAllConnections(); srv.close(); delete process.env.PW_SCRYPT; });

test('L5: the stronger cost is on in production or with PW_SCRYPT=strong, off with PW_SCRYPT=legacy, and off elsewhere by default', () => {
  assert.equal(P.strongHashing({ NODE_ENV: 'production' }), true);
  assert.equal(P.strongHashing({ NODE_ENV: 'production', PW_SCRYPT: 'legacy' }), false);
  assert.equal(P.strongHashing({ PW_SCRYPT: 'strong' }), true);
  assert.equal(P.strongHashing({}), false, 'tests and development as before');
  assert.equal(P.strongHashing({ NODE_ENV: 'test' }), false);
});

test('L5: an old hash is the default scrypt byte for byte; a n17$ salt is N=2^17, r=8, p=1', async () => {
  const old = 'a'.repeat(32);
  assert.equal(await P.hashPw('كلمة-سر', old), crypto.scryptSync('كلمة-سر', old, 64).toString('hex'));
  const neu = P.STRONG + 'b'.repeat(32);
  assert.equal(await P.hashPw('كلمة-سر', neu), crypto.scryptSync('كلمة-سر', neu, 64, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }).toString('hex'));
  assert.ok(P.newSalt().startsWith(P.STRONG), 'on here (PW_SCRYPT=strong)');
  assert.equal(P.needsRehash(old), true); assert.equal(P.needsRehash(neu), false);
});

test('L5: a new password is written at the new cost; an old hash is raised at the next good login, and a failed one leaves it', async () => {
  assert.ok(row('مالك').salt.startsWith(P.STRONG), 'the sign-up password');
  const O = (await login('مالك', 'password-1')).token;
  assert.equal((await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'password-2' })).s, 200);
  assert.ok(row('بائع').salt.startsWith(P.STRONG), 'a user the owner adds');
  // a hash from before L5: the old cost, no prefix
  const oldSalt = crypto.randomBytes(16).toString('hex');
  db.prepare('UPDATE users SET salt=?, hash=? WHERE store_id=? AND name=?').run(oldSalt, crypto.scryptSync('password-2', oldSalt, 64).toString('hex'), SID, 'بائع');
  const before = row('بائع');
  assert.equal((await login('بائع', 'wrong-pass-9')).s, 401);
  assert.deepEqual(row('بائع'), before, 'a failed login changes nothing');
  const first = await login('بائع', 'password-2');
  assert.ok(first.token, 'the old hash still signs in');
  const now = row('بائع');
  assert.ok(now.salt.startsWith(P.STRONG) && now.hash !== before.hash, 'raised to the new cost');
  assert.equal((await call('GET', '/state', first.token)).s, 200, 'the session it opened stays');
  assert.ok((await login('بائع', 'password-2')).token, 'and signs in after');
  assert.deepEqual(row('بائع'), now, 'a hash at the new cost is not computed again');
});
