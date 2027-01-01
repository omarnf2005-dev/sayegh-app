'use strict';
// P8a.3 (SEC-5، docs/migration-plan.md «14. FX ثم P8a»): ترويسات الأمان على كل جواب من الخادم (lib/api/headers.ts)، من كل معالج:
// الموجّه (JSON والخطأ وOPTIONS وملفات public/ وصفحة «لم تُبنَ الواجهة» وملفات الواجهة وصفحاتها)، و/admin/api ولوحة المنصة،
// والمعالج العام (/api/v1 والبوابتان وإشعار POS). وCORS: لا ترويسة إلا على /api/v1/* بـ *، فلا يقرأ موقع آخر جواب التطبيق.
// وما يضعه المعالج بنفسه يبقى (لوحة المنصة no-referrer، وCSP الصفحات). وHSTS في deploy/Caddyfile.
// بلا خادم قاعدة: SQLite في الذاكرة، ويُشغَّل مع test:pg (منفصل عن الـ 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const H = require('../lib/api/headers.ts');

let db, srv, base, dir, web, owner;
const call = async (method, p, { token, body, headers = {} } = {}) => {
  const r = await fetch(base + p, { method, redirect: 'manual', headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  await r.arrayBuffer();
  return { s: r.status, h: Object.fromEntries(r.headers) };
};
const base4 = (h, p) => {
  assert.equal(h['x-content-type-options'], 'nosniff', p);
  assert.equal(h['x-frame-options'], 'DENY', p);
  assert.equal(h['permissions-policy'], H.PERMISSIONS, p);
  assert.ok(h['referrer-policy'] === 'strict-origin-when-cross-origin' || h['referrer-policy'] === 'no-referrer', p);
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-headers-'));
  web = path.join(dir, 'web'); fs.mkdirSync(path.join(web, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><html lang="ar" dir="rtl"><body><div id="root"></div></body></html>');
  fs.writeFileSync(path.join(web, 'assets', 'index-AbC123.js'), 'export{}');
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), googleClientId: '', webDir: web }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const rr = await fetch(base + '/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ store_name: 'متجر الترويسات', name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1', accept_legal: true }) });
  const reg = await rr.json();
  const lr = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ store_id: reg.store_id, name: 'المالك', password: 'owner-pass-1' }) });
  owner = { store_id: reg.store_id, token: (await lr.json()).token };
});
after(async () => { await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('P8a.3: كل جواب من كل معالج يحمل ترويسات الأمان الأربع، بالنجاح والخطأ', async () => {
  const cases = [
    ['GET', '/health'], ['GET', '/nothing'], ['GET', '/state'], ['OPTIONS', '/state'], ['POST', '/auth/login', { body: {} }],
    ['GET', '/state', { token: true }], ['GET', '/sw.js'], ['GET', '/manifest.webmanifest'], ['GET', '/'], ['GET', '/index.html'],
    ['GET', '/app/'], ['GET', '/app/login'], ['GET', '/app/assets/index-AbC123.js'], ['GET', '/app/admin'], ['GET', '/admin'],
    ['GET', '/admin/api/me'], ['POST', '/admin/api/login', { body: {} }], ['GET', '/api/v1/openapi.json'], ['GET', '/api/v1/prices'],
    ['POST', '/pos/webhook', { body: {} }], ['GET', '/c/' + '0'.repeat(32)], ['GET', '/w/' + '0'.repeat(32)], ['GET', '/legal/current?kind=terms'],
  ];
  for (const [m, p, o = {}] of cases) {
    const r = await call(m, p, { ...o, token: o.token ? owner.token : undefined });
    base4(r.h, m + ' ' + p + ' ' + r.s);
  }
});

test('P8a.3: لوحة المنصة تبقي no-referrer، والتطبيق strict-origin-when-cross-origin، وCSP الصفحات كما هي', async () => {
  for (const p of ['/app/admin', '/app/admin/login', '/admin']) assert.equal((await call('GET', p)).h['referrer-policy'], 'no-referrer', p); // صفحات اللوحة وتحويلها كما كانت
  for (const p of ['/health', '/', '/app/', '/app/login', '/api/v1/openapi.json']) assert.equal((await call('GET', p)).h['referrer-policy'], 'strict-origin-when-cross-origin', p);
  const app = (await call('GET', '/app/login')).h['content-security-policy'];
  assert.match(app, /frame-ancestors 'none'/); assert.match(app, /script-src 'self'/); // APP_CSP كاملة، لا frame-ancestors وحدها
  assert.match((await call('GET', '/app/admin')).h['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal((await call('GET', '/app/assets/index-AbC123.js')).h['content-security-policy'], undefined); // ملف لا صفحة
});

test('P8a.3 وL6: البوابتان وصفحة /r/ بسياسة صارمة برمز الجواب (ومعها frame-ancestors none)، وJSON بلا CSP', async () => {
  for (const p of ['/c/' + '0'.repeat(32), '/w/' + '0'.repeat(32), '/r/' + '0'.repeat(32)]) {
    const r = await call('GET', p);
    assert.match(r.h['content-type'], /^text\/html/, p);
    const csp = r.h['content-security-policy'], n = (/script-src 'nonce-([^']+)'/.exec(csp) || [])[1];
    assert.ok(n, p + ': ' + csp);
    assert.equal(csp, `default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`, p);
    assert.notEqual((await call('GET', p)).h['content-security-policy'], csp, p + ': a new nonce each answer');
  }
  assert.equal((await call('GET', '/health')).h['content-security-policy'], undefined);
});

test('P8a.3: CORS على /api/v1/* وحدها؛ التطبيق والبوابتان وإشعار POS ولوحة المنصة بلا ترويسة CORS', async () => {
  const evil = { origin: 'https://evil.example' };
  for (const p of ['/api/v1/openapi.json', '/api/v1/prices', '/api/v1/nothing']) assert.equal((await call('GET', p, { headers: evil })).h['access-control-allow-origin'], '*', p);
  const none = [['GET', '/health'], ['GET', '/state'], ['GET', '/state', { token: true }], ['OPTIONS', '/state'], ['OPTIONS', '/auth/login'], ['POST', '/auth/login', { body: {} }],
    ['GET', '/nothing'], ['POST', '/pos/webhook', { body: {} }], ['GET', '/c/' + '0'.repeat(32)], ['GET', '/admin/api/me'], ['OPTIONS', '/admin/api/login'], ['GET', '/']];
  for (const [m, p, o = {}] of none) {
    const r = await call(m, p, { ...o, headers: evil, token: o.token ? owner.token : undefined });
    for (const k of ['access-control-allow-origin', 'access-control-allow-headers', 'access-control-allow-methods', 'access-control-allow-credentials']) assert.equal(r.h[k], undefined, m + ' ' + p + ' ' + k);
  }
  assert.equal((await call('OPTIONS', '/state')).s, 204); // الطلب التمهيدي ما زال 204، بلا إذن لأصل آخر
});

test('P8a.3: ما يضعه المعالج يفوز على الافتراضي، وwriteHead بنص سبب، وجواب بلا writeHead لا يُلمس', () => {
  const got = [];
  const res = { writeHead(...a) { got.push(a); } };
  H.secure(res); H.secure(res); // مرة واحدة وإن استُدعيت مرتين
  res.writeHead(200, { 'referrer-policy': 'no-referrer', 'x-frame-options': 'SAMEORIGIN' });
  res.writeHead(404, 'Not Found', { 'content-type': 'text/html; charset=utf-8' });
  res.writeHead(204);
  assert.equal(got[0][1]['referrer-policy'], 'no-referrer'); assert.equal(got[0][1]['x-frame-options'], 'SAMEORIGIN'); assert.equal(got[0][1]['x-content-type-options'], 'nosniff');
  assert.equal(got[1][1], 'Not Found'); assert.equal(got[1][2]['content-security-policy'], H.HTML_FRAME); assert.equal(got[1][2]['permissions-policy'], H.PERMISSIONS);
  assert.equal(got[2].length, 2); assert.equal(got[2][1]['x-frame-options'], 'DENY');
  const plain = {}; assert.equal(H.secure(plain), plain); assert.equal(H.secure(null), null);
});

test('P8a.3: deploy/Caddyfile يضع HSTS سنة بلا includeSubDomains ولا preload، ويحذف ترويسة Server', () => {
  const c = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'Caddyfile'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.match(c, /header Strict-Transport-Security "max-age=31536000"/);
  assert.doesNotMatch(c, /includeSubDomains|preload/);
  assert.match(c, /header -Server/);
  assert.ok(c.indexOf('header Strict') < c.indexOf('reverse_proxy'));
});
