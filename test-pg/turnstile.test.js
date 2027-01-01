'use strict';
// ENG-M9 (eng-review 2027-01-01; the owner's decision «2أ»): Cloudflare Turnstile on the store login after failed attempts. Off until
// TURNSTILE_SITE_KEY and TURNSTILE_SECRET are both set: the login, /auth/config and the app's CSP are then exactly as before. On: after
// 3 failed attempts for an account (or an address and account), the login answers CAPTCHA_REQUIRED until a token that Cloudflare's
// siteverify accepts comes with it; a refused token is a failed attempt like a wrong password. siteverify is faked here (opts.turnstileFetch).
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

let srv;
let base;
let store;
const seen = [];
const saved = { k: process.env.TURNSTILE_SITE_KEY, s: process.env.TURNSTILE_SECRET };
const fakeFetch = async (url, init) => { const f = new URLSearchParams(String(init.body)); seen.push({ url, secret: f.get('secret'), response: f.get('response') }); return { ok: true, json: async () => ({ success: f.get('response') === 'good-token' }) }; };

async function call(method, path, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, h: Object.fromEntries(r.headers), ...(text && r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : {}) };
}
const on = () => { process.env.TURNSTILE_SITE_KEY = 'site-key-1'; process.env.TURNSTILE_SECRET = 'secret-1'; };
const off = () => { delete process.env.TURNSTILE_SITE_KEY; delete process.env.TURNSTILE_SECRET; };
const login = (name, password, extra = {}) => call('POST', '/auth/login', { store_id: store, name, password, ...extra });

before(async () => {
  off();
  const db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { turnstileFetch: fakeFetch, webDir: require('node:path').join(__dirname, '..', 'web', 'dist') }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const pw = 'turnstile-pass-01';
  store = (await call('POST', '/auth/register', { store_name: 'متجر التحقق', name: 'المالك', password: pw, password_confirm: pw, accept_legal: true })).store_id;
});
after(() => { if (saved.k === undefined) delete process.env.TURNSTILE_SITE_KEY; else process.env.TURNSTILE_SITE_KEY = saved.k; if (saved.s === undefined) delete process.env.TURNSTILE_SECRET; else process.env.TURNSTILE_SECRET = saved.s; srv.close(); });
beforeEach(() => { seen.length = 0; });

test('off (no keys): /auth/config is as before, and failed logins never ask for a token', async () => {
  off();
  assert.deepEqual(Object.keys((await call('GET', '/auth/config'))).filter((k) => !['s', 'h'].includes(k)), ['google_client_id']);
  for (let i = 0; i < 4; i++) assert.equal((await login('المالك', 'wrong-pass-' + i)).error, 'AUTH');
  assert.equal((await login('المالك', 'turnstile-pass-01')).s, 200);
  assert.equal(seen.length, 0, 'Cloudflare is never called');
});

test('on: after 3 failures the login asks for a token; a refused token counts as a failure; a good token with the right password logs in', async () => {
  on();
  assert.equal((await call('GET', '/auth/config')).turnstile_site_key, 'site-key-1');
  for (let i = 0; i < 3; i++) assert.equal((await login('المالك', 'wrong-pass-' + i)).error, 'AUTH');
  const need = await login('المالك', 'turnstile-pass-01');
  assert.deepEqual([need.s, need.error, need.key], [401, 'CAPTCHA_REQUIRED', 'auth.captcha_required']);
  const bad = await login('المالك', 'turnstile-pass-01', { captcha: 'bad-token' });
  assert.deepEqual([bad.s, bad.error, bad.key], [401, 'CAPTCHA_INVALID', 'auth.captcha_invalid']);
  assert.deepEqual(seen.at(-1), { url: 'https://challenges.cloudflare.com/turnstile/v0/siteverify', secret: 'secret-1', response: 'bad-token' });
  const ok = await login('المالك', 'turnstile-pass-01', { captcha: 'good-token' });
  assert.equal(ok.s, 200);
  assert.ok(ok.token);
  const next = await login('المالك', 'turnstile-pass-01');
  assert.equal(next.s, 200, 'a successful login clears the account counter, so no token is asked next time');
});

test('on: an account without failures logs in with no token and no call to Cloudflare; the app page allows the Turnstile script', async () => {
  on();
  assert.equal((await login('المالك', 'turnstile-pass-01')).s, 200);
  assert.equal(seen.length, 0);
  const page = await call('GET', '/app/');
  if (page.s === 200) assert.match(page.h['content-security-policy'], /script-src 'self' https:\/\/challenges\.cloudflare\.com/);
  off();
  const plain = await call('GET', '/app/');
  if (plain.s === 200) assert.doesNotMatch(plain.h['content-security-policy'], /cloudflare/);
});
