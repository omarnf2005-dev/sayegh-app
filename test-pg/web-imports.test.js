'use strict';
// M3.3.0 (the M3.3 plan, decision 1, and the coordinator's review of #216): the new interface prices items with priceItem from
// lib/domain/engine.ts, the same function the server sells with (PERF-2). That is safe only while the engine imports nothing, so the
// browser bundle can never pull in server code. This guard walks every import in web/src from the files themselves (no build needed):
// the only file outside web/ that may be reached is lib/domain/engine.ts; no node: or other Node built-in module, and no package but
// react and react-dom; and engine.ts itself has no import, export-from, require or dynamic import. And the scanner is proved to catch
// each of those on a small tree of its own. (M3.4c.1b: and qrcode-generator.)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { builtinModules } = require('node:module');

const ROOT = path.resolve(__dirname, '..');
// L.13.2: and lib/i18n/both.ts, the Kurdish-and-Arabic joining that the printed invoice and the server's public pages share; it
// imports nothing either, so the interface stays free of server code.
const ALLOWED_OUTSIDE = ['lib/domain/engine.ts', 'lib/i18n/both.ts'];
// M3.4c.1b: qrcode-generator 2.0.4 (the owner's explicit approval 2026-12-24) for the QR codes of the labels (web/src/labels/qr.ts)
const PACKAGES = ['react', 'react-dom', 'qrcode-generator'];
const SRC = /\.(ts|tsx|js|mjs|jsx)$/;

const stripComments = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
// M3.9.5: a bare import is found at a statement's start only, not as the word in a string such as the route '/import'.
function specifiers(code) {
  const c = stripComments(code), out = [];
  for (const re of [/\bimport\s+(?:type\s+)?[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g, /\bexport\s+[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g, /(?:^|[;{}])\s*import\s*['"]([^'"]+)['"]/gm, /\bimport\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g, /\brequire\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g]) {
    for (const m of c.matchAll(re)) out.push(m[1]);
  }
  return out;
}
/** Walks the import graph from every source file under start. Returns the problems found, as plain sentences. */
function scan(root, start, allowedOutside = ALLOWED_OUTSIDE) {
  const problems = [], seen = new Set(), queue = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (SRC.test(e.name)) queue.push(p); } };
  walk(start);
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const rel = path.relative(root, file).split(path.sep).join('/');
    const inside = file.startsWith(start + path.sep);
    if (!inside && !allowedOutside.includes(rel)) { problems.push(`${rel} is reached from the interface`); continue; }
    const specs = specifiers(fs.readFileSync(file, 'utf8'));
    if (!inside && specs.length) problems.push(`${rel} imports ${specs.join(', ')}`);
    for (const s of specs) {
      if (s.startsWith('.')) {
        const target = path.resolve(path.dirname(file), s);
        if (SRC.test(target) && fs.existsSync(target)) queue.push(target);
        continue;
      }
      const name = s.startsWith('node:') ? s : s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0];
      if (s.startsWith('node:') || builtinModules.includes(name)) problems.push(`${rel} imports the Node module ${s}`);
      else if (!PACKAGES.includes(name)) problems.push(`${rel} imports the package ${s}`);
    }
  }
  return { problems, files: [...seen].map((f) => path.relative(root, f).split(path.sep).join('/')) };
}

test('web/src reaches only lib/domain/engine.ts and lib/i18n/both.ts outside web/, no Node module and no package but react, and neither imports anything', () => {
  const { problems, files } = scan(ROOT, path.join(ROOT, 'web', 'src'));
  assert.deepEqual(problems, []);
  assert.ok(files.includes('lib/domain/engine.ts'), 'the interface does import the engine (items.ts)');
  assert.ok(files.includes('web/src/app/items.ts'));
  assert.deepEqual(files.filter((f) => !f.startsWith('web/src/')).sort(), [...ALLOWED_OUTSIDE].sort());
  for (const f of ALLOWED_OUTSIDE) assert.deepEqual(specifiers(fs.readFileSync(path.join(ROOT, f), 'utf8')), [], f + ' imports nothing');
  assert.deepEqual(specifiers("import 'a';\nx(); import \"b\";{import 'c'}"), ['a', 'b', 'c'], 'a bare import is still found');
  assert.deepEqual(specifiers("const R = { '/import': ImportData };\nconst L = lazy(() => import('./X.tsx'));"), ['./X.tsx'], 'the route /import is not an import');
});

