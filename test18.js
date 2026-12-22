'use strict';
// M1.2b الدفعة 3a، PR H1 — التحقق من المدخلات (القرار 36: لا تقريب أبداً؛ الكسر والنص والرقم غير الآمن يُرفض عند المدخل).
// القاعدة R: الغائب (undefined/null/'') يُبقي الافتراضي؛ الحاضر وغير Number.isSafeInteger بعد Number() يُرفض.
// لكل صف (N1..N27 من تدقيق origin/main 5164dd6): اختبار رفض بالحالة والرسالة الحرفية، واختبار أن القيمة العادية ما زالت تعمل.
// N4 و N7 (from/to في /invoices و /reports/large) نُفِّذا في M1.2b-H1b (آخر الملف) بعد إصلاح الواجهة (e2e/smoke9.js)؛ وتحته فحوص الإجماليات المحسوبة وترتيب applyOp.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { open } = require('./db');
const { createApp, totp } = require('./server');
const A = require('./admin');
const B = require('./billing');

const MAX_SAFE_PLUS_1 = 2 ** 53; // عدد صحيح (Number.isInteger) لكنه غير آمن: هو السقف التقني للصفوف المالية
const DAY = B.DAY;
const id = () => crypto.randomUUID();
let srv, base, db, store, owner, seller, adm, st2;

const call = async (method, path, token, body) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, ...(await r.json()) };
};
const apiCall = async (key, m, p, body) => {
  const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', 'x-api-key': key }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, ...(await r.json()) };
};
const push = (tok, ops) => call('POST', '/sync/push', tok, { device: 'dev1', ops });
const op = (type, payload, t) => ({ op_id: id(), type, payload, t: t === undefined ? Date.now() : t });
const one = async (tok, type, payload, t) => (await push(tok, [op(type, payload, t)])).results[0];
const admCall = (m, p, b) => call(m, '/admin/api' + p, adm.token, b);
const REJ = (r, code, message) => { assert.equal(r.status, 'rejected', JSON.stringify(r)); assert.equal(r.code, code); if (message) assert.equal(r.message, message); };

before(async () => {
  db = await open(':memory:');
  srv = http.createServer(createApp(db, { uploadDir: require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'dh-h1-')) }));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = async (name) => (await call('POST', '/auth/register', null, { store_name: name, name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1' })).store_id;
  store = await reg('متجر H1'); st2 = await reg('متجر H1 الثاني');
  const login = async (sid, name, password) => (await call('POST', '/auth/login', null, { store_id: sid, name, password })).token;
  owner = await login(store, 'المالك', 'owner-pass-1');
  await call('POST', '/users', owner, { name: 'علي', role: 'seller', password: 'seller-pass-1' });
  seller = await login(store, 'علي', 'seller-pass-1');
  const r = await push(owner, [op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } }), op('wage.set', { origin: 'إماراتي', k: 21, fee: 35000 }), op('wage.set', { origin: 'عراقي محلي', k: 21, fee: 15000 })]);
  assert.deepEqual(r.results.map((x) => x.status), ['applied', 'applied', 'applied']);
  const a = await A.createAdmin(db, { name: 'h1-admin', password: 'admin-pass-123', role: 'owner' });
  const l = await call('POST', '/admin/api/login', null, { name: 'h1-admin', password: 'admin-pass-123', code: totp(a.totp_secret) });
  assert.equal(l.s, 200); adm = { token: l.token };
});
after(() => srv.close());

const addItem = async (extra = {}) => {
  const it = { id: id(), name: 'خاتم', w: 5, k: 21, origin: 'عراقي محلي', stamped: true, ...extra };
  assert.equal((await one(seller, 'item.add', { item: it })).status, 'applied'); return it;
};

// ===================== GET: server.js =====================
test('H1 N1 — /sync/pull: since كسر أو نص أو لا نهاية => 400؛ الغائب 0 والصحيح يعمل والمؤشر المُرجَع يطابق since', async () => {
  for (const since of ['1.5', 'abc', 'Infinity', '9007199254740993']) {
    const r = await call('GET', '/sync/pull?since=' + since, owner);
    assert.equal(r.s, 400, since); assert.equal(r.error, 'INVALID'); assert.equal(r.message, 'since يجب أن يكون عدداً صحيحاً');
  }
  const all = await call('GET', '/sync/pull', owner), zero = await call('GET', '/sync/pull?since=0', owner);
  assert.equal(all.s, 200); assert.ok(all.changes.length > 0); assert.deepEqual(zero, all);
  const past = await call('GET', '/sync/pull?since=' + all.cursor, owner);
  assert.equal(past.s, 200); assert.deepEqual(past.changes, []); assert.equal(past.cursor, all.cursor, 'المؤشر المُرجَع هو نفسه since الصحيح');
});

test('H1 N2 — /audit: from/to كسر أو نص => 400 «from/to عدد صحيح»؛ الصحيح والغائب يعملان', async () => {
  for (const q of ['from=1.5', 'to=2.5', 'from=abc', 'to=1e400']) {
    const r = await call('GET', '/audit?' + q, owner);
    assert.equal(r.s, 400, q); assert.equal(r.error, 'INVALID'); assert.equal(r.message, 'from/to عدد صحيح');
  }
  const now = Date.now(), inRange = await call('GET', `/audit?from=${now - 3600e3}&to=${now + 3600e3}`, owner), none = await call('GET', `/audit?to=${now - 10 * DAY}`, owner);
  assert.equal(inRange.s, 200); assert.ok(inRange.rows.length > 0); assert.equal(none.s, 200); assert.deepEqual(none.rows, []);
  assert.equal((await call('GET', '/audit?from=&to=', owner)).s, 200, 'الفارغ = غائب');
});

test('H1 N3 — /audit: limit كسر أو سالب أو صفر أو نص => 400 «limit عدد صحيح من 1 إلى 500» (ولا يتجاوز LIMIT السالب السقف)', async () => {
  for (const limit of ['1.5', '-3', '0', 'abc', '1e400']) {
    const r = await call('GET', '/audit?limit=' + limit, owner);
    assert.equal(r.s, 400, limit); assert.equal(r.error, 'INVALID'); assert.equal(r.message, 'limit عدد صحيح من 1 إلى 500'); assert.equal(r.rows, undefined, 'لا صفوف مع LIMIT غير صالح');
  }
  const ok = await call('GET', '/audit?limit=2', owner); assert.equal(ok.s, 200); assert.equal(ok.rows.length, 2);
  assert.equal((await call('GET', '/audit?limit=', owner)).s, 200, 'الفارغ = غائب = 100');
});

test('H1 N3 — /audit: limit فوق 500 يُقصّ إلى 500 (لا رفض)، والغائب 100', async () => {
  const ins = db.prepare('INSERT INTO audit(store_id,t,type,user,det,prev,hash) VALUES(?,?,?,?,?,?,?)');
  for (let i = 0; i < 510; i++) ins.run(st2, 1700000000000 + i, 'اختبار', 'h1', 'صف ' + i, 'GENESIS', 'h' + i);
  const tok = (await call('POST', '/auth/login', null, { store_id: st2, name: 'المالك', password: 'owner-pass-1' })).token;
  const lens = [];
  for (const q of ['', '?limit=501', '?limit=500', '?limit=100000']) { const r = await call('GET', '/audit' + q, tok); assert.equal(r.s, 200, q); lens.push(r.rows.length); }
  assert.deepEqual(lens, [100, 500, 500, 500]);
});

