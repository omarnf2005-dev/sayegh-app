'use strict';
// M4.1.3 (docs/migration-plan.md «M4.1: PR plan», decision 6, SEC-5): after the old interface went (M4.1.2), the app's pages carry an
// enforced Content-Security-Policy with no inline script, style or eval: every HTML page of the app (/ and /index.html, built or the
// no-build page, and every screen under /app/), and not the files (assets, /sw.js, the manifest, the icon) nor the API. The platform
// owner's panel keeps its own, stricter CSP (M3.8.0). And the sources the app is built from use nothing that CSP would block: no inline
// <style> (but the print labels' fallback), no dangerouslySetInnerHTML, no eval or new Function, no string setTimeout, no inline event
// handler; the built index.html links only what the CSP allows. jsdom applies no CSP, so e2e/csp-watch.js watches the pages in
// e2e/app-login.js, app-sale.js and app-home.js. No database server is needed (SQLite in memory): run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

const ROOT = path.resolve(__dirname, '..');
const APP_CSP = "default-src 'none'; script-src 'self' https://accounts.google.com; style-src 'self' https://fonts.googleapis.com https://accounts.google.com; font-src https://fonts.gstatic.com; img-src 'self' blob: data:; connect-src 'self' https://accounts.google.com; frame-src https://accounts.google.com; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'";
const ADMIN_CSP = "default-src 'none'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' blob: data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";
const INDEX = '<!doctype html><html lang="ar" dir="rtl"><body><div id="root"></div><script type="module" src="/app/assets/index-AbC123.js"></script></body></html>';

