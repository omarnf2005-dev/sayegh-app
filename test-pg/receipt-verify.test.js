'use strict';
// L.13.3a (docs/migration-plan.md «17. L»؛ خطة المنسّق 2026-12-31، /mnt/project-files/plans/receipt-qr-plan.md): رمز التحقق من الإيصال
// (0024_verify_token.sql وdb.js) وصفحته العامة /r/<رمز> (lib/api/public.ts). منفصل عن npm test (الـ 412 كما هي). يثبت:
//  1. على PostgreSQL وSQLite (جديدة وقديمة تُرقّى): العمودان يقبلان الفراغ، والفهرس الفريد حين يُكتب الرمز؛
//  2. البيع وشراء الكسر والمرتجع: رمز الجهاز يُحفظ كما هو، وبلا رمز يصنعه الخادم، والمشوّه مرفوض برسالة لها رمزها، والمكرّر يُحفظ برمز جديد (M13)؛
//     و/invoices?op=1 يعيده لإعادة الطباعة؛
//  3. الصفحة: المتجر والفرع والرقم والتاريخ بتوقيت بغداد والقطع والإجمالي والحالة (سارٍ، أُرجع منه جزء، أُرجع كاملاً، استُعمل في استبدال)،
//     بلا اسم الزبون ولا هاتفه ولا هويته ولا البائع ولا الدفع؛ وجواب واحد لرمز مجهول أو مشوّه؛ و429 بعد 30 طلباً في الدقيقة؛ وnoindex
//     وno-referrer؛ وبالكوردية ثم العربية لمتجر في الإقليم.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const dbjs = require('../db.js');
const { createApp } = require('../server');
const C = require('../web/src/client/index.ts');
const { withDb } = require('./lib/ops-pg.js');

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
const tokenOf = () => crypto.randomBytes(16).toString('hex');

test('0024 on PostgreSQL: two nullable columns, a partial unique index each, and an old row reads NULL', async () => {
  await withDb(async ({ sql }) => {
    const cols = await sql`SELECT table_name, is_nullable, column_default FROM information_schema.columns WHERE column_name='verify_token' ORDER BY table_name`;
    assert.deepEqual(cols.map((c) => [c.table_name, c.is_nullable, c.column_default]), [['invoices', 'YES', null], ['sale_returns', 'YES', null]]);
    const ix = await sql`SELECT indexname, indexdef FROM pg_indexes WHERE indexname IN ('ux_inv_verify','ux_ret_verify') ORDER BY indexname`;
    assert.equal(ix.length, 2);
    for (const i of ix) assert.match(i.indexdef, /UNIQUE INDEX .* \(verify_token\) WHERE \(verify_token IS NOT NULL\)/, i.indexname);
  });
});

test('db.js: a new SQLite database has the columns and indexes, and an old one gets them at first start', async () => {
  const fresh = await dbjs.open(':memory:');
  const names = (d, t) => d.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  void fresh;
  const file = path.join(os.tmpdir(), `vtok_${process.pid}.db`);
  for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch { /* none */ } }
  await dbjs.open(file);
  let raw = new DatabaseSync(file);
  for (const t of ['invoices', 'sale_returns']) assert.ok(names(raw, t).includes('verify_token'), t);
  // the database as a server before L.13.3 left it: drop the indexes and rebuild the tables without the column
  raw.exec('DROP INDEX ux_inv_verify; DROP INDEX ux_ret_verify; ALTER TABLE invoices DROP COLUMN verify_token; ALTER TABLE sale_returns DROP COLUMN verify_token;');
  raw.close();
  await dbjs.open(file);
  raw = new DatabaseSync(file);
  try {
    for (const t of ['invoices', 'sale_returns']) assert.ok(names(raw, t).includes('verify_token'), t + ' upgraded');
    const ix = raw.prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND name IN ('ux_inv_verify','ux_ret_verify') ORDER BY name").all();
    assert.equal(ix.length, 2);
    for (const i of ix) assert.match(i.sql, /UNIQUE INDEX .* WHERE verify_token IS NOT NULL/);
  } finally { raw.close(); for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch { /* none */ } } }
});

