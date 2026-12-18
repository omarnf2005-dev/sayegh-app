'use strict';
// M1.2b batch 2, PR E: guards of the TEST-ONLY PostgreSQL bridge. No database needed.
// (1) The preload replaces node:sqlite through Module._load, which only CommonJS require() goes through: an ESM
//     `import ... from 'node:sqlite'` in production code would silently bypass the bridge, so it is forbidden.
// (2) Production code never imports anything from test-pg/ (the bridge is test-only).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { productionFiles, ROOT } = require('./lib/sql-scan.js');

const ESM_SQLITE = [
  /\bimport\s[^;]*?\bfrom\s*['"]node:sqlite['"]/,
  /\bimport\s*['"]node:sqlite['"]/,
  /\bimport\s*\(\s*['"]node:sqlite['"]\s*\)/,
];
const esmImportsSqlite = (src) => ESM_SQLITE.some((re) => re.test(src));
const TEST_PG = /['"`][^'"`\n]*\btest-pg\b[^'"`\n]*['"`]/;

const files = productionFiles();
const rel = (f) => path.relative(ROOT, f);

test('the patterns are not vacuous', () => {
  assert.ok(esmImportsSqlite("import { DatabaseSync } from 'node:sqlite';"));
  assert.ok(esmImportsSqlite("import 'node:sqlite';"));
  assert.ok(esmImportsSqlite("const m = await import('node:sqlite');"));
  assert.ok(esmImportsSqlite('import type { StatementSync } from "node:sqlite";'));
  assert.ok(!esmImportsSqlite("const { DatabaseSync } = require('node:sqlite');"));
  assert.ok(TEST_PG.test("require('../test-pg/bridge/client.cjs')"));
  assert.ok(files.some((f) => rel(f) === 'db.js') && files.some((f) => rel(f).startsWith('lib/')), 'production files are found');
});

test('production code uses node:sqlite through CommonJS require only (db.js), never an ESM import', () => {
  const requires = files.filter((f) => /require\(\s*['"]node:sqlite['"]\s*\)/.test(fs.readFileSync(f, 'utf8'))).map(rel);
  assert.deepEqual(requires, ['db.js']);
  const esm = files.filter((f) => esmImportsSqlite(fs.readFileSync(f, 'utf8'))).map(rel);
  assert.deepEqual(esm, []);
});

test('no production file refers to test-pg/ (the bridge is never imported by production)', () => {
  const offenders = files.filter((f) => TEST_PG.test(fs.readFileSync(f, 'utf8'))).map(rel);
  assert.deepEqual(offenders, []);
});
