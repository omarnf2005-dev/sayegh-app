'use strict';
// M3.8.0 (docs/migration-plan.md «M3.8: PR plan»): the base of the new platform-owner panel (web/src/admin/), with no browser and no
// database server (SQLite in memory): run with test:pg (separate from the 412). What it proves:
//  1. the server serves /app/admin and every path under it with the headers of /admin (no-store, DENY, no-referrer) and a strict CSP on
//     those pages alone (decision 5, the coordinator's choice); the other pages under /app/ and the assets keep their headers;
//  2. that CSP fits what the page loads: web/index.html has no inline script, style or event handler, and every outside address it
//     loads is allowed by the CSP; and no file the panel can reach (its import graph from App.tsx) writes HTML, styles or scripts at run
//     time (innerHTML, dangerouslySetInnerHTML, a <style> or <script> element, eval, new Function, document.write);
//  3. the labels and the panel's sections with their roles are those of public/admin.html, read from the old page itself (since M4.1.0 its frozen copy in test-pg/fixtures/old-ui/);
//  4. the session is kept in sessionStorage under adm_token and adm_admin alone, and a broken one reads as none;
//  5. the API wrapper: the token in authorization, x-next-cursor, the server's message, code and details, 401 clears the session and
//     says the session ended (but not on /login), no connection says the panel needs the server, all() joins the pages, file();
//  6. the bodies are those the old page sends, and what the old page would round or send as text is refused first (decision 7).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const LB = require('../web/src/admin/labels.ts');
const SE = require('../web/src/admin/session.ts');
const AP = require('../web/src/admin/api.ts');
const BO = require('../web/src/admin/bodies.ts');

const ROOT = path.resolve(__dirname, '..');
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' blob: data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";
const INDEX = '<!doctype html><html lang="ar" dir="rtl"><body><div id="root"></div><script type="module" src="/app/assets/index-AbC123.js"></script></body></html>';

let db, dir, base;
const servers = [];
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-web-'));
  db = await dbjs.open(':memory:');
  const d = path.join(dir, 'dist');
  fs.mkdirSync(path.join(d, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(d, 'index.html'), INDEX);
  fs.writeFileSync(path.join(d, 'assets', 'index-AbC123.js'), 'console.log(1)');
  const srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), webDir: d }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  servers.push(srv);
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  for (const s of servers) await new Promise((r) => s.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});
const call = async (method, p) => { const r = await fetch(base + p, { method }); return { s: r.status, h: Object.fromEntries(r.headers), text: await r.text() }; };

test('/app/admin and every path under it: the page with the headers of /admin and the strict CSP; GET and HEAD', async () => {
  for (const p of ['/app/admin', '/app/admin/', '/app/admin/login', '/app/admin/subs/abc']) {
    for (const m of ['GET', 'HEAD']) {
      const r = await call(m, p);
      assert.equal(r.s, 200, p);
      assert.equal(r.text, m === 'GET' ? INDEX : '', p);
      assert.equal(r.h['content-type'], 'text/html; charset=utf-8', p);
      assert.equal(r.h['cache-control'], 'no-store', p);
      assert.equal(r.h['x-frame-options'], 'DENY', p);
      assert.equal(r.h['referrer-policy'], 'no-referrer', p);
      assert.equal(r.h['content-security-policy'], CSP, p);
      assert.equal(r.h['x-content-type-options'], 'nosniff', p);
    }
  }
});

// M4.1.1 (موافقة المالك الصريحة 2026-12-25): /admin يحوّل إلى /app/admin، فبلا بناء تعطي اللوحة صفحة قصيرة بترويساتها كلها تقول إن الواجهة لم
// تُبنَ، بلا سكربت ولا نمط، لا 404. وبقية /app/ بلا بناء 404 كما كانت.
test('M4.1.1: with no build, /app/admin and its paths give the short page with the panel headers and CSP; the rest of /app/ stays 404', async () => {
  const srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), webDir: path.join(dir, 'no-build') }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); servers.push(srv);
  const b = `http://127.0.0.1:${srv.address().port}`, one = async (m, p) => { const r = await fetch(b + p, { method: m }); return { s: r.status, h: Object.fromEntries(r.headers), text: await r.text() }; };
  let page;
  for (const p of ['/app/admin', '/app/admin/', '/app/admin/login', '/app/admin/subs/abc']) for (const m of ['GET', 'HEAD']) {
    const r = await one(m, p);
    assert.equal(r.s, 200, m + ' ' + p);
    assert.equal(r.h['content-type'], 'text/html; charset=utf-8', p); assert.equal(r.h['cache-control'], 'no-store', p);
    assert.equal(r.h['x-frame-options'], 'DENY', p); assert.equal(r.h['referrer-policy'], 'no-referrer', p);
    assert.equal(r.h['content-security-policy'], CSP, p); assert.equal(r.h['x-content-type-options'], 'nosniff', p);
    if (m === 'GET') { page ??= r.text; assert.equal(r.text, page, p); } else assert.equal(r.text, '', p);
  }
  assert.match(page, /<title>ذَهَب<\/title>/); assert.match(page, /لم تُبنَ الواجهة/); assert.match(page, /lang="ar" dir="rtl"/);
  assert.doesNotMatch(page, /<script|<style|\sstyle=|\son[a-z]+=/i, 'nothing the CSP would block');
  for (const p of ['/app/', '/app/login', '/app/admin/x.js', '/app/assets/index-AbC123.js']) assert.equal((await one('GET', p)).s, 404, p);
  const rd = await fetch(b + '/admin', { redirect: 'manual' }); assert.equal(rd.status, 302); assert.equal(rd.headers.get('location'), '/app/admin');
});