async function shop({ kurdistan = false, branch = false } = {}) {
  const db = await dbjs.open(':memory:'), srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  const base = 'http://localhost:' + srv.address().port;
  const close = () => { srv.closeAllConnections(); srv.close(); };
  try {
    const call = async (m, p, b, t) => (await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined })).json();
    const A = (await call('POST', '/auth/register', { store_name: 'مجوهرات دجلة', name: 'أحمد', password: 'owner-pass-1' })).store_id;
    const r = await call('POST', '/auth/login', { store_id: A, name: 'أحمد', password: 'owner-pass-1' });
    const s = mem(); C.applyLogin(s, r);
    const api = C.createApi((u, o) => fetch(u, o), () => C.load(s).auth.token, base);
    const T = (await call('GET', '/state', null, r.token)).origins[0].name;
    C.enqueue(s, 'price.set', { prices: { 18: 98000, 21: 121000, 24: 141000 } });
    if (kurdistan) C.enqueue(s, 'invoice_info.set', { kurdistan: true });
    if (branch) C.enqueue(s, 'branch.set', { id: 'karrada', name: 'الكرادة' });
    const cid = C.uid();
    C.enqueue(s, 'customer.set', { id: cid, name: 'سارة محمود', phone: '07701112233', id_no: 'ID-778' });
    const ids = { ring: C.uid(), neck: C.uid(), ear: C.uid() };
    for (const [k, name, w] of [['ring', 'خاتم ذهب', 4], ['neck', 'قلادة', 6], ['ear', 'حلق', 3]]) C.enqueue(s, 'item.add', { item: { id: ids[k], name, w, k: 21, origin: T, stamped: true, status: 'جديد' } });
    const res = await C.pushAll(s, api); assert.equal(res.rejected?.length || 0, 0, JSON.stringify(res));
    const push = async () => { const x = await C.pushAll(s, api); return x; };
    const page = async (p, headers = {}) => { const x = await fetch(base + p, { headers }); return { s: x.status, h: Object.fromEntries(x.headers), html: await x.text() }; };
    return { call, r, s, api, push, page, ids, cid, T, close, db };
  } catch (e) { close(); throw e; }
}
const results = (s) => C.load(s);
const q1 = (x, sql, p = []) => x.db.prepare(sql).get(...p), qa = (x, sql, p = []) => x.db.prepare(sql).all(...p);
const PUB = require('../lib/i18n/pub.ts');