test('H1 N5 — /prices/history: days كسري قانوني (0.5)، وغير الرقم أو اللانهاية => 400، والغائب 30', async () => {
  for (const days of ['abc', 'Infinity', '-Infinity', '1e400']) {
    const r = await call('GET', '/prices/history?days=' + days, owner);
    assert.equal(r.s, 400, days); assert.equal(r.error, 'INVALID'); assert.equal(r.message, 'days يجب أن يكون رقماً');
  }
  for (const days of ['0.5', '30', '', '0', '-3', '99999']) { const r = await call('GET', '/prices/history?days=' + days, owner); assert.equal(r.s, 200, days); assert.ok(r.rows.length > 0, days + ': سعر اليوم ضمن النافذة'); }
  assert.equal((await call('GET', '/prices/history', owner)).s, 200);
});

test('H1 N5 — /prices/history: الحد المحسوب صحيح دائماً (Math.floor) حتى مع days كسري غير قابل للقسمة', async () => {
  const own = Object.getOwnPropertyDescriptor(db, 'prepare'), orig = db.prepare;
  let seen = null;
  db.prepare = function (sql) { const s = orig.call(this, sql); return /FROM price_history WHERE store_id=\? AND t>=\?/.test(sql) ? { all: (...a) => { seen = a; return s.all(...a); } } : s; };
  try {
    for (const days of ['0.123456789', '7.7', '30']) { seen = null; assert.equal((await call('GET', '/prices/history?days=' + days, owner)).s, 200); assert.ok(seen && Number.isInteger(seen[1]), `days=${days} الحد ${seen && seen[1]}`); }
  } finally { if (own) Object.defineProperty(db, 'prepare', own); else delete db.prepare; }
});

test('H1 N6 — /reports/daily: تاريخ غير صالح => 400 «تاريخ غير صالح» بدل 500؛ التاريخ الصحيح يعمل', async () => {
  for (const date of ['garbage', '1700000000000', '2026-13-45']) {
    const r = await call('GET', '/reports/daily?date=' + date, owner);
    assert.equal(r.s, 400, date); assert.equal(r.error, 'INVALID'); assert.equal(r.message, 'تاريخ غير صالح');
  }
  const ok = await call('GET', '/reports/daily?date=2026-11-10', owner); assert.equal(ok.s, 200); assert.equal(typeof ok.date, 'string'); assert.equal(ok.invoices, 0);
  assert.equal((await call('GET', '/reports/daily', owner)).s, 200, 'الغائب = اليوم');
});

test('H1 N10 — /conflicts/resolve: id كسر أو نص أو null أو غير آمن => 400 «معرّف التعارض غير صالح»؛ غير الموجود يبقى «تعارض غير موجود»؛ الصحيح يعمل', async () => {
  const it = await addItem();
  assert.equal((await one(seller, 'sale', { item_id: it.id, pay: 'cash', received: true })).status, 'applied');
  assert.equal((await one(seller, 'sale', { item_id: it.id, pay: 'cash', received: true })).status, 'conflict');
  const cf = (await call('GET', '/conflicts', owner)).rows[0]; assert.ok(cf && Number.isSafeInteger(cf.id));
  for (const bad of [1.5, String(cf.id), null, MAX_SAFE_PLUS_1, [cf.id], true]) {
    const r = await call('POST', '/conflicts/resolve', owner, { id: bad, note: 'x' });
    assert.equal(r.s, 400, JSON.stringify(bad)); assert.equal(r.message, 'معرّف التعارض غير صالح');
  }
  assert.equal((await call('GET', '/conflicts', owner)).rows.length, 1, 'لم يُحلّ شيء بالقيم غير الصالحة');
  const missing = await call('POST', '/conflicts/resolve', owner, { id: 999999 }); assert.equal(missing.s, 400); assert.equal(missing.message, 'تعارض غير موجود');
  const ok = await call('POST', '/conflicts/resolve', owner, { id: cf.id, note: 'تمت المراجعة' }); assert.equal(ok.s, 200); assert.equal(ok.ok, true);
  assert.deepEqual((await call('GET', '/conflicts', owner)).rows, []);
});

// ===================== ops.js: op.t والمالية =====================
test('H1 N11 — op.t كسر أو نص أو ضخم أو منطقي: يُرفض كنتيجة عملية عادية (HTTP 200، ليس 500)، وسجل الرفض بوقت الخادم الصحيح', async () => {
  const before = Date.now(), cnt = () => db.prepare('SELECT COUNT(*) c FROM price_history WHERE store_id=?').get(store).c, n0 = cnt();
  const bads = [1.5, '1.5', 'abc', 1e300, true, [5], { a: 1 }, Date.now() + 0.5];
  for (const t of bads) {
    const r = await push(owner, [op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } }, t)]);
    assert.equal(r.s, 200, 'ليس 500: ' + JSON.stringify(t)); REJ(r.results[0], 'INVALID', 'وقت العملية غير صالح');
  }
  assert.equal(cnt(), n0, 'لم يُطبَّق شيء');
  const rows = db.prepare("SELECT t FROM audit WHERE store_id=? AND det LIKE '%وقت العملية غير صالح%'").all(store);
  assert.equal(rows.length, bads.length); const after_ = Date.now();
  for (const r of rows) { assert.ok(Number.isSafeInteger(r.t), 'وقت سجل الرفض عدد صحيح: ' + r.t); assert.ok(r.t >= before && r.t <= after_, 'وقت الخادم لا op.t'); }
  assert.deepEqual((await call('GET', '/audit/verify', owner)).ok, true, 'سلسلة التدقيق سليمة');
});

test('H1 N11 — لا عملية سامّة: الرفض مسجَّل في ops فلا تُعاد معالجته، وعملية صالحة بعده في الدفعة نفسها وفي دفعة لاحقة تُطبَّق', async () => {
  const bad = op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } }, 2.5), good = op('wage.set', { origin: 'إماراتي', k: 18, fee: 1234 });
  const r = await push(owner, [bad, good]);
  assert.equal(r.s, 200); REJ(r.results[0], 'INVALID', 'وقت العملية غير صالح'); assert.equal(r.results[1].status, 'applied'); assert.equal(typeof r.cursor, 'number');
  const again = await push(owner, [bad]); assert.equal(again.s, 200);
  assert.equal(again.results[0].duplicate, true, 'الإعادة تُرجع النتيجة المخزَّنة'); assert.equal(again.results[0].status, 'rejected');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM audit WHERE store_id=? AND det LIKE '%وقت العملية غير صالح%' AND det LIKE 'price.set%'").get(store).c >= 1, true);
  assert.equal((await one(owner, 'wage.set', { origin: 'إماراتي', k: 18, fee: 2345 })).status, 'applied', 'الجلسة تتابع بعد الرفض');
});