// M4.1.3: the other pages carry the app's CSP (test-pg/app-csp.test.js), not the panel's; the assets none.
test('the other pages under /app/ and the assets keep their headers, without the panel\'s CSP and with the app frame and referrer rules since P8a.3, not the panel ones', async () => {
  for (const [p, cache] of [['/app/', 'no-cache'], ['/app/login', 'no-cache'], ['/app/administrator', 'no-cache'], ['/app/settings/admin', 'no-cache'], ['/app/assets/index-AbC123.js', 'public, max-age=31536000, immutable']]) {
    const r = await call('GET', p);
    assert.equal(r.s, 200, p);
    assert.equal(r.h['cache-control'], cache, p);
    assert.notEqual(r.h['content-security-policy'], CSP, p);
    assert.equal(r.h['content-security-policy'] === undefined, p.startsWith('/app/assets/'), p + ': the app CSP on pages, none on files');
    assert.equal(r.h['x-frame-options'], 'DENY', p); // P8a.3 (SEC-5): كان بلا ترويسة؛ صار DENY على كل جواب
    assert.equal(r.h['referrer-policy'], 'strict-origin-when-cross-origin', p); // P8a.3: كان بلا ترويسة؛ لا no-referrer اللوحة
  }
  assert.equal((await call('GET', '/app/admin.js')).s, 404); // a dot in the last part is no screen, as before
});

// What the CSP allows, by directive (a source list), to check the page against it.
const allowed = Object.fromEntries(CSP.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));

test('the CSP fits web/index.html: no inline script, style or handler, and every outside address it loads is allowed', () => {
  const html = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    assert.match(m[1], /\bsrc=/, 'every script has src');
    assert.equal(m[2].trim(), '', 'no inline script');
  }
  assert.doesNotMatch(html, /<style\b/i, 'no <style>');
  assert.doesNotMatch(html, /\sstyle\s*=/i, 'no style attribute');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'no event handler attribute');
  for (const m of html.matchAll(/<link\b([^>]*)>/gi)) {
    const rel = (m[1].match(/\brel="([^"]+)"/) || [])[1], href = (m[1].match(/\bhref="([^"]+)"/) || [])[1];
    if (rel === 'stylesheet' && /^https?:/.test(href)) assert.ok(allowed['style-src'].includes(new URL(href).origin), href);
  }
  for (const m of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)) assert.ok(!/^https?:/.test(m[1]), 'scripts from the page itself only');
  assert.ok(allowed['font-src'].includes('https://fonts.gstatic.com'));
  assert.deepEqual(allowed['script-src'], ["'self'"]);
  assert.ok(!CSP.includes('unsafe-inline') && !CSP.includes('unsafe-eval'));
});

