'use strict';
// اختبارات مصدر الأسعار التلقائي IQWealth بخادم وهمي (بلا اتصال حقيقي بالإنترنت)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { open } = require('./db');
const { createApp } = require('./server');
const P = require('./prices');

let srv, mock, base, db, owner, seller, store, hits = 0, mode = 'ok', body, lastAuth;
const id = () => crypto.randomUUID();
const KEY = 'iqw_TESTKEY1234567890';
const GOOD = { gold: { karat_24: { gram: 120000, mithqal: 600000 }, karat_22: { gram: 110000, mithqal: 550000 }, karat_21: { gram: 105000, mithqal: 525000 }, karat_18: { gram: 90000, mithqal: 450000 }, ounce: 2400000, yesterday: {} }, timestamp: '2026-11-14T10:30:00Z' };
const call = async (method, p, token, b) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, ...(await r.json()) }; };
const push = (tok, ops) => call('POST', '/sync/push', tok, { device: 'd', ops });
const op = (type, payload, t) => ({ op_id: id(), type, payload, t: t || Date.now() });
const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: store, name, password })).token;
const prices = () => Object.fromEntries([18, 21, 22, 24].map((k) => [k, (db.prepare('SELECT price FROM price_history WHERE store_id=? AND k=? ORDER BY t DESC,id DESC LIMIT 1').get(store, k) || {}).price]));
const stRow = () => db.prepare('SELECT * FROM stores WHERE id=?').get(store);
const auditN = (type, like) => db.prepare('SELECT COUNT(*) c FROM audit WHERE store_id=? AND type=? AND det LIKE ?').get(store, type, like).c;

before(async () => {
  delete process.env.DATA_KEY; delete process.env.JWT_SECRET;
  mock = http.createServer((req, res) => {
    hits++; lastAuth = req.headers.authorization;
    if (lastAuth !== 'Bearer ' + KEY) { res.writeHead(401); return res.end('{}'); }
    if (mode === 'down') { res.writeHead(500); return res.end('{}'); }
    if (mode === 'limit') { res.writeHead(429); return res.end('{}'); }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body || GOOD));
  });
  await new Promise((r) => mock.listen(0, r)); process.env.IQW_BASE = `http://localhost:${mock.address().port}/api/v1`;
  db = await open(':memory:'); srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r)); base = 'http://localhost:' + srv.address().port;
  store = (await call('POST', '/auth/register', null, { store_name: 'متجر الأسعار', name: 'المالك', password: 'owner-pass-1' })).store_id;
  owner = await login('المالك', 'owner-pass-1');
  await call('POST', '/users', owner, { name: 'علي', role: 'seller', password: 'seller-pass-1' }); seller = await login('علي', 'seller-pass-1');
  await push(owner, [op('price.set', { prices: { 18: 89000, 21: 104000, 24: 119000, 22: 109000 } })]);
});
after(() => { srv.close(); mock.close(); });

test('القارئ المرن: صيغ متعددة للاستجابة وتحقق منطقي', () => {
  assert.deepEqual(P.parseGold(GOOD).prices, { 24: 120000, 22: 110000, 21: 105000, 18: 90000 });
  assert.deepEqual(P.parseGold({ data: { gold: [{ karat: 24, gram: '120,000' }, { karat: '21', per_gram: 105000 }, { karat: 18, price: 90000 }] } }).prices, { 24: 120000, 21: 105000, 18: 90000 });
  assert.deepEqual(P.parseGold({ 24: 120000, '21k': 105000, K18: 90000, ounce: 5 }).prices, { 24: 120000, 21: 105000, 18: 90000 });
  assert.equal(P.parseGold({ gold: { karat_2400000: 5 } }).prices[24], undefined, 'no partial key match');
  assert.equal(P.validate({ 24: 120000, 21: 105000, 18: 90000 }), null);
  assert.match(P.validate({ 24: 120000, 21: 105000 }), /عيار 18/);
  assert.match(P.validate({ 24: 100000, 22: 110000, 21: 90000, 18: 80000 }), /ترتيب/);
});