test('H1 N11 — op بلا t (غائب/null/\'\'/0) يعمل كما قبل: وقت الخادم؛ والنص العددي والماضي يُحترمان؛ والمستقبل يُقصّ إلى الآن', async () => {
  const stamp = () => db.prepare('SELECT t FROM price_history WHERE store_id=? ORDER BY id DESC LIMIT 1').get(store).t;
  const P = { prices: { 18: 81000, 21: 94500, 24: 108000 } };
  for (const t of [undefined, null, '', 0]) {
    const o = { op_id: id(), type: 'price.set', payload: P }; if (t !== undefined) o.t = t;
    const a = Date.now(), r = await push(owner, [o]), b = Date.now();
    assert.equal(r.results[0].status, 'applied', JSON.stringify(t)); assert.ok(stamp() >= a && stamp() <= b, 'وقت الخادم: ' + JSON.stringify(t));
  }
  const past = Date.now() - 5000;
  assert.equal((await one(owner, 'price.set', P, String(past))).status, 'applied'); assert.equal(stamp(), past, 'نص عددي صحيح يُقبل كما قبل');
  assert.equal((await one(owner, 'price.set', P, past - 1000)).status, 'applied'); assert.equal(stamp(), past - 1000);
  const a = Date.now(); assert.equal((await one(owner, 'price.set', P, Date.now() + 3600e3)).status, 'applied'); assert.ok(stamp() <= Date.now() && stamp() >= a, 'المستقبل يُقصّ (Math.min)');
});

test('H1 N12 — review.mark: seq كسر أو نص أو غير آمن يبقى NOT_FOUND «السجل غير موجود»؛ الصحيح يُطبَّق', async () => {
  const row = (await call('GET', '/audit?limit=5', owner)).rows[0];
  for (const seq of [1.5, String(row.seq), MAX_SAFE_PLUS_1, null, -0.5]) REJ(await one(owner, 'review.mark', { seq }), 'NOT_FOUND', 'السجل غير موجود');
  REJ(await one(owner, 'review.mark', { seq: 999999 }), 'NOT_FOUND', 'السجل غير موجود');
  assert.equal((await one(owner, 'review.mark', { seq: row.seq })).status, 'applied');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM reviews WHERE store_id=?').get(store).c, 1);
});

test('H1 N18 — price.set: سعر غير آمن (2^53) مرفوض بالرسالة نفسها؛ السعر الصحيح يُطبَّق', async () => {
  REJ(await one(owner, 'price.set', { prices: { 18: 81000, 21: 94500, 24: MAX_SAFE_PLUS_1 } }), 'INVALID', 'سعر عيار 24 إلزامي'); // 24 عيار إلزامي: نفس فحص ok
  REJ(await one(owner, 'price.set', { prices: { 18: 81000, 21: 94500, 24: 108000, 22: MAX_SAFE_PLUS_1 } }), 'INVALID', 'سعر عيار 22 غير صالح');
  REJ(await one(owner, 'price.set', { prices: { 18: 81000, 21: 94500.5, 24: 108000 } }), 'INVALID', 'سعر عيار 21 إلزامي');
  assert.equal((await one(owner, 'price.set', { prices: { 18: 81000, 21: 94500, 24: 108000, 22: 99000 } })).status, 'applied');
  assert.equal(db.prepare('SELECT price FROM price_history WHERE store_id=? AND k=22').get(store).price, 99000);
});

test('H1 N19 — wage.set: أجرة غير آمنة مرفوضة «أجرة غير صالحة»؛ الصحيحة تُطبَّق', async () => {
  REJ(await one(owner, 'wage.set', { origin: 'إماراتي', k: 21, fee: MAX_SAFE_PLUS_1 }), 'INVALID', 'أجرة غير صالحة');
  REJ(await one(owner, 'wage.set', { origin: 'إماراتي', k: 21, fee: 100.5 }), 'INVALID', 'أجرة غير صالحة');
  assert.equal((await one(owner, 'wage.set', { origin: 'إماراتي', k: 21, fee: 36000 })).status, 'applied');
  assert.equal(db.prepare("SELECT fee FROM wages WHERE store_id=? AND origin='إماراتي' AND k=21").get(store).fee, 36000);
});

test('H1 N20 — sale wage_overrides: أجرة معدّلة غير آمنة مرفوضة والقطعة لا تُباع؛ الصحيحة تُباع', async () => {
  const it = await addItem();
  REJ(await one(seller, 'sale', { item_id: it.id, pay: 'cash', received: true, wage_overrides: { [it.id]: MAX_SAFE_PLUS_1 } }), 'INVALID', 'أجرة معدّلة غير صالحة');
  assert.equal(db.prepare('SELECT status FROM items WHERE id=?').get(it.id).status, 'جديد');
  const ok = await one(seller, 'sale', { item_id: it.id, pay: 'cash', received: true, wage_overrides: { [it.id]: 5000 } });
  assert.equal(ok.status, 'applied'); assert.equal(ok.lines[0].fee, 5000);
});

test('H1 N23 — workorder.receive: fee غير آمنة مرفوضة «أجرة الورشة غير صالحة» ولا يُستهلك الأمر؛ الصحيحة تُستلم', async () => {
  { const w = await one(owner, 'workshop.set', { id: 'ws-h1-test', name: 'ورشة H1', phone: '07701112233' }); assert.equal(w.status, 'applied', JSON.stringify(w)); }
  const sent = await addItem({ w: 10, k: 21, name: 'للورشة' }), oid = id();
  assert.equal((await one(owner, 'workorder.create', { id: oid, workshop_id: 'ws-h1-test', due: '2026-12-01', w_expected: 9.5, item_ids: [sent.id] })).status, 'applied');
  const piece = (nm) => ({ id: id(), name: nm, w: 6, k: 21, origin: 'إماراتي', stamped: true });
  REJ(await one(owner, 'workorder.receive', { id: oid, items: [piece('أ')], fee: MAX_SAFE_PLUS_1 }), 'INVALID', 'أجرة الورشة غير صالحة');
  REJ(await one(owner, 'workorder.receive', { id: oid, items: [piece('أ')], fee: 100.5 }), 'INVALID', 'أجرة الورشة غير صالحة');
  assert.equal(db.prepare('SELECT status FROM work_orders WHERE id=?').get(oid).status, 'open', 'الأمر ما زال مفتوحاً');
  const ok = await one(owner, 'workorder.receive', { id: oid, items: [piece('ب')], fee: 90000 }); assert.equal(ok.status, 'applied'); assert.equal(typeof ok.total_cost, 'number');
});

test('H1 N24 — po.create: shipping/fees غير آمنة مرفوضة «الشحن/الرسوم غير صالحة»؛ الصحيحة تُنشأ', async () => {
  assert.equal((await one(owner, 'supplier.set', { id: 'sp-h1-test', name: 'مورد H1', phone: '97150123456' })).status, 'applied');
  const lines = [{ w: 100, k: 21, origin: 'إماراتي', price: 70000 }], mk = (x) => ({ id: id(), supplier_id: 'sp-h1-test', currency: 'IQD', lines, due: '2026-12-01', ...x });
  REJ(await one(owner, 'po.create', mk({ shipping: MAX_SAFE_PLUS_1 })), 'INVALID', 'الشحن/الرسوم غير صالحة');
  REJ(await one(owner, 'po.create', mk({ fees: MAX_SAFE_PLUS_1 })), 'INVALID', 'الشحن/الرسوم غير صالحة');
  REJ(await one(owner, 'po.create', mk({ shipping: 10.5 })), 'INVALID', 'الشحن/الرسوم غير صالحة');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM purchase_orders WHERE store_id=?').get(store).c, 0);
  const ok = await one(owner, 'po.create', mk({ shipping: 150000, fees: 50000 })); assert.equal(ok.status, 'applied'); assert.match(ok.po_no, /^P-/);
});

