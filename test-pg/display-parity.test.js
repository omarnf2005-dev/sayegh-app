'use strict';
// M4.1.1b (docs/migration-plan.md «M4.1: PR plan»): what the old header did before the old interface goes (toggleDig, toggleHc, th and
// digs in public/core.js), now in «حسابي» › «العرض»: web/src/app/display.ts against a jsdom page, and the guard that keeps every «د.ع»
// in web/src behind web/src/app/currency.ts (the store's currency symbol, as cur() in core.js). The admin panel (web/src/admin) is
// outside the guard: its amounts are the platform's, in dinars, not a store's.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const D = require('../web/src/app/display.ts');
const OLD = require('./lib/old-ui.cjs');

const ROOT = path.resolve(__dirname, '..');
const KEY = 'dhahab_client_v1';
const tick = () => new Promise((r) => setTimeout(r, 0));

function page(url = 'http://x/app/', state = {}, theme = null) {
  const dom = new JSDOM('<!doctype html><html><body><main id="m"></main></body></html>', { url });
  const w = dom.window;
  w.localStorage.setItem(KEY, JSON.stringify(state));
  if (theme) w.sessionStorage.setItem(D.THEME_KEY, theme);
  return { w, d: w.document, m: w.document.getElementById('m') };
}
const set = (w, patch) => { const s = JSON.parse(w.localStorage.getItem(KEY)); w.localStorage.setItem(KEY, JSON.stringify({ ...s, ...patch })); w.dispatchEvent(new w.Event('dhahab:store')); };

test('arDigits() maps 0-9 as AR in the old core.js, and nothing else', () => {
  const ar = OLD.read('core.js').match(/const AR='([^']+)'/)[1];
  assert.equal(D.AR, ar, 'the same digits as the old app');
  assert.equal(D.arDigits('1,234.50 د.ع · عيار 21'), '١,٢٣٤.٥٠ د.ع · عيار ٢١');
  assert.equal(D.arDigits('بلا أرقام'), 'بلا أرقام');
});

test('dig: every text on the page shows Arabic-Indic digits, new and changed text too; the values, code and data-raw stay', async () => {
  const { w, d, m } = page('http://x/app/', { dig: 1 });
  m.innerHTML = '<p id="a">المجموع 1,250,000</p><input id="i" value="18.4"><textarea id="t">12</textarea><code id="c">AB12</code><pre id="p">k9</pre><span id="r" data-raw>dhs_live_7</span>';
  const stop = D.startDisplay(d);
  const $ = (q) => d.querySelector(q);
  assert.equal($('#a').textContent, 'المجموع ١,٢٥٠,٠٠٠');
  assert.equal($('#i').value, '18.4', 'a field keeps what the user types');
  assert.deepEqual([$('#t').value, $('#c').textContent, $('#p').textContent, $('#r').textContent], ['12', 'AB12', 'k9', 'dhs_live_7'], 'textarea, code, pre and data-raw stay as they are');
  const b = d.createElement('b'); b.textContent = 'عيار 21'; m.append(b); await tick();
  assert.equal(b.textContent, 'عيار ٢١', 'added text');
  $('#a').firstChild.nodeValue = 'المجموع 300'; await tick();
  assert.equal($('#a').textContent, 'المجموع ٣٠٠', 'text React changes in place');
  set(w, { dig: 0 }); await tick();
  assert.equal($('#a').textContent, 'المجموع 300', 'off: back to the digits it had');
  assert.equal(b.textContent, 'عيار 21');
  const e = d.createElement('i'); e.textContent = '5'; m.append(e); await tick();
  assert.equal(e.textContent, '5', 'off: new text is left alone');
  set(w, { dig: 1 }); await tick();
  assert.deepEqual([$('#a').textContent, e.textContent], ['المجموع ٣٠٠', '٥'], 'on again, from another tab or this one');
  stop();
});