test('the sale, the scrap sheet and the return keep the device\'s code, the server makes one when none comes, a bad one is refused, and a repeated one gets a fresh code (M13)', async () => {
  const x = await shop();
  try {
    const t1 = tokenOf(), sale = C.enqueue(x.s, 'sale', { item_ids: [x.ids.ring, x.ids.neck], pay: 'cash', received: true, cust_id: x.cid, verify_token: t1 });
    const old = C.enqueue(x.s, 'sale', { item_ids: [x.ids.ear], pay: 'cash', received: true }); // an app before L.13.3 sends no code
    const kt = tokenOf(), scrap = C.enqueue(x.s, 'scrap.buy', { w: 2, k: 21, price: 111000, received: true, verify_token: kt });
    assert.equal((await x.push()).applied, 3);
    const rows = qa(x, "SELECT id, type, verify_token FROM invoices ORDER BY t, id");
    const by = Object.fromEntries(rows.map((q) => [q.id, q.verify_token]));
    assert.equal(by['inv-' + sale.op_id], t1, 'the device\'s code as sent');
    assert.match(by['inv-' + old.op_id], /^[0-9a-f]{32}$/, 'made by the server when none came');
    assert.notEqual(by['inv-' + old.op_id], t1);
    assert.equal(by['inv-' + scrap.op_id], kt);
    const rt = tokenOf(), ret = C.enqueue(x.s, 'sale.return', { invoice_id: 'inv-' + sale.op_id, item_ids: [x.ids.ring], verify_token: rt });
    assert.equal((await x.push()).applied, 1);
    assert.equal((q1(x, 'SELECT verify_token FROM sale_returns WHERE id=?', ['ret-' + ret.op_id])).verify_token, rt);
    // a bad code: refused before anything is written, with the message's key
    for (const bad of ['ABC', 'g'.repeat(32), 12, t1.toUpperCase()]) {
      const op = C.enqueue(x.s, 'scrap.buy', { w: 1, k: 21, price: 111000, received: true, verify_token: bad });
      const out = await C.pushAll(x.s, x.api);
      assert.equal(out.applied, 0, String(bad));
      const rej = (out.rejected || []).find((q) => q.op_id === op.op_id);
      assert.ok(rej, 'rejected: ' + JSON.stringify(out));
      assert.equal(rej.code, 'INVALID');
      assert.equal(rej.message, 'رمز التحقق من الإيصال غير صالح');
      assert.equal(rej.key, 'ops.verify_token_invalid');
    }
    assert.equal((q1(x, "SELECT COUNT(*) n FROM invoices WHERE type='scrap'")).n, 1, 'nothing written for a bad code');
    // a repeated code (M13): the sheet is kept under a fresh code from the server, not refused for good
    const dup = C.enqueue(x.s, 'scrap.buy', { w: 1, k: 21, price: 111000, received: true, verify_token: kt });
    C.update(x.s, (st) => { st.invL.unshift({ op_id: dup.op_id, type: 'scrap', verify_token: kt }); });
    assert.equal((await C.pushAll(x.s, x.api)).applied, 1);
    const fresh = (q1(x, 'SELECT verify_token FROM invoices WHERE id=?', ['inv-' + dup.op_id])).verify_token;
    assert.match(fresh, /^[0-9a-f]{32}$/);
    assert.notEqual(fresh, kt);
    assert.equal(C.load(x.s).invS.find((e) => e.op_id === dup.op_id).verify_token, fresh, 'the device takes the new code for reprinting');
    // the invoice list for reprinting carries the code, and the return's
    const list = await x.call('GET', '/invoices?op=1', null, x.r.token);
    const row = list.rows.find((q) => q.op_id === sale.op_id);
    assert.equal(row.verify_token, t1);
    assert.equal(row.returns[0].verify_token, rt);
    assert.equal(list.rows.find((q) => q.op_id === old.op_id).verify_token, by['inv-' + old.op_id]);
    assert.equal((await x.call('GET', '/invoices', null, x.r.token)).rows.find((q) => q.no === row.no).verify_token, undefined, 'only with op=1, as the other print fields');
  } finally { x.close(); }
});

