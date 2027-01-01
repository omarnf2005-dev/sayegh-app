'use strict';
// L8 (eng review 2027-01-01, owner's decision «2أ» and texts «أوافق» 2027-01-01): a scrap purchase whose gram price is above the
// store's scrap price (today's price of the carat × scrap_pct ÷ 100, rounded, the price the screen suggests) is warned about and
// confirmed on the device (web/src/app/sale.ts scrapAbove and scrapProblem, Exchange.tsx), and recorded by the server in the audit
// log as «تنبيه سعر الكسر». It is never refused: the seller may complete it. With no price for the carat there is no comparison.
// Server through the real HTTP server on SQLite; the device rule as a unit. Separate from the 412; part of test:pg.
if (!process.env.DATABASE_URL) { console.error('test:pg needs DATABASE_URL'); process.exit(1); }
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const S = require('../web/src/app/sale.ts');

async function server(fn) {
  const db = await dbjs.open(':memory:');
  const srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (m, p, tk, body) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(tk ? { authorization: 'Bearer ' + tk } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { s: r.status, ...(await r.json()) }; };
  try { await fn({ db, call }); } finally { await new Promise((r) => srv.close(r)); }
}
let n = 0;
const op = (type, payload) => ({ op_id: 'op-l8-' + String(++n).padStart(4, '0'), type, payload, t: Date.now() });

test('L8 server: above the store price the purchase goes through and the audit log says so; at or below it, or with no price, nothing', async () => {
  await server(async ({ db, call }) => {
    const reg = await call('POST', '/auth/register', null, { store_name: 'محل الكسر', name: 'المالك', password: 'password-1', password_confirm: 'password-1' });
    assert.equal(reg.s, 200, JSON.stringify(reg));
    const tk = (await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'المالك', password: 'password-1' })).token;
    const push = async (...ops) => (await call('POST', '/sync/push', tk, { device: 'd1', ops })).results;
    const alerts = () => db.prepare("SELECT det FROM audit WHERE store_id=? AND type='تنبيه سعر الكسر' ORDER BY t").all(reg.store_id).map((r) => r.det);
    // no price for 21 yet: no comparison
    let [r] = await push(op('scrap.buy', { w: 1, k: 21, price: 999999, received: true }));
    assert.equal(r.status, 'applied', JSON.stringify(r)); assert.deepEqual(alerts(), [], 'no price for the carat: no alert');
    [r] = await push(op('price.set', { prices: { 18: 98000, 21: 121000, 24: 138000 } }));
    assert.equal(r.status, 'applied', JSON.stringify(r));
    const store = Math.round(121000 * 93 / 100); // scrap_pct 93 by default: 112,530
    [r] = await push(op('scrap.buy', { w: 2, k: 21, price: store, received: true }));
    assert.equal(r.status, 'applied'); assert.deepEqual(alerts(), [], 'at the store price: no alert');
    [r] = await push(op('scrap.buy', { w: 2, k: 21, price: store - 1000, received: true }));
    assert.equal(r.status, 'applied'); assert.deepEqual(alerts(), [], 'below it: no alert');
    [r] = await push(op('scrap.buy', { w: 2.5, k: 21, price: store + 1, received: true }));
    assert.equal(r.status, 'applied', 'above it: the purchase is never refused');
    assert.deepEqual(alerts(), [`شراء كسر فوق سعر المحل · ${r.invoice_no} · 2.5غ عيار 21 · ${store + 1} للغرام وسعر المحل ${store}`]);
    [r] = await push(op('settings.set', { scrap_pct: 80 }), op('scrap.buy', { w: 1, k: 21, price: store, received: true }));
    assert.equal(alerts().length, 2, 'the store percentage is read at purchase time: 93% of today is now above 80%');
  });
});

test('L8 device: the warning and its confirm, after the report-limit confirm; a new price or carat asks again on the screen', () => {
  const s = { st: { scrap_pct: 92, aml_usd: 5000, usd_rate: 1300 }, prices: { 21: 121000 } };
  const store = Math.round(121000 * 92 / 100), base = { w: 1, k: 21, cn: '', ci: '' };
  assert.equal(S.scrapAbove(s, { k: 21, price: store }), 0, 'at the suggested price: nothing');
  assert.equal(S.scrapAbove(s, { k: 21, price: store + 1 }), store, 'above it: the store price, for the warning');
  assert.equal(S.scrapAbove({ st: {}, prices: {} }, { k: 21, price: 1e6 }), 0, 'no price for the carat: nothing');
  assert.equal(S.scrapProblem(s, { ...base, price: store + 1 }), 'أكّد شراء الكسر بسعر أعلى من سعر المحل أولاً');
  assert.equal(S.scrapProblem(s, { ...base, price: store + 1, pw: true }), null, 'confirmed: the seller completes it');
  assert.equal(S.scrapProblem(s, { ...base, price: store }), null);
  const big = { ...base, w: 100, price: store + 1 }; // above the report limit as well: that confirm comes first
  assert.equal(S.scrapProblem(s, big), S.AML_CONFIRM);
  assert.equal(S.scrapProblem(s, { ...big, aw: true }), S.SCRAP_PRICE_CONFIRM);
  assert.equal(S.scrapProblem(s, { ...big, aw: true, pw: true }), null);
});