test('dig: Arabic-Indic digits the user wrote stay when the setting is turned off', async () => {
  const { w, d, m } = page('http://x/app/', { dig: 1 });
  m.innerHTML = '<p id="a">زبون ٣ و 4</p><p id="b">رقم ٧</p>';
  const stop = D.startDisplay(d);
  assert.equal(d.getElementById('a').textContent, 'زبون ٣ و ٤');
  set(w, { dig: 0 }); await tick();
  assert.equal(d.getElementById('a').textContent, 'زبون ٣ و 4', 'only what it changed goes back');
  assert.equal(d.getElementById('b').textContent, 'رقم ٧', 'a text it never changed is left alone');
  stop();
});

test('dig and hc are not applied in the platform owner\'s panel (/app/admin), as admin.html never did', () => {
  const { d, m } = page('http://x/app/admin/plans', { dig: 1, hc: 1 });
  m.textContent = 'الباقة 25000';
  const stop = D.startDisplay(d);
  assert.equal(m.textContent, 'الباقة 25000');
  assert.equal(d.documentElement.classList.contains('hc'), false);
  stop();
});

test('moving into the admin panel and back without a reload (navigate() and popstate) turns dig and hc off there and on again', async () => {
  const { w, d, m } = page('http://x/app/account', { dig: 1, hc: 1 });
  m.innerHTML = '<p id="a">الرمز 4–8</p>';
  const keep = { location: globalThis.location, history: globalThis.history, dispatchEvent: globalThis.dispatchEvent, Event: globalThis.Event };
  Object.assign(globalThis, { location: w.location, history: w.history, dispatchEvent: w.dispatchEvent.bind(w), Event: w.Event });
  try {
    const R = require('../web/src/app/route.ts');
    const stop = D.startDisplay(d), a = () => d.getElementById('a').textContent, hc = () => d.documentElement.classList.contains('hc');
    assert.deepEqual([a(), hc()], ['الرمز ٤–٨', true]);
    R.navigate('/admin/plans'); await tick();
    assert.equal(w.location.pathname, '/app/admin/plans');
    assert.deepEqual([a(), hc()], ['الرمز 4–8', false], 'navigate() into the panel: off');
    const b = d.createElement('b'); b.textContent = 'الباقة 25000'; m.append(b); await tick();
    assert.equal(b.textContent, 'الباقة 25000', 'the panel\'s own text stays');
    R.navigate('/account'); await tick();
    assert.deepEqual([a(), hc()], ['الرمز ٤–٨', true], 'navigate() back: on again');
    w.history.pushState(null, '', '/app/admin'); w.dispatchEvent(new w.PopStateEvent('popstate')); await tick();
    assert.deepEqual([a(), hc()], ['الرمز 4–8', false], 'forward or back into the panel (popstate): off');
    w.history.pushState(null, '', '/app/'); w.dispatchEvent(new w.PopStateEvent('popstate')); await tick();
    assert.deepEqual([a(), hc()], ['الرمز ٤–٨', true]);
    stop();
  } finally { Object.assign(globalThis, keep); }
});

test('hc: the hc class on html follows the shared storage, as body.hc in the old app', async () => {
  const { w, d } = page('http://x/app/', { hc: 1 });
  const stop = D.startDisplay(d);
  assert.equal(d.documentElement.classList.contains('hc'), true);
  set(w, { hc: 0 }); await tick();
  assert.equal(d.documentElement.classList.contains('hc'), false);
  stop();
});

test('the theme: by the device unless light or dark is picked, for the session only (sessionStorage)', () => {
  for (const [saved, want, attr] of [[null, 'auto', null], ['light', 'light', 'light'], ['dark', 'dark', 'dark'], ['purple', 'auto', null]]) {
    const { w, d } = page('http://x/app/', {}, saved);
    assert.equal(D.themeOf(w.sessionStorage), want, String(saved));
    const stop = D.startDisplay(d);
    assert.equal(d.documentElement.getAttribute('data-theme'), attr, String(saved));
    stop();
  }
});

