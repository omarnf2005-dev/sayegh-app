'use strict';
// L1 and L7 (eng review 2027-01-01, docs/security-review.md): a failed store sign-in with an unknown name now runs scrypt once
// against a fixed dummy account, so it takes about as long as a wrong password for a real name and no longer tells which names
// exist (it was 1.7 ms against 34 ms); and a store or user name longer than any real one (100 characters) fails at once with the
// same answer, before any login_guard row is written with its key (keys were up to 64 KB). A real sign-in is unchanged. Runs on
// SQLite in memory, through the real HTTP server. Separate from the 412; part of test:pg.
if (!process.env.DATABASE_URL) { console.error('test:pg needs DATABASE_URL'); process.exit(1); }
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

async function server(fn) {
  const db = await dbjs.open(':memory:');
  const srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { s: r.status, ...(await r.json()) }; };
  try { await fn({ db, call }); } finally { await new Promise((r) => srv.close(r)); }
}
const median = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
async function timed(fn, n = 7) { const out = []; for (let i = 0; i < n; i++) { const t = process.hrtime.bigint(); await fn(); out.push(Number(process.hrtime.bigint() - t) / 1e6); } return median(out); }

test('L1: an unknown name costs a scrypt like a wrong password does, and both get the same answer', async () => {
  await server(async ({ call }) => {
    const reg = await call('/auth/register', { store_name: 'محل التوقيت', name: 'المالك', password: 'password-1', password_confirm: 'password-1' });
    assert.equal(reg.s, 200, JSON.stringify(reg));
    const wrong = await call('/auth/login', { store_id: reg.store_id, name: 'المالك', password: 'not-it-1' });
    const unknown = await call('/auth/login', { store_id: reg.store_id, name: 'لا أحد', password: 'not-it-1' });
    assert.deepEqual([wrong.s, wrong.code, wrong.error], [unknown.s, unknown.code, unknown.error], 'the same answer');
    assert.equal(wrong.s, 401);
    const ok = await call('/auth/login', { store_id: reg.store_id, name: 'المالك', password: 'password-1' });
    assert.equal(ok.s, 200, 'a real sign-in still works (and clears the account counter before the timing below)');
    // A fresh name each round, so no counter locks it and every try reaches the password check
    let i = 0;
    const known = await timed(() => call('/auth/login', { store_id: reg.store_id, name: 'المالك', password: 'wrong-' + i++ }), 4);
    const none = await timed(() => call('/auth/login', { store_id: reg.store_id, name: 'غائب ' + i++, password: 'wrong-pass' }), 4);
    assert.ok(none > known * 0.4, `an unknown name takes ${none.toFixed(1)} ms against ${known.toFixed(1)} ms for a wrong password`);
  });
});

test('L7: a name longer than any real one fails at once with the same answer, and writes no login_guard row', async () => {
  await server(async ({ db, call }) => {
    const reg = await call('/auth/register', { store_name: 'محل الطول', name: 'المالك', password: 'password-1', password_confirm: 'password-1' });
    const before = db.prepare('SELECT count(*) AS n FROM login_guard').get().n;
    const longName = await call('/auth/login', { store_id: reg.store_id, name: 'أ'.repeat(60000), password: 'x' });
    const longStore = await call('/auth/login', { store_id: 'س'.repeat(101), name: 'المالك', password: 'x' });
    const wrong = await call('/auth/login', { store_id: reg.store_id, name: 'المالك', password: 'not-it-1' });
    for (const r of [longName, longStore]) assert.deepEqual([r.s, r.code, r.error], [wrong.s, wrong.code, wrong.error], 'the same answer as any failure');
    const keys = db.prepare('SELECT k FROM login_guard').all().map((x) => x.k);
    assert.ok(keys.every((k) => k.length < 300), 'no key carries the long name');
    assert.equal(db.prepare('SELECT count(*) AS n FROM login_guard').get().n - before, keys.length - before, 'only the normal failure counted');
    // The boundary: 100 characters still goes through the ordinary path (it just matches no account)
    const edge = await call('/auth/login', { store_id: reg.store_id, name: 'ب'.repeat(100), password: 'x' });
    assert.equal(edge.s, 401);
  });
});

test('L7 console: an admin name longer than 40 fails at once with the same answer, audited, and writes no login_guard row', async () => {
  const A = require('../admin');
  const { totp } = require('../lib/auth/totp.ts');
  await server(async ({ db, call }) => {
    const a = await A.createAdmin(db, { name: 'owner-len', password: 'admin-pass-12345', role: 'owner' });
    const before = db.prepare('SELECT k FROM login_guard').all().map((x) => x.k);
    const long = await call('/admin/api/login', { name: 'م'.repeat(60000), password: 'x', code: '000000' });
    const wrong = await call('/admin/api/login', { name: 'nobody-here', password: 'x', code: '000000' });
    assert.deepEqual([long.s, long.error, long.message], [wrong.s, wrong.error, wrong.message], 'the same answer as any failure');
    assert.equal(long.s, 401);
    const keys = db.prepare('SELECT k FROM login_guard').all().map((x) => x.k).filter((k) => !before.includes(k));
    assert.ok(keys.length > 0 && keys.every((k) => k.length < 300 && !k.includes('م'.repeat(41))), 'only the ordinary failure wrote keys: ' + keys.join(', '));
    const aud = db.prepare("SELECT admin_name FROM platform_audit WHERE action='admin.login_failed' ORDER BY t, rowid").all().map((x) => x.admin_name);
    assert.deepEqual(aud, ['م'.repeat(80), 'nobody-here'], 'both audited, the long one cut to 80');
    // 40 characters is still an ordinary name, and a real admin still signs in
    assert.equal((await call('/admin/api/login', { name: 'x'.repeat(40), password: 'x', code: '000000' })).s, 401);
    const ok = await call('/admin/api/login', { name: 'owner-len', password: 'admin-pass-12345', code: totp(a.totp_secret) });
    assert.equal(ok.s, 200, JSON.stringify(ok));
  });
});
