'use strict';
// L2 (المراجعة الهندسية 2027-01-01): الخروج ينهي الجلسة في الخادم. كان الرمز يبقى صالحاً 12 ساعة بعد الخروج. يثبت:
//  1. POST /auth/logout ينهي جلسات المستخدم كلها (هذا الجهاز وغيره)، وما بعده 401، والدخول من جديد يعمل؛
//  2. لا يمسّ جلسات مستخدم آخر في المتجر؛
//  3. بلا جلسة 401، والمسار من الكتابات التي يسمح بها وضع القراءة فقط (/auth/ في WRITE_ALLOW)؛
//  4. الجهاز: «خروج» يرسل الطلب بالرمز قبل المسح، ودون اتصال يبقى الخروج على الجهاز.
// منفصل عن npm test (الـ 412 كما هي).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

let db, srv, base, SID;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: SID, name, password })).token;

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  SID = (await call('POST', '/auth/register', null, { store_name: 'متجر الخروج', name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
  const O = await login('مالك', 'password-1');
  assert.equal((await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'password-2' })).s, 200);
});
after(() => { srv.closeAllConnections(); srv.close(); });

test('L2: logout ends every session of that user on the server, and a new login works', async () => {
  const a = await login('بائع', 'password-2'), b = await login('بائع', 'password-2'), o = await login('مالك', 'password-1');
  assert.equal((await call('GET', '/state', a)).s, 200);
  const out = await call('POST', '/auth/logout', a, {});
  assert.deepEqual([out.s, out.ok], [200, true]);
  for (const t of [a, b]) {
    const r = await call('GET', '/state', t);
    assert.deepEqual([r.s, r.error], [401, 'AUTH'], 'the token no longer works');
    assert.equal((await call('POST', '/sync/push', t, { device: 'd', ops: [] })).s, 401);
  }
  assert.equal((await call('GET', '/state', o)).s, 200, 'another user\'s session is untouched');
  const c = await login('بائع', 'password-2');
  assert.equal((await call('GET', '/state', c)).s, 200, 'signing in again works');
});

test('L2: without a session logout is 401, and the route is one of the writes a read-only subscription still allows', async () => {
  assert.equal((await call('POST', '/auth/logout', null, {})).s, 401);
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../lib/domain/billing.ts'), 'utf8');
  assert.match(src, /const WRITE_ALLOW = \[[^\]]*'\/auth\/'/, '/auth/ is always allowed');
});

test('L2: the device sends the logout with its token before clearing, and an offline logout stays local', async () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../web/src/app/AppShell.tsx'), 'utf8');
  const i = src.indexOf("void api('POST', '/auth/logout'"), j = src.indexOf('applyLogout(localStorage)');
  assert.ok(i > 0 && j > i, 'the request goes first, while the token is still stored');
  assert.match(src.slice(i, j), /\.catch\(/, 'a failed request (offline) does not stop the logout');
});
