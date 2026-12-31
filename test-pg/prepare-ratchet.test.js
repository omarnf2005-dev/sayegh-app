'use strict';
// M1.2b step 3a, PR 1: ratchet over the raw SYNCHRONOUS handle calls of production code (`.prepare(`, `.exec(`, `.transaction(`).
// 3a converts them file by file to the async DbClient (clientOf(db)); every PR must LOWER its rows below and say so, so the number
// can only go down: the comparison is exact equality, a higher number fails (a new raw call) and a lower number fails too (a
// conversion that was not written down here). No database needed (like bridge-scan.test.js); the scanner is test-pg/lib/raw-call-scan.js.
// 3a PR 9 (the close-out) tightened the table to db.js boot and the SQLite adapter lib/db/adapters/sqlite.ts only; the whole file
// goes away together with SQLite.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scanProduction, scanSource } = require('./lib/raw-call-scan.js');

// The ONLY production files allowed to hold raw calls (3a is complete: every other production file must have 0 of each).
// db.js: boot code on the raw DatabaseSync (migrate, addCols, open: DDL, PRAGMA and ALTER TABLE have no DbClient equivalent) and the
// two pass-through members of the handle open() returns ({ prepare, exec }, which clientOf(db) wraps); its dead `transaction`
// wrapper had 0 callers and was deleted in 3a PR 9 (exec 17 -> 14, transaction 1 -> 0). Deleted with SQLite.
// lib/db/adapters/sqlite.ts is the SQLite adapter itself (it calls the handle by definition); not counted in the 203 of the plan.
// It stays until SQLite is removed.
const EXPECTED = {
  'db.js': { prepare: 6, exec: 20, transaction: 0 }, // BM.2: widenRoles (2 prepare, 5 exec), the one-time rebuild of users on SQLite; BK.5: PRAGMA trusted_schema=OFF in openReadOnly (1 exec)
  'lib/db/adapters/sqlite.ts': { prepare: 5, exec: 5, transaction: 0 },
};
const ZERO = { prepare: 0, exec: 0, transaction: 0 };

// RegExp.exec hits that are NOT database calls and are therefore not counted (rules in raw-call-scan.js). [file, reason, receiver, count].
const EXCLUDED = [
  ['lib/api/admin.ts', 'regex-named receiver', 're', 1], //                     r.re.exec(sub) in the admin router (M1.4.9: moved from admin.js)
  ['lib/auth/google.ts', 'regex literal', null, 1], // M1.5.1: from google.js //                                        /max-age=(\d+)/.exec(cache-control)
  ['lib/db/adapters/postgres.ts', 'receiver declared as a regex literal', 'DOLLAR_TAG', 1],
  ['lib/db/migrate.ts', 'receiver declared as a regex literal', 'FILE_RE', 1],
  ['lib/domain/prices.ts', 'regex literal', null, 1], //                             karat key parser (M1.4.6: moved from prices.js)
  ['lib/api/public.ts', 'regex literal', null, 3], //                                        /c/<token>, /w/<token> and /r/<code> (L.13.3) paths
];

test('prepare ratchet: raw synchronous handle calls per production file equal the written table (lower it when a file is converted)', () => {
  const scan = scanProduction();
  const problems = [];
  for (const file of Object.keys(EXPECTED)) if (!(file in scan)) problems.push(`${file}: listed in the table but not a production file (renamed or deleted: update the table)`);
  let prepare = 0;
  for (const [file, got] of Object.entries(scan)) {
    const want = EXPECTED[file] || ZERO;
    for (const kind of ['prepare', 'exec', 'transaction']) {
      if (got[kind] !== want[kind]) problems.push(`${file}: ${kind} is ${got[kind]}, the table says ${want[kind]}${got[kind] < want[kind] ? ' (converted? write the new number in the table)' : ' (a new raw call: use clientOf(db) instead)'}`);
    }
    prepare += got.prepare;
  }
  assert.deepEqual(problems, [], 'raw-call ratchet');
  const holders = Object.entries(scan).filter(([, r]) => r.prepare || r.exec || r.transaction).map(([f]) => f).sort();
  assert.deepEqual(holders, Object.keys(EXPECTED).sort(), 'only db.js boot and the SQLite adapter may hold raw calls');
  // Floor 9 = db.js boot (4) + the SQLite adapter (5): the raw calls that stay until SQLite is removed (3a PR 9 keeps only these).
  // It was 100 while admin.js still had raw calls; 3a PR 6b brought the total to 81 (db.js 4, sqlite.ts 5, routes.js 51, server.js 21).
  assert.ok(prepare >= 9, `not vacuous (${prepare} .prepare( calls found)`);
});

test('prepare ratchet: the RegExp.exec hits that are not counted are exactly the documented ones', () => {
  const got = [];
  for (const [file, r] of Object.entries(scanProduction())) {
    const by = new Map();
    for (const e of r.excluded) { const k = `${e.reason}|${e.reason === 'regex literal' ? '' : e.receiver}`; by.set(k, (by.get(k) || 0) + 1); }
    for (const [k, n] of by) { const [reason, receiver] = k.split('|'); got.push([file, reason, receiver || null, n]); }
  }
  const key = (x) => JSON.stringify(x);
  assert.deepEqual(got.map(key).sort(), EXCLUDED.map(key).sort());
});

test('prepare ratchet: the scanner counts code only (comments, strings, template text and regex literals are ignored)', () => {
  const c = (src) => { const r = scanSource(src); return [r.prepare, r.exec, r.transaction, r.excluded.length]; };
  assert.deepEqual(c("const r = db.prepare('SELECT 1').get();"), [1, 0, 0, 0], 'a db.prepare( site is counted');
  assert.deepEqual(c("x?.prepare(sql).all(); raw.exec('BEGIN'); conn.exec(sql);"), [1, 2, 0, 0], 'optional chaining and any non-regex receiver of exec are counted');
  assert.deepEqual(c('const m = /^a(\\d+)$/i.exec(k);'), [0, 0, 0, 1], 'RegExp.exec on a regex literal is not counted');
  assert.deepEqual(c('const FILE_RE = /^\\d+-x\\.sql$/;\nconst m = FILE_RE.exec(f);'), [0, 0, 0, 1], 'RegExp.exec on a name declared as a regex literal is not counted');
  assert.deepEqual(c('const ok = r.re.exec(p);'), [0, 0, 0, 1], 'RegExp.exec on a regex-named receiver is not counted');
  assert.deepEqual(c("const s = 'db.prepare(x)'; const t = \"raw.exec('x')\"; const u = `db.prepare(${1})`;"), [0, 0, 0, 0], 'a string or template text that mentions prepare( is not counted');
  assert.deepEqual(c('// db.prepare(x)\n/* raw.exec(y) */\nconst z = 1;'), [0, 0, 0, 0], 'comments are not counted');
  assert.deepEqual(c("const v = `rows: ${db.prepare('SELECT 1').get().x}`;"), [1, 0, 0, 0], 'code inside ${...} of a template is counted');
  assert.deepEqual(c('const a = b / 2; db.prepare(x); const c2 = d / 3;'), [1, 0, 0, 0], 'a division is not read as a regex that swallows code');
  assert.deepEqual(c('const w = db.transaction(fn);\nconst h = { transaction: (fn) => fn };'), [0, 0, 2, 0], 'a .transaction( call and a transaction: definition are counted');
});