test('الحفظ: يتطلب سراً للتشفير، مفتاحاً، وإقراراً بشروط الاستخدام؛ للمالك فقط', async () => {
  assert.equal((await call('POST', '/prices/source', seller, { source: 'iqwealth' })).s, 403);
  assert.equal((await call('POST', '/prices/source', owner, { source: 'iqwealth' })).s, 400, 'no key');
  const r = await call('POST', '/prices/source', owner, { source: 'manual', api_key: KEY }); assert.equal(r.error, 'NO_SECRET', 'refuses to store a key without an encryption secret');
  process.env.DATA_KEY = 'unit-test-data-key-123456';
  assert.equal((await call('POST', '/prices/source', owner, { source: 'manual', api_key: 'x' })).s, 400, 'bad key format');
  assert.equal((await call('POST', '/prices/source', owner, { source: 'manual', api_key: KEY, interval: 5 })).s, 400, 'interval below 20 minutes');
  assert.equal((await call('POST', '/prices/source', owner, { source: 'manual', api_key: KEY })).ok, true);
  assert.equal((await call('POST', '/prices/source', owner, { source: 'iqwealth' })).s, 400, 'acknowledgement required');
  assert.equal((await call('POST', '/prices/source', owner, { source: 'iqwealth', license: true, review: false })).ok, true);
  const raw = stRow().iqw_key; assert.ok(raw.startsWith('v2:' + require('./lib/auth/keys.ts').currentKid('iqwealth-key') + ':') && !raw.includes(KEY), 'key encrypted at rest'); // M1.5.7 (SEC-1): v2:<kid>: (موافقة المالك الصريحة 2026-12-23)
  const state = await call('GET', '/state', owner), js = JSON.stringify(state);
  assert.equal(state.store.iqw_has_key, true); assert.equal(state.store.price_source, 'iqwealth'); assert.ok(!js.includes(KEY) && !js.includes(raw), 'key never returned to clients');
  assert.equal(P.dec(raw), KEY);
});

test('اختبار الاتصال: يعرض ما استُلم فعلاً وكيف فُسِّر، ولا يسرّب المفتاح', async () => {
  assert.equal((await call('POST', '/prices/test', seller, {})).s, 403);
  const t = await call('POST', '/prices/test', owner, {}); assert.equal(t.ok, true);
  assert.deepEqual(t.parsed.prices, { 24: 120000, 22: 110000, 21: 105000, 18: 90000 }); assert.deepEqual(t.parsed.mithqal[24], 600000);
  assert.ok(t.top_level_keys.includes('gold') && t.matched_keys.includes('karat_24') && t.preview.includes('karat_21')); assert.equal(lastAuth, 'Bearer ' + KEY);
  assert.ok(!JSON.stringify(t).includes(KEY));
  const bad = await call('POST', '/prices/test', owner, { api_key: 'iqw_WRONGKEY0000' }); assert.equal(bad.ok, false); assert.match(bad.message, /مرفوض/);
  body = { gold: { karat_24: 'n/a' } }; const odd = await call('POST', '/prices/test', owner, {}); assert.equal(odd.ok, false); assert.deepEqual(odd.top_level_keys, ['gold']); body = null;
});

test('الجلب: يطبّق الأسعار بمصدر api ويسجّل التدقيق، ولا يكرّر دون تغيير، ويجدّد بعد 6 ساعات', async () => {
  const r = await call('POST', '/prices/sync-now', owner, {}); assert.equal(r.ok, true); assert.equal(r.applied, true);
  assert.deepEqual(prices(), { 18: 90000, 21: 105000, 22: 110000, 24: 120000 });
  assert.equal(db.prepare("SELECT COUNT(*) c FROM price_history WHERE store_id=? AND source='api'").get(store).c, 4);
  assert.equal((await call('GET', '/prices/history?days=1', seller)).rows[0].source, 'api');
  assert.ok(db.prepare("SELECT COUNT(*) c FROM audit WHERE store_id=? AND type='تحديث سعر' AND user LIKE 'IQWealth%'").get(store).c >= 1);
  const rows = () => db.prepare('SELECT COUNT(*) c FROM price_history WHERE store_id=?').get(store).c, n0 = rows();
  const r2 = await P.syncStore(db, store, { force: true }); assert.equal(r2.ok, true); assert.equal(r2.applied, false); assert.equal(rows(), n0, 'unchanged prices are not re-inserted');
  const r3 = await P.syncStore(db, store, { force: true, now: Date.now() + 7 * 3600e3 }); assert.equal(r3.applied, true, 'refreshes stale timestamp so the app does not warn all day');
  const h = hits; assert.equal((await P.syncStore(db, store, {})).skipped, 'interval'); assert.equal(hits, h, 'no request inside the interval');
});

