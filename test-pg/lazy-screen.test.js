'use strict';
// After closing M3.9 (the coordinator's go-ahead on the proposal): the four heaviest screens are parts loaded when opened
// (web/src/app/lazy.ts). This renders ScreenBoundary and screen() with React itself in jsdom: "جارٍ تحميل الشاشة…" while the part
// loads, the screen by its exported name once it has, and when the part cannot load (offline before the service worker stored it)
// a clear message with «إعادة المحاولة», which calls its retry. A new key (the route) starts with no old error.
// No database server is needed: run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

let dom, React, createRoot, act, L;
before(() => {
  dom = new JSDOM('<!doctype html><div id="r"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'MouseEvent']) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: dom.window[k] });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  React = require('react'); ({ createRoot } = require('react-dom/client')); act = React.act;
  L = require('../web/src/app/lazy.ts');
});
after(() => dom.window.close());

const deferred = () => { let ok, no; const p = new Promise((a, b) => { ok = a; no = b; }); return { p, ok, no }; };
const mount = () => { const el = document.createElement('div'); document.body.appendChild(el); return { el, root: createRoot(el) }; };
const h = (...a) => React.createElement(...a);

test('loading, then the screen by its exported name', async () => {
  const d = deferred(), Shown = () => h('h1', null, 'التحليلات');
  const S = L.screen(() => d.p, 'Analytics');
  const { el, root } = mount();
  await act(async () => { root.render(h(L.ScreenBoundary, null, h(S))); });
  assert.equal(el.querySelector('[role=status]').textContent, L.LOADING);
  assert.equal(L.LOADING, 'جارٍ تحميل الشاشة…');
  await act(async () => { d.ok({ Analytics: Shown, Other: () => h('h1', null, 'غيرها') }); await d.p; });
  assert.equal(el.querySelector('h1').textContent, 'التحليلات');
  assert.equal(el.querySelector('[role=status]'), null);
  await act(async () => root.unmount());
});

test('a part that cannot load: the message and «إعادة المحاولة», which retries; a new key starts clean', async () => {
  const quiet = console.error; console.error = () => {};
  try {
    const S = L.screen(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module')), 'Reports');
    const { el, root } = mount(); let n = 0;
    await act(async () => { root.render(h(L.ScreenBoundary, { key: '/reports', retry: () => { n++; } }, h(S))); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const alert = el.querySelector('[role=alert]');
    assert.ok(alert, 'the message is shown');
    assert.equal(alert.querySelector('p').textContent, L.FAILED);
    assert.equal(L.FAILED, 'تعذّر تحميل هذه الشاشة. يحتاج فتحها أول مرة على هذا الجهاز اتصالاً بالإنترنت.');
    const btn = alert.querySelector('button'); assert.equal(btn.textContent, 'إعادة المحاولة');
    await act(async () => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    assert.equal(n, 1, 'retry was called');
    const Ok = () => h('h1', null, 'المخزون');
    await act(async () => { root.render(h(L.ScreenBoundary, { key: '/inventory' }, h(Ok))); });
    assert.equal(el.querySelector('[role=alert]'), null, 'another route: no old error');
    assert.equal(el.querySelector('h1').textContent, 'المخزون');
    await act(async () => root.unmount());
  } finally { console.error = quiet; }
});

// App.tsx itself can't run in node (JSX), so its wiring is read from the source: every store screen is rendered inside a
// ScreenBoundary keyed by the route (without it a part that fails to load leaves a blank page), and the four heavy screens come from
// screen() with a dynamic import, not a static one.
test('App.tsx renders each screen inside ScreenBoundary keyed by the route, and makes the four heavy screens with screen()', () => {
  const fs = require('node:fs'), path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'src', 'app', 'App.tsx'), 'utf8');
  assert.match(src, /return <ScreenBoundary key=\{route\}><Screen \/><\/ScreenBoundary>;/);
  for (const n of ['Analytics', 'Reports', 'Suppliers', 'Workshop']) {
    assert.match(src, new RegExp(`const ${n} = screen\\(\\(\\) => import\\('\\./${n}\\.tsx'\\), '${n}'\\);`), n);
    assert.doesNotMatch(src, new RegExp(`import \\{ ${n} \\} from`), n + ' is not imported statically');
  }
});
