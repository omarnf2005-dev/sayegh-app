'use strict';
// A return for an invoice older than 7 days (the owner's «2أ», 2026-12-31): GET /invoices?no= finds an invoice by its number within the
// role's longest period (a year; two months for a seller) with no from, as an exact match, under the same role and branch rules as the
// list. Empty is as absent, and a number that matches nothing gives an empty list, so there is no new refusal text.
// Needs DATABASE_URL only because test:pg asks it of every file (this one runs on SQLite).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

const DAY = 864e5;
let db, srv, base, O, Mg, Sl, n = 0;
const inv = {};
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function applied(token, type, payload, t = Date.now()) {
  const op_id = 'op-bn-' + (++n) + '-' + Math.random().toString(36).slice(2, 8);
  const res = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id, type, payload, t }] });
  assert.equal(res.s, 200, type);
  assert.equal(res.results[0].status, 'applied', type + ': ' + JSON.stringify(res.results[0]));
  return op_id;
}
const no = (op) => db.prepare('SELECT no FROM invoices WHERE id=?').get('inv-' + op).no;
const byNo = async (token, v) => call('GET', '/invoices?op=1&no=' + encodeURIComponent(v), token);

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const sid = (await call('POST', '/auth/register', null, { store_name: 'متجر الأرقام', name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
  const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: sid, name, password })).token;
  O = await login('مالك', 'password-1');
  await applied(O, 'price.set', { prices: { 18: 90000, 21: 100000, 24: 115000 } });
  await applied(O, 'branch.set', { id: 'b2', name: 'الكرادة' });
  assert.equal((await call('POST', '/users', O, { name: 'مدير', role: 'manager', password: 'password-2', branch_id: 'b2' })).s, 200);
  assert.equal((await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'password-3' })).s, 200);
  Mg = await login('مدير', 'password-2'); Sl = await login('بائع', 'password-3');
  const sell = async (token, key, days, branch) => {
    const id = 'bn-item-' + key;
    await applied(O, 'item.add', { item: { id, name: 'خاتم ' + key, w: 5, k: 21, origin: 'عراقي محلي', stamped: true } });
    if (branch) await applied(O, 'item.transfer', { item_id: id, to: branch });
    inv[key] = no(await applied(token, 'sale', { item_ids: [id], pay: 'cash', received: true }, Date.now() - days * DAY));
  };
  await sell(O, 'm30', 30); await sell(O, 'm400', 400); await sell(Mg, 'b30', 30, 'b2'); await sell(Sl, 's40', 40); await sell(Sl, 's90', 90);
});
after(() => srv.close());

test('the owner finds a sale by its number up to a year back, as one row like the list\'s, with its returns', async () => {
  assert.ok(!(await call('GET', '/invoices?op=1', O)).rows.some((r) => r.no === inv.m30), 'not in the default 7 days');
  const r = await byNo(O, inv.m30);
  assert.deepEqual(r.rows.map((x) => [x.no, x.type, typeof x.op_id, Array.isArray(x.returns)]), [[inv.m30, 'sale', 'string', true]]);
  assert.deepEqual((await byNo(O, '  ' + inv.m30 + '  ')).rows.map((x) => x.no), [inv.m30], 'trimmed');
  assert.deepEqual((await byNo(O, inv.b30)).rows.map((x) => x.no), [inv.b30], 'any branch for the owner');
  assert.deepEqual((await byNo(O, inv.m400)).rows, [], 'older than a year');
  assert.deepEqual((await byNo(O, 'S-9-2026-99999')).rows, [], 'a number that matches nothing');
  assert.deepEqual((await byNo(O, inv.m30.slice(0, -1))).rows, [], 'an exact match, not a prefix');
});

test('the same role rules: the manager their branch, the seller their own invoices in two months', async () => {
  assert.deepEqual((await byNo(Mg, inv.b30)).rows.map((x) => x.no), [inv.b30]);
  assert.deepEqual((await byNo(Mg, inv.m30)).rows, [], 'another branch');
  assert.ok((await byNo(Mg, inv.b30)).rows[0].lines.every((l) => !('cost' in l)), 'no cost for the manager, as in the list');
  assert.deepEqual((await byNo(Sl, inv.s40)).rows.map((x) => x.no), [inv.s40]);
  assert.deepEqual((await byNo(Sl, inv.s90)).rows, [], 'beyond the seller\'s two months');
  assert.deepEqual((await byNo(Sl, inv.m30)).rows, [], 'not the seller\'s invoice');
});

test('an empty no is as absent, and from still narrows', async () => {
  const plain = (await call('GET', '/invoices?op=1', O)).rows.map((x) => x.no);
  assert.deepEqual((await call('GET', '/invoices?op=1&no=', O)).rows.map((x) => x.no), plain);
  assert.deepEqual((await call('GET', '/invoices?op=1&no=%20', O)).rows.map((x) => x.no), plain);
  assert.deepEqual((await call('GET', '/invoices?op=1&from=' + (Date.now() - 7 * DAY) + '&no=' + encodeURIComponent(inv.m30), O)).rows, [], 'a from after the invoice');
});
