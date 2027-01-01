'use strict';
// U5 part 2 (the approved design report, m3, n1 and n4): the trial bar's end date is the date alone in Baghdad time; the phone's bottom
// bar and everything placed above it make room for the iPhone's home indicator; and one focus ring shows for keyboard focus only. The
// console items (m11 zeros, m12 date fields, n5 logout) are checked in e2e/app-admin-analytics.js and e2e/app-admin.js. No database
// server is needed: run with test:pg (separate from the 412).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const B = require('../web/src/app/subbar.ts');

const src = (f) => fs.readFileSync(path.join(__dirname, '../web', f), 'utf8');
const css = src('src/index.css').replace(/\/\*[\s\S]*?\*\//g, '');

test('m3: the trial bar ends on a date, with no time beside it', () => {
  const end = Date.UTC(2027, 0, 14, 22, 39); // 01:39 on 15/01/2027 in Baghdad
  assert.equal(B.bgd(end), '15/01/2027', 'the Baghdad day, not the UTC one');
  assert.equal(B.bgdt(end), '15/01/2027 01:39', 'the date and time stay for the other bars');
  assert.match(src('src/app/subbar.ts'), /case 'trial': return mk\('info', [^\n]*bgd\(Number\(end\)\) \+ '\.'\);/);
});

test('n1: the bottom bar and what sits above it leave room for the home indicator', () => {
  assert.match(css, /--nav-h:\s*calc\(76px \+ env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(src('index.html'), /viewport-fit=cover/, 'env() is only set with viewport-fit=cover');
  const shell = src('src/app/AppShell.tsx'), sale = src('src/app/Sale.tsx');
  assert.match(shell, /bottom-0 grid h-\[var\(--nav-h\)\] grid-cols-5 pb-\[env\(safe-area-inset-bottom\)\]/);
  assert.match(shell, /pb-\[var\(--nav-h\)\] md:pb-0/);
  for (const f of [shell, sale]) assert.doesNotMatch(f, /76px/, 'no offset is left at 76px');
});

test('n4: one dark gold focus ring, for keyboard focus only, and none in print', () => {
  assert.match(css, /:where\(a, button, input, select, textarea, summary, \[tabindex\]\):focus-visible\s*\{\s*outline:\s*2px solid var\(--color-gold-ink\);\s*outline-offset:\s*2px;/);
  assert.doesNotMatch(css, /:focus\s*\{/, 'no ring on a mouse click');
  assert.match(css, /@media print\s*\{\s*:focus-visible\s*\{\s*outline:\s*none;/);
});