test('H1 N25 — po.receive: قيمة قطعة غير آمنة (حدود needPos وحدها تسمح بـ 1e20) تُرفض «قيمة الاستلام تتجاوز الحد المسموح» دون إدراج؛ العادية تُستلم', async () => {
  const mkPo = async (line, fx_rate) => { const poid = id(); assert.equal((await one(owner, 'po.create', { id: poid, supplier_id: 'sp-h1-test', currency: 'USD', fx_rate, lines: [line], due: '2026-12-01' })).status, 'applied'); return poid; };
  const huge = await mkPo({ w: 100000, k: 21, origin: 'إماراتي', price: 1e9 }, 1e6), bigId = id();
  REJ(await one(owner, 'po.receive', { po_id: huge, items: [{ id: bigId, name: 'ضخمة', w: 100000, k: 21, origin: 'إماراتي', stamped: true, line: 0 }] }), 'INVALID', 'قيمة الاستلام تتجاوز الحد المسموح');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM items WHERE id=?').get(bigId).c, 0, 'لم تُدرج القطعة');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM po_receipts WHERE po_id=?').get(huge).c, 0);
  const normal = await mkPo({ w: 10, k: 21, origin: 'إماراتي', price: 70 }, 1310), r = await one(owner, 'po.receive', { po_id: normal, items: [{ id: id(), name: 'عادية', w: 10, k: 21, origin: 'إماراتي', stamped: true, line: 0 }], close: true });
  assert.equal(r.status, 'applied'); assert.equal(r.value_iqd, Math.round(10 * 70 * 1310));
});

test('H1 N26 — supplier.pay: مبلغ غير آمن مرفوض «المبلغ غير صالح»؛ الصحيح يُسجَّل', async () => {
  const pay = (amount) => one(owner, 'supplier.pay', { id: id(), supplier_id: 'sp-h1-test', amount });
  REJ(await pay(MAX_SAFE_PLUS_1), 'INVALID', 'المبلغ غير صالح'); REJ(await pay(1.5), 'INVALID', 'المبلغ غير صالح'); REJ(await pay(0), 'INVALID', 'المبلغ غير صالح');
  assert.equal((await pay(250000)).status, 'applied');
  assert.deepEqual(db.prepare("SELECT amount FROM supplier_payments WHERE store_id=?").all(store).map((r) => r.amount), [250000]);
});

// ===================== routes.js و API v1 =====================
test('H1 N8 — /api/v1/sales: from/to كسر أو نص => 400 بشكل {error,message}؛ الصحيح والغائب يعملان', async () => {
  const k = (await call('POST', '/apikeys', owner, { name: 'h1 pos', scopes: 'read,pos' })).key; assert.ok(k);
  for (const q of ['from=1.5', 'to=2.5', 'from=abc', 'to=1e400']) {
    const r = await apiCall(k, 'GET', '/api/v1/sales?' + q); assert.equal(r.s, 400, q); assert.deepEqual(r, { s: 400, error: 'INVALID', message: 'from/to عدد صحيح' });
  }
  const now = Date.now(), ok = await apiCall(k, 'GET', `/api/v1/sales?from=${now - 30 * DAY}&to=${now + 1}`); assert.equal(ok.s, 200); assert.ok(Array.isArray(ok.sales));
  assert.equal((await apiCall(k, 'GET', '/api/v1/sales')).s, 200);
  assert.equal(ok.sales.length, (await apiCall(k, 'GET', '/api/v1/sales')).sales.length);
});

test('H1 N9 — /api/v1/reports/daily: تاريخ غير صالح => 400 «تاريخ غير صالح» بدل 500؛ الصحيح يعمل', async () => {
  const k = (await call('POST', '/apikeys', owner, { name: 'h1 daily', scopes: 'read' })).key;
  for (const date of ['garbage', '2026-13-45', '1700000000000']) { const r = await apiCall(k, 'GET', '/api/v1/reports/daily?date=' + date); assert.deepEqual(r, { s: 400, error: 'INVALID', message: 'تاريخ غير صالح' }, date); }
  const ok = await apiCall(k, 'GET', '/api/v1/reports/daily?date=2026-11-10'); assert.equal(ok.s, 200); assert.equal(ok.date, '2026-11-10'); assert.equal(ok.invoices, 0);
  assert.equal((await apiCall(k, 'GET', '/api/v1/reports/daily')).s, 200);
});

test('H1 N27 — /pos/webhook: amount غير آمن أو كسر => 400 «tx_id وamount (عدد صحيح) مطلوبان»؛ الصحيح يُسجَّل', async () => {
  const k = (await call('POST', '/apikeys', owner, { name: 'h1 pos2', scopes: 'pos' })).key;
  for (const amount of [MAX_SAFE_PLUS_1, 1.5, 0, '5000', null]) {
    const r = await apiCall(k, 'POST', '/pos/webhook', { tx_id: 'tx-h1-bad', amount }); assert.equal(r.s, 400, String(amount)); assert.equal(r.error, 'INVALID'); assert.equal(r.message, 'tx_id وamount (عدد صحيح) مطلوبان');
  }
  assert.equal(db.prepare("SELECT COUNT(*) c FROM pos_tx WHERE store_id=?").get(store).c, 0);
  const ok = await apiCall(k, 'POST', '/pos/webhook', { tx_id: 'tx-h1-ok', amount: 5000 }); assert.equal(ok.s, 200); assert.equal(ok.ok, true);
  assert.equal(db.prepare('SELECT amount FROM pos_tx WHERE store_id=? AND tx_id=?').get(store, 'tx-h1-ok').amount, 5000);
});

test('H1 N15 — /prices/source: interval/override_h كسر أو منطقي أو مصفوفة أو نص كسري => 400 (لا تقريب)؛ الصحيح يُحفظ', async () => {
  const IV = 'الفترة بين 20 و720 دقيقة (حصة الخطة المجانية 100 طلب/يوم)', OH = 'مدة إيقاف الجلب بين 1 و48 ساعة', put = (b) => call('POST', '/prices/source', owner, { source: 'manual', ...b });
  const before = db.prepare('SELECT iqw_interval,iqw_override_h FROM stores WHERE id=?').get(store);
  for (const [b, msg] of [[{ interval: 30.5 }, IV], [{ interval: '30.5' }, IV], [{ interval: [30] }, IV], [{ interval: true }, IV], [{ interval: '' }, IV], [{ interval: 19 }, IV], [{ interval: 721 }, IV],
    [{ override_h: 1.5 }, OH], [{ override_h: true }, OH], [{ override_h: [2] }, OH], [{ override_h: '2.5' }, OH], [{ override_h: 0 }, OH], [{ override_h: 49 }, OH]]) {
    const r = await put(b); assert.equal(r.s, 400, JSON.stringify(b)); assert.equal(r.message, msg, JSON.stringify(b));
  }
  assert.deepEqual(db.prepare('SELECT iqw_interval,iqw_override_h FROM stores WHERE id=?').get(store), before, 'لم يُحفظ شيء');
  assert.equal((await put({ interval: 45, override_h: 3 })).s, 200); assert.deepEqual({ ...db.prepare('SELECT iqw_interval,iqw_override_h FROM stores WHERE id=?').get(store) }, { iqw_interval: 45, iqw_override_h: 3 });
  assert.equal((await put({ interval: '60' })).s, 200, 'نص عددي صحيح يُقبل'); assert.equal((await put({})).s, 200, 'الغائب يُبقي المخزَّن');
  assert.deepEqual({ ...db.prepare('SELECT iqw_interval,iqw_override_h FROM stores WHERE id=?').get(store) }, { iqw_interval: 60, iqw_override_h: 3 });
});

