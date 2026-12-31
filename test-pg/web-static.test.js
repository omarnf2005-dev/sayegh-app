'use strict';
// M2.1 (docs/migration-plan.md «M2: PR plan»): the new interface (Vite + React) is built into web/dist/ and the store router serves it
// under /app/, beside the old one. These tests use a build folder of their own (createApp's webDir), so no real build is needed:
// /app and /app/ give index.html, never cached; the fingerprinted files under /app/assets/ are cached for a year, with their type and
// nosniff; only a plain name with a known extension that is a file in assets/ is served, so no path escapes the folder and the Vite
// manifest is not served; GET and HEAD only; and without a build (or for any other path) the answer is the 404 of today.
// M3.1.0 (History API): any other path under /app/ that is not under /app/assets and has no dot in its last part is a screen, so it
// gives index.html (never cached) and the router in the page picks the screen; a missing asset or a path with a dot stays 404.
// No database server is needed (SQLite in memory): run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

const NOT_FOUND = { error: 'NOT_FOUND', message: 'غير موجود', key: 'http.not_found' }; // L.11: with the message's key
const INDEX = '<!doctype html><html lang="ar" dir="rtl"><body><div id="root"></div><script type="module" src="/app/assets/index-AbC123.js"></script></body></html>';
const JS = 'console.log("app");', CSS = '.p-4{padding:1rem}';