test('the page: what the paper says and its status now, nothing about the customer, the seller or the payment', async () => {
  const x = await shop({ branch: true });
  try {
    const t1 = tokenOf(), sale = C.enqueue(x.s, 'sale', { item_ids: [x.ids.ring, x.ids.neck], pay: 'card', card_no: 'POS-71', card_bank: 'مصرف الرافدين', card_last4: '4242', received: true, cust_id: x.cid, customer: { name: 'سارة محمود', id_no: 'ID-778' }, verify_token: t1 });
    const kt = tokenOf(), scrap = C.enqueue(x.s, 'scrap.buy', { w: 2, k: 21, price: 111000, received: true, verify_token: kt });
    assert.equal((await x.push()).applied, 2);
    const inv = q1(x, 'SELECT no, t, total FROM invoices WHERE id=?', ['inv-' + sale.op_id]);
    let p = await x.page('/r/' + t1);
    assert.equal(p.s, 200);
    assert.equal(p.h['x-robots-tag'], 'noindex, nofollow'); assert.equal(p.h['referrer-policy'], 'no-referrer'); assert.equal(p.h['cache-control'], 'no-store');
    assert.equal(p.h['access-control-allow-origin'], undefined, 'no CORS');
    const bd = (t) => new Date(t).toLocaleDateString('en-GB', { timeZone: 'Asia/Baghdad' }), bt = (t) => new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    for (const s of ['<h1>مجوهرات دجلة</h1>', '<div class="k">فرع الفرع الرئيسي</div>', '<h2>فاتورة بيع</h2>', `<div>رقم ${inv.no}</div>`, `التاريخ ${bd(Number(inv.t))} · ${bt(Number(inv.t))}`,
      `خاتم ذهب · 4 غ · عيار 21 · ${x.T}`, `قلادة · 6 غ · عيار 21 · ${x.T}`, `الإجمالي ${Number(inv.total).toLocaleString('en-US')} د.ع`, 'سارٍ: مسجَّل لدى المحل كما هو.']) assert.ok(p.html.includes(s), s + '\n' + p.html);
    for (const s of ['سارة', '07701112233', 'ID-778', 'أحمد', '4242', 'POS-71', 'الرافدين', 'بطاقة', 'نقدي', 'cost']) assert.ok(!p.html.includes(s), 'not on the page: ' + s);
    // a partial return, then the rest
    const r1 = tokenOf(), ret1 = C.enqueue(x.s, 'sale.return', { invoice_id: 'inv-' + sale.op_id, item_ids: [x.ids.ring], verify_token: r1 });
    assert.equal((await x.push()).applied, 1);
    const no1 = (q1(x, 'SELECT no FROM sale_returns WHERE id=?', ['ret-' + ret1.op_id])).no;
    p = await x.page('/r/' + t1); assert.ok(p.html.includes('أُرجع منه جزء: ' + no1), p.html);
    const rp = await x.page('/r/' + r1);
    for (const s of ['<h2>مرتجع بيع</h2>', `<div>رقم ${no1}</div>`, `<div>عن الفاتورة ${inv.no}</div>`, `خاتم ذهب · 4 غ · عيار 21`, 'المبلغ المردود نقداً']) assert.ok(rp.html.includes(s), s);
    assert.ok(!rp.html.includes('قلادة'), 'only the pieces this return brought back');
    C.enqueue(x.s, 'sale.return', { invoice_id: 'inv-' + sale.op_id, item_ids: [x.ids.neck], verify_token: tokenOf() });
    assert.equal((await x.push()).applied, 1);
    p = await x.page('/r/' + t1); assert.match(p.html, /أُرجع كاملاً: R-[^<]*، R-/);
    // the scrap sheet: valid, then used in an exchange
    const sn = (q1(x, 'SELECT no FROM invoices WHERE id=?', ['inv-' + scrap.op_id])).no;
    let kp = await x.page('/r/' + kt);
    for (const s of ['<h2>ورقة شراء كسر</h2>', '2 غ · عيار 21', 'المدفوع للزبون 222,000 د.ع', 'سارٍ']) assert.ok(kp.html.includes(s), s);
    const ex = C.enqueue(x.s, 'sale', { item_ids: [x.ids.ear], pay: 'cash', received: true, ex_op: scrap.op_id, verify_token: tokenOf() });
    assert.equal((await x.push()).applied, 1, 'the exchange sale');
    const en = (q1(x, 'SELECT no FROM invoices WHERE id=?', ['inv-' + ex.op_id])).no;
    kp = await x.page('/r/' + kt); assert.ok(kp.html.includes('استُعمل في استبدال: الفاتورة ' + en), kp.html);
    // unknown and malformed: the same page; a POST and a deeper path are not this page
    const none = await x.page('/r/' + tokenOf()), bad = await x.page('/r/abc'), up = await x.page('/r/' + t1.toUpperCase());
    assert.equal(none.s, 404); assert.equal(bad.s, 404); assert.equal(up.s, 404);
    const unN = (h) => h.replace(/ nonce="[^"]+"/g, ''); // L6: each answer has its own nonce, the rest is the same page
    assert.equal(unN(none.html), unN(bad.html)); assert.equal(unN(none.html), unN(up.html));
    assert.ok(none.html.includes('لم يُعثر على هذا الإيصال. إن طُبع الآن فقد يظهر بعد أن يتصل المحل بالخادم.'));
    assert.equal(none.h['x-robots-tag'], 'noindex, nofollow');
    void sn;
  } finally { x.close(); }
});

