'use strict';
// طلب المالك 2026-12-31 («ايقاف صاحب المحل لظهور qr على الوصولات او تفعيلها ... من الاعدادات»)، وقرارات المنسّق التقنية: الإعداد
// inv_qr لكل متجر (0025_inv_qr.sql وdb.js)، يظهر افتراضياً لكل متجر قديم وجديد، ويغيّره المالك وحده بـ invoice_info.set. يثبت:
//  1. GET /invoice-info يعطي qr صحيحاً افتراضياً، وقاعدة قديمة بلا العمود تأخذه يظهر، وعلى PostgreSQL العمود بقيمته الافتراضية 1؛
//  2. المالك يخفيه ويظهره، والبائع والمحاسب لا (ومدير الفرع في branch-manager.test.js)، وغير المنطقي يُرفض برسالة الخادم، والسجل يذكره؛
//  3. الإخفاء لا يمسّ رمز التحقق: البيع بعده يحفظ verify_token، وصفحة /r/ تعمل؛
//  4. الجهاز: الافتراضي يظهر، وما حُفظ قبل 0025 بلا qr يظهر، وعملية الطابور تخفيه قبل الإرسال.
// منفصل عن npm test (الـ 412 كما هي).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const C = require('../web/src/client/index.ts');
const I = require('../web/src/invoice/info.ts');
const { withDb } = require('./lib/ops-pg.js');

let db, srv, base, O, Sl, Ac, sid;
const call = async (method, p, token, body) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch { /* */ }
  return { s: r.status, ...j, text };
};
let n = 0;
const push = async (token, payload) => (await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id: `op-qr-${++n}`, type: 'invoice_info.set', payload, t: Date.now() }] })).results[0];
const qr = async (t = O) => (await call('GET', '/invoice-info', t)).qr;
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  sid = (await call('POST', '/auth/register', null, { store_name: 'متجر الرمز', name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
  O = (await call('POST', '/auth/login', null, { store_id: sid, name: 'مالك', password: 'password-1' })).token;
  await call('POST', '/users', O, { name: 'بائع', role: 'seller', password: 'password-2' });
  Sl = (await call('POST', '/auth/login', null, { store_id: sid, name: 'بائع', password: 'password-2' })).token;
  await call('POST', '/users', O, { name: 'محاسب', role: 'accountant', password: 'password-3' });
  Ac = (await call('POST', '/auth/login', null, { store_id: sid, name: 'محاسب', password: 'password-3' })).token;
});
after(async () => { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); });

test('shown by default: every role reads qr true, and an older SQLite database gets the column shown', async () => {
  for (const t of [O, Sl, Ac]) assert.equal(await qr(t), true);
  const file = path.join(os.tmpdir(), `invqr_${process.pid}.db`);
  for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch { /* none */ } }
  await dbjs.open(file);
  let raw = new DatabaseSync(file);
  raw.exec("INSERT INTO stores(id,name,created_at) VALUES('old','قديم',1)");
  raw.exec('ALTER TABLE stores DROP COLUMN inv_qr');
  raw.close();
  await dbjs.open(file);
  raw = new DatabaseSync(file);
  try { assert.equal(raw.prepare("SELECT inv_qr FROM stores WHERE id='old'").get().inv_qr, 1); }
  finally { raw.close(); for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch { /* none */ } } }
});

test('0025 on PostgreSQL: inv_qr is NOT NULL with default 1', async () => {
  await withDb(async ({ sql }) => {
    const [c] = await sql`SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name='stores' AND column_name='inv_qr'`;
    assert.deepEqual([c.is_nullable, c.column_default], ['NO', '1']);
  });
});

test('the owner hides and shows it; a seller or an accountant cannot; a value that is not yes or no is refused; the audit says which', async () => {
  for (const t of [Sl, Ac]) assert.equal((await push(t, { qr: false })).code, 'FORBIDDEN');
  for (const v of ['no', 0, null]) { const r = await push(O, { qr: v }); assert.equal(r.status, 'rejected', JSON.stringify(v)); assert.equal(r.message, 'رمز QR للتحقق: نعم أو لا'); }
  assert.equal(await qr(), true, 'nothing changed');
  assert.equal((await push(O, { qr: false })).status, 'applied');
  assert.equal(await qr(Sl), false, 'every role reads it hidden');
  const det = async () => (await call('GET', '/audit?type=' + encodeURIComponent('معلومات الفاتورة'), O)).rows.map((r) => r.det);
  assert.equal((await det())[0], 'رمز QR للتحقق: مخفي');
  assert.equal((await push(O, { address: 'بغداد' })).status, 'applied');
  assert.equal(await qr(), false, 'another field leaves it as it is');
  assert.equal((await push(O, { qr: true })).status, 'applied');
  assert.equal((await det())[0], 'رمز QR للتحقق: يظهر');
  assert.equal(await qr(), true);
});

test('hidden, a sale still keeps its verification code and the page still works', async () => {
  assert.equal((await push(O, { qr: false })).status, 'applied');
  const s = mem(); C.applyLogin(s, await call('POST', '/auth/login', null, { store_id: sid, name: 'مالك', password: 'password-1' }));
  const api = C.createApi((u, o) => fetch(u, o), () => C.load(s).auth.token, base);
  const T = (await call('GET', '/state', O)).origins[0].name, id = C.uid(), tok = crypto.randomBytes(16).toString('hex');
  C.enqueue(s, 'price.set', { prices: { 18: 98000, 21: 121000, 24: 141000 } });
  C.enqueue(s, 'item.add', { item: { id, name: 'خاتم', w: 4, k: 21, origin: T, stamped: true, status: 'جديد' } });
  C.enqueue(s, 'sale', { item_ids: [id], pay: 'cash', received: true, verify_token: tok });
  const res = await C.pushAll(s, api); assert.equal(res.rejected?.length || 0, 0, JSON.stringify(res));
  assert.equal(db.prepare('SELECT verify_token FROM invoices WHERE store_id=? AND type=?').get(sid, 'sale').verify_token, tok);
  const p = await fetch(base + '/r/' + tok);
  assert.equal(p.status, 200);
  assert.ok((await p.text()).includes('متجر الرمز'));
  assert.equal((await push(O, { qr: true })).status, 'applied');
});

test('on the device: shown by default, shown for info saved before 0025, and hidden by a queued change before it is sent', () => {
  const s = mem();
  C.applyLogin(s, { token: 't', store_id: 'S1', user: { id: 'u', name: 'مالك', role: 'owner' }, store: { id: 'S1', name: 'متجر' } });
  assert.equal(I.infoOf(s).qr, true);
  const { qr: _drop, ...old } = I.DEFAULT; void _drop;
  s.setItem(I.IKEY, JSON.stringify({ sid: 'S1', info: old }));
  assert.equal(I.infoOf(s).qr, true, 'saved before 0025');
  C.enqueue(s, 'invoice_info.set', { qr: false });
  assert.equal(I.infoOf(s).qr, false);
  C.enqueue(s, 'invoice_info.set', { qr: 'x' });
  assert.equal(I.infoOf(s).qr, false, 'a value the server refuses changes nothing');
});
