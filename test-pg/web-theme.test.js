'use strict';
// A fix after P3-S, found by the user guide's screenshots: (1) a design token named both as a colour and as a font size (--color-card
// and --text-card) makes Tailwind read text-card as the card's colour, so every title that used it all but vanished; the size is now
// --text-title, and no name may be both; (2) a link with its own no-underline or text colour no longer gets the defaults, because the
// built CSS orders underline after no-underline whatever the class order. And the built CSS, when there is one, says so.
// Run with test:pg (separate from the 412).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { linkClass } = require('../web/src/ui/link-class.ts');

const ROOT = path.join(__dirname, '..');
const CSS = fs.readFileSync(path.join(ROOT, 'web', 'src', 'index.css'), 'utf8');
const theme = CSS.slice(CSS.indexOf('@theme {'), CSS.indexOf('}', CSS.indexOf('@theme {')));
const names = (prefix) => [...theme.matchAll(new RegExp('--' + prefix + '-([a-z-]+):', 'g'))].map((m) => m[1]);
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? files(path.join(dir, d.name)) : /\.(tsx?|css)$/.test(d.name) ? [path.join(dir, d.name)] : []);

test('no design token is both a colour and a font size, and the titles use text-title', () => {
  const colors = names('color'), sizes = names('text');
  assert.ok(colors.includes('card') && sizes.includes('title'), 'not vacuous');
  assert.deepEqual(sizes.filter((s) => colors.includes(s)), [], 'text-<name> would be read as a colour');
  const src = files(path.join(ROOT, 'web', 'src')).filter((f) => !f.endsWith('index.css'));
  const used = src.filter((f) => /\btext-card\b/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(used.map((f) => path.relative(ROOT, f)), [], 'text-card is the card\'s colour, not a title size');
  assert.ok(src.some((f) => /\btext-title\b/.test(fs.readFileSync(f, 'utf8'))), 'the titles use text-title');
});

test('linkClass: the defaults only where the caller gives none of its own', () => {
  assert.equal(linkClass(), 'text-gold-ink underline');
  assert.equal(linkClass('font-bold'), 'text-gold-ink underline font-bold');
  assert.equal(linkClass('rounded-ctl border bg-card px-3 no-underline'), 'text-gold-ink rounded-ctl border bg-card px-3 no-underline', 'a card or button link has no line');
  assert.equal(linkClass('text-ink no-underline'), 'text-ink no-underline', 'its own colour, no gold');
  assert.equal(linkClass('text-muted'), 'underline text-muted');
  assert.equal(linkClass('  underline   text-bad '), 'underline text-bad');
  assert.equal(linkClass('text-[13px]'), 'text-gold-ink underline text-[13px]', 'a size is not a colour');
  assert.equal(linkClass('text-title'), 'text-gold-ink underline text-title');
});

test('the built CSS (when built): text-title is a size, and no-underline and underline are what linkClass relies on', (t) => {
  const dir = path.join(ROOT, 'web', 'dist', 'assets');
  const css = fs.existsSync(dir) && fs.readdirSync(dir).find((f) => f.endsWith('.css'));
  if (!css) { t.skip('no web/dist build'); return; }
  const s = fs.readFileSync(path.join(dir, css), 'utf8');
  assert.match(s, /\.text-title\{font-size:var\(--text-title\)/);
  assert.doesNotMatch(s, /\.text-card\{font-size/);
  assert.ok(s.indexOf('.no-underline{') < s.indexOf('.underline{'), 'underline after no-underline: both on one link draws the line');
});