test('الفشل يُبقي آخر سعر، ويُسجَّل مرة واحدة، ثم يُسجَّل التعافي', async () => {
  const keep = prices(); mode = 'down';
  const a = await P.syncStore(db, store, { force: true }); assert.equal(a.ok, false); assert.match(a.msg, /HTTP 500/);
  await P.syncStore(db, store, { force: true });
  assert.deepEqual(prices(), keep); assert.equal(auditN('مصدر الأسعار', '%تعذّر الجلب%'), 1, 'logged once, not per attempt');
  assert.equal((await call('GET', '/state', owner)).store.iqw_status.ok, false);
  mode = 'limit'; assert.match((await P.syncStore(db, store, { force: true })).msg, /429/);
  mode = 'ok'; assert.equal((await P.syncStore(db, store, { force: true })).ok, true); assert.equal(auditN('مصدر الأسعار', '%عاد الجلب%'), 1);
  body = { gold: { karat_24: 120000, karat_21: 105000 } }; assert.match((await P.syncStore(db, store, { force: true })).msg, /عيار 18/); assert.deepEqual(prices(), keep); body = null;
});

test('قفزة مفاجئة >15% لا تُطبَّق تلقائياً وتنتظر اعتماد المالك', async () => {
  body = { gold: { karat_24: { gram: 160000 }, karat_22: { gram: 146000 }, karat_21: { gram: 140000 }, karat_18: { gram: 120000 } } };
  const r = await P.syncStore(db, store, { force: true }); assert.equal(r.pending, true); assert.equal(prices()[21], 105000);
  const st = (await call('GET', '/state', owner)).store.iqw_status; assert.ok(st.pending && st.pending.prices[21] === 140000 && /15%/.test(st.msg));
  assert.equal((await call('POST', '/prices/apply-pending', seller, {})).s, 403);
  assert.equal((await call('POST', '/prices/apply-pending', owner, {})).ok, true); assert.equal(prices()[21], 140000);
  assert.equal((await call('GET', '/state', owner)).store.iqw_status.pending, null);
  assert.equal((await call('POST', '/prices/apply-pending', owner, {})).s, 400, 'nothing pending'); body = null;
  await P.syncStore(db, store, { force: true }); // يعود لسعر المصدر العادي (قفزة عكسية >15% → معلّق أيضاً)
  assert.equal((await call('POST', '/prices/apply-pending', owner, {})).ok, true); assert.equal(prices()[21], 105000);
});

test('التعديل اليدوي يوقف الجلب التلقائي مؤقتاً (Override) ويمكن فرض الجلب', async () => {
  assert.equal((await push(owner, [op('price.set', { prices: { 18: 91000, 21: 106000, 24: 121000 } })])).results[0].status, 'applied');
  assert.ok(stRow().iqw_pause_until > Date.now() + 5 * 3600e3);
  assert.equal((await P.syncStore(db, store, { now: Date.now() + 2 * 3600e3 })).skipped, 'override');
  const rr = await P.syncStore(db, store, { now: Date.now() + 7 * 3600e3 }); assert.equal(rr.ok, true, 'resumes after the override window: ' + JSON.stringify(rr));
  assert.equal(auditN('مصدر الأسعار', '%بعد تعديل يدوي%'), 1);
});

test('حماية الحصة المجانية: توقف عند 90 طلباً يومياً، وإقرار الشروط شرط للتشغيل', async () => {
  const s = JSON.parse(stRow().iqw_status || '{}'); s.req = { d: new Date().toISOString().slice(0, 10), n: 90 }; db.prepare('UPDATE stores SET iqw_status=? WHERE id=?').run(JSON.stringify(s), store);
  const h = hits, r = await P.syncStore(db, store, { force: true }); assert.equal(r.ok, false); assert.match(r.msg, /100/); assert.equal(hits, h, 'no request sent past the safety limit');
  assert.equal((await call('POST', '/prices/test', owner, {})).ok, false);
  s.req.n = 0; db.prepare('UPDATE stores SET iqw_status=?,iqw_license=0 WHERE id=?').run(JSON.stringify(s), store);
  assert.equal((await P.syncStore(db, store, { force: true })).skipped, 'ack');
  db.prepare("UPDATE stores SET iqw_license=1,price_source='manual' WHERE id=?").run(store);
  assert.equal((await P.syncStore(db, store, { force: true })).skipped, 'manual');
  assert.equal((await call('POST', '/prices/sync-now', owner, {})).s, 400);
});

