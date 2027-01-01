'use strict';
// M1.6.0 (docs/migration-plan.md «M1.6: PR plan»): the route table of the live server, against test-pg/fixtures/routes.json.
// It is read by probing the running server (test-pg/lib/route-table.cjs): for every route registered in the sources, its answer
// without a token, the roles it refuses with 403 FORBIDDEN, and its body size limit; for /admin/api, the roles of every route and the
// body limit; for the public handler, the answer with no key, a read key and a pos key, and its body limit; and the two portals.
// So a move of the routes (M1.6.1 to M1.6.9) that adds, drops or changes a route, a role, an open route or a body limit fails here.
// The fixture is written only on purpose: UPDATE_ROUTES=1 node --test test-pg/routes-table.test.js, then review git diff.
// No database server is needed (SQLite in memory): run with test:pg (separate from the 412).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildTable } = require('./lib/route-table.cjs');

const FIXTURE = path.join(__dirname, 'fixtures', 'routes.json');

test('the live route table is the recorded one (store routes, /admin/api, public handler, portals)', async () => {
  const table = await buildTable();
  // P8a.1: the sub column (each store route's subscription rule) is declared, not probed here; test-pg/authz-matrix.test.js holds it
  // against the live server. So it is kept on update and left out of this comparison
  const strip = (t) => ({ ...t, store: t.store.map(({ sub, ...r }) => r) });
  if (process.env.UPDATE_ROUTES === '1') {
    const old = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')), subOf = new Map(old.store.map((r) => [r.method + ' ' + r.path, r.sub]));
    fs.writeFileSync(FIXTURE, JSON.stringify({ ...table, store: table.store.map((r) => (subOf.get(r.method + ' ' + r.path) !== undefined ? { ...r, sub: subOf.get(r.method + ' ' + r.path) } : r)) }, null, 2) + '\n');
  }
  const want = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  assert.deepEqual(table, strip(want));
});

test('the table is not empty by accident: every source of routes was read', async () => {
  const want = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  assert.equal(want.store.length, 80, 'store routes of server.js (40) and routes.js (21), POST /auth/google/unlink (H3), POST /auth/logout (L2), GET and POST /store-logo (L.1), GET /labels (M3.4c.0), the six of the subscription page (P3-S.2), GET /export/data (P3-S.3), the three of the platform messages (P4-S.2), and GET /invoice-info (INV.1), GET /returns (INV.4b), GET /reports/register (INV.8), and GET /ready (L13)');
  assert.equal(want.admin.length, 63, 'routes of /admin/api (the four of the coupons since C.1, the eight of the platform messages since P4-S.2, the eleven of the analytics and the snapshot correction since P5-S2.4, the four of the backups since BK.2, BK.3 and BK.5, and the database size since M1)');
  assert.equal(want.public.length, 6, 'paths of the public handler');
  assert.deepEqual([...new Set(want.store.filter((r) => r.method === 'POST').map((r) => r.bodyLimit))].sort((x, y) => x - y), [65536, 140000, 2e6, 3.2e6]); // L.1: 140 KB for /store-logo (one logo of 100 KB in base64). P8a.2: 64 KB إلا المزامنة (2 MB) وإثبات الدفع (3.2 MB)
  assert.deepEqual(want.adminBody, { at: 401, above: 413 }, '/admin/api reads 1e6 bytes at most');
  assert.deepEqual(want.publicBody, { at: 200, above: 400 }, '/pos/webhook reads 1e5 characters at most');
});
