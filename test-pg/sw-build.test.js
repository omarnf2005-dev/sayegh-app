'use strict';
// M2.3 (docs/migration-plan.md «M2: PR plan»): the store router serves /sw.js with a build id and with the new interface's files.
// The cache name becomes dhahab-shell-<id>: DHAHAB_BUILD_ID when it is letters, digits, '.', '_' and '-' up to 64, else 'w' and 12 hex
// of the Vite manifest when there is a build. SHELL gains /app/ and every file the manifest names that the /app/ handler really serves
// (present, plain name, known type), so install never fails on a missing file. With no valid id and no build the file is byte for byte
// public/sw.js. The worker itself runs here in a node:vm sandbox with fake caches: install stores SHELL, activate deletes every other
// dhahab- cache and keeps the rest, and fetch answers only the shell and the fonts.
// No database server is needed (SQLite in memory): run with test:pg (separate from the 412).
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
const BASE = ['/', '/icon.svg', '/manifest.webmanifest'];
const MANIFEST = JSON.stringify({
  'index.html': { file: 'assets/index-AbC123.js', isEntry: true, css: ['assets/index-Def456.css'], assets: ['assets/tajawal-Gh789.woff2'], imports: ['_vendor'] },
  _vendor: { file: 'assets/vendor-Jk012.js' },
  'gone.js': { file: 'assets/gone-Zz999.js' }, // named but not on disk: left out
  'notes.txt': { file: 'assets/notes.txt' }, // not a served type: left out
  'escape.js': { file: '../secret.js', css: ['assets/../index.html', 7, null] }, // not a plain name under assets/: left out
});
const FILES = ['/app/', '/app/assets/index-AbC123.js', '/app/assets/index-Def456.css', '/app/assets/tajawal-Gh789.woff2', '/app/assets/vendor-Jk012.js'];