test('the CSS: dark by the device unless light is picked, dark when picked, and hc after both (index.css)', () => {
  const css = fs.readFileSync(path.join(ROOT, 'web/src/index.css'), 'utf8');
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme=light\]\) \{/);
  assert.match(css, /:root\[data-theme=dark\] \{/);
  const dark = (re) => css.match(re)[1].replace(/\s+/g, ' ').trim();
  assert.equal(dark(/:root:not\(\[data-theme=light\]\) \{([^}]*)\}/), dark(/:root\[data-theme=dark\] \{([^}]*)\}/), 'the same dark colours both ways');
  const hc = css.indexOf(':root.hc {');
  assert.ok(hc > css.lastIndexOf(':root[data-theme=dark] {'), 'hc comes after the dark rules, with their specificity, so it wins');
  assert.match(css.slice(hc), /^:root\.hc \{ --color-muted: var\(--color-ink\); --color-line: var\(--color-ink\); \}/);
});

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
/** Every file under web/src, outside web/src/admin, that writes «د.ع» itself, other than currency.ts. */
function literals(root) {
  const out = [];
  for (const f of walk(root)) {
    const rel = path.relative(root, f).split(path.sep).join('/');
    if (!/\.(ts|tsx|js|jsx|css|html)$/.test(f) || rel.startsWith('admin/') || rel === 'i18n/ar-admin.ts' || rel === 'i18n/ckb-admin.ts' || rel === 'app/currency.ts') continue; // L.10: ar-admin.ts is the admin panel's own catalogue; L.12.14: so is its Kurdish ckb-admin.ts
    fs.readFileSync(f, 'utf8').split('\n').forEach((l, i) => { if (l.includes('د.ع')) out.push(rel + ':' + (i + 1)); });
  }
  return out;
}

test('currency: no «د.ع» written in web/src outside web/src/app/currency.ts (and the admin panel), so every screen shows the store\'s symbol', () => {
  assert.deepEqual(literals(path.join(ROOT, 'web/src')), []);
  const c = fs.readFileSync(path.join(ROOT, 'web/src/app/currency.ts'), 'utf8');
  assert.match(c, /export const IQD = 'د\.ع';/);
  assert.match(c, /export const cur = \(s: [^)]*\): string => String\(\(\(s\.st \|\| \{\}\) as \{ currency\?: unknown \}\)\.currency \|\| IQD\);/, 'cur() as cur() in core.js: the store\'s symbol, else د.ع');
  assert.match(OLD.read('core.js'), /cur=\(\)=>D\.st\.currency\|\|'د\.ع'/, 'the old app\'s cur()');
});

test('the currency guard catches «د.ع» in a screen, a helper, a comment and the main Kurdish catalogue, and leaves currency.ts and the admin panel (both languages) alone', () => {
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cur-'));
  const put = (rel, body) => { fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true }); fs.writeFileSync(path.join(tmp, rel), body); };
  put('app/currency.ts', "export const IQD = 'د.ع';\n");
  put('admin/Plans.tsx', "<p>سعر (د.ع)</p>\n");
  put('i18n/ar-admin.ts', "  'adm.price': 'سعر (د.ع)',\n");
  put('i18n/ckb-admin.ts', "  'adm.price': 'نرخ (د.ع)',\n");
  put('app/ok.tsx', "<p>{CUR}</p>\n");
  assert.deepEqual(literals(tmp), []);
  put('app/Screen.tsx', "x\n<p>{f(t)} د.ع</p>\n");
  put('client/x.ts', "// السعر بالـ د.ع\n");
  put('labels/y.ts', "const c = 'د.ع';\n");
  put('i18n/ckb.ts', "  'x': 'نرخ (د.ع)',\n");
  assert.deepEqual(literals(tmp).sort(), ['app/Screen.tsx:2', 'client/x.ts:1', 'i18n/ckb.ts:1', 'labels/y.ts:1']);
  fs.rmSync(tmp, { recursive: true, force: true });
});
