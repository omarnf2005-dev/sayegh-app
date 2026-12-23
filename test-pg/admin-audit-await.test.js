'use strict';
// M1.2b step 3a, PR 6a: the admin audit closure (`c.audit`, handler() in admin.js) is asynchronous since this PR (clientOf(db).run).
// A call without `await` would let the route answer before its platform_audit row is written, and a failed insert would become an
// unhandled rejection instead of a 500. This guard fails when `c.audit(` appears in admin.js without `await` right before it.
// No database needed (like prepare-ratchet.test.js); the source is masked first (test-pg/lib/raw-call-scan.js), so a call written
// inside a comment, a string or a template text is not counted.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mask } = require('./lib/raw-call-scan.js');

const ADMIN = path.join(__dirname, '..', 'lib', 'api', 'admin.ts'); // M1.4.9: moved from admin.js; M1.6.8: the routes and their c.audit( calls are in lib/api/admin.ts

/** Every `c.audit(` call site of `src`: [{ line, awaited }]. */
function auditCalls(src) {
  const { masked } = mask(src);
  const out = [];
  const re = /(?<![\w$.])c\s*(?:\?\.|\.)\s*audit\s*\(/g;
  let m;
  while ((m = re.exec(masked))) {
    const before = masked.slice(0, m.index).replace(/\s+$/, '');
    out.push({ line: masked.slice(0, m.index).split('\n').length, awaited: /(?:^|[^\w$])await$/.test(before) });
  }
  return out;
}

test('admin.js: every c.audit( call is preceded by await (the audit closure is async since 3a PR 6a)', () => {
  const calls = auditCalls(fs.readFileSync(ADMIN, 'utf8'));
  assert.ok(calls.length >= 18, `not vacuous (${calls.length} c.audit( calls found, the plan counts 18)`);
  assert.deepEqual(calls.filter((c) => !c.awaited).map((c) => `lib/api/admin.ts:${c.line}`), [], 'c.audit( without await');
});

test('admin.js audit guard: the scanner itself (missing await fails, comments and strings are ignored)', () => {
  const bad = (src) => auditCalls(src).filter((c) => !c.awaited).length;
  assert.equal(bad("async (c) => { c.audit('x', {}); return 1; }"), 1, 'a bare call is caught');
  assert.equal(bad("async (c) => { const r = 1; c . audit ('x'); }"), 1, 'whitespace around the dot does not hide a call');
  assert.equal(bad("async (c) => { c?.audit('x'); }"), 1, 'optional chaining is caught');
  assert.equal(bad("async (c) => { await c.audit('x', {}); return 1; }"), 0, 'an awaited call passes');
  assert.equal(bad("async (c) => { x(); await\n    c.audit('x'); }"), 0, 'await on the line before passes');
  assert.equal(bad("async (c) => { awaitx; c.audit('x'); }"), 1, 'a name that ends in await is not await');
  assert.equal(bad("// c.audit('x')\nconst s = 'c.audit(1)'; const t = `c.audit(${1})`;"), 0, 'comments, strings and template text are not calls');
  assert.equal(bad("async (c) => { abc.audit('x'); h.c.audit('y'); }"), 0, 'only the route context c is checked');
  assert.equal(auditCalls("await c.audit('a'); await c.audit('b');").length, 2, 'every call is listed');
});
