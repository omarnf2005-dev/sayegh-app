'use strict';
// M1.2b batch 4, PR 4.5: the store context in routes.js and analytics.js ((س1) in docs/migration-plan.md «الدفعة 4: PR plan»), on a
// real PostgreSQL 16 server through the PostgreSQL adapter, whose closed list no longer holds their per-store reads: any of them sent
// without a context would be refused (STORE_CONTEXT_MISSING). Separate from `npm test` (the 412 stay untouched). Needs
// DATABASE_URL. What it proves:
//  1. a request with an API key runs in the key's store context: /api/v1/prices, /inventory, /sales and /reports/daily answer 200;
//  2. the customer portal and the workshop portal find their row by token (cross-store, listed until 4.8), then run in its
//     store's context: the pages answer 200 and a status update of an unknown order answers 404;
//  3. archiveMonths reads each store's invoice months in that store's context and writes the archive;
//  4. the analytics functions (compute, answer, customerStats, evaluations) run in the context of the store they are given.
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
const R = require('../routes');
const A = require('../analytics');
const { withDb } = require('./lib/ops-pg.js');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const TOKEN = 'ab'.repeat(16);
async function call(handler, method, p, { headers = {}, body } = {}) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = { method, headers, async *[Symbol.asyncIterator]() { if (raw) yield raw; } };
  const res = { writeHead(s) { this.status = s; }, end(b) { this.body = b; } };
  assert.equal(await handler(req, res, new URL('http://local' + p)), true);
  let parsed; try { parsed = JSON.parse(res.body); } catch { parsed = res.body; }
  return { status: res.status, body: parsed };
}

test('an API key request runs in its store context: the /api/v1 reads answer 200 on PostgreSQL', async () => {
  await withDb(async ({ ha, sql }) => {
    await sql`INSERT INTO api_keys (id, store_id, name, prefix, key_hash, scopes, created_at) VALUES ('K1', 'S1', 'مفتاح', 'dk_', ${sha('dk_live_1')}, 'read,pos', 1)`;
    const pub = R.publicHandler(ha), headers = { 'x-api-key': 'dk_live_1' };
    for (const p of ['/api/v1/prices', '/api/v1/inventory', '/api/v1/sales', '/api/v1/reports/daily']) {
      const r = await call(pub, 'GET', p, { headers });
      assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.body)}`);
    }
    assert.equal((await call(pub, 'GET', '/api/v1/inventory', { headers })).body.items.length, 4);
  });
});

test('the customer and workshop portals find their row by token, then read their store in its context', async () => {
  await withDb(async ({ ha, sql }) => {
    await sql`INSERT INTO customers (id, store_id, name, token, created_at) VALUES ('C1', 'S1', 'زبون', ${TOKEN}, 1)`;
    await sql`UPDATE workshops SET token=${TOKEN} WHERE store_id='S1' AND id='W1'`;
    await sql`UPDATE items SET pub=1 WHERE store_id='S1' AND id='i1'`;
    const pub = R.publicHandler(ha);
    const c = await call(pub, 'GET', '/c/' + TOKEN);
    assert.equal(c.status, 200, String(c.body).slice(0, 200));
    assert.match(c.body, /قطعة i1/);
    const w = await call(pub, 'GET', '/w/' + TOKEN);
    assert.equal(w.status, 200, String(w.body).slice(0, 200));
    assert.equal((await call(pub, 'POST', `/w/${TOKEN}/status`, { body: { id: 'nope', status: 'ready' } })).status, 404);
  });
});

test('archiveMonths reads each store in its context and writes the archive of a closed month', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-archive-'));
  try {
    await withDb(async ({ ha, sql }) => {
      const t = Date.UTC(2026, 0, 15);
      await sql`INSERT INTO invoices (id, store_id, no, type, t, by, lines, total, pay, received) VALUES ('inv-a', 'S1', 'S-1', 'sale', ${t}, 'م', '[]', 0, 'cash', 1)`;
      await R.archiveMonths(ha, dir, Date.UTC(2026, 3, 1));
      assert.ok(fs.existsSync(path.join(dir, 'S1', '2026-01.json')));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('analytics runs in the context of the store it is given', async () => {
  await withDb(async ({ ha }) => {
    const c = await A.compute(ha, 'S1', {});
    assert.equal(typeof c, 'object');
    assert.ok(await A.answer(ha, 'S1', 'كم بعنا اليوم؟'));
    assert.ok(await A.customerStats(ha, 'S1'));
    assert.deepEqual(Object.keys(await A.evaluations(ha, 'S1')).sort(), ['suppliers', 'workshops']);
  });
});