// ===================== admin.js و billing.js و payments.js =====================
test('H1 N16 — admin POST /plans: sort كسري أو نص غير عددي (5.9، 12abc) => 400 BAD_SORT (لا parseInt)؛ الصحيح والغائب يعملان', async () => {
  const plan = (b) => admCall('POST', '/plans', { name: 'باقة ' + b.code, prices: { month: 1000 }, max_branches: 2, max_users: 5, ...b });
  for (const sort of ['5.9', 5.9, '12abc', 'abc', '', null, true, [3], -1, 100001]) { const r = await plan({ code: 'h1-bad', sort }); assert.equal(r.s, 400, JSON.stringify(sort)); assert.equal(r.error, 'BAD_SORT'); assert.equal(r.message, 'ترتيب غير صالح'); }
  assert.equal(db.prepare("SELECT COUNT(*) c FROM plans WHERE code='h1-bad'").get().c, 0);
  assert.equal((await plan({ code: 'h1-num', sort: 7 })).s, 200); assert.equal((await plan({ code: 'h1-str', sort: '8' })).s, 200); assert.equal((await plan({ code: 'h1-def' })).s, 200);
  assert.deepEqual(['h1-num', 'h1-str', 'h1-def'].map((c) => db.prepare('SELECT sort FROM plans WHERE code=?').get(c).sort), [7, 8, 100]);
});

test('H1 N17 — admin POST /payment-methods: sort كسري أو غير INT32 أو نص => 400 BAD_SORT؛ الغائب 0 والفارغ/null 0 والصحيح يُحفظ', async () => {
  const mk = (b) => admCall('POST', '/payment-methods', { kind: 'visa', label: 'بطاقة H1', instructions: 'حوّل', account_holder: 'المالك', account_ref: '4111 1111 1111 1234', ...b });
  for (const sort of [1.5, '1.5', 'abc', 2147483648, -2147483649, true, [1], MAX_SAFE_PLUS_1]) { const r = await mk({ sort }); assert.equal(r.s, 400, JSON.stringify(sort)); assert.equal(r.error, 'BAD_SORT'); assert.equal(r.message, 'ترتيب غير صالح'); }
  assert.equal(db.prepare('SELECT COUNT(*) c FROM payment_methods').get().c, 0);
  const sortOf = (r) => db.prepare('SELECT sort FROM payment_methods WHERE id=?').get(r.method.id).sort;
  const a = await mk({}), b = await mk({ sort: 5 }), c = await mk({ sort: null }), d = await mk({ sort: '' }), e = await mk({ sort: -7 }), f = await mk({ sort: 2147483647 });
  assert.deepEqual([a, b, c, d, e, f].map((r) => r.s), [200, 200, 200, 200, 200, 200]);
  assert.deepEqual([a, b, c, d, e, f].map(sortOf), [0, 5, 0, 0, -7, 2147483647]);
  const up = await admCall('POST', '/payment-methods/' + b.method.id, { label: 'بطاقة H1 معدّلة' }); assert.equal(up.s, 200); assert.equal(sortOf(b), 5, 'التعديل بلا sort يُبقي القيمة');
  assert.equal((await admCall('POST', '/payment-methods/' + b.method.id, { sort: 1.5 })).error, 'BAD_SORT'); assert.equal(sortOf(b), 5);
});

test('H1 N13 — admin extend until: كسر أو غير آمن => 400 BAD_DATE؛ الصحيح في المستقبل يُمدَّد', async () => {
  const ext = (b) => admCall('POST', `/subscribers/${store}/extend`, { reason: 'تعويض بسيط', ...b }), now = Date.now();
  for (const until of [now + 3 * DAY + 0.5, MAX_SAFE_PLUS_1, now - DAY]) { const r = await ext({ until }); assert.equal(r.s, 400, String(until)); assert.equal(r.error, 'BAD_DATE'); assert.equal(r.message, 'التاريخ يجب أن يكون في المستقبل'); }
  const target = now + 40 * DAY, ok = await ext({ until: target }); assert.equal(ok.s, 200); assert.equal(ok.subscription.trial_ends_at, target);
  assert.equal((await ext({ days: 2 })).s, 200, 'التمديد بالأيام لم يتغيّر');
});

test('H1 N14 — payments submitProof: paid_at كسر أو غير آمن => 400 BAD_DATE؛ الصحيح يُقبل', async () => {
  const m = (await admCall('POST', '/payment-methods', { kind: 'visa', label: 'بطاقة للإيصال', instructions: 'حوّل', account_holder: 'المالك', account_ref: '4111 1111 1111 9999' })).method;
  const plan = (await B.getPlanByCode(db, 'pro')), o = (await call('POST', '/payments/orders', owner, { plan_id: plan.id, period: 'month' })).order; assert.ok(o && o.id);
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(200)]);
  const sub = (paid_at, ref) => call('POST', '/payments/orders/submit', owner, { order_id: o.id, method_id: m.id, reference_no: ref, paid_at, amount: o.amount_iqd, proof: { name: 'receipt', data: PNG.toString('base64') }, ack_refund_policy: true });
  for (const paid_at of [Date.now() - 1000.5, MAX_SAFE_PLUS_1, '1700000000000', null]) { const r = await sub(paid_at, 'TXH1BAD'); assert.equal(r.s, 400, String(paid_at)); assert.equal(r.error, 'BAD_DATE'); assert.equal(r.message, 'تاريخ الدفع غير منطقي (يجب أن يكون بعد إنشاء الطلب وليس في المستقبل)'); }
  assert.equal(db.prepare('SELECT COUNT(*) c FROM payment_submissions WHERE order_id=?').get(o.id).c, 0);
  const paid = Date.now() - 1000, ok = await sub(paid, 'TXH1OK1'); assert.equal(ok.s, 200, JSON.stringify(ok));
  assert.equal(db.prepare('SELECT paid_at FROM payment_submissions WHERE order_id=?').get(o.id).paid_at, paid);
});

