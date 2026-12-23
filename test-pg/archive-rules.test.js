'use strict';
// Behavioural tests of the monthly archive (lib/domain/archive.ts since M1.4.8; routes.js re-exports it) that no test pinned, found by
// the mutations of M1.4.8 (docs/migration-plan.md, M1.4). Three mutations survived the 412 and a full test:pg run, on the moved file
// and on routes.js of main alike: gaps that were there before the move. Each test below kills one:
//  1. readArchive reports a file changed after it was archived as not intact (intact is not always true);
//  2. readArchive accepts only a month written YYYY-MM: a month like '../S2/2026-03' would read another store's archive, so it is
//     refused (null) even when that file exists; a well-formed month of the caller's own store is read;
//  3. an archive lists its invoices by time, then by number: an invoice numbered after another but dated before it comes first.
// Tests 1 and 2 touch files only. Test 3 runs on SQLite (db.js, in memory) and on PostgreSQL 16 (the migrated baseline, the
// application's adapter). Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay
// untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbjs = require('../db.js');
const routes = require('../routes');
const { withDb } = require('./lib/ops-pg.js');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const MAR = Date.UTC(2026, 2, 10), MAY = Date.UTC(2026, 4, 1);

/** Writes an archive file and its SHA-256 the way archiveMonths does. */
function writeArchive(dir, store, month, data) {
  const f = path.join(dir, store, month + '.json'), body = JSON.stringify(data);
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); fs.writeFileSync(f + '.sha256', sha(body));
  return f;
}
async function inTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-rules-'));
  try { await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('readArchive: a file changed after it was archived is not intact; the file as written is', async () => {
  await inTmp(async (dir) => {
    const f = writeArchive(dir, 'S1', '2026-03', { store: 'S1', month: '2026-03', invoices: [{ no: '1', total: 1000 }] });
    assert.equal(routes.readArchive(dir, 'S1', '2026-03').intact, true);
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('1000', '9000'));
    const r = routes.readArchive(dir, 'S1', '2026-03');
    assert.equal(r.intact, false, 'a changed total must not read as intact');
    assert.equal(r.data.invoices[0].total, 9000, 'the changed file is what was read');
  });
});

test("readArchive: only a month written YYYY-MM is read; '../S2/2026-03' does not reach another store's archive", async () => {
  await inTmp(async (dir) => {
    writeArchive(dir, 'S1', '2026-03', { store: 'S1', month: '2026-03' });
    writeArchive(dir, 'S2', '2026-03', { store: 'S2', month: '2026-03' });
    assert.equal(routes.readArchive(dir, 'S1', '2026-03').data.store, 'S1', 'the caller reads its own month');
    for (const m of ['../S2/2026-03', '..\\S2\\2026-03', '2026-3', '2026-03x', ' 2026-03', '']) assert.equal(routes.readArchive(dir, 'S1', m), null, JSON.stringify(m));
  });
});

/** Two invoices of store S1 in March: number 1 dated later, number 2 dated earlier. */
const INVOICES = [
  ['inv-1', '1', MAR + 3600e3],
  ['inv-2', '2', MAR],
];
async function checkOrder(h, dir) {
  const made = await routes.archiveMonths(h, dir, MAY, 'S1');
  assert.deepEqual(made.map((x) => path.relative(dir, x)), [path.join('S1', '2026-03.json')]);
  const data = JSON.parse(fs.readFileSync(made[0], 'utf8'));
  assert.deepEqual(data.invoices.map((i) => i.no), ['2', '1'], 'by time first, then by number');
}

test('SQLite: an archive lists its invoices by time, then by number', async () => {
  const db = await dbjs.open(':memory:');
  db.prepare("INSERT INTO stores(id,name,created_at) VALUES('S1','محل 1',1)").run();
  for (const [id, no, t] of INVOICES) db.prepare("INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received) VALUES(?,'S1',?,'sale',?,'المالك','[]',1000,'cash',1)").run(id, no, t);
  await inTmp((dir) => checkOrder(db, dir));
});

test('PostgreSQL: an archive lists its invoices by time, then by number', async () => {
  await withDb(async ({ ha, sql }) => {
    for (const [id, no, t] of INVOICES) await sql`INSERT INTO invoices (id, store_id, no, type, t, "by", lines, total, pay, received) VALUES (${id}, 'S1', ${no}, 'sale', ${t}, 'المالك', '[]', 1000, 'cash', 1)`;
    await inTmp((dir) => checkOrder(ha, dir));
  }, { items: [] });
});