let db, dir, built, noBuild, manifestOnly;
const servers = [];
async function serve(webDir) {
  const srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), webDir }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  servers.push(srv);
  return `http://127.0.0.1:${srv.address().port}`;
}
const sw = async (base) => {
  const r = await fetch(base + '/sw.js');
  return { s: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), text: await r.text() };
};
const ENV = process.env.DHAHAB_BUILD_ID;
const setId = (v) => { if (v === undefined) delete process.env.DHAHAB_BUILD_ID; else process.env.DHAHAB_BUILD_ID = v; };
const nameOf = (text) => text.match(/const V = '([^']*)'/)[1];
const shellOf = (text) => JSON.parse(text.match(/SHELL = (\[[^\]]*\])/)[1].replace(/'/g, '"'));

function writeBuild(d, { index = true } = {}) {
  fs.mkdirSync(path.join(d, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(d, '.vite'), { recursive: true });
  if (index) fs.writeFileSync(path.join(d, 'index.html'), '<!doctype html><div id="root"></div>');
  for (const f of ['index-AbC123.js', 'index-Def456.css', 'tajawal-Gh789.woff2', 'vendor-Jk012.js', 'notes.txt']) fs.writeFileSync(path.join(d, 'assets', f), f);
  fs.writeFileSync(path.join(d, '.vite', 'manifest.json'), MANIFEST);
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-build-'));
  db = await dbjs.open(':memory:');
  fs.writeFileSync(path.join(dir, 'secret.js'), 'outside the build');
  writeBuild(path.join(dir, 'dist'));
  writeBuild(path.join(dir, 'no-index'), { index: false });
  built = await serve(path.join(dir, 'dist'));
  noBuild = await serve(path.join(dir, 'no-build'));
  manifestOnly = await serve(path.join(dir, 'no-index'));
});
afterEach(() => setId(ENV));
after(async () => {
  setId(ENV);
  for (const s of servers) await new Promise((r) => s.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('no build id and no build: /sw.js is public/sw.js byte for byte, with the same headers', async () => {
  for (const v of [undefined, '', 'a b', "x';alert(1)//", 'x'.repeat(65), 'ок']) {
    setId(v);
    const r = await sw(noBuild);
    assert.equal(r.s, 200, String(v));
    assert.equal(r.type, 'text/javascript; charset=utf-8');
    assert.equal(r.cache, 'no-cache');
    assert.equal(r.text, SRC, 'an absent or invalid id changes nothing: ' + JSON.stringify(v));
  }
  setId(undefined);
  assert.equal((await sw(manifestOnly)).text, SRC, 'a manifest without index.html is no build');
});

test('a valid DHAHAB_BUILD_ID names the cache; without a build SHELL is unchanged and nothing else moves', async () => {
  for (const id of ['abc123', 'f3120bc0'.repeat(5), '2026.12.24-1_a', 'x'.repeat(64)]) {
    setId(id);
    const r = await sw(noBuild);
    assert.equal(nameOf(r.text), 'dhahab-shell-' + id);
    assert.deepEqual(shellOf(r.text), BASE);
    assert.equal(r.text, SRC.replace("'dhahab-shell-v1'", `'dhahab-shell-${id}'`));
  }
});

test('with a build: SHELL gains /app/ and every manifest file that /app/ really serves, and the cache is named from the manifest', async () => {
  setId(undefined);
  const r = await sw(built);
  assert.deepEqual(shellOf(r.text), [...BASE, ...FILES]);
  const hash = crypto.createHash('sha256').update(MANIFEST).digest('hex').slice(0, 12);
  assert.equal(nameOf(r.text), 'dhahab-shell-w' + hash);
  assert.doesNotMatch(r.text, /gone-Zz999|notes\.txt|secret|\.\.\//);
  for (const p of FILES.slice(1)) assert.equal((await fetch(built + p)).status, 200, p); // each one is served, so install can fetch it
  setId('ci-build-7');
  const withId = await sw(built);
  assert.equal(nameOf(withId.text), 'dhahab-shell-ci-build-7', 'the build id wins over the manifest hash');
  assert.deepEqual(shellOf(withId.text), [...BASE, ...FILES]);
  setId(undefined);
  const d2 = path.join(dir, 'dist'), m = path.join(d2, '.vite', 'manifest.json');
  fs.writeFileSync(m, MANIFEST.replace('AbC123', 'NeW999'));
  fs.writeFileSync(path.join(d2, 'assets', 'index-NeW999.js'), 'new');
  try {
    const next = await sw(built);
    assert.notEqual(nameOf(next.text), nameOf(r.text), 'a new build gives a new cache name');
    assert.ok(shellOf(next.text).includes('/app/assets/index-NeW999.js'));
  } finally { fs.writeFileSync(m, MANIFEST); }
});

// After closing M3.9: the four heaviest screens are parts loaded when opened. Vite writes each as an entry of its own in the manifest
// (isDynamicEntry, with the chunks it shares), and SHELL holds every one, so they are stored at install and open offline.
test('screens loaded when opened: every dynamic entry and the chunks it shares are in SHELL, as the main entry is', async () => {
  setId(undefined);
  const d = path.join(dir, 'lazy');
  fs.mkdirSync(path.join(d, 'assets'), { recursive: true }); fs.mkdirSync(path.join(d, '.vite'), { recursive: true });
  fs.writeFileSync(path.join(d, 'index.html'), '<!doctype html><div id="root"></div>');
  const m = {
    'index.html': { file: 'assets/index-Main01.js', isEntry: true, dynamicImports: ['src/app/Analytics.tsx', 'src/app/Reports.tsx', 'src/app/Suppliers.tsx', '_Workshop-Wk0001.js', 'src/admin/AdminApp.tsx'] },
    'src/app/Analytics.tsx': { file: 'assets/Analytics-An0001.js', isDynamicEntry: true, imports: ['index.html', '_Workshop-Wk0001.js', '_suppliers-Sp0001.js'] },
    'src/app/Reports.tsx': { file: 'assets/Reports-Rp0001.js', isDynamicEntry: true, imports: ['index.html', '_suppliers-Sp0001.js'] },
    'src/app/Suppliers.tsx': { file: 'assets/Suppliers-Su0001.js', isDynamicEntry: true, imports: ['index.html', '_suppliers-Sp0001.js'] },
    '_Workshop-Wk0001.js': { file: 'assets/Workshop-Wk0001.js', imports: ['index.html'] },
    '_suppliers-Sp0001.js': { file: 'assets/suppliers-Sp0001.js', imports: ['index.html', '_Workshop-Wk0001.js'] },
    'src/admin/AdminApp.tsx': { file: 'assets/AdminApp-Ad0001.js', isDynamicEntry: true, imports: ['index.html'] },
  };
  for (const e of Object.values(m)) fs.writeFileSync(path.join(d, e.file), e.file);
  fs.writeFileSync(path.join(d, '.vite', 'manifest.json'), JSON.stringify(m));
  const shell = shellOf((await sw(await serve(d))).text);
  const parts = Object.values(m).map((e) => '/app/' + e.file);
  assert.deepEqual(shell, [...BASE, ...['/app/', ...parts].sort()]);
  for (const p of ['/app/assets/Analytics-An0001.js', '/app/assets/Reports-Rp0001.js', '/app/assets/Suppliers-Su0001.js', '/app/assets/Workshop-Wk0001.js', '/app/assets/suppliers-Sp0001.js']) assert.ok(shell.includes(p), p);
});

function runWorker(text, existing) {
  const handlers = {}, store = new Map(existing.map((n) => [n, new Map()])), log = { added: null, deleted: [], claimed: false, skipped: false };
  const caches = {
    open: async (n) => { if (!store.has(n)) store.set(n, new Map()); const c = store.get(n); return { addAll: async (l) => { log.added = [n, [...l]]; for (const u of l) c.set(u, 'r'); }, put: async (k) => c.set(k.url || k, 'r') }; },
    keys: async () => [...store.keys()],
    delete: async (n) => { log.deleted.push(n); return store.delete(n); },
    match: async () => undefined,
  };
  const self = {
    addEventListener: (t, fn) => { handlers[t] = fn; },
    skipWaiting: () => { log.skipped = true; },
    clients: { claim: () => { log.claimed = true; } },
  };
  vm.runInNewContext(text, { self, caches, location: { origin: 'https://shop.example' }, URL, fetch: async () => ({ clone: () => ({}) }) });
  const fire = async (t, ev) => { let p; handlers[t]({ ...ev, waitUntil: (x) => { p = x; }, respondWith: (x) => { p = x; ev.responded = true; } }); await p; };
  return { handlers, store, log, fire };
}

test('the worker (node:vm): install stores SHELL under the new name, activate deletes every other dhahab- cache and keeps the rest', async () => {
  setId('b2');
  const { text } = await sw(built);
  const w = runWorker(text, ['dhahab-shell-v1', 'dhahab-shell-old', 'other-app']);
  await w.fire('install', {});
  assert.deepEqual(w.log.added, ['dhahab-shell-b2', [...BASE, ...FILES]]);
  assert.equal(w.log.skipped, true);
  await w.fire('activate', {});
  assert.deepEqual(w.log.deleted.sort(), ['dhahab-shell-old', 'dhahab-shell-v1']);
  assert.deepEqual([...w.store.keys()].sort(), ['dhahab-shell-b2', 'other-app']);
  assert.equal(w.log.claimed, true);
  const req = (url, method = 'GET') => ({ request: { url, method } });
  for (const u of ['https://shop.example/app/', 'https://shop.example/app/assets/index-AbC123.js', 'https://shop.example/', 'https://fonts.gstatic.com/x.woff2']) {
    const ev = req(u); await w.fire('fetch', ev); assert.equal(ev.responded, true, u);
  }
  for (const [u, m] of [['https://shop.example/state', 'GET'], ['https://shop.example/app/', 'POST'], ['https://shop.example/app/other', 'GET'], ['https://evil.example/app/', 'GET']]) {
    const ev = req(u, m); w.handlers.fetch({ ...ev, respondWith: () => { ev.responded = true; } }); assert.notEqual(ev.responded, true, m + ' ' + u);
  }
  setId(undefined);
  const old = runWorker(SRC, ['dhahab-shell-v1']); // the file of today, for comparison: its own cache survives its own activate
  await old.fire('install', {}); await old.fire('activate', {});
  assert.deepEqual(old.log.added, ['dhahab-shell-v1', BASE]);
  assert.deepEqual(old.log.deleted, []);
});

// M4.0.0 (docs/migration-plan.md «M4.0: PR plan»، القرار 5): فتح شاشة من الواجهة الجديدة أو إعادة تحميلها يأتي من الشبكة، وعند الانقطاع
// تجيب الذاكرة بقشرة /app/. ولا تُجاب من الذاكرة الأصولُ خارج SHELL ولوحة المنصة وAPI وطلب غير تنقّل ومصدر آخر، ولا يُخزَّن الجواب.
test('M4.0.0: navigating to a screen under /app/ goes to the network, and offline gets the cached /app/ shell', async () => {
  setId(undefined);
  const { text } = await sw(built);
  const run = (online, cached) => {
    const handlers = {}, puts = [], asked = [];
    const caches = { open: async () => ({ addAll: async () => {}, put: async (k) => puts.push(k.url || k) }), keys: async () => [], delete: async () => true,
      match: async (k) => { asked.push(typeof k === 'string' ? k : k.url); return cached && k === '/app/' ? 'cached-shell' : undefined; } };
    const ERR = { error: true };
    vm.runInNewContext(text, { self: { addEventListener: (t, fn) => { handlers[t] = fn; }, skipWaiting() {}, clients: { claim() {} } }, caches, URL,
      location: { origin: 'https://shop.example' }, Response: { error: () => ERR },
      fetch: async (r) => { if (!online) throw new TypeError('offline'); return { from: 'network', url: r.url, clone: () => ({}) }; } });
    const go = async (url, mode = 'navigate', method = 'GET') => {
      let p = null; handlers.fetch({ request: { url, method, mode }, respondWith: (x) => { p = x; } }); return p === null ? 'not answered' : await p;
    };
    return { go, puts, asked, ERR };
  };
  const on = run(true, true);
  for (const p of ['/app/inventory', '/app/sale?cust=c1', '/app/labels/print', '/app/settings/']) { const r = await on.go('https://shop.example' + p); assert.deepEqual([r.from, r.url], ['network', 'https://shop.example' + p], p); }
  assert.deepEqual(on.puts, [], 'a screen response is not stored: the shell is /app/ itself');
  const off = run(false, true);
  for (const p of ['/app/inventory', '/app/sale?cust=c1', '/app/review']) assert.equal(await off.go('https://shop.example' + p), 'cached-shell', p);
  const none = run(false, false);
  assert.equal(await none.go('https://shop.example/app/inventory'), none.ERR, 'nothing cached yet: a network error, not undefined');
  for (const [u, mode, m] of [['https://shop.example/app/admin', 'navigate'], ['https://shop.example/app/admin/payments', 'navigate'], ['https://shop.example/app/assets/x', 'navigate'],
    ['https://shop.example/app/assets/gone-Zz1.js', 'navigate'], ['https://shop.example/app/inventory', 'cors'], ['https://shop.example/app/inventory', 'navigate', 'POST'],
    ['https://shop.example/state', 'navigate'], ['https://shop.example/old/', 'navigate'], ['https://shop.example/app/file.txt', 'navigate'], ['https://evil.example/app/inventory', 'navigate']]) {
    assert.equal(await off.go(u, mode, m), 'not answered', mode + ' ' + u);
  }
  await off.go('https://shop.example/app/');
  assert.equal(off.asked.at(-1), 'https://shop.example/app/', '/app/ itself stays a SHELL path, answered as before by its own request');
});
