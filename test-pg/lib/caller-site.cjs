'use strict';
// TEST-ONLY (M1.2b batch 4; moved here from lib/db/store-context.ts by PR 4.10, which took the stack capture out of production):
// where a call came from, read from a stack. Used by the context-audit recorder (test-pg/context-audit/) over the 412 on SQLite and
// by the bridge (test-pg/bridge/who.cjs) to tell a test's own statements from production code. Never imported by production code.
//   { kind: 'production', file, line }  the deepest frame outside lib/ infrastructure, node_modules and the transparent test wrappers
//                                       is a *.js file at the root of the repository or under bin/, or a module under lib/domain/, lib/auth/ or lib/api/;
//   { kind: 'test' }                    that frame is test*.js at the root, or under test-pg/, e2e/ or golden/;
//   { kind: 'unknown' }                 anything else (no frame of the repository at all, or another directory).
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const TEST = ['test-pg', 'e2e', 'golden'];
// wrappers around the client that tests put between production code and the adapter: a frame there is not the caller
const TRANSPARENT = ['test-pg/lib', 'test-pg/lock-audit', 'test-pg/context-audit'];

const under = (rel, dirs) => dirs.some((d) => rel === d || rel.startsWith(d + '/'));
// M1.4.0 (docs/migration-plan.md, M1.4): the domain modules move from the root to lib/domain/ one by one, so lib/domain/ is production
// code like the root *.js; the rest of lib/ (lib/db: adapters, context, lock, cross-store, migrations) stays infrastructure, transparent.
// M1.5.0 (docs/migration-plan.md, M1.5): google.js, the TOTP and password code of users.js and the session token of server.js move to
// lib/auth/, which is production code too (before any move, so no guard goes silent on them).
// M1.6.0 (docs/migration-plan.md, M1.6): the routes of server.js and routes.js, the public handler and the console handler move to
// lib/api/, which is production code too, again before any move.
const PRODUCTION_LIB = ['lib/domain', 'lib/auth', 'lib/api'];
/** A repository-relative path (forward slashes) that is a production source file: root *.js, bin/**.js, lib/domain/**, lib/auth/** and lib/api/** (.ts, .js). */
const isProductionFile = (rel) => /^test\d*\.js$/.test(rel) ? false
  : under(rel, PRODUCTION_LIB) ? /\.(ts|js)$/.test(rel)
    : (!rel.includes('/') || rel.startsWith('bin/')) && rel.endsWith('.js');
/** lib/ outside lib/domain/, lib/auth/ and lib/api/: infrastructure frames, skipped. */
const isLibInfra = (rel) => rel.startsWith('lib/') && !under(rel, PRODUCTION_LIB);

function callerSite(stack = new Error().stack || '', root = ROOT) {
  for (const raw of stack.split('\n').slice(1)) {
    const m = raw.trim().match(/\(?((?:file:\/\/)?\/[^():]+):(\d+):\d+\)?$/);
    if (!m) continue;
    const rel = path.relative(root, (m[1] || '').replace(/^file:\/\//, '')).split(path.sep).join('/');
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (rel.startsWith('node_modules/') || isLibInfra(rel) || under(rel, TRANSPARENT)) continue;
    if (/^test\d*\.js$/.test(rel) || under(rel, TEST)) return { kind: 'test' };
    if (isProductionFile(rel)) return { kind: 'production', file: rel, line: Number(m[2]) };
    return { kind: 'unknown' };
  }
  return { kind: 'unknown' };
}

module.exports = { callerSite, isProductionFile, isLibInfra, PRODUCTION_LIB, ROOT };