// الصيغة الحقيقية لاستجابة IQWealth كما وصلت فعلاً (data.gramByCarat مصفوفة، وprevious/history/iraqi فروع لا تُقرأ كسعر حالي)
const REAL = { data: { unit: 'IQD and USD', gramByCarat: [{ karat: 24, iqd: 194257, usd: 114.84, mithqalIqd: 971285 }, { karat: 22, iqd: 178069, usd: 105.27, mithqalIqd: 890345 }, { karat: 21, iqd: 169975, usd: 100.49, mithqalIqd: 849875 }, { karat: 18, iqd: 145692, usd: 86.13, mithqalIqd: 728460 }, { karat: 14, iqd: 113316, usd: 66.99, mithqalIqd: 566580 }],
  ounce: { sell: { iqd: 6042038, usd: 3572 }, buy: { iqd: 6043730, usd: 3573 } }, previous: { date: '2026-11-23', gramByCarat: [{ karat: 24, iqd: 194860, mithqalIqd: 974300 }, { karat: 22, iqd: 178622 }, { karat: 21, iqd: 170502 }, { karat: 18, iqd: 146145 }] },
  history: [{ date: '2026-11-18', mithqal: { 18: 781000, 21: 911000, 24: 1041000 } }], iraqi: { note: 'local market', mithqal: { 21: 850000 } } }, asOf: '2026-11-24T10:00:00Z', source: 'iqwealth', license: 'personal use', attribution: 'البيانات من IQWealth', generatedAt: '2026-11-24T10:00:01Z' };

test('الصيغة الفعلية لـ IQWealth: تُقرأ الأسعار الحالية (مع عيار 14 والمثقال) ولا تُقرأ previous/history', () => {
  const p = P.parseGold(REAL);
  assert.deepEqual(p.prices, { 24: 194257, 22: 178069, 21: 169975, 18: 145692, 14: 113316 });
  assert.equal(p.mithqal[24], 971285); assert.equal(p.mithqal[14], 566580); assert.equal(p.via, 'data.gramByCarat[]');
  assert.equal(p.ts, '2026-11-24T10:00:00Z'); assert.equal(p.attribution, 'البيانات من IQWealth'); assert.equal(p.license, 'personal use');
  assert.equal(P.validate(p.prices), null);
  assert.equal(P.parseGold({ data: { gramByCarat: [{ karat: 24, iqd: 100 }, { karat: 21, iqd: 90 }] } }).prices[18], undefined, 'missing carat is reported, never invented');
  assert.match(P.validate({ 24: 194257, 21: 169975, 18: 145692, 14: 150000 }), /ترتيب/);
});

test('الصيغة الفعلية: اختبار الاتصال والجلب والتطبيق بعيار 14 ونص الإسناد', async () => {
  db.prepare("UPDATE stores SET price_source='iqwealth',iqw_license=1,iqw_status='',iqw_pause_until=0 WHERE id=?").run(store);
  db.prepare('DELETE FROM price_history WHERE store_id=?').run(store); body = REAL;
  const t = await call('POST', '/prices/test', owner, {}); assert.equal(t.ok, true); assert.equal(t.via, 'data.gramByCarat[]'); assert.equal(t.attribution, 'البيانات من IQWealth');
  assert.deepEqual(t.parsed.prices[14], 113316); assert.ok(t.iraqi_preview.includes('local market')); assert.ok(t.data_keys.includes('gramByCarat') && t.data_keys.includes('iraqi'));
  const r = await call('POST', '/prices/sync-now', owner, {}); assert.equal(r.ok, true); assert.equal(r.applied, true);
  assert.deepEqual([18, 21, 22, 24].map((k) => prices()[k]), [145692, 169975, 178069, 194257]);
  assert.equal(db.prepare('SELECT price FROM price_history WHERE store_id=? AND k=14 ORDER BY t DESC,id DESC LIMIT 1').get(store).price, 113316);
  const st = (await call('GET', '/state', owner)).store; assert.equal(st.iqw_status.attr, 'البيانات من IQWealth'); assert.equal(st.iqw_status.ok, true);
  assert.equal((await call('GET', '/state', owner)).prices[14], 113316); body = null;
});
