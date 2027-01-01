'use strict';
// U4 (the approved design report, "Motion"): the app's motion is CSS only and stays within its rules. Every animation of the motion
// system sits inside @media (prefers-reduced-motion: no-preference), so a device that asks for less motion gets none; its times are the
// three of the report (150, 200 and 250 ms, and 100 ms for a button press); print cancels every animation and transition; the sale,
// exchange, invoices and label-printing screens are still (data-still on their main); and no screen counts a number up. No database
// server is needed: run with test:pg (separate from the 412).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '../web/src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const KEYS = ['m-enter', 'm-fade', 'm-pop', 'm-grow-x', 'm-grow-y', 'm-rise'];

// The body of each top-level @media block, by its condition.
function blocks(src) {
  const out = [];
  let i = 0;
  while ((i = src.indexOf('@media', i)) !== -1) {
    const open = src.indexOf('{', i);
    let depth = 1, j = open + 1;
    while (depth && j < src.length) { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; j++; }
    out.push({ cond: src.slice(i + 6, open).trim(), body: src.slice(open + 1, j - 1), start: i, end: j });
    i = j;
  }
  return out;
}

test('every motion animation is inside prefers-reduced-motion: no-preference, and none outside it', () => {
  const bs = blocks(css);
  const uses = [...css.matchAll(/animation:\s*(m-[\w-]+)/g)];
  assert.ok(uses.length >= 10, 'the motion system is in index.css');
  for (const u of uses) {
    const b = bs.find((x) => u.index > x.start && u.index < x.end);
    assert.ok(b && /prefers-reduced-motion:\s*no-preference/.test(b.cond), `${u[1]} at ${u.index} runs only without reduced motion`);
  }
  for (const k of KEYS) assert.match(css, new RegExp(`@keyframes ${k}\\b`), `${k} is defined`);
});

test('the times are the report\'s: 150, 200 and 250 ms, 100 ms for a press, and zero when less motion is asked for', () => {
  assert.match(css, /--motion-fast:\s*150ms/);
  assert.match(css, /--motion-base:\s*200ms/);
  assert.match(css, /--motion-slow:\s*250ms/);
  const reduce = blocks(css).find((b) => /prefers-reduced-motion:\s*reduce/.test(b.cond));
  assert.ok(reduce, 'a reduced-motion block');
  for (const v of ['fast', 'base', 'slow']) assert.match(reduce.body, new RegExp(`--motion-${v}:\\s*0ms`));
  for (const u of css.matchAll(/animation:\s*m-[\w-]+\s+([^\s;]+)/g)) assert.match(u[1], /^var\(--motion-(fast|base|slow)\)$/, 'each uses a motion time');
  for (const u of css.matchAll(/animation-delay:\s*(\d+)ms/g)) assert.ok(Number(u[1]) <= 150, 'a stagger step stays short');
  assert.match(css, /button\s*\{\s*transition:\s*transform 100ms/);
});

test('motion moves only transform and opacity, so no layout shifts', () => {
  for (const k of KEYS) {
    const m = css.match(new RegExp(`@keyframes ${k}\\s*\\{([^}]*)\\}`));
    const props = [...m[1].matchAll(/([\w-]+)\s*:/g)].map((x) => x[1]);
    for (const p of props) assert.ok(['opacity', 'transform'].includes(p), `${k} animates ${p}`);
  }
});

test('print cancels every animation and transition', () => {
  const p = blocks(css).filter((b) => b.cond === 'print').map((b) => b.body).join('\n');
  assert.match(p, /\*,\s*\*::before,\s*\*::after\s*\{\s*animation:\s*none !important;\s*transition:\s*none !important;/);
});

test('the sale, exchange, invoices and label-printing screens are still, and the motion rules stop inside them', () => {
  const shell = fs.readFileSync(path.join(__dirname, '../web/src/app/AppShell.tsx'), 'utf8');
  assert.match(shell, /const STILL = new Set\(\['\/sale', '\/exchange', '\/invoices', '\/labels\/print'\]\)/);
  assert.match(shell, /<main data-still=\{STILL\.has\(path\) \? '' : undefined\} className="m-enter /);
  const np = blocks(css).find((b) => /no-preference/.test(b.cond) && b.body.includes('m-enter')).body;
  assert.match(np, /\[data-still\],\s*\[data-still\] \[role=dialog\],\s*\[data-still\] \[role=dialog\] > \*,\s*\[data-still\] \.m-stagger > \*\s*\{\s*animation:\s*none;/);
  assert.match(np, /\[data-still\] button,\s*\[data-still\] button:active\s*\{\s*transition:\s*none;\s*transform:\s*none;/);
  // The still screens use no motion class of their own.
  for (const f of ['Sale.tsx', 'Exchange.tsx', 'Invoices.tsx', 'PrintLabels.tsx', 'Receipt.tsx', 'ReturnNote.tsx', 'ReturnPanel.tsx']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../web/src/app', f), 'utf8'), /\bm-(enter|stagger|bar|hbar|vbar|cell|menu|rise)\b/, f);
  }
});

test('no number counts up: the motion is CSS only, with no animation frame or timer in the screens that show amounts', () => {
  for (const f of ['Home.tsx', 'Analytics.tsx']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../web/src/app', f), 'utf8'), /requestAnimationFrame/, f);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../web/src/admin/AdminHome.tsx'), 'utf8'), /requestAnimationFrame/);
});