test('the limit: 30 lookups a minute from one address, then a 429 page, found or not', async () => {
  const x = await shop();
  try {
    const t1 = tokenOf(); C.enqueue(x.s, 'sale', { item_ids: [x.ids.ring], pay: 'cash', received: true, verify_token: t1 });
    assert.equal((await x.push()).applied, 1);
    let used = 0;
    for (let i = 0; i < 30; i++) { const p = await x.page('/r/' + (i % 2 ? t1 : tokenOf())); assert.ok(p.s === 200 || p.s === 404, String(p.s)); used++; }
    assert.equal(used, 30);
    for (const tk of [t1, tokenOf(), 'x']) {
      const p = await x.page('/r/' + tk);
      assert.equal(p.s, 429, tk); assert.ok(p.html.includes('طلبات كثيرة من هذا الجهاز. حاول بعد دقيقة.'));
    }
    assert.equal((await x.page('/c/' + '0'.repeat(32))).s, 404, 'the portals keep their own way');
  } finally { x.close(); }
});

test('a store in the Kurdistan Region: the page in Kurdish, then Arabic', async () => {
  const x = await shop({ kurdistan: true });
  try {
    const t1 = tokenOf(); C.enqueue(x.s, 'sale', { item_ids: [x.ids.ring], pay: 'cash', received: true, verify_token: t1 });
    assert.equal((await x.push()).applied, 1);
    const p = await x.page('/r/' + t1);
    for (const s of ['<title>پشتڕاستکردنەوەی پسوولە / التحقق من الإيصال</title>', '<h2>پسوولەی فرۆشتن / فاتورة بيع</h2>', `خاتم ذهب · 4 گ / غ · عەیار / عيار 21 · ${x.T}`,
      'کۆی گشتی / الإجمالي', 'Noto Sans Arabic']) assert.ok(p.html.includes(s), s + '\n' + p.html);
    assert.ok(p.html.includes(PUB.pt('ckb_ar', 'pub.r.valid')), 'the status in both');
    assert.equal(PUB.pt('ckb_ar', 'pub.r.valid'), 'دروستە / سارٍ: وەک خۆی لای فرۆشگا تۆمار کراوە. / مسجَّل لدى المحل كما هو.');
    assert.ok(!p.html.includes('<div class="k">لق'), 'one branch: no branch line');
    const none = await x.page('/r/' + tokenOf());
    assert.ok(none.html.includes('لم يُعثر على هذا الإيصال') && !/[ەڕێۆ]/.test(none.html), 'no store found: Arabic');
  } finally { x.close(); }
});

// L.13.3b: the code made on the device, and its link
test('the device makes a fresh 32-hex code each time, and the link is the server\'s own /r/ page', () => {
  const V = require('../web/src/invoice/verify.ts');
  const seen = new Set();
  for (let i = 0; i < 200; i++) { const t = V.newVerifyToken(); assert.match(t, V.VERIFY_RE); seen.add(t); }
  assert.equal(seen.size, 200, 'no repeat');
  const t = V.newVerifyToken();
  assert.equal(V.verifyUrl(t, 'https://dhahab.example/'), 'https://dhahab.example/r/' + t);
  assert.equal(V.verifyUrl(t, 'http://localhost:8080'), 'http://localhost:8080/r/' + t);
  for (const bad of [null, undefined, '', 'abc', t.toUpperCase(), 42]) assert.equal(V.verifyUrl(bad, 'https://x'), null, String(bad));
  const Q = require('../web/src/labels/qr.ts'), A = require('../web/src/admin/admins.ts');
  assert.equal(A.qrPath, Q.qrPath, 'the console draws with the same helper');
  const q = Q.qrPath(V.verifyUrl(t, 'https://dhahab.example'));
  assert.ok(q && q.size > 8 && q.d.startsWith('M'), 'the link fits a QR');
});