let db, dir, web, empty;
const servers = [];
async function serve(webDir) {
  const srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), webDir }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  servers.push(srv);
  return `http://127.0.0.1:${srv.address().port}`;
}
const head = async (base, p, method = 'GET') => { const r = await fetch(base + p, { method, redirect: 'manual' }); await r.text(); return { s: r.status, h: Object.fromEntries(r.headers) }; };

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-csp-'));
  db = await dbjs.open(':memory:');
  const d = path.join(dir, 'dist');
  fs.mkdirSync(path.join(d, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(d, 'index.html'), INDEX);
  fs.writeFileSync(path.join(d, 'assets', 'index-AbC123.js'), 'console.log(1)');
  fs.writeFileSync(path.join(d, 'assets', 'index-Def456.css'), '.p{}');
  web = await serve(d);
  empty = await serve(path.join(dir, 'no-build'));
});
after(async () => {
  for (const s of servers) await new Promise((r) => s.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('every HTML page of the app carries the app CSP, built or not (GET, and HEAD under /app/)', async () => {
  for (const [base, paths] of [[web, ['/', '/index.html', '/app', '/app/', '/app/login', '/app/sale', '/app/labels/print', '/app/administrator']], [empty, ['/', '/index.html']]]) {
    for (const p of paths) for (const m of p.startsWith('/app') ? ['GET', 'HEAD'] : ['GET']) {
      const r = await head(base, p, m);
      assert.equal(r.s, 200, m + ' ' + p); assert.match(r.h['content-type'], /^text\/html/, p);
      assert.equal(r.h['content-security-policy'], APP_CSP, m + ' ' + p);
    }
  }
});

test('the owner panel keeps its own CSP, built or not; files and the API carry none', async () => {
  for (const base of [web, empty]) for (const p of ['/app/admin', '/app/admin/login']) assert.equal((await head(base, p)).h['content-security-policy'], ADMIN_CSP, p);
  for (const p of ['/app/assets/index-AbC123.js', '/app/assets/index-Def456.css', '/sw.js', '/manifest.webmanifest', '/icon.svg', '/health', '/auth/config']) {
    const r = await head(web, p); assert.equal(r.s, 200, p); assert.equal(r.h['content-security-policy'], undefined, p);
  }
  const r = await head(web, '/admin'); assert.equal(r.s, 302); assert.equal(r.h['content-security-policy'], undefined, 'a redirect, no page');
});

const directives = (csp) => Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
test('the app CSP: nothing inline and no eval; default none; the only other origins are Google sign-in and Google Fonts', () => {
  assert.ok(!/unsafe-|nonce-|sha256-|strict-dynamic|\*/.test(APP_CSP), 'no inline, no eval, no wildcard');
  const d = directives(APP_CSP);
  assert.deepEqual(d['default-src'], ["'none'"]);
  for (const k of ['base-uri', 'frame-ancestors', 'object-src']) assert.deepEqual(d[k], ["'none'"], k);
  assert.deepEqual(d['form-action'], ["'self'"]); assert.deepEqual(d['worker-src'], ["'self'"]); assert.deepEqual(d['manifest-src'], ["'self'"]);
  const others = new Set(Object.values(d).flat().filter((v) => /^https:/.test(v)));
  assert.deepEqual([...others].sort(), ['https://accounts.google.com', 'https://fonts.googleapis.com', 'https://fonts.gstatic.com']);
  assert.deepEqual(d['frame-src'], ['https://accounts.google.com'], 'the Google sign-in frame alone');
  // the source the server sends is this one
  assert.ok(fs.readFileSync(path.join(ROOT, 'lib/api/router.ts'), 'utf8').includes(`const APP_CSP = "${APP_CSP}";`));
});

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const strip = (c) => c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
/** What CSP would block in the sources, outside the admin panel (which has its own CSP and tests) and one allowed place. */
function blocked(root) {
  const out = [];
  for (const f of walk(root)) {
    if (!/\.(ts|tsx)$/.test(f)) continue;
    const rel = path.relative(root, f).split(path.sep).join('/'), c = strip(fs.readFileSync(f, 'utf8'));
    const hit = (re, what) => { if (re.test(c)) out.push(rel + ': ' + what); };
    hit(/dangerouslySetInnerHTML/, 'dangerouslySetInnerHTML');
    hit(/\beval\s*\(|new\s+Function\s*\(/, 'eval');
    hit(/setTimeout\s*\(\s*['"`]/, 'string setTimeout');
    hit(/\bon[a-z]+="/, 'inline handler');
    hit(/setAttribute\(\s*['"](style|on[a-z]+)['"]/, 'style or handler attribute');
    if (rel !== 'app/PrintLabels.tsx') hit(/<style\b|createElement\(\s*['"]style['"]/, 'style element');
    hit(/createElement\(\s*['"]script['"]/, rel === 'app/google.ts' || rel === 'app/turnstile.ts' ? '' : 'script element'); // ENG-M9: وأداة Turnstile
  }
  return out.filter((x) => !x.endsWith(': '));
}

test('the app sources use nothing the CSP blocks; the print labels adopt a constructed sheet, with <style> only as a fallback', () => {
  assert.deepEqual(blocked(path.join(ROOT, 'web/src')), []);
  const pl = fs.readFileSync(path.join(ROOT, 'web/src/app/PrintLabels.tsx'), 'utf8');
  assert.match(pl, /new CSSStyleSheet\(\); sheet\.replaceSync\(css\);/);
  assert.match(pl, /document\.adoptedStyleSheets = \[\.\.\.document\.adoptedStyleSheets, sheet\]/);
  assert.match(pl, /return can \? null : <style>\{css\}<\/style>;/, '<style> only where a constructed sheet cannot be adopted');
  assert.equal((strip(pl).match(/<style>/g) || []).length, 1, 'one <style>, the fallback');
  assert.match(fs.readFileSync(path.join(ROOT, 'web/src/app/google.ts'), 'utf8'), /const SRC = 'https:\/\/accounts\.google\.com\/gsi\/client';/, 'the one script added: Google sign-in');
});

test('the guard catches each pattern on a small tree of its own, and leaves the two allowed places alone', () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'csp-src-'));
  const put = (rel, body) => { fs.mkdirSync(path.dirname(path.join(t, rel)), { recursive: true }); fs.writeFileSync(path.join(t, rel), body); };
  put('app/PrintLabels.tsx', 'return <style>{css}</style>;\n'); put('app/google.ts', "const s = document.createElement('script');\n");
  put('app/Ok.tsx', '// <style> in a comment\nconst x = <b style={{ color: "red" }} onClick={f} />;\n');
  assert.deepEqual(blocked(t), []);
  put('app/A.tsx', '<div dangerouslySetInnerHTML={{ __html: h }} />'); put('app/B.ts', 'eval("1")'); put('app/C.ts', 'new Function("x")');
  put('app/D.ts', "setTimeout('go()', 1)"); put('app/E.tsx', '<b onclick="x">'); put('app/F.ts', "el.setAttribute('style', 'x')");
  put('app/G.tsx', 'return <style>{x}</style>'); put('client/H.ts', "document.createElement('script')");
  assert.deepEqual(blocked(t).sort(), ['app/A.tsx: dangerouslySetInnerHTML', 'app/B.ts: eval', 'app/C.ts: eval', 'app/D.ts: string setTimeout', 'app/E.tsx: inline handler', 'app/F.ts: style or handler attribute', 'app/G.tsx: style element', 'client/H.ts: script element']);
  fs.rmSync(t, { recursive: true, force: true });
});

test('web/index.html: no inline script or style, and every outside link is one the CSP allows', () => {
  const h = fs.readFileSync(path.join(ROOT, 'web/index.html'), 'utf8');
  assert.ok(!/<style|\sstyle=|\son[a-z]+=/i.test(h), 'no inline style or handler');
  for (const m of h.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) assert.match(m[1], /\ssrc="\//, 'a script from the page itself: ' + m[0]);
  const d = directives(APP_CSP);
  for (const m of h.matchAll(/<link\b[^>]*\brel="([^"]+)"[^>]*\bhref="([^"]+)"/g)) {
    const [rel, href] = [m[1], m[2]];
    if (!/^https?:/.test(href)) continue;
    const o = new URL(href).origin;
    if (rel === 'stylesheet') assert.ok(d['style-src'].includes(o), href);
    else assert.equal(rel, 'preconnect', href);
  }
});