// M3.3.1: the Docker image builds the interface in a stage of its own that copies web/ only, so CI's docker job failed on the import of
// engine.ts until that stage copied it too. Every file outside web/ that the interface reaches must be copied there, and nothing else
// from lib/, so the build stage holds no server code either.
test('the image’s build stage copies each file outside web/ that the interface imports, and no other part of lib/', () => {
  const docker = fs.readFileSync(path.join(ROOT, 'deploy', 'Dockerfile'), 'utf8');
  const stage = docker.slice(0, docker.indexOf('RUN npm run build:web'));
  for (const f of ALLOWED_OUTSIDE) assert.ok(stage.includes(`COPY ${f} ./${f}`), `the build stage copies ${f}`);
  const lib = [...stage.matchAll(/^COPY\s+(lib\S*)/gm)].map((m) => m[1]);
  assert.deepEqual(lib, ALLOWED_OUTSIDE, 'only those, file by file');
});

test('the scanner catches an engine that imports, another lib/ file, a Node module, an unknown package, and dynamic or require forms', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-imports-'));
  try {
    const put = (rel, code) => { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, code); };
    const run = () => scan(dir, path.join(dir, 'web', 'src')).problems;
    put('lib/domain/engine.ts', '// import x from "y" in a comment is fine\nexport const a = 1;\n');
    put('lib/db/client.ts', 'export const db = 1;\n');
    put('web/src/main.tsx', "import { useState } from 'react';\nimport { createRoot } from 'react-dom/client';\nimport { a } from '../../lib/domain/engine.ts';\nimport './x.css';\nexport { a, useState, createRoot };\n");
    assert.deepEqual(run(), []);
    put('lib/domain/engine.ts', "import { db } from '../db/client.ts';\nexport const a = db;\n");
    assert.deepEqual(run(), ['lib/domain/engine.ts imports ../db/client.ts', 'lib/db/client.ts is reached from the interface']);
    put('lib/domain/engine.ts', "export { db } from '../db/client.ts';\n");
    assert.deepEqual(run(), ['lib/domain/engine.ts imports ../db/client.ts', 'lib/db/client.ts is reached from the interface']);
    put('lib/domain/engine.ts', "export const a = () => require('node:fs');\n");
    assert.deepEqual(run(), ['lib/domain/engine.ts imports node:fs', 'lib/domain/engine.ts imports the Node module node:fs']);
    put('lib/domain/engine.ts', 'export const a = 1;\n');
    put('web/src/b.ts', "import { db } from '../../lib/db/client.ts';\nexport { db };\n");
    assert.deepEqual(run(), ['lib/db/client.ts is reached from the interface']);
    put('web/src/b.ts', "import fs from 'node:fs';\nimport { join } from 'path';\nexport { fs, join };\n");
    assert.deepEqual(run(), ['web/src/b.ts imports the Node module node:fs', 'web/src/b.ts imports the Node module path']);
    put('web/src/b.ts', "export const m = () => import('postgres');\nexport { x } from '@scope/pkg/sub';\n");
    assert.deepEqual(run().sort(), ['web/src/b.ts imports the package @scope/pkg/sub', 'web/src/b.ts imports the package postgres']);
    put('web/src/b.ts', "import type { T } from 'jsdom';\nexport type U = T;\n");
    assert.deepEqual(run(), ['web/src/b.ts imports the package jsdom'], 'a type-only import counts too');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