// ===================== M1.2b-H1b: N4/N7 وسقف الإجماليات المحسوبة وترتيب applyOp =====================
const TOTAL_MSG = 'الإجمالي يتجاوز الحد المسموح', MAX_SAFE = Number.MAX_SAFE_INTEGER;
const freshStore = async (name) => {
  const reg = await call('POST', '/auth/register', null, { store_name: name, name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1' });
  const l = await call('POST', '/auth/login', null, { store_id: reg.store_id, name: 'المالك', password: 'owner-pass-1' });
  assert.equal(l.s, 200); return { sid: reg.store_id, tok: l.token };
};

test('M1.2b-H1b N4 — /invoices: from/to كسر أو نص أو غير آمن => 400 «from/to عدد صحيح»؛ الصحيح يعمل والغائب (والفارغ) يُبقي الافتراضي', async () => {
  const F = await freshStore('متجر H1b فواتير');
  assert.equal((await one(F.tok, 'price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } })).status, 'applied');
  const it = { id: id(), name: 'خاتم', w: 5, k: 21, origin: 'عراقي محلي', stamped: true }; assert.equal((await one(F.tok, 'item.add', { item: it })).status, 'applied');
  assert.equal((await one(F.tok, 'sale', { item_id: it.id, pay: 'cash', received: true })).status, 'applied');
  for (const q of ['from=1.5', 'to=2.5', 'from=abc', 'to=NaN', 'from=NaN&to=NaN', 'to=1e400', 'from=' + (MAX_SAFE + 2)]) {
    const r = await call('GET', '/invoices?' + q, F.tok);
    assert.equal(r.s, 400, q); assert.equal(r.error, 'INVALID'); assert.equal(r.message, 'from/to عدد صحيح');
  }
  const now = Date.now(), def = await call('GET', '/invoices', F.tok);
  assert.equal(def.s, 200); assert.equal(def.rows.length, 1);
  assert.deepEqual(await call('GET', '/invoices?from=&to=', F.tok), def, 'الفارغ = غائب');
  const inRange = await call('GET', `/invoices?from=${now - 3600e3}&to=${now + 3600e3}`, F.tok), past = await call('GET', `/invoices?to=${now - 30 * DAY}`, F.tok);
  assert.equal(inRange.s, 200); assert.equal(inRange.rows.length, 1); assert.equal(past.s, 200); assert.deepEqual(past.rows, []);
});

test('M1.2b-H1b N7 — /reports/large: from/to كسر أو نص أو غير آمن => 400 «from/to عدد صحيح»؛ الصحيح يعمل والغائب (والفارغ) يُبقي الافتراضي', async () => {
  const F = await freshStore('متجر H1b تقرير');
  assert.equal((await one(F.tok, 'price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } })).status, 'applied');
  const it = { id: id(), name: 'خاتم', w: 5, k: 21, origin: 'عراقي محلي', stamped: true }; assert.equal((await one(F.tok, 'item.add', { item: it })).status, 'applied');
  assert.equal((await one(F.tok, 'sale', { item_id: it.id, pay: 'cash', received: true, customer: { name: 'زبون H1b', id_no: '12345' } })).status, 'applied');
  for (const q of ['from=1.5', 'to=2.5', 'from=abc', 'to=NaN', 'from=NaN&to=NaN', 'to=1e400', 'to=' + (MAX_SAFE + 2)]) {
    const r = await call('GET', '/reports/large?' + q, F.tok);
    assert.equal(r.s, 400, q); assert.equal(r.error, 'INVALID'); assert.equal(r.message, 'from/to عدد صحيح');
  }
  const now = Date.now(), def = await call('GET', '/reports/large', F.tok);
  assert.equal(def.s, 200); assert.equal(def.rows.length, 1);
  assert.deepEqual(await call('GET', '/reports/large?from=&to=', F.tok), def, 'الفارغ = غائب');
  const inRange = await call('GET', `/reports/large?from=${now - 3600e3}&to=${now + 3600e3}`, F.tok), past = await call('GET', `/reports/large?to=${now - 30 * DAY}`, F.tok);
  assert.equal(inRange.s, 200); assert.equal(inRange.rows.length, 1); assert.equal(past.s, 200); assert.deepEqual(past.rows, []);
});

test('M1.2b-H1b — sale: إجمالي الفاتورة المحسوب غير الآمن يُرفض «الإجمالي يتجاوز الحد المسموح» ولا يُخزَّن شيء؛ الحد المسموح بالضبط والعادي يعملان', async () => {
  const mk = async (F, extra = {}) => { const it = { id: id(), name: 'خاتم', w: 1, k: 21, origin: 'عراقي محلي', stamped: true, ...extra }; assert.equal((await one(F.tok, 'item.add', { item: it })).status, 'applied'); return it; };
  const priced = async (name, p21) => { const F = await freshStore(name); assert.equal((await one(F.tok, 'price.set', { prices: { 18: 81000, 21: p21, 24: 108000 } })).status, 'applied'); return F; };
  const count = (F, t) => db.prepare(`SELECT COUNT(*) c FROM ${t} WHERE store_id=?`).get(F.sid).c, sold = (it) => db.prepare('SELECT status FROM items WHERE id=?').get(it.id).status;
  // (أ) بند واحد: الوزن آمن وسعر الغرام آمن وحاصلهما لا (الحدود المنفردة تسمح بـ 2×9e15)
  const A = await priced('متجر H1b مبيعات أ', 9e15), big = await mk(A, { w: 2 });
  REJ(await one(A.tok, 'sale', { item_id: big.id, pay: 'cash', received: true }), 'INVALID', TOTAL_MSG);
  assert.equal(count(A, 'invoices'), 0); assert.equal(sold(big), 'جديد'); assert.equal(count(A, 'changes') > 0, true);
  // (ب) بندان آمنان منفردين ومجموعهما لا (المصنعية المعدّلة 5e15 لكل بند)
  const B2 = await freshStore('متجر H1b مبيعات ب'); assert.equal((await one(B2.tok, 'price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } })).status, 'applied');
  const mithqal = db.prepare('SELECT mithqal_g FROM stores WHERE id=?').get(B2.sid).mithqal_g; assert.equal(mithqal, 5, 'المصنعية المعدّلة = أجرة المثقال عند وزن 5غ');
  const a = await mk(B2, { w: 5 }), b = await mk(B2, { w: 5 }), n0 = count(B2, 'audit');
  REJ(await one(B2.tok, 'sale', { item_ids: [a.id, b.id], pay: 'cash', received: true, wage_overrides: { [a.id]: 5e15, [b.id]: 5e15 } }), 'INVALID', TOTAL_MSG);
  assert.equal(count(B2, 'invoices'), 0); assert.deepEqual([sold(a), sold(b)], ['جديد', 'جديد']);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM audit WHERE store_id=? AND det LIKE '%wage%' AND type='بيع نقدي'").get(B2.sid).c, 0);
  assert.equal(count(B2, 'audit') - n0, 1, 'سجل الرفض وحده');
  const ok = await one(B2.tok, 'sale', { item_ids: [a.id, b.id], pay: 'cash', received: true }); assert.equal(ok.status, 'applied'); assert.equal(count(B2, 'invoices'), 1);
  // (ج) الحدّ: إجمالي = 2^53−1 بالضبط يُقبل ويُخزَّن، و2^53 يُرفض
  const stamp = db.prepare('SELECT stamp_fee FROM stores WHERE id=?').get(A.sid).stamp_fee;
  const C = await priced('متجر H1b مبيعات ج', MAX_SAFE - stamp), edge = await mk(C), r = await one(C.tok, 'sale', { item_id: edge.id, pay: 'cash', received: true });
  assert.equal(r.status, 'applied', JSON.stringify(r)); assert.equal(r.total, MAX_SAFE); assert.equal(db.prepare('SELECT total FROM invoices WHERE store_id=?').get(C.sid).total, MAX_SAFE);
  const D = await priced('متجر H1b مبيعات د', MAX_SAFE - stamp + 1), over = await mk(D);
  REJ(await one(D.tok, 'sale', { item_id: over.id, pay: 'cash', received: true }), 'INVALID', TOTAL_MSG); assert.equal(count(D, 'invoices'), 0);
});

test('M1.2b-H1b — workorder.receive: total_cost المحسوب غير الآمن يُرفض «الإجمالي يتجاوز الحد المسموح» ويبقى الأمر مفتوحاً بلا قطع؛ العادي يُستلم', async () => {
  const F = await freshStore('متجر H1b ورشة'); assert.equal((await one(F.tok, 'price.set', { prices: { 18: 81000, 21: 9e15, 24: 108000 } })).status, 'applied');
  const ws = 'ws-h1b-' + id().slice(0, 8); assert.equal((await one(F.tok, 'workshop.set', { id: ws, name: 'ورشة H1b', phone: '07701112233' })).status, 'applied');
  const mkOrder = async (k, w) => { const it = { id: id(), name: 'للورشة', w, k, origin: 'عراقي محلي', stamped: true }, oid = id(); assert.equal((await one(F.tok, 'item.add', { item: it })).status, 'applied');
    assert.equal((await one(F.tok, 'workorder.create', { id: oid, workshop_id: ws, due: '2026-12-01', w_expected: w * 0.9, item_ids: [it.id] })).status, 'applied'); return { oid, it }; };
  const piece = (k, w) => ({ id: id(), name: 'قطعة', w, k, origin: 'إماراتي', stamped: true });
  const huge = await mkOrder(21, 2), pc = piece(21, 2), nItems = () => db.prepare('SELECT COUNT(*) c FROM items WHERE store_id=?').get(F.sid).c, n0 = nItems();
  REJ(await one(F.tok, 'workorder.receive', { id: huge.oid, items: [pc] }), 'INVALID', TOTAL_MSG);
  assert.equal(db.prepare('SELECT status FROM work_orders WHERE id=?').get(huge.oid).status, 'open'); assert.equal(db.prepare('SELECT COUNT(*) c FROM items WHERE id=?').get(pc.id).c, 0); assert.equal(nItems(), n0);
  assert.equal(db.prepare('SELECT status FROM items WHERE id=?').get(huge.it.id).status, 'عند الورشة', 'القطعة المرسلة لم تُستهلك');
  const fine = await mkOrder(18, 2), ok = await one(F.tok, 'workorder.receive', { id: fine.oid, items: [piece(18, 1.9)], fee: 90000 });
  assert.equal(ok.status, 'applied', JSON.stringify(ok)); assert.ok(Number.isSafeInteger(ok.total_cost) && ok.total_cost >= Math.round(2 * 81000));
});

test('M1.2b-H1b — po.receive: قطعتان الأولى سليمة والثانية قيمتها غير آمنة => يُرفض الاستلام كله ولا تُدرج أي منهما (تراجع المعاملة المتداخلة)', async () => {
  assert.equal((await one(owner, 'supplier.set', { id: 'sp-h1b-test', name: 'مورد H1b', phone: '97150123456' })).status, 'applied');
  const poid = id(); assert.equal((await one(owner, 'po.create', { id: poid, supplier_id: 'sp-h1b-test', currency: 'USD', fx_rate: 1e6, lines: [{ w: 100000, k: 21, origin: 'إماراتي', price: 1e9 }], due: '2026-12-01' })).status, 'applied');
  const p1 = { id: id(), name: 'سليمة', w: 1, k: 21, origin: 'إماراتي', stamped: true, line: 0 }, p2 = { id: id(), name: 'ضخمة', w: 100000, k: 21, origin: 'إماراتي', stamped: true, line: 0 };
  const items0 = db.prepare('SELECT COUNT(*) c FROM items WHERE store_id=?').get(store).c, chg0 = db.prepare('SELECT COUNT(*) c FROM changes WHERE store_id=?').get(store).c;
  REJ(await one(owner, 'po.receive', { po_id: poid, items: [p1, p2] }), 'INVALID', 'قيمة الاستلام تتجاوز الحد المسموح');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM items WHERE id IN (?,?)').get(p1.id, p2.id).c, 0, 'لا القطعة السليمة ولا الضخمة');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM items WHERE store_id=?').get(store).c, items0); assert.equal(db.prepare('SELECT COUNT(*) c FROM changes WHERE store_id=?').get(store).c, chg0, 'لا تغييرات مسرَّبة من الدورة الأولى');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM po_receipts WHERE po_id=?').get(poid).c, 0); assert.equal(db.prepare('SELECT status FROM purchase_orders WHERE id=?').get(poid).status, 'open');
  const ok = await one(owner, 'po.receive', { po_id: poid, items: [p1] }); assert.equal(ok.status, 'applied', JSON.stringify(ok)); assert.equal(db.prepare('SELECT COUNT(*) c FROM items WHERE id=?').get(p1.id).c, 1);
});

test('M1.2b-H1b — billing.extend (تجربة): trial_ends_at + أيام يتجاوز الحد => 400 BAD_DATE «الإجمالي يتجاوز الحد المسموح» دون تغيير؛ الحد بالضبط يُقبل', async () => {
  const F = await freshStore('متجر H1b تجربة'), ext = (b) => admCall('POST', `/subscribers/${F.sid}/extend`, { reason: 'اختبار الحد', ...b }), trialEnd = async () => (await B.getSubscription(db, F.sid)).trial_ends_at;
  assert.equal((await ext({ until: MAX_SAFE - DAY })).s, 200); assert.equal(await trialEnd(), MAX_SAFE - DAY);
  const edge = await ext({ days: 1 }); assert.equal(edge.s, 200, JSON.stringify(edge)); assert.equal(await trialEnd(), MAX_SAFE, 'الحد بالضبط');
  const over = await ext({ days: 1 }); assert.equal(over.s, 400); assert.equal(over.error, 'BAD_DATE'); assert.equal(over.message, TOTAL_MSG); assert.equal(await trialEnd(), MAX_SAFE, 'دون تغيير');
  const G = await freshStore('متجر H1b تجربة عادي'); assert.equal((await admCall('POST', `/subscribers/${G.sid}/extend`, { reason: 'عادي', days: 5 })).s, 200);
});

test('M1.2b-H1b — billing.extend (مدفوع): until آمن لكن until + أيام السماح غير آمن => 400 BAD_DATE دون تغيير؛ الحد بالضبط يُقبل', async () => {
  const F = await freshStore('متجر H1b مدفوع'), plan = await B.getPlanByCode(db, 'basic'), S = await B.getSettings(db), grace = S.grace_days * DAY;
  await B.activate(db, F.sid, { planId: plan.id, period: 'month' });
  const ext = (until) => admCall('POST', `/subscribers/${F.sid}/extend`, { reason: 'اختبار الحد', until }), cur = async () => await B.getSubscription(db, F.sid);
  const ok = await ext(MAX_SAFE - grace); assert.equal(ok.s, 200, JSON.stringify(ok)); let sub = await cur(); assert.equal(sub.period_end, MAX_SAFE - grace); assert.equal(sub.grace_ends_at, MAX_SAFE);
  const over = await ext(MAX_SAFE - grace + 1); assert.equal(over.s, 400); assert.equal(over.error, 'BAD_DATE'); assert.equal(over.message, TOTAL_MSG);
  sub = await cur(); assert.equal(sub.period_end, MAX_SAFE - grace, 'دون تغيير'); assert.equal(sub.grace_ends_at, MAX_SAFE);
});

test('M1.2b-H1b — billing.activate: تجديد مبكر من period_end بعيد جداً (end خارج مدى Date => NaN) يُرفض BAD_DATE دون تغيير؛ التجديد العادي يعمل', async () => {
  const plan = await B.getPlanByCode(db, 'basic'), F = await freshStore('متجر H1b تجديد');
  await B.activate(db, F.sid, { planId: plan.id, period: 'month' });
  assert.equal((await admCall('POST', `/subscribers/${F.sid}/extend`, { reason: 'اختبار الحد', until: 8.64e15 })).s, 200);
  await assert.rejects(() => B.activate(db, F.sid, { planId: plan.id, period: 'month' }), (e) => e.code === 'BAD_DATE' && e.message === TOTAL_MSG);
  const sub = await B.getSubscription(db, F.sid); assert.equal(sub.period_end, 8.64e15, 'دون تغيير'); assert.ok(Number.isSafeInteger(sub.grace_ends_at));
  const G = await freshStore('متجر H1b تجديد عادي'); await B.activate(db, G.sid, { planId: plan.id, period: 'month' });
  const again = await B.activate(db, G.sid, { planId: plan.id, period: 'month' }); assert.ok(Number.isSafeInteger(again.period_end) && Number.isSafeInteger(again.grace_ends_at));
});

test('M1.2b-H1b — الترقية (عرض سعر/طلب دفع): فرق السعر × الأيام المتبقية غير آمن => 400 BAD_DATE ولا يُنشأ طلب؛ الترقية العادية تعمل', async () => {
  const lo = (await admCall('POST', '/plans', { code: 'h1b-lo', name: 'باقة H1b دنيا', prices: { month: 1000 } })).plan, hi = (await admCall('POST', '/plans', { code: 'h1b-hi', name: 'باقة H1b عليا', prices: { month: 1e9 } })).plan;
  assert.ok(lo && hi); assert.equal((await admCall('POST', '/payment-methods', { kind: 'visa', label: 'بطاقة H1b', instructions: 'حوّل', account_holder: 'المالك', account_ref: '4111 1111 1111 7777' })).s, 200);
  const F = await freshStore('متجر H1b ترقية'); await B.activate(db, F.sid, { planId: lo.id, period: 'month' });
  const days = 11e6, until = Date.now() + days * DAY; assert.equal((await admCall('POST', `/subscribers/${F.sid}/extend`, { reason: 'اختبار الحد', until })).s, 200);
  const prod = (1e9 - 1000) * Math.ceil((until - Date.now()) / DAY); assert.ok(prod > MAX_SAFE && prod / 30 < MAX_SAFE, 'الجداء غير آمن والمبلغ وحده آمن');
  const r = await call('POST', '/payments/orders', F.tok, { kind: 'upgrade', plan_id: hi.id });
  assert.equal(r.s, 400, JSON.stringify(r)); assert.equal(r.error, 'BAD_DATE'); assert.equal(r.message, TOTAL_MSG);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM payment_orders WHERE store_id=?').get(F.sid).c, 0);
  await assert.rejects(() => B.quoteUpgrade(db, F.sid, hi.id), (e) => e.code === 'BAD_DATE');
  const G = await freshStore('متجر H1b ترقية عادية'); await B.activate(db, G.sid, { planId: lo.id, period: 'month' });
  const ok = await call('POST', '/payments/orders', G.tok, { kind: 'upgrade', plan_id: hi.id }); assert.equal(ok.s, 200, JSON.stringify(ok)); assert.ok(ok.order.amount_iqd > 0); assert.equal(ok.order.amount_iqd, (await B.quoteUpgrade(db, G.sid, hi.id)).amount_iqd);
});

test('M1.2b-H1b — applyOp: غير المخوَّل بوقت عملية سيئ يتلقى FORBIDDEN (لا «وقت العملية غير صالح»)، والمخوَّل بوقت سيئ يُرفض بوقت الخادم ويُخزَّن في ops', async () => {
  const before = Date.now(), bad1 = op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } }, 1.5), r1 = await push(seller, [bad1]);
  assert.equal(r1.s, 200); REJ(r1.results[0], 'FORBIDDEN', 'لا تملك صلاحية هذه العملية');
  for (const t of ['abc', MAX_SAFE + 2, true]) REJ((await push(seller, [op('settings.set', { aml_enforce: true }, t)])).results[0], 'FORBIDDEN', 'لا تملك صلاحية هذه العملية');
  REJ((await push(seller, [op('no.such.op', {}, 1.5)])).results[0], 'FORBIDDEN', 'لا تملك صلاحية هذه العملية');
  const own = op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } }, 1.5), r2 = (await push(owner, [own])).results[0], after_ = Date.now();
  REJ(r2, 'INVALID', 'وقت العملية غير صالح');
  const row = db.prepare("SELECT t,det FROM audit WHERE store_id=? AND type='عملية مرفوضة' AND det LIKE 'price.set · INVALID: وقت العملية غير صالح%' ORDER BY seq DESC LIMIT 1").get(store);
  assert.ok(row && row.t >= before && row.t <= after_, 'وقت الخادم لا op.t');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM audit WHERE store_id=? AND det LIKE 'price.set · FORBIDDEN%'").get(store).c >= 1, true, 'رفض الصلاحية مسجَّل بسبب FORBIDDEN');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM ops WHERE store_id=? AND op_id IN (?,?)').get(store, bad1.op_id, own.op_id).c, 2, 'الرفضان مخزَّنان في ops');
  const dup = (await push(owner, [own])).results[0]; assert.equal(dup.duplicate, true); assert.equal(dup.code, 'INVALID');
  // قبل guardOp: متجر قراءة فقط (انتهت تجربته وسماحه) يتلقى «وقت العملية غير صالح» لا SUBSCRIPTION_READONLY عند وقت سيئ؛ والوقت الصالح يصل إلى guardOp
  const L = await freshStore('متجر H1b مقفل'); db.prepare('UPDATE subscriptions SET trial_ends_at=? WHERE store_id=?').run(Date.now() - 40 * DAY, L.sid);
  REJ(await one(L.tok, 'price.set', { prices: { 18: 1, 21: 1, 24: 1 } }, 1.5), 'INVALID', 'وقت العملية غير صالح');
  assert.equal((await one(L.tok, 'price.set', { prices: { 18: 1, 21: 1, 24: 1 } })).code, 'SUBSCRIPTION_READONLY');
});
