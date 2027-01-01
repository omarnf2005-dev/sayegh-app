'use strict';
// H1 (eng-review 2027-01-01; the 72 hours are the owner's decision of 2027-01-01, «1أ»). op.t had no lower bound: a sale sent with a
// time 380 days back was priced at that day's price (947,000 instead of 1,402,000 in the review) and numbered in a closed year
// (S-1-2025-00001). In production (NODE_ENV=production) the server now refuses any op older than 72 hours when it arrives, with
// OP_TOO_OLD and a message naming the hours; OFFLINE_MAX_HOURS sets it in any environment, and 0 turns it off. Without either, outside
// production, there is no bound, because the 412 tests and the golden datasets build their history with old times.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

const H = 3600e3;
let srv;
let base;
let T;
let n = 0;
const saved = { OFFLINE_MAX_HOURS: process.env.OFFLINE_MAX_HOURS, NODE_ENV: process.env.NODE_ENV };
const op = (type, payload, t) => ({ op_id: 'op-ow-' + crypto.randomUUID(), type, payload, t });
async function call(method, path, token, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
const push = async (...ops) => { const r = await call('POST', '/sync/push', T, { device: 'd', ops }); assert.equal(r.s, 200); return r.results; };
const item = async () => { const id = 'item-ow-' + String(++n).padStart(4, '0'); const [r] = await push(op('item.add', { item: { id, name: 'خاتم', w: 10, k: 21, origin: 'عراقي محلي', stamped: true } }, Date.now())); assert.equal(r.status, 'applied'); return id; };
const sale = async (t) => (await push(op('sale', { item_ids: [await item()], pay: 'cash', received: true }, t)))[0];

before(async () => {
  delete process.env.OFFLINE_MAX_HOURS;
  const db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const pw = 'offline-pass-0001';
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الأوفلاين', name: 'المالك', password: pw, password_confirm: pw, accept_legal: true });
  T = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'المالك', password: pw })).token;
  const [p] = await push(op('price.set', { prices: { 18: 80000, 21: 90000, 24: 100000 } }, Date.now() - 400 * 24 * H));
  assert.equal(p.status, 'applied', 'no bound outside production without the variable: the history can be built');
});
after(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  srv.close();
});

test('H1: with OFFLINE_MAX_HOURS=72 a sale older than 72 hours is refused, with the hours in the message; one inside the window is applied', async () => {
  process.env.OFFLINE_MAX_HOURS = '72';
  const old = await sale(Date.now() - 73 * H);
  assert.deepEqual([old.status, old.code, old.key], ['rejected', 'OP_TOO_OLD', 'ops.op_too_old']);
  assert.match(old.message, /72/);
  const year = await sale(Date.now() - 380 * 24 * H);
  assert.equal(year.code, 'OP_TOO_OLD', 'a sale dated into an earlier year is refused, not numbered in it');
  const ok = await sale(Date.now() - 71 * H);
  assert.equal(ok.status, 'applied');
  const [p] = await push(op('price.set', { prices: { 18: 1, 21: 1, 24: 1 } }, Date.now() - 100 * H));
  assert.equal(p.code, 'OP_TOO_OLD', 'a backdated price too');
});

test('H1: in production the bound is 72 hours by default; OFFLINE_MAX_HOURS=0 turns it off', async () => {
  delete process.env.OFFLINE_MAX_HOURS;
  process.env.NODE_ENV = 'production';
  try {
    assert.equal((await sale(Date.now() - 73 * H)).code, 'OP_TOO_OLD');
    process.env.OFFLINE_MAX_HOURS = '0';
    assert.equal((await sale(Date.now() - 73 * H)).status, 'applied');
  } finally { if (saved.NODE_ENV === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved.NODE_ENV; delete process.env.OFFLINE_MAX_HOURS; }
});