// The panel's import graph: every relative import reached from web/src/app/App.tsx (static and dynamic).
const stripComments = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
function graph(start) {
  const seen = new Set(), todo = [start];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const code = stripComments(fs.readFileSync(f, 'utf8'));
    for (const m of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.[^'"]+)['"]/g)) todo.push(path.resolve(path.dirname(f), m[1]));
  }
  return [...seen];
}
const RUNTIME_HTML = [/dangerouslySetInnerHTML/, /\.innerHTML\b/, /\.outerHTML\b/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/, /new\s+Function\b/, /createElement\(\s*['"](style|script)['"]/, /setAttribute\(\s*['"](style|on[a-z]+)['"]/];

test('no file the panel can reach writes HTML, styles or scripts at run time, and the scanner catches each form', () => {
  const files = graph(path.join(ROOT, 'web', 'src', 'app', 'App.tsx')).filter((f) => f.includes(path.join('web', 'src', 'admin')) || f.endsWith('App.tsx'));
  assert.ok(files.some((f) => f.endsWith(path.join('admin', 'AdminApp.tsx'))), 'the lazy panel is reached from App.tsx');
  const reach = graph(path.join(ROOT, 'web', 'src', 'admin', 'AdminApp.tsx'));
  for (const f of reach) {
    const code = stripComments(fs.readFileSync(f, 'utf8'));
    for (const re of RUNTIME_HTML) assert.doesNotMatch(code, re, path.relative(ROOT, f));
  }
  for (const bad of ['<div dangerouslySetInnerHTML={x} />', 'el.innerHTML = s', 'document.write(s)', 'eval(s)', 'new Function(s)', "document.createElement('style')", "el.setAttribute('onclick', s)"]) {
    assert.ok(RUNTIME_HTML.some((re) => re.test(bad)), bad);
  }
});

// The old page's constants, read from its frozen copy (M4.1.0: test-pg/fixtures/old-ui/admin.html, the bytes of public/admin.html at the
// commit in SOURCE.json, checked by test-pg/old-ui-freeze.test.js), so this file outlives the old page.
const OLD = require('./lib/old-ui.cjs').oldAdmin();
const oldConst = (name) => { const m = OLD.match(new RegExp('const ' + name + '=(\\[[\\s\\S]*?\\]|\\{[^;]*?\\});')); assert.ok(m, name); return new Function('return ' + m[1])(); };

// The one deliberate difference: the new labels write «منتهي» where the old page writes «منتهٍ», because the tanween drops below the
// badge in the Tajawal font (the coordinator's choice after the panel screenshots, 2026-12-25). The status value `expired` is the same.
const asNew = (v) => JSON.parse(JSON.stringify(v).replaceAll('منتهٍ', 'منتهي'));
test('the labels, the sections with their roles and the settings fields are those of public/admin.html', () => {
  // C.2: the four coupon audit actions are new (the old page had no coupons); every other label is the old one
  const noCoupons = (o) => Object.fromEntries(Object.entries(o).filter(([a]) => !a.startsWith('coupon.')));
  for (const k of ['SL', 'RL', 'PL', 'FL', 'AL', 'DS', 'PS', 'FLG', 'KL', 'RR']) assert.deepEqual(k === 'AL' ? noCoupons(LB[k]) : LB[k], asNew(oldConst(k)), k);
  assert.deepEqual(Object.keys(LB.AL).filter((a) => a.startsWith('coupon.')).map((a) => [a, LB.AL[a]]), [['coupon.create', 'إنشاء كوبون'], ['coupon.update', 'تعديل كوبون'], ['coupon.deactivate', 'إيقاف كوبون'], ['coupon.activate', 'تفعيل كوبون']]);
  // P5-U.2: the one section the old page never had, «التحليلات» after «المشتركون», for the three platform roles as its routes
  // (lib/api/admin.ts: ALL). The rest is the old NAV as it was, in its order.
  // P4-U.3: and «رسائل المنصة» after «التحليلات», for the three roles as its routes (GET for ALL, writes OWN in lib/api/admin.ts).
  assert.deepEqual(LB.NAV.filter((n) => n[0] !== 'analytics' && n[0] !== 'messages' && n[0] !== 'backups' && n[0] !== 'coupons').map((n) => [n[0], n[1], [...n[2]]]), oldConst('NAV'));
  // BK.4: «النسخ الاحتياطي» لمالك المنصة وحده (كمسارات /admin/api/backups)، بعد «المديرون»
  assert.deepEqual([...LB.NAV.find((n) => n[0] === 'backups')].map((x) => Array.isArray(x) ? [...x] : x), ['backups', 'النسخ الاحتياطي', ['owner']]);
  assert.deepEqual(LB.NAV.map((n) => n[0]).indexOf('backups'), LB.NAV.map((n) => n[0]).indexOf('admins') + 1);
  // C.2: «الكوبونات» after «الباقات», for the three roles as its routes (GET for ALL, writes OWN in lib/api/admin.ts)
  assert.deepEqual([...LB.NAV.find((n) => n[0] === 'coupons')].map((x) => Array.isArray(x) ? [...x] : x), ['coupons', 'الكوبونات', ['owner', 'support', 'finance']]);
  assert.deepEqual(LB.NAV.map((n) => n[0]).indexOf('coupons'), LB.NAV.map((n) => n[0]).indexOf('plans') + 1);
  assert.deepEqual(LB.NAV.map((n) => n[0]).indexOf('messages'), LB.NAV.map((n) => n[0]).indexOf('analytics') + 1);
  assert.deepEqual([...LB.NAV.find((n) => n[0] === 'messages')], ['messages', 'رسائل المنصة', ['owner', 'support', 'finance']]);
  assert.deepEqual(LB.NAV.map((n) => n[0]).indexOf('analytics'), LB.NAV.map((n) => n[0]).indexOf('subs') + 1);
  assert.deepEqual([...LB.NAV.find((n) => n[0] === 'analytics')], ['analytics', 'التحليلات', ['owner', 'support', 'finance']]);
  assert.ok(!oldConst('NAV').some((n) => n[0] === 'analytics'), 'the old page has no analytics section');
  assert.deepEqual(BO.SF.map((x) => [...x]), asNew(oldConst('SF')));
  // P4-U.3: one field the old page never had, after its fields
  assert.deepEqual(BO.SF_ALL.map((x) => [...x]), [...asNew(oldConst('SF')), ['promo_per_day', 'حد الرسائل الترويجية لكل متجر في اليوم']]);
  assert.equal(oldConst('SL').expired, 'منتهٍ', 'the old page is unchanged');
  assert.equal(LB.SL.expired, 'منتهي'); assert.equal(LB.PS.expired, 'منتهي');
  assert.ok(!JSON.stringify([LB.SL, LB.PS, BO.SF]).includes('منتهٍ'), 'no «منتهٍ» left in the new labels');
  const owner = { id: 'a', name: 'م', role: 'owner' }, support = { ...owner, role: 'support' }, finance = { ...owner, role: 'finance' };
  assert.deepEqual(LB.navOf(owner).map((n) => n[0]), ['home', 'subs', 'analytics', 'messages', 'plans', 'coupons', 'settings', 'payments', 'legal', 'admins', 'backups', 'audit']); // C.2: coupons; BK.4: backups for the owner alone
  assert.deepEqual(LB.navOf(support).map((n) => n[0]), ['home', 'subs', 'analytics', 'messages', 'plans', 'coupons', 'settings', 'legal']);
  assert.deepEqual(LB.navOf(finance).map((n) => n[0]), ['home', 'subs', 'analytics', 'messages', 'plans', 'coupons', 'settings', 'payments', 'legal', 'audit']);
  assert.deepEqual(LB.navOf(null), []);
  assert.equal(LB.can(owner, 'owner', 'support'), true);
  assert.equal(LB.can(finance, 'owner', 'support'), false);
  assert.equal(LB.can(null, 'owner'), false);
});

const mem = (init = {}) => { const m = new Map(Object.entries(init)); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const ADM = { id: 'a1', name: 'عمر', role: 'owner' };

test('the session: adm_token and adm_admin alone; a broken one reads as none; clearing leaves other keys', () => {
  const s = mem({ other: 'x', dhahab_client_v1: '{}' });
  assert.equal(SE.readSession(s), null);
  SE.saveSession(s, { token: 'T', admin: ADM });
  assert.equal(s.getItem('adm_token'), 'T');
  assert.deepEqual(JSON.parse(s.getItem('adm_admin')), ADM);
  assert.deepEqual(SE.readSession(s), { token: 'T', admin: ADM });
  for (const bad of ['', 'null', '{', '{"id":"a","name":"n","role":"boss"}', '{"id":1,"name":"n","role":"owner"}', '{"id":"a","role":"owner"}']) {
    s.setItem('adm_admin', bad);
    assert.equal(SE.readSession(s), null, bad);
  }
  SE.saveSession(s, { token: 'T', admin: ADM });
  s.removeItem('adm_token');
  assert.equal(SE.readSession(s), null, 'no token, no session');
  SE.saveSession(s, { token: 'T', admin: ADM });
  SE.clearSession(s);
  assert.deepEqual([...s.m.keys()].sort(), ['dhahab_client_v1', 'other']);
});

// A fake server for the wrapper: answers by path, and records each request.
function fakeFetch(answers) {
  const seen = [];
  const f = async (url, init) => {
    seen.push({ url, ...init });
    const a = answers(url, init);
    if (a === 'net') throw new TypeError('Failed to fetch');
    return { ok: a.s >= 200 && a.s < 300, status: a.s, headers: { get: (k) => (k === 'x-next-cursor' ? a.next ?? null : null) }, json: async () => { if (a.body === undefined) throw new SyntaxError('no json'); return a.body; }, blob: async () => ({ blob: a.blob }) };
  };
  return { f, seen };
}

test('the wrapper: the token, the next cursor, the server message, 401 ends the session (not on /login), and no connection', async () => {
  const s = mem(); SE.saveSession(s, { token: 'T', admin: ADM });
  let expired = 0;
  const { f, seen } = fakeFetch((url) => {
    if (url.endsWith('/ok')) return { s: 200, body: { a: 1 }, next: 'N1' };
    if (url.endsWith('/bad')) return { s: 400, body: { error: 'BAD', message: 'رسالة الخادم', details: { f: 1 } } };
    if (url.endsWith('/nojson')) return { s: 500 };
    if (url.endsWith('/login')) return { s: 401, body: { error: 'AUTH', message: 'بيانات الدخول غير صحيحة' } };
    if (url.endsWith('/gone')) return { s: 401, body: { error: 'AUTH', message: 'x' } };
    return 'net';
  });
  const api = AP.createAdminApi(f, s, () => { expired++; });
  assert.deepEqual(await api.call('GET', '/ok'), { body: { a: 1 }, next: 'N1' });
  assert.equal(seen[0].url, '/admin/api/ok');
  assert.equal(seen[0].headers.authorization, 'Bearer T');
  assert.equal(seen[0].body, undefined);
  await api.call('POST', '/ok', { x: 1 });
  assert.equal(seen[1].body, '{"x":1}');
  await assert.rejects(api.call('GET', '/bad'), (e) => e instanceof AP.AdminApiError && e.message === 'رسالة الخادم' && e.status === 400 && e.code === 'BAD' && e.details.f === 1 && !e.net);
  await assert.rejects(api.call('GET', '/nojson'), (e) => e.message === 'خطأ' && e.status === 500);
  await assert.rejects(api.call('POST', '/login', {}), (e) => e.message === 'بيانات الدخول غير صحيحة' && e.status === 401);
  assert.equal(expired, 0); assert.ok(SE.readSession(s), '401 on /login keeps the session');
  await assert.rejects(api.call('GET', '/gone'), (e) => e.message === AP.EXPIRED && e.status === 401);
  assert.equal(expired, 1); assert.equal(SE.readSession(s), null);
  // a late 401 for a request sent with an old token leaves a newer session and calls no onExpired (M3.8.2, CI on #277)
  let release; const late = fakeFetch((url) => (url.endsWith('/slow') ? { s: 401, body: {} } : { s: 200, body: {} }));
  const slowApi = AP.createAdminApi(async (u, i) => { if (u.endsWith('/slow')) await new Promise((r) => { release = r; }); return late.f(u, i); }, s, () => { expired++; });
  SE.saveSession(s, { token: 'OLD', admin: ADM });
  const pending = slowApi.call('GET', '/slow');
  await new Promise((r) => setImmediate(r));
  SE.saveSession(s, { token: 'NEW', admin: ADM });
  release();
  await assert.rejects(pending, (e) => e.message === AP.EXPIRED && e.status === 401);
  assert.equal(expired, 1, 'no second notice'); assert.equal(SE.readSession(s).token, 'NEW', 'the newer session stays');
  assert.equal(late.seen[0].headers.authorization, 'Bearer OLD', 'sent with the token of its time');
  SE.clearSession(s);
  const before = seen.length;
  await api.call('GET', '/ok');
  assert.equal(seen[before].headers.authorization, undefined, 'no session, no token');
  await assert.rejects(api.call('GET', '/down'), (e) => e.net && e.message === AP.OFFLINE && e.message === 'لوحة المنصة تحتاج اتصالاً بالخادم.');
  assert.equal(AP.EXPIRED, 'انتهت الجلسة — سجّل الدخول من جديد');
});

test('all() joins the pages by ?after= (or &after=) from x-next-cursor; file() gives the blob or the screen\'s failure', async () => {
  const s = mem(); SE.saveSession(s, { token: 'T', admin: ADM });
  const pages = { '': { rows: [1, 2], other: 'o' }, 'c/1': { rows: [3] }, 'c 2': { rows: [4], other: 'z' } };
  const { f, seen } = fakeFetch((url) => {
    if (url.includes('/proof')) return url.includes('/1/') ? { s: 200, blob: 'B' } : url.includes('/2/') ? { s: 404, body: {} } : { s: 401, body: {} };
    const a = new URL('http://x' + url).searchParams.get('after') || '';
    const next = a === '' ? 'c/1' : a === 'c/1' ? 'c 2' : null;
    return { s: 200, body: pages[a], next };
  });
  const api = AP.createAdminApi(f, s);
  assert.deepEqual(await api.all('/plans', ['rows']), { rows: [1, 2, 3, 4], other: 'o' });
  assert.deepEqual(seen.map((x) => x.url), ['/admin/api/plans', '/admin/api/plans?after=c%2F1', '/admin/api/plans?after=c%202']);
  await api.all('/legal?kind=terms', ['rows']);
  assert.equal(seen[4].url, '/admin/api/legal?kind=terms&after=c%2F1');
  assert.deepEqual(await api.file('/payments/1/proof', 'تعذّر تحميل الإيصال'), { blob: 'B' });
  assert.equal(seen.at(-1).headers.authorization, 'Bearer T');
  await assert.rejects(api.file('/payments/2/proof', 'تعذّر تحميل الإيصال'), (e) => e.message === 'تعذّر تحميل الإيصال' && e.status === 404);
  await assert.rejects(api.file('/payments/3/proof', 'تعذّر تحميل الإيصال'), (e) => e.message === AP.EXPIRED);
  assert.equal(SE.readSession(s), null);
});

test('the bodies: those the old page sends, and what it would round or send as text is refused first', () => {
  // subQuery: the non-empty fields alone, in the old order; without the page for the CSV
  assert.equal(BO.subQuery(BO.SUB_DEFAULT), 'page=1&sort=created');
  assert.equal(BO.subQuery({ page: 3, status: 'grace', plan: 'pro', q: 'نور', expiring: '7', sort: 'expiry' }), 'page=3&status=grace&plan=pro&q=%D9%86%D9%88%D8%B1&expiring=7&sort=expiry');
  assert.equal(BO.subQuery({ ...BO.SUB_DEFAULT, status: 'trial' }, false), 'status=trial&sort=created');
  // intOf
  for (const [v, n] of [['7', 7], [' 12 ', 12], ['0', 0], ['-3', -3], ['', null], ['  ', null], ['1.5', undefined], ['7.', undefined], ['7.0', undefined], ['1e3', undefined], ['abc', undefined], ['٧', undefined], ['9007199254740993', undefined]]) assert.equal(BO.intOf(v), n, v);
  // extend: days first, else the date to its last second in UTC as the old page does; the reason is required
  assert.deepEqual(BO.extendBody('7', '2027-01-01', 'دعم'), { body: { reason: 'دعم', days: 7 } });
  assert.deepEqual(BO.extendBody('', '2027-01-01', 'دعم'), { body: { reason: 'دعم', until: new Date('2027-01-01T23:59:59Z').getTime() } });
  assert.deepEqual(BO.extendBody('7', '', ' '), { error: 'السبب إلزامي' });
  assert.deepEqual(BO.extendBody('1.5', '', 'r'), { error: 'أيام التمديد عدد صحيح من 1 فأكثر' });
  assert.deepEqual(BO.extendBody('0', '', 'r'), { error: 'أيام التمديد عدد صحيح من 1 فأكثر' });
  assert.deepEqual(BO.extendBody('1', '', 'r'), { body: { reason: 'r', days: 1 } });
  assert.deepEqual(BO.extendBody('', '', 'r'), { error: 'أدخل عدد الأيام أو تاريخاً' });
  assert.deepEqual(BO.extendBody('', '2027-13-45', 'r'), { error: 'التاريخ غير صالح' });
  // trial
  assert.deepEqual(BO.trialBody('0', 'r'), { body: { days: 0, reason: 'r' } });
  assert.deepEqual(BO.trialBody('30', ''), { body: { days: 30, reason: '' } });
  for (const v of ['', '-1', '2.5']) assert.deepEqual(BO.trialBody(v, 'r'), { error: 'مدة التجربة عدد صحيح من 0 فأكثر' }, v);
  // meta: the tags split on an Arabic or a Latin comma, trimmed, empties dropped
  assert.deepEqual(BO.metaBody('بغداد', 'ذهب، فضة ,  , vip', 'ن'), { governorate: 'بغداد', tags: ['ذهب', 'فضة', 'vip'], notes: 'ن' });
  // plan: empty limit or price is none; the code for a new plan only; fractions refused
  const pf = { code: ' pro ', name: 'المتقدمة', description: 'و', sort: '10', max_branches: '', max_users: '5', month: '25000', quarter: '', year: '250000', features: { workshop: true }, active: true, visible: false, trial_eligible: true };
  assert.deepEqual(BO.planBody(pf, true), { body: { code: 'pro', name: 'المتقدمة', description: 'و', sort: 10, max_branches: null, max_users: 5, active: true, visible: false, trial_eligible: true, features: { workshop: true }, prices: { month: 25000, quarter: null, year: 250000 } } });
  assert.equal(BO.planBody(pf, false).body.code, undefined);
  assert.deepEqual(BO.planBody({ ...pf, sort: '' }, true), { error: 'الترتيب عدد صحيح' });
  assert.deepEqual(BO.planBody({ ...pf, max_users: '2.5' }, true), { error: 'حد المستخدمين: عدد صحيح أو فارغ' });
  assert.deepEqual(BO.planBody({ ...pf, max_branches: 'x' }, true), { error: 'حد الفروع: عدد صحيح أو فارغ' });
  assert.deepEqual(BO.planBody({ ...pf, month: '25000.5' }, true), { error: 'السعر الشهري: عدد صحيح بالدينار أو فارغ' });
  assert.deepEqual(BO.planBody({ ...pf, quarter: '-1' }, true), { error: 'سعر 3 أشهر: عدد صحيح بالدينار أو فارغ' });
  assert.deepEqual(BO.planBody({ ...pf, year: '1e5' }, true), { error: 'السعر السنوي: عدد صحيح بالدينار أو فارغ' });
  // settings: integers but the dollar rate; the notice days split as the old page does
  const sv = { trial_days: '14', grace_days: '7', readonly_retention_days: '90', max_offline_days: '3', entitlement_ttl_days: '7', usd_rate: '1480.5', outage_hours: '48', review_days_min: '3', review_days_max: '5', payout_days_min: '5', payout_days_max: '10', promo_per_day: '1' };
  assert.deepEqual(BO.settingsBody(sv, '7، 3 ,1  0', 'trial'), { body: { settings: { trial_days: 14, grace_days: 7, readonly_retention_days: 90, max_offline_days: 3, entitlement_ttl_days: 7, usd_rate: 1480.5, outage_hours: 48, review_days_min: 3, review_days_max: 5, payout_days_min: 5, payout_days_max: 10, promo_per_day: 1, expiry_notice_days: [7, 3, 1, 0], trial_plan_code: 'trial' } } });
  assert.deepEqual(BO.settingsBody({ ...sv, grace_days: '7.5' }, '7', 't'), { error: 'مدة السماح بعد انتهاء الاشتراك (أيام): عدد صحيح' });
  assert.deepEqual(BO.settingsBody({ ...sv, trial_days: '' }, '7', 't'), { error: 'مدة التجربة الافتراضية (أيام): عدد صحيح' });
  assert.deepEqual(BO.settingsBody({ ...sv, usd_rate: '' }, '7', 't'), { error: 'سعر الدولار (د.ع) للتحليلات: رقم' });
  assert.deepEqual(BO.settingsBody({ ...sv, usd_rate: 'abc' }, '7', 't'), { error: 'سعر الدولار (د.ع) للتحليلات: رقم' });
  assert.deepEqual(BO.settingsBody(sv, '7, 2.5', 't'), { error: 'أيام التنبيه: أعداد صحيحة مفصولة بفاصلة' });
  assert.deepEqual(BO.settingsBody(sv, '', 't').body.settings.expiry_notice_days, []);
  assert.deepEqual(BO.settingsBody({ ...sv, promo_per_day: '1.5' }, '7', 't'), { error: 'حد الرسائل الترويجية لكل متجر في اليوم: عدد صحيح' }); // P4-U.3
  // payment decision and refund
  assert.deepEqual(BO.decideBody('approve', 'ن', ''), { body: { note: 'ن' } });
  assert.deepEqual(BO.decideBody('reject', '', 'إيصال غير واضح'), { body: { reason: 'إيصال غير واضح' } });
  assert.deepEqual(BO.decideBody('reject', '', '  '), { error: 'سبب الرفض إلزامي، ويظهر للمحل' });
  const rf = { amount: '25000', method: 'تحويل', ref: 'R1', action: 'stop_renewal' };
  assert.deepEqual(BO.refundBody('approve', 'م', rf), { body: { decision: 'approve', reason: 'م', amount: 25000, method: 'تحويل', ref: 'R1', action: 'stop_renewal' } });
  assert.deepEqual(BO.refundBody('reject', 'لا', rf), { body: { decision: 'reject', reason: 'لا' } });
  for (const amount of ['', '1.5', '-1']) assert.deepEqual(BO.refundBody('approve', '', { ...rf, amount }), { error: 'مبلغ الاسترداد عدد صحيح بالدينار' }, amount);
  assert.deepEqual(BO.refundBody('reject', '  ', rf), { error: 'سبب الرفض إلزامي' }, 'M3.8.3: an empty reason before the request');
  // payment method: the account number goes only when typed, and never comes back
  const mf = { kind: 'visa', label: 'بطاقة', sort: '', account_holder: 'ع', instructions: 'ت', active: true, account_ref: '' };
  assert.deepEqual(BO.methodBody(mf), { body: { kind: 'visa', label: 'بطاقة', sort: 0, account_holder: 'ع', instructions: 'ت', active: true } });
  assert.equal(BO.methodBody({ ...mf, account_ref: ' 4111 ' }).body.account_ref, '4111');
  assert.deepEqual(BO.methodBody({ ...mf, sort: '1.5' }), { error: 'الترتيب عدد صحيح' });
});

// M3.8.2: the home and subscribers helpers (web/src/admin/subs.ts)
const SU = require('../web/src/admin/subs.ts');
test('M3.8.2: dates as the old page, the strip, the Arabic counts and the decision queues with the cap of 20', () => {
  const pad = new Function('return ' + OLD.match(/const pad=(\(n\)=>[^;]*);/)[1])();
  const oldDt = new Function('pad', 'return ' + OLD.match(/const dt=(\(t\)=>\{[^}]*\})/)[1])(pad);
  for (const t of [0, null, undefined, 1767225600000, 1767225600000 + 13 * 3600e3 + 7 * 60e3]) assert.equal(SU.dt(t), oldDt(t), String(t));
  assert.equal(SU.dd(1767225600000), oldDt(1767225600000).slice(0, 10));
  assert.equal(SU.dd(null), '—');
  assert.equal(SU.left(null), '—'); assert.equal(SU.left(0), '0 يوم'); assert.equal(SU.left(12), '12 يوم');
  assert.equal(SU.money(null), '—'); assert.equal(SU.money(1250000), '1,250,000');
  assert.deepEqual(SU.strip({ active: 3, grace: 1 }, 4).map((x) => [x.status, x.label, x.count]), [['', 'الكل', 4], ['active', 'فعّال', 3], ['trial', 'تجربة', 0], ['grace', 'سماح', 1], ['readonly', 'قراءة فقط', 0], ['expired', 'منتهي', 0], ['suspended', 'موقوف', 0]]);
  assert.deepEqual(SU.strip({ cancelled_pending: 2 }, 2).at(-1), { status: 'cancelled_pending', label: 'إلغاء مجدول', count: 2 });
  const W = ['لا شيء', 'واحد', 'اثنان', 'جمع', 'مفرد'];
  for (const [n, t] of [[0, 'لا شيء'], [1, 'واحد'], [2, 'اثنان'], [3, '3 جمع'], [10, '10 جمع'], [11, '11 مفرد'], [100, '100 مفرد'], [103, '103 جمع'], [111, '111 مفرد']]) assert.equal(SU.count(n, W), t, String(n));
  const owner = { id: 'a', name: 'م', role: 'owner' }, support = { ...owner, role: 'support' }, finance = { ...owner, role: 'finance' };
  const o = { pending_payments: 4, pending_refunds: 1, expiring_paid: new Array(11).fill(0) };
  assert.deepEqual(SU.queues(o, owner).map((q) => [q.key, q.title, q.note, q.action, q.to]), [
    ['payments', '4 إيصالات دفع', 'بانتظار المراجعة', 'مراجعة', '/admin/payments'],
    ['refunds', 'طلب استرداد واحد', 'جديدة', 'فتح', '/admin/payments?tab=refunds'],
    ['expiring', '11 اشتراكاً', 'تنتهي خلال 7 أيام', 'عرض', '/admin/subs?expiring=7']]);
  assert.deepEqual(SU.queues(o, finance).map((q) => q.key), ['payments', 'refunds', 'expiring']);
  assert.deepEqual(SU.queues(o, support).map((q) => q.key), ['expiring'], 'support sees no payments');
  assert.deepEqual(SU.queues({}, null).map((q) => q.title), ['لا اشتراكات']);
  const cap = SU.queues({ expiring_paid: new Array(20).fill(0) }, support)[0];
  assert.equal(cap.title, '20 اشتراكاً أو أكثر'); assert.equal(cap.note, 'تنتهي خلال 7 أيام · يُعرض أول 20 فقط.');
  assert.equal(SU.queues({ expiring_paid: new Array(19).fill(0) }, support)[0].note, 'تنتهي خلال 7 أيام', 'under the cap: no note');
  assert.deepEqual(SU.EXPIRING.map((x) => [...x]), [['', '—'], ['3', '3 أيام'], ['7', '7 أيام'], ['14', '14 يوماً'], ['30', '30 يوماً']]);
  assert.deepEqual(SU.SORTS.map((x) => [...x]), [['created', 'الأحدث'], ['expiry', 'الأقرب انتهاءً'], ['name', 'الاسم'], ['activity', 'آخر نشاط']]);
});

// M3.8.3: the payments helpers (web/src/admin/pay.ts)
const PY = require('../web/src/admin/pay.ts');
test('M3.8.3: the payment and refund colours, the refund actions and flags as the old page, the query, and the next order to review', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(PY.PCOL).map(([k, v]) => [k, 's-' + v])), oldConst('PCOL'), 'PCOL');
  const ref = OLD.slice(OLD.indexOf('async function refundOpen'), OLD.indexOf('async function refundDecide'));
  assert.deepEqual(PY.RX.map((x) => [...x]), [...ref.matchAll(/<option value="(\w+)">([^<]+)<\/option>/g)].map((m) => [m[1], m[2]]), 'RX');
  assert.ok(ref.includes("{new:'جديد',approved:'معتمد',rejected:'مرفوض'}") || OLD.includes("{new:'جديد',approved:'معتمد',rejected:'مرفوض'}"));
  assert.deepEqual(PY.RS, { new: 'جديد', approved: 'معتمد', rejected: 'مرفوض' });
  assert.deepEqual(Object.fromEntries(Object.entries(PY.RCOL).map(([k, v]) => [k, 's-' + v])), { new: 's-grace', approved: 's-active', rejected: 's-readonly' });
  const money = (n) => Number(n).toLocaleString('en-US'), E = (x) => x;
  const oldFlag = new Function('money', 'E', 'return (f)=>' + ref.match(/\$\{x\.flags\.map\(\(f\)=>`<div class="al in">\$\{([\s\S]*?)\}<\/div>`\)/)[1])(money, E);
  for (const f of [{ flag: 'duplicate_candidate', orders: ['a', 'b'] }, { flag: 'claimed_differs', claimed: 20000, expected: 25000 }, { flag: 'other' }]) assert.equal(PY.refundFlag(f), oldFlag(f), f.flag);
  assert.equal(PY.tabOf('refunds'), 'refunds'); assert.equal(PY.tabOf('methods'), 'methods'); assert.equal(PY.tabOf(null), 'orders'); assert.equal(PY.tabOf('x'), 'orders');
  assert.deepEqual(PY.PAY_DEFAULT, { status: 'submitted', q: '', page: 1 }, 'the old page starts with what waits');
  assert.equal(PY.payQuery({ status: 'all', q: 'ref 1', page: 2 }), 'status=all&q=ref+1&page=2');
  assert.equal(PY.claimedDiffers({ amount_claimed: null, amount_iqd: 5 }), false); assert.equal(PY.claimedDiffers({ amount_claimed: 5, amount_iqd: 5 }), false); assert.equal(PY.claimedDiffers({ amount_claimed: 4, amount_iqd: 5 }), true);
  for (const [t, k] of [['image/png', 'image'], ['image/jpeg', 'image'], ['image/webp', 'image'], ['IMAGE/PNG', 'image'], ['application/pdf', 'pdf'], ['application/pdf; charset=binary', 'pdf'],
    ['text/html', null], ['image/svg+xml', null], ['image/gif', null], ['application/octet-stream', null], ['', null]]) assert.equal(PY.proofKind(t), k, t || 'empty');
  assert.equal(PY.UNSUPPORTED, 'نوع ملف غير مدعوم');
  const rows = (...r) => r.map(([id, status]) => ({ id, status }));
  const order = ['a', 'b', 'c', 'd'];
  assert.equal(PY.nextOf(order, rows(['a', 'submitted'], ['b', 'submitted'], ['c', 'submitted']), 'b'), 'c', 'the one after');
  assert.equal(PY.nextOf(order, rows(['a', 'submitted'], ['c', 'submitted']), 'b'), 'c', 'the current gone from the list after reading it again');
  assert.equal(PY.nextOf(order, rows(['a', 'submitted'], ['c', 'approved'], ['d', 'rejected']), 'c'), 'a', 'decided ones are skipped, then from the start');
  assert.equal(PY.nextOf(order, rows(['a', 'submitted'], ['b', 'approved']), 'a'), null, 'never back to itself');
  assert.equal(PY.nextOf(order, rows(['d', 'submitted']), 'x'), 'd', 'not in the order: from the start');
  assert.equal(PY.nextOf(['a', 'b'], rows(['a', 'submitted'], ['b', 'submitted'], ['z', 'submitted']), 'b'), 'a', 'only the order opened');
});

// M3.8.4: the plans, settings and legal helpers (web/src/admin/catalog.ts)
const CA = require('../web/src/admin/catalog.ts');
test('M3.8.4: the new plan defaults, the limits and features, the legal colours, variables and confirm as the old page, and the settings form', () => {
  const pf = OLD.slice(OLD.indexOf('function planForm'), OLD.indexOf('async function savePlan'));
  const def = new Function('return ' + pf.match(/:(\{code:''[^;]*?\}\});/)[1])();
  const f = CA.planFormOf(null);
  assert.deepEqual([f.code, f.name, f.description, f.sort, f.max_branches, f.max_users, f.month, f.quarter, f.year, f.active, f.visible, f.trial_eligible],
    [def.code, def.name, def.description, String(def.sort), String(def.max_branches), String(def.max_users), def.prices.month, def.prices.quarter, def.prices.year, def.active, def.visible, def.trial_eligible], 'the old defaults');
  assert.deepEqual(f.features, {});
  const p = { id: 'x', code: 'pro', name: 'م', description: null, active: 1, visible: 0, sort: 20, trial_eligible: 0, max_branches: null, max_users: 5, features: { workshop: true, api: false }, prices: { month: 25000, quarter: null, year: 0 }, subscribers: 2 };
  assert.deepEqual(CA.planFormOf(p), { code: 'pro', name: 'م', description: '', sort: '20', max_branches: '', max_users: '5', month: '25000', quarter: '', year: '0', features: { workshop: true, api: false }, active: true, visible: false, trial_eligible: false });
  assert.notEqual(CA.planFormOf(p).features, p.features, 'a copy');
  assert.equal(CA.lim(null), '∞'); assert.equal(CA.lim(undefined), '∞'); assert.equal(CA.lim(0), '0'); assert.equal(CA.lim(3), '3');
  assert.equal(CA.featureText({ workshop: true, suppliers: false, analytics: true }), 'الورشة، التحليلات'); assert.equal(CA.featureText({ api: false }), '—'); assert.equal(CA.featureText({}), '—');
  const lv = OLD.slice(OLD.indexOf('async function legalView'), OLD.indexOf('async function legalOpen'));
  assert.ok(lv.includes("d.status==='published'?'s-active':d.status==='draft'?'s-trial':'s-readonly'"));
  assert.deepEqual(CA.LCOL, { published: 'active', draft: 'trial', archived: 'readonly' });
  assert.ok(lv.includes('المتغيرات المتاحة: ' + CA.LEGAL_VARS + '</div>'), 'the variables');
  assert.ok(OLD.includes("confirm('" + CA.PUBLISH_CONFIRM + "')"), 'the publish confirm');
  const sf = CA.settingsFormOf({ trial_days: 14, grace_days: 0, usd_rate: 1462.5, expiry_notice_days: [7, 3, 1, 0], trial_plan_code: 'trial' });
  assert.equal(sf.values.trial_days, '14'); assert.equal(sf.values.grace_days, '0'); assert.equal(sf.values.usd_rate, '1462.5'); assert.equal(sf.values.outage_hours, '', 'missing stays empty');
  assert.deepEqual(Object.keys(sf.values), BO.SF_ALL.map((x) => x[0]));
  assert.equal(sf.notice, '7, 3, 1, 0'); assert.equal(sf.trial, 'trial');
  assert.deepEqual(CA.settingsFormOf({ expiry_notice_days: [], trial_plan_code: '' }).notice, '');
});

// M3.8.5: the admins and audit helpers (web/src/admin/admins.ts)
const AD = require('../web/src/admin/admins.ts');
const { qrMatrix } = require('../web/src/labels/qr.ts');
test('M3.8.5: the roles and the reset confirm as the old page, the otpauth QR path, and the audit query', () => {
  const av = OLD.slice(OLD.indexOf('async function adminsView'), OLD.indexOf('async function addAdmin'));
  assert.deepEqual(AD.ROLES.map((x) => [...x]), [...av.match(/<select id="ar">([\s\S]*?)<\/select>/)[1].matchAll(/<option value="(\w+)">([^<]+)<\/option>/g)].map((m) => [m[1], m[2]]));
  assert.ok(OLD.includes("confirm('" + AD.RESET_CONFIRM + "')"));
  const link = 'otpauth://totp/Dhahab:owner1?secret=JBSWY3DPEHPK3PXP&issuer=Dhahab';
  const m = qrMatrix(link), q = AD.qrPath(link);
  assert.equal(q.size, m.length + 8, 'a quiet zone of 4');
  const cells = [...q.d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((x) => [Number(x[1]) - 4, Number(x[2]) - 4]);
  assert.equal(q.d, cells.map(([x, y]) => 'M' + (x + 4) + ' ' + (y + 4) + 'h1v1h-1z').join(''), 'nothing but the cells');
  assert.equal(cells.length, m.flat().filter(Boolean).length, 'one cell for each dark module');
  for (const [x, y] of cells) assert.equal(m[y][x], true, x + ',' + y);
  assert.equal(AD.qrPath(link, 2).size, m.length + 4);
  assert.equal(AD.qrPath(''), null);
  assert.equal(AD.auditQuery({ page: 1, action: '' }), 'page=1');
  assert.equal(AD.auditQuery({ page: 3, action: 'payment.a&b' }), 'page=3&action=payment.a%26b');
  const au = OLD.slice(OLD.indexOf('async function auditView'), OLD.indexOf('/* ---------- المدفوعات'));
  assert.ok(au.includes("'/audit?page='+S.aud.page+(S.aud.action?'&action='+encodeURIComponent(S.aud.action):'')"), 'as the old query');
});