let db, dir, web, empty;
const servers = [];
async function serve(webDir) {
  const srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), webDir }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  servers.push(srv);
  return `http://127.0.0.1:${srv.address().port}`;
}
const call = async (base, method, p) => {
  const r = await fetch(base + p, { method });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
  return { s: r.status, h: Object.fromEntries(r.headers), text, j };
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-static-'));
  db = await dbjs.open(':memory:');
  const d = path.join(dir, 'dist');
  fs.mkdirSync(path.join(d, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(d, '.vite'), { recursive: true });
  fs.writeFileSync(path.join(d, 'index.html'), INDEX);
  fs.writeFileSync(path.join(d, 'assets', 'index-AbC123.js'), JS);
  fs.writeFileSync(path.join(d, 'assets', 'index-Def456.css'), CSS);
  fs.writeFileSync(path.join(d, 'assets', 'notes.txt'), 'not a web type');
  fs.writeFileSync(path.join(d, 'assets', '.hidden.js'), 'hidden');
  fs.mkdirSync(path.join(d, 'assets', 'sub.js'));
  fs.writeFileSync(path.join(d, '.vite', 'manifest.json'), '{}');
  fs.writeFileSync(path.join(dir, 'secret.js'), 'outside the build');
  web = await serve(d);
  empty = await serve(path.join(dir, 'no-build'));
});
after(async () => {
  for (const s of servers) await new Promise((r) => s.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('/app and /app/ give the built index.html, never cached; HEAD gives the headers and no body', async () => {
  for (const p of ['/app', '/app/']) {
    const r = await call(web, 'GET', p);
    assert.equal(r.s, 200, p);
    assert.equal(r.text, INDEX, p);
    assert.equal(r.h['content-type'], 'text/html; charset=utf-8', p);
    assert.equal(r.h['cache-control'], 'no-cache', p);
    assert.equal(r.h['x-content-type-options'], 'nosniff', p);
  }
  const h = await call(web, 'HEAD', '/app/');
  assert.equal(h.s, 200);
  assert.equal(h.h['content-type'], 'text/html; charset=utf-8');
  assert.equal(h.text, '');
});

test('the fingerprinted assets: their type, cached a year as immutable, nosniff', async () => {
  const js = await call(web, 'GET', '/app/assets/index-AbC123.js');
  assert.deepEqual([js.s, js.text, js.h['content-type'], js.h['cache-control'], js.h['x-content-type-options']],
    [200, JS, 'text/javascript; charset=utf-8', 'public, max-age=31536000, immutable', 'nosniff']);
  const css = await call(web, 'GET', '/app/assets/index-Def456.css');
  assert.deepEqual([css.s, css.text, css.h['content-type']], [200, CSS, 'text/css; charset=utf-8']);
});

test('nothing outside web/dist/assets/ is served: traversal, encoded slashes, hidden files, the manifest, other types, folders', async () => {
  for (const p of ['/app/../secret.js', '/app/assets/../../secret.js', '/app/assets/..%2f..%2fsecret.js', '/app/assets/%2e%2e%2fsecret.js',
    '/app/assets/.hidden.js', '/app/.vite/manifest.json', '/app/assets/.vite/manifest.json', '/app/assets/notes.txt', '/app/assets/sub.js',
    '/app/assets/missing.js', '/app/index.html', '/app/assets/', '/app/assets', '/app/assets/x', '/app/secret.js', '/app/x/y.js', '/appx', '/app/assets/index-AbC123.js/']) {
    const r = await call(web, 'GET', p);
    assert.equal(r.s, 404, p);
    assert.deepEqual(r.j, NOT_FOUND, p);
  }
});

test('M3.1.0 (History API): a screen path under /app/ gives index.html, never cached; with no build it stays 404', async () => {
  for (const p of ['/app/login', '/app/x/y', '/app/settings/2fa/', '/app/%D8%AF%D8%AE%D9%88%D9%84']) {
    const r = await call(web, 'GET', p);
    assert.deepEqual([r.s, r.text, r.h['content-type'], r.h['cache-control'], r.h['x-content-type-options']],
      [200, INDEX, 'text/html; charset=utf-8', 'no-cache', 'nosniff'], p);
    const n = await call(empty, 'GET', p);
    assert.deepEqual([n.s, n.j], [404, NOT_FOUND], 'no build: ' + p);
  }
  for (const m of ['POST', 'PUT']) assert.equal((await call(web, m, '/app/login')).s, 404, m);
});

test('only GET and HEAD: POST and PUT on /app/ and an asset are the 404 of today', async () => {
  for (const m of ['POST', 'PUT', 'DELETE']) for (const p of ['/app/', '/app/assets/index-AbC123.js']) {
    const r = await call(web, m, p);
    assert.equal(r.s, 404, m + ' ' + p);
    assert.deepEqual(r.j, NOT_FOUND, m + ' ' + p);
  }
});

test('without a build, /app/ and its assets are the 404 of today, and / is a short page that says the interface is not built (M4.1.2)', async () => {
  for (const p of ['/app', '/app/', '/app/assets/index-AbC123.js']) {
    const r = await call(empty, 'GET', p);
    assert.equal(r.s, 404, p);
    assert.deepEqual(r.j, NOT_FOUND, p);
  }
  const b = await call(empty, 'GET', '/');
  assert.equal(b.s, 200);
  assert.ok(b.text.includes('<title>ذَهَب</title>') && /لم تُبنَ الواجهة على هذا الخادم بعد/.test(b.text) && b.text.includes('npm run build:web'), 'how to build it');
  assert.ok(!/<script|<style|\sstyle=|\son[a-z]+=/i.test(b.text), 'no script and no style');
});

// M4.0.1 ثم M4.1.2 (docs/migration-plan.md «M4.1: PR plan»، القرار 2): / و/index.html يعطيان index.html الجديدة حين يوجد البناء، بلا تخزين،
// وبلا بناء صفحة «لم تُبنَ الواجهة». والقديمة حُذفت: /old و/old/ وملفاتها لا شيء في الحالين.
test('M4.1.2: / serves the new index.html when built and the no-build page when not; the old interface and its files are gone', async () => {
  const nob = (await call(empty, 'GET', '/')).text;
  for (const p of ['/', '/index.html']) {
    const r = await call(web, 'GET', p);
    assert.equal(r.s, 200, p); assert.equal(r.text, INDEX, p);
    assert.equal(r.h['cache-control'], 'no-cache', p); assert.match(r.h['content-type'], /^text\/html/, p); assert.equal(r.h['x-content-type-options'], 'nosniff', p);
    const n = await call(empty, 'GET', p);
    assert.equal(n.s, 200, p); assert.equal(n.text, nob, 'no build: ' + p);
    assert.equal(n.h['cache-control'], 'no-cache', p); assert.match(n.h['content-type'], /^text\/html/, p); assert.equal(n.h['x-content-type-options'], 'nosniff', p);
  }
  for (const base of [web, empty]) for (const [m, p] of [['GET', '/old'], ['GET', '/old/'], ['POST', '/old/'], ['GET', '/old/x'], ['GET', '/old/index.html'], ['GET', '/oldx'], ['POST', '/'],
    ['GET', '/old/admin'], ['GET', '/core.js'], ['GET', '/mods1.js'], ['GET', '/boot.js'], ['GET', '/shell.html'], ['GET', '/admin.html']]) {
    const r = await call(base, m, p); assert.equal(r.s, 404, m + ' ' + p); assert.deepEqual(r.j, NOT_FOUND, m + ' ' + p);
  }
});
