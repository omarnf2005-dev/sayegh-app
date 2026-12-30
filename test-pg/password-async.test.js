'use strict';
// FX.5a (docs/migration-plan.md «14. FX ثم P8a», part of SEC-3): passwords are hashed with the asynchronous crypto.scrypt, so a sign-in
// no longer blocks the event loop for every other request. What it proves:
//  1. the hash is the same, byte for byte, as scryptSync gave (store users and platform admins), so every stored password still matches;
//  2. matching: the right password true, a wrong one false, for both; a stored hash of another length still throws for store users
//     (as before) and is false for admins (as before);
//  3. eight hashes at once let other work run while they compute (with scryptSync nothing would run until all eight were done);
//  4. no scryptSync is left in lib/ but the one-time hash of the dummy admin computed when the module loads.
// Pure, no database; run with test:pg (separate from the 412).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../lib/auth/password.ts');
const A = require('../lib/domain/admin.ts');

const salt = 'a1b2c3d4e5f60718293a4b5c6d7e8f90', pw = 'owner-pass-1';
const sync = (p, s) => crypto.scryptSync(p, s, 64).toString('hex');

test('FX.5a the hash is the same as scryptSync gave, for store users and platform admins', async () => {
  assert.equal(await P.hashPw(pw, salt), sync(pw, salt));
  assert.equal(await A.hashPw('admin-pass-12345', salt), sync('admin-pass-12345', salt));
  assert.equal(await A.hashPw(12345, salt), sync('12345', salt), 'the admin version takes the text of the value, as before');
  assert.equal(A.DUMMY_ADMIN.hash, sync('dummy-admin-password', A.DUMMY_ADMIN.salt));
});

test('FX.5a matching: right true, wrong false, and a hash of another length as before', async () => {
  const u = { salt, hash: sync(pw, salt) };
  assert.equal(await P.passwordMatches(u, pw), true); assert.equal(await P.passwordMatches(u, 'wrong-pass'), false);
  assert.equal(await P.passwordMatches({ salt, hash: sync('', salt) }, undefined), true, 'a missing password is the empty one');
  await assert.rejects(P.passwordMatches({ salt, hash: 'abcd' }, pw), RangeError, 'store users: another length throws, as before');
  assert.equal(await A.pwOk({ salt, hash: sync('admin-pass-12345', salt) }, 'admin-pass-12345'), true);
  assert.equal(await A.pwOk({ salt, hash: sync('admin-pass-12345', salt) }, 'admin-pass-1234'), false);
  assert.equal(await A.pwOk({ salt, hash: 'abcd' }, 'admin-pass-12345'), false, 'admins: another length is false, as before');
});

test('FX.5a eight hashes at once leave the event loop free', async () => {
  let ticks = 0, on = true; const tick = () => { if (!on) return; ticks++; setImmediate(tick); }; setImmediate(tick);
  await Promise.all(Array.from({ length: 8 }, (_, i) => P.hashPw(pw + i, salt)));
  const store = ticks; ticks = 0;
  await Promise.all(Array.from({ length: 8 }, (_, i) => A.hashPw(pw + i, salt)));
  on = false;
  assert.ok(store > 0, 'store users: other work ran while hashing (' + store + ')'); assert.ok(ticks > 0, 'admins: the same (' + ticks + ')');
});

test('FX.5a no scryptSync left in lib/ but the dummy admin hash computed once at load', () => {
  const hits = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.(ts|js)$/.test(e.name)) fs.readFileSync(f, 'utf8').split('\n').forEach((l, i) => { if (/scryptSync\s*\(/.test(l) && !/^\s*\/\//.test(l)) hits.push(path.relative(path.join(__dirname, '..'), f) + ':' + (i + 1)); }); } };
  walk(path.join(__dirname, '..', 'lib'));
  assert.equal(hits.length, 1, hits.join(', ')); assert.match(hits[0], /^lib\/domain\/admin\.ts:/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'domain', 'admin.ts'), 'utf8'), /DUMMY_ADMIN\.hash = crypto\.scryptSync\(/);
});
