'use strict';
// TEST-ONLY (M1.2b batch 4; moved here from lib/db/store-context.ts by PR 4.10, which took the stack capture out of production):
// where a call came from, read from a stack. Used by the context-audit recorder (test-pg/context-audit/) over the 412 on SQLite and
// by the bridge (test-pg/bridge/who.cjs) to tell a test's own statements from production code. Never imported by production code.
//   { kind: 'production', file, line }  the deepest frame outside lib/, node_modules and the transparent test wrappers is a *.js file at
//                                       the root of the repository or under bin/;
//   { kind: 'test' }                    that frame is test*.js at the root, or under test-pg/, e2e/ or golden/;
//   { kind: 'unknown' }                 anything else (no frame of the repository at all, or another directory).
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const TEST = ['test-pg', 'e2e', 'golden'];
// wrappers around the client that tests put between production code and the adapter: a frame there is not the caller
const TRANSPARENT = ['test-pg/lib', 'test-pg/lock-audit', 'test-pg/context-audit'];

const under = (rel, dirs) => dirs.some((d) => rel === d || rel.startsWith(d + '/'));

function callerSite(stack = new Error().stack || '', root = ROOT) {
  for (const raw of stack.split('\n').slice(1)) {
    const m = raw.trim().match(/\(?((?:file:\/\/)?\/[^():]+):(\d+):\d+\)?$/);
    if (!m) continue;
    const rel = path.relative(root, (m[1] || '').replace(/^file:\/\//, '')).split(path.sep).join('/');
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (rel.startsWith('node_modules/') || rel.startsWith('lib/') || under(rel, TRANSPARENT)) continue;
    if (/^test\d*\.js$/.test(rel) || under(rel, TEST)) return { kind: 'test' };
    if ((!rel.includes('/') || rel.startsWith('bin/')) && rel.endsWith('.js')) return { kind: 'production', file: rel, line: Number(m[2]) };
    return { kind: 'unknown' };
  }
  return { kind: 'unknown' };
}

module.exports = { callerSite, ROOT };
