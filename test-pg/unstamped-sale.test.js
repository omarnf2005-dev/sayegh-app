'use strict';
// The owner's explicit approval (2026-12-24): an unstamped piece is sold after a warning and the seller's confirmation, and the sale is
// logged as attempt.log of kind «unstamped». The server's sale is unchanged: it never refused an unstamped piece and still does not. On an
// in-memory SQLite database through the real /sync/push path (no PostgreSQL needed):
//  1. attempt.log «unstamped» is applied for the owner and the seller, and written to the audit log as «تنبيه وسم», not as a blocked attempt;
//  2. the accountant cannot log it, as any attempt;
//  3. the sale of an unstamped piece is applied as before, with the stamping fee.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

let db, srv, base, O, Sl, Ac;
let n = 0;
async function call(method, path, token, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function applied(token, type, payload) {
  const op_id = `op-uns-${++n}-${Math.random().toString(36).slice(2, 8)}`;
  const res = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id, type, payload, t: Date.now() }] });
  assert.equal(res.s, 200, type);
  assert.equal(res.results[0].status, 'applied', `${type}: ${JSON.stringify(res.results[0])}`);
  return op_id;
}
const item = (id) => ({ item: { id, name: 'خاتم ' + id, w: 5, k: 21, origin: 'عراقي محلي', stamped: true } });

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر الوسم', name: 'مالك', password: 'password-1', password_confirm: 'password-1' });
  O = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' })).token;
  await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'password-2' });
  Sl = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'بائع', password: 'password-2' })).token;
  await call('POST', '/users', O, { name: 'محاسب', role: 'accountant', password: 'password-3' });
  Ac = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'محاسب', password: 'password-3' })).token;
  await applied(O, 'price.set', { prices: { 18: 90000, 21: 100000, 24: 115000 } });
});
after(async () => { await new Promise((r) => srv.close(r)); });


test('attempt.log «unstamped» is an audit line «تنبيه وسم», for the owner and the seller', async () => {
  await applied(O, 'attempt.log', { kind: 'unstamped', detail: 'خاتم · 486,000 د.ع · بيعت رغم أنها غير موسومة' });
  await applied(Sl, 'attempt.log', { kind: 'unstamped', detail: 'حلق · 1 د.ع' });
  const au = (await call('GET', '/audit?type=' + encodeURIComponent('تنبيه وسم'), O)).rows;
  assert.deepEqual(au.map((a) => a.det).sort(), ['بيع قطعة غير موسومة · حلق · 1 د.ع', 'بيع قطعة غير موسومة · خاتم · 486,000 د.ع · بيعت رغم أنها غير موسومة'].sort());
  assert.ok(!(await call('GET', '/reports/attempts', O)).rows.some((r) => /غير موسومة/.test(r.det)), 'not a blocked attempt');
});
test('the accountant cannot log it', async () => {
  const res = await call('POST', '/sync/push', Ac, { device: 'd', ops: [{ op_id: 'op-uns-acc-1', type: 'attempt.log', payload: { kind: 'unstamped', detail: 'x' }, t: Date.now() }] });
  assert.equal(res.results[0].code, 'FORBIDDEN');
});
test('the sale of an unstamped piece is applied as before, with the stamping fee', async () => {
  await applied(O, 'item.add', { item: { id: 'uns-item-1', name: 'دبلة', w: 3, k: 21, origin: 'عراقي محلي', stamped: false } });
  await applied(O, 'sale', { item_ids: ['uns-item-1'], pay: 'cash', received: true });
  const v = (await call('GET', '/invoices?op=1', O)).rows.find((r) => r.lines.some((l) => l.item.id === 'uns-item-1'));
  assert.deepEqual([v.lines[0].item.stamped, v.lines[0].stamp > 0], [false, true]);
});
