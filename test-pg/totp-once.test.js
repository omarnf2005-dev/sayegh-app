'use strict';
// L4 (eng review 2027-01-01, docs/security-review.md): a two-factor code signs in once. A code stays valid about 90 seconds (the
// step before, the current one and the next); a sign-in now stores the step it accepted (users.totp_step and
// platform_admins.totp_step, 0030_totp_step.sql) and accepts only a later one, so a code seen once (over a shoulder, in a log, by
// a proxy) cannot sign in again. A code of the next step still works, and a new secret starts fresh. Runs on SQLite in memory,
// through the real HTTP server. Separate from the 412; part of test:pg.
if (!process.env.DATABASE_URL) { console.error('test:pg needs DATABASE_URL'); process.exit(1); }
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp, totp } = require('../server.js');
const A = require('../admin');

async function server(fn) {
  const db = await dbjs.open(':memory:');
  const srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (m, p, tk, body) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(tk ? { authorization: 'Bearer ' + tk } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { s: r.status, ...(await r.json()) }; };
  try { await fn({ db, call }); } finally { await new Promise((r) => srv.close(r)); }
}
const at = (secret, d) => totp(secret, Date.now() + d * 30000);

test('L4: a store user signs in once with a code; the same code again is refused, a later one works', async () => {
  await server(async ({ db, call }) => {
    const reg = await call('POST', '/auth/register', null, { store_name: 'محل الرمز', name: 'المالك', password: 'password-1', password_confirm: 'password-1' });
    assert.equal(reg.s, 200, JSON.stringify(reg));
    const tk = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'المالك', password: 'password-1' })).token;
    const su = await call('POST', '/auth/totp/setup', tk, {}); assert.ok(su.secret, JSON.stringify(su));
    const en = await call('POST', '/auth/totp/enable', tk, { code: totp(su.secret) }); assert.equal(en.ok, true, JSON.stringify(en));
    const L = (code) => call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'المالك', password: 'password-1', code });
    const code = totp(su.secret);
    assert.equal((await L(code)).s, 200, 'the first sign-in with the code');
    const again = await L(code);
    assert.equal(again.s, 401, 'the same code is refused the second time'); assert.equal(again.error, 'AUTH');
    const both = await Promise.all([L(at(su.secret, 1)), L(at(su.secret, 1))]);
    assert.deepEqual(both.map((r) => r.s).sort(), [200, 401], 'two sign-ins with one code at once: only one gets in');
    assert.equal((await L(at(su.secret, 0))).s, 401, 'an earlier step than the one stored is refused too');
    const step = db.prepare('SELECT totp_step FROM users WHERE store_id=? AND name=?').get(reg.store_id, 'المالك').totp_step;
    assert.equal(step, Math.floor(Date.now() / 30000) + 1, 'the stored step is the last one accepted');
  });
});

test('L4: a platform admin signs in once with a code, and a new secret starts fresh', async () => {
  await server(async ({ db, call }) => {
    const a = await A.createAdmin(db, { name: 'once-admin', password: 'admin-pass-123' });
    const L = (code, password = 'admin-pass-123') => call('POST', '/admin/api/login', null, { name: 'once-admin', password, code });
    const code = totp(a.totp_secret);
    const ok = await L(code);
    assert.equal(ok.s, 200, JSON.stringify(ok));
    assert.equal((await L(code)).s, 401, 'the same code is refused the second time');
    assert.equal((await L(at(a.totp_secret, 1))).s, 200, 'the next step works');
    const rt = await call('POST', '/admin/api/admins/' + a.id, ok.token, { reset_totp: true, new_password: 'another-long-pass' });
    assert.ok(rt.totp_secret, JSON.stringify(rt));
    assert.equal(db.prepare('SELECT totp_step FROM platform_admins WHERE id=?').get(a.id).totp_step, 0, 'a new secret clears the stored step');
    assert.equal((await L(totp(rt.totp_secret), 'another-long-pass')).s, 200, 'the new secret signs in at the current step');
  });
});
