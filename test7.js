'use strict';
// المرحلة 2: المدفوعات اليدوية والإيصالات والاسترداد وواجهة المزوّد
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open } = require('./db');
const { createApp, totp } = require('./server');
const B = require('./billing');
const A = require('./admin');
const P = require('./payments');
const DAY = B.DAY;

const PNG = (n = 200) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(n)]);
const JPG = (n = 200) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(n)]);
const WEBP = (n = 200) => Buffer.concat([Buffer.from('RIFF'), crypto.randomBytes(4), Buffer.from('WEBP'), crypto.randomBytes(n)]);
const PDF = (n = 200) => Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(n)]);
const proof = (buf) => ({ name: 'receipt', data: buf.toString('base64') });
let refSeq = 0; const ref = () => 'TX' + Date.now().toString(36).toUpperCase() + (++refSeq);
// كل خادم اختبار يُغلق في النهاية حتى إن فشل تأكيد قبل h.close() في اختباره، فيفشل الملف بوضوح بدل أن تبقى العملية معلّقة
// بخادم مفتوح (قرار المنسّق بعد M1.4.7، PR #152). الإغلاق المكرر لا يضر: srv.close بلا رد نداء لا يرمي، وrmSync بـ force.
const HARNESSES = [];
after(() => { for (const c of HARNESSES) if (c.srv.listening) c.close(); });

async function harness() {
  const db = await open(':memory:'), uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-up-')), srv = http.createServer(createApp(db, { uploadDir })); await new Promise((r) => srv.listen(0, r)); const base = 'http://localhost:' + srv.address().port;
  const raw = async (method, p, token, body) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined }); const ct = r.headers.get('content-type') || ''; return { s: r.status, headers: r.headers, ...(ct.includes('json') ? await r.json() : { text: await r.text() }) }; };
  const adm = (m, p, t, b) => raw(m, '/admin/api' + p, t, b);
  const mkAdmin = async (name, role) => { const a = await A.createAdmin(db, { name, password: 'admin-pass-123', role }); const r = await adm('POST', '/login', null, { name, password: 'admin-pass-123', code: totp(a.totp_secret) }); return { ...a, token: r.token }; };
  const store = async (name = 'متجر ' + crypto.randomUUID().slice(0, 5)) => { const reg = await raw('POST', '/auth/register', null, { store_name: name, name: 'مالك', password: 'password-1', password_confirm: 'password-1' }); const lg = await raw('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' }); return { id: reg.store_id, name, token: lg.token }; };
  const pid = async (code) => (await B.getPlanByCode(db, code)).id;
  const ctx = { db, srv, base, uploadDir, raw, adm, mkAdmin, store, pid, close: () => { srv.close(); fs.rmSync(uploadDir, { recursive: true, force: true }); } };
  HARNESSES.push(ctx);
  ctx.method = async (owner, b = {}) => (await adm('POST', '/payment-methods', owner.token, { kind: 'visa', label: 'بطاقة فيزا', instructions: 'حوّل المبلغ ثم أرسل الإيصال', account_holder: 'المالك', account_ref: '4111 1111 1111 1234', ...b })).method;
  ctx.order = async (st, plan = 'pro', period = 'month', kind) => { const r = await raw('POST', '/payments/orders', st.token, { plan_id: await pid(plan), period, kind }); assert.equal(r.s, 200, JSON.stringify(r)); return r.order; };
  ctx.submit = (st, orderId, methodId, o = {}) => raw('POST', '/payments/orders/submit', st.token, { order_id: orderId, method_id: methodId, reference_no: ref(), paid_at: Date.now(), amount: o.amount, proof: proof(PNG()), ack_refund_policy: true, ...o });
  ctx.paid = async (st, plan = 'pro', period = 'month', kind, methodId) => { const o = await ctx.order(st, plan, period, kind); const s = await ctx.submit(st, o.id, methodId, { amount: o.amount_iqd }); assert.equal(s.s, 200, JSON.stringify(s)); return o; };
  return ctx;
}

test('طرق الاستلام: التشفير والإخفاء والصلاحيات', async () => {
  const h = await harness(); const owner = await h.mkAdmin('own1', 'owner'), fin = await h.mkAdmin('fin1', 'finance'), sup = await h.mkAdmin('sup1', 'support'), st = await h.store();
  assert.equal((await h.raw('POST', '/payments/orders', st.token, { plan_id: await h.pid('pro'), period: 'month' })).error, 'NO_METHOD'); assert.equal((await h.raw('GET', '/payments/methods', st.token)).methods.length, 0);
  const bad = (b, code) => h.adm('POST', '/payment-methods', owner.token, b).then((r) => assert.equal(r.error, code, code));
  await bad({ kind: 'crypto', label: 'x' }, 'BAD_KIND'); await bad({ kind: 'visa', label: 'ب' }, 'BAD_LABEL'); await bad({ kind: 'visa', label: 'بطاقة', account_ref: '12' }, 'BAD_ACCOUNT'); await bad({ kind: 'visa', label: 'بطاقة', account_ref: '4111; DROP TABLE' }, 'BAD_ACCOUNT');
  const m = await h.method(owner); assert.equal(m.account_hint, '•••• 1234'); assert.equal(m.account_ref, undefined, 'console never reveals the full number');
  const dbRow = h.db.prepare('SELECT account_ref FROM payment_methods').get().account_ref; assert.ok(dbRow.startsWith('v2:' + require('./lib/auth/keys.ts').currentKid('payment-method') + ':') && !dbRow.includes('4111') && !dbRow.includes('1234'), 'encrypted at rest');
  const sm = await h.raw('GET', '/payments/methods', st.token); assert.equal(sm.methods[0].account_ref, '4111 1111 1111 1234'); assert.equal(sm.methods[0].label, 'بطاقة فيزا');
  await h.raw('POST', '/users', st.token, { name: 'بائع', role: 'seller', password: 'seller-pass-1' }); const sl = (await h.raw('POST', '/auth/login', null, { store_id: st.id, name: 'بائع', password: 'seller-pass-1' })).token;
  assert.equal((await h.raw('GET', '/payments/methods', sl)).s, 403, 'sellers never see the payee card'); assert.equal((await h.raw('GET', '/payments/methods')).s, 401);
  assert.equal((await h.adm('POST', '/payment-methods/' + m.id, owner.token, { active: false })).method.active, false); assert.equal((await h.raw('GET', '/payments/methods', st.token)).methods.length, 0, 'inactive methods are hidden');
  assert.equal((await h.adm('POST', '/payment-methods/' + m.id, owner.token, { active: true, label: 'فيزا (محدّثة)' })).method.account_hint, '•••• 1234', 'blank account keeps the stored number');
  assert.equal((await h.adm('POST', '/payment-methods/' + m.id, owner.token, { account_ref: '5500 0000 0000 9876' })).method.account_hint, '•••• 9876'); assert.equal((await h.adm('POST', '/payment-methods/' + m.id, owner.token, { clear_account: true })).method.has_account, false);
  assert.equal((await h.adm('GET', '/payment-methods', fin.token)).s, 200); assert.equal((await h.adm('POST', '/payment-methods', fin.token, { kind: 'visa', label: 'ممنوع' })).s, 403); assert.equal((await h.adm('GET', '/payment-methods', sup.token)).s, 403);
  assert.equal((await h.adm('POST', '/payment-methods/ghost', owner.token, { label: 'x' })).s, 404);
  // الحقول التي يمكن أن تحمل رقم البطاقة فقط (قرار المدير الفني بتفويض المالك 2026-12-22، ومعها reason لأنه نص حر): admin_id (UUID عشوائي) وt كانا يحويان «4111» صدفةً أحياناً
  const log = JSON.stringify(h.db.prepare("SELECT target, before, after, reason FROM platform_audit WHERE action LIKE 'method.%' ORDER BY id").all()); assert.ok(!log.includes('4111 1111 1111 1234') && !log.includes('5500 0000 0000 9876') && !log.includes('4111') && log.includes('•••• 1234'), 'audit stores a masked hint only'); h.close();
});

test('عرض السعر يطابق الإجراء الحقيقي بكل قواعده', async () => {
  const h = await harness(); const owner = await h.mkAdmin('own1', 'owner'); await h.method(owner); const st = await h.store(); const q = (o) => h.raw('GET', '/payments/quote?' + new URLSearchParams(o), st.token);
  const r = await q({ kind: 'subscribe', plan_id: await h.pid('pro'), period: 'month' }); assert.equal(r.s, 200); assert.equal(r.kind, 'subscribe'); assert.equal(r.amount_iqd, 50000); assert.ok(Math.abs(r.new_period_end - B.addMonths(Date.now(), 1)) < 5000);
  assert.equal((await q({ kind: 'renew', plan_id: await h.pid('pro'), period: 'quarter' })).kind, 'subscribe', 'the server decides subscribe vs renew'); assert.equal((await q({ plan_id: await h.pid('pro'), period: 'week' })).error, 'BAD_PERIOD');
  assert.equal((await q({ plan_id: await h.pid('trial'), period: 'month' })).error, 'BAD_PLAN'); assert.equal((await q({ plan_id: 'ghost', period: 'month' })).error, 'BAD_PLAN');
  h.db.prepare("UPDATE plan_prices SET active=0 WHERE plan_id=? AND period='quarter'").run(await h.pid('basic')); assert.equal((await q({ plan_id: await h.pid('basic'), period: 'quarter' })).error, 'NO_PRICE');
  h.db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('b2',?,'2',1)").run(st.id); assert.equal((await q({ plan_id: await h.pid('basic'), period: 'month' })).error, 'LIMITS_EXCEEDED', 'limits validated at quote time'); h.db.prepare("UPDATE branches SET active=0 WHERE id='b2'").run();
  await B.activate(h.db, st.id, { planId: await h.pid('pro'), period: 'month' }); const sub = await B.getSubscription(h.db, st.id);
  const ren = await q({ plan_id: await h.pid('pro'), period: 'month' }); assert.equal(ren.kind, 'renew'); assert.equal(ren.new_period_start, sub.period_end); assert.equal(ren.new_period_end, B.addMonths(sub.period_end, 1));
  assert.equal((await q({ plan_id: await h.pid('advanced'), period: 'month' })).error, 'USE_UPGRADE_OR_SCHEDULE');
  const up = await q({ kind: 'upgrade', plan_id: await h.pid('advanced') }); assert.equal(up.kind, 'upgrade'); assert.equal(up.amount_iqd, (await B.quoteUpgrade(h.db, st.id, (await h.pid('advanced')))).amount_iqd); { const qd = await B.quoteUpgrade(h.db, st.id, (await h.pid('advanced'))), PD = { month: 30, quarter: 90, year: 365 }[qd.period], num = BigInt((qd.to.price_iqd - qd.from.price_iqd) * qd.remaining_days) * 2n + BigInt(PD); assert.equal(up.amount_iqd, Number(num / (2n * BigInt(PD)))); }
  assert.equal((await q({ kind: 'upgrade', plan_id: await h.pid('basic') })).error, 'NOT_AN_UPGRADE'); assert.equal(h.db.prepare("SELECT COUNT(*) c FROM subscription_events WHERE type LIKE 'upgraded'").get().c, 0, 'quotes leave no trace');
  assert.equal((await B.getSubscription(h.db, st.id)).plan_id, await h.pid('pro'), 'quote did not change the subscription');
  await B.setSuspended(h.db, st.id, true, { reason: 'اختبار الإيقاف' }); assert.equal((await q({ plan_id: await h.pid('pro'), period: 'month' })).error, 'SUSPENDED'); await B.setSuspended(h.db, st.id, false, { reason: 'اختبار الإيقاف' });
  const pt = await h.store(); h.db.prepare("UPDATE subscriptions SET kind='partner',plan_id=? WHERE store_id=?").run(await h.pid('partner'), pt.id); assert.equal((await h.raw('GET', '/payments/quote?' + new URLSearchParams({ plan_id: await h.pid('pro'), period: 'month' }), pt.token)).error, 'PARTNER'); h.close();
});

test('طلبات الدفع: تجميد المبلغ، التكرار، الحد الأقصى، الإلغاء، والانتهاء', async () => {
  const h = await harness(); const owner = await h.mkAdmin('own1', 'owner'); await h.method(owner); const st = await h.store(), other = await h.store();
  const o1 = await h.order(st, 'pro', 'month'); assert.equal(o1.status, 'pending'); assert.equal(o1.amount_iqd, 50000); assert.ok(Math.abs(o1.expires_at - o1.created_at - 48 * 36e5) < 1000, '48 hours');
  assert.equal((await h.order(st, 'pro', 'month')).id, o1.id, 'identical open order is reused');
  const idem = await h.raw('POST', '/payments/orders', st.token, { plan_id: await h.pid('basic'), period: 'month', idempotency_key: 'k-1' }), idem2 = await h.raw('POST', '/payments/orders', st.token, { plan_id: await h.pid('basic'), period: 'month', idempotency_key: 'k-1' }); assert.equal(idem.order.id, idem2.order.id);
  await h.adm('POST', '/plans/' + await h.pid('pro'), owner.token, { prices: { month: 99000 } }); assert.equal(h.db.prepare('SELECT amount_iqd FROM payment_orders WHERE id=?').get(o1.id).amount_iqd, 50000, 'the amount is frozen');
  assert.equal((await h.order(st, 'pro', 'month')).id, o1.id);
  await h.order(st, 'advanced', 'month'); const four = await h.raw('POST', '/payments/orders', st.token, { plan_id: await h.pid('pro'), period: 'year' }); assert.equal(four.s, 409); assert.equal(four.error, 'TOO_MANY_OPEN');
  assert.equal((await h.raw('GET', '/payments/order?id=' + o1.id, other.token)).s, 404, 'other stores cannot read it'); assert.equal((await h.raw('POST', '/payments/orders/cancel', other.token, { id: o1.id })).s, 404);
  assert.equal((await h.raw('POST', '/payments/orders/cancel', st.token, { id: o1.id })).order.status, 'cancelled'); assert.equal((await h.raw('POST', '/payments/orders/cancel', st.token, { id: o1.id })).error, 'NOT_CANCELLABLE');
  const o2 = await h.order(st, 'pro', 'quarter'); h.db.prepare('UPDATE payment_orders SET expires_at=? WHERE id=?').run(Date.now() - 1000, o2.id);
  const s = await h.submit(st, o2.id, h.db.prepare('SELECT id FROM payment_methods').get().id, { amount: o2.amount_iqd }); assert.equal(s.error, 'ORDER_EXPIRED'); assert.equal(h.db.prepare('SELECT status FROM payment_orders WHERE id=?').get(o2.id).status, 'expired');
  const list = await h.raw('GET', '/payments/orders', st.token); assert.ok(list.orders.length >= 3 && list.orders.every((o) => !('submission' in o) || o.submission === null || o.submission.flags === undefined)); assert.equal((await h.raw('GET', '/payments/orders', await (async () => (await h.raw('POST', '/auth/login', null, { store_id: st.id, name: 'مالك', password: 'password-1' })).token)())).orders.length, list.orders.length);
  h.db.prepare("UPDATE payment_orders SET status='pending',expires_at=? WHERE id=?").run(Date.now() - 5, o1.id); assert.equal(await P.expireOrders(h.db), 1); assert.equal((await P.getOrder(h.db, o1.id)).status, 'expired'); h.close();
});

test('تأكيد الدفع: كل قواعد التحقق من المدخلات والملف', async () => {
  const h = await harness(); const owner = await h.mkAdmin('own1', 'owner'), m = await h.method(owner); const st = await h.store(); const o = await h.order(st); const files = () => (fs.existsSync(path.join(h.uploadDir, 'payments')) ? fs.readdirSync(path.join(h.uploadDir, 'payments')).length : 0);
  const sub = (b) => h.raw('POST', '/payments/orders/submit', st.token, { order_id: o.id, method_id: m.id, reference_no: ref(), paid_at: Date.now(), amount: 50000, proof: proof(PNG()), ack_refund_policy: true, ...b }); const err = async (b, code) => { const r = await sub(b); assert.equal(r.error, code, code + ' ← ' + JSON.stringify(r)); assert.equal(files(), 0, 'no file left behind for ' + code); };
  await err({ ack_refund_policy: false }, 'ACK_REQUIRED'); await err({ ack_refund_policy: undefined }, 'ACK_REQUIRED'); await err({ method_id: 'ghost' }, 'BAD_METHOD'); await err({ reference_no: 'ab' }, 'BAD_REFERENCE'); await err({ reference_no: 'x y z 123' }, 'BAD_REFERENCE'); await err({ reference_no: "1; DROP" }, 'BAD_REFERENCE');
  await err({ paid_at: o.created_at - 2 * DAY }, 'BAD_DATE'); await err({ paid_at: Date.now() + 3600e3 }, 'BAD_DATE'); await err({ paid_at: 'yesterday' }, 'BAD_DATE'); await err({ amount: 50.5 }, 'BAD_AMOUNT'); await err({ amount: -1 }, 'BAD_AMOUNT'); await err({ amount: '5' }, 'BAD_AMOUNT');
  await err({ proof: undefined }, 'PROOF_REQUIRED'); await err({ proof: { data: '' } }, 'PROOF_REQUIRED'); await err({ proof: { data: '!!!' } }, 'BAD_PROOF');
  for (const [name, buf] of [['gif', Buffer.concat([Buffer.from('GIF89a'), crypto.randomBytes(50)])], ['exe', Buffer.concat([Buffer.from('MZ'), crypto.randomBytes(50)])], ['html', Buffer.from('<html><script>alert(1)</script></html>')], ['text', Buffer.from('hello receipt')], ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')]]) await err({ proof: proof(buf) }, 'BAD_PROOF_TYPE');
  await err({ proof: proof(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(P.MAX_PROOF)])) }, 'PROOF_TOO_LARGE');
  const ok = await sub({ reference_no: 'ab-12/cd', proof: { name: 'x.exe', data: 'data:image/png;base64,' + PNG().toString('base64') } }); assert.equal(ok.s, 200, JSON.stringify(ok)); assert.equal(ok.order.status, 'submitted'); assert.equal(ok.order.submission.reference_no, 'AB-12/CD', 'reference normalised'); assert.equal(ok.order.submission.flags, undefined, 'flags are internal');
  const sbRow = h.db.prepare('SELECT * FROM payment_submissions').get(); assert.equal(sbRow.proof_mime, 'image/png'); assert.match(sbRow.proof_path, /^payments[\\/][0-9a-f-]{36}\.png$/); assert.ok(fs.existsSync(path.join(h.uploadDir, sbRow.proof_path))); assert.ok(!/exe/.test(sbRow.proof_path), 'the declared name/extension is ignored');
  assert.equal(sbRow.policy_version, 1); assert.equal((await sub({})).error, 'BAD_STATE', 'cannot resubmit');
  for (const [i, [mime, buf]] of [['image/jpeg', JPG()], ['image/webp', WEBP()], ['application/pdf', PDF()]].entries()) { const od = await h.order(st, ['basic', 'advanced', 'pro'][i], i === 2 ? 'year' : 'month'); const r = await h.submit(st, od.id, m.id, { amount: od.amount_iqd, proof: proof(buf) }); assert.equal(r.s, 200, mime); assert.equal(h.db.prepare('SELECT proof_mime FROM payment_submissions WHERE order_id=?').get(od.id).proof_mime, mime); if (i === 1) break; }
  h.close();
});

test('أعلام المراجعة والمراجع المكررة وتنظيف الملفات', async () => {
  const h = await harness(); const owner = await h.mkAdmin('own1', 'owner'), m = await h.method(owner), m2 = await h.method(owner, { kind: 'zaincash', label: 'زين كاش', account_ref: '07701234567' }); const st = await h.store(), st2 = await h.store();
  const flagsOf = (id) => JSON.parse(h.db.prepare('SELECT flags FROM payment_submissions WHERE order_id=?').get(id).flags); const o1 = await h.order(st, 'pro', 'month');
  await h.submit(st, o1.id, m.id, { amount: 50000 - 400 }); assert.deepEqual(flagsOf(o1.id), [], 'within 1%'); const o2 = await h.order(st, 'basic', 'month'); await h.submit(st, o2.id, m.id, { amount: 25000 - 250 }); assert.deepEqual(flagsOf(o2.id), ['amount_mismatch'], 'exactly 1% off is flagged');
  const o3 = await h.order(st, 'advanced', 'month'); await h.submit(st, o3.id, m.id, { amount: 90000 }); assert.deepEqual(flagsOf(o3.id), ['amount_mismatch']);
  const same = PNG(300); const a = await h.order(st2, 'pro', 'month'), b = await h.order(st2, 'basic', 'month'); await h.submit(st2, a.id, m.id, { amount: 50000, proof: proof(same) }); assert.deepEqual(flagsOf(a.id), []); await h.submit(st2, b.id, m.id, { amount: 25000, proof: proof(same) }); assert.deepEqual(flagsOf(b.id), ['duplicate_proof'], 'same image reused');
  const c = await h.order(st2, 'advanced', 'month'); const files = () => fs.readdirSync(path.join(h.uploadDir, 'payments')).length, before = files(); const dup = await h.submit(st2, c.id, m.id, { amount: 100000, reference_no: 'dup-ref-1' }); assert.equal(dup.s, 200);
  const st3 = await h.store(); const d2 = await h.order(st3, 'pro', 'quarter'); const n0 = files(); const r2 = await h.submit(st3, d2.id, m.id, { amount: 140000, reference_no: 'DUP-REF-1' }); assert.equal(r2.s, 409); assert.equal(r2.error, 'DUPLICATE_REFERENCE'); assert.equal(files(), n0, 'the rejected upload is removed'); assert.equal(h.db.prepare('SELECT status FROM payment_orders WHERE id=?').get(d2.id).status, 'pending', 'order stays pending');
  assert.equal((await h.submit(st3, d2.id, m2.id, { amount: 140000, reference_no: 'DUP-REF-1' })).s, 200, 'the same reference on another method is a different transaction'); assert.ok(before >= 2); h.close();
});

test('الاعتماد: الاشتراك والتجديد والترقية، إيصالات متسلسلة، وذرّية', async () => {
  const h = await harness(); const owner = await h.mkAdmin('own1', 'owner'), fin = await h.mkAdmin('fin1', 'finance'), sup = await h.mkAdmin('sup1', 'support'), m = await h.method(owner); const st = await h.store(), other = await h.store();
  const year = P.receiptYear(Date.now()) /* the receipt year is Baghdad's (3b PR 12): 21:00 to 24:00 UTC on 31 December it is already the next */, act = (id, who = fin) => h.adm('POST', `/payments/${id}/approve`, who.token, { note: 'تمت المطابقة' });
  const o1 = await h.paid(st, 'pro', 'month', undefined, m.id); assert.equal((await P.getOrder(h.db, o1.id)).status, 'submitted'); assert.equal((await act(o1.id, sup)).s, 403, 'support cannot approve'); assert.equal((await B.entitlement(h.db, st.id)).kind, 'trial', 'nothing changed');
  const r1 = await act(o1.id); assert.equal(r1.s, 200); assert.equal(r1.receipt_no, `SUB-${year}-0001`); const sub = await B.getSubscription(h.db, st.id); assert.equal(sub.kind, 'paid'); assert.equal(sub.plan_id, await h.pid('pro')); assert.ok(Math.abs(sub.period_end - B.addMonths(Date.now(), 1)) < 5000); assert.equal(sub.price_snapshot.price_iqd, 50000);
  assert.equal((await B.entitlement(h.db, st.id)).status, 'active'); assert.equal((await act(o1.id)).error, 'ALREADY_DECIDED'); assert.equal(h.db.prepare('SELECT COUNT(*) c FROM receipts').get().c, 1, 'no double activation / receipt');
  const o2 = await h.paid(st, 'pro', 'month', undefined, m.id), r2 = await act(o2.id); assert.equal(r2.receipt_no, `SUB-${year}-0002`); assert.equal((await B.getSubscription(h.db, st.id)).period_end, B.addMonths(sub.period_end, 1), 'early renewal extends from the old end');
  const quote = await B.quoteUpgrade(h.db, st.id, (await h.pid('advanced'))); const o3 = await h.paid(st, 'advanced', null, 'upgrade', m.id); assert.equal(o3.amount_iqd, quote.amount_iqd); const r3 = await act(o3.id); assert.equal(r3.receipt_no, `SUB-${year}-0003`); assert.equal((await B.getSubscription(h.db, st.id)).plan_id, await h.pid('advanced')); assert.equal((await B.getSubscription(h.db, st.id)).price_snapshot.prorated_iqd, quote.amount_iqd);
  const rc = await h.raw('GET', '/payments/receipt?no=' + r1.receipt_no, st.token); assert.equal(rc.receipt.amount_iqd, 50000); assert.equal(rc.receipt.plan_name, 'الاحترافية'); assert.equal(rc.receipt.reference_no.startsWith('TX'), true); assert.equal((await h.raw('GET', '/payments/receipt?no=' + r1.receipt_no, other.token)).s, 404); assert.equal((await h.raw('GET', '/payments/receipt?no=NOPE', st.token)).s, 404);
  assert.throws(() => h.db.prepare("UPDATE receipts SET amount_iqd=1").run(), /immutable/); assert.throws(() => h.db.prepare('DELETE FROM receipts').run(), /immutable/);
  // ذرّية: فشل منطق الاشتراك لا يترك أثراً ولا يستهلك رقم إيصال
  const bad = await h.store(); const ob = await h.paid(bad, 'pro', 'month', undefined, m.id); h.db.prepare("UPDATE plans SET max_users=1 WHERE id=?").run(await h.pid('pro')); await h.raw('POST', '/users', bad.token, { name: 'ب', role: 'seller', password: 'seller-pass-1' });
  const fail = await act(ob.id); assert.equal(fail.s, 409); assert.equal(fail.error, 'LIMITS_EXCEEDED'); assert.equal((await P.getOrder(h.db, ob.id)).status, 'submitted'); assert.equal((await B.getSubscription(h.db, bad.id)).kind, 'trial'); assert.equal(h.db.prepare('SELECT COUNT(*) c FROM receipts').get().c, 3);
  h.db.prepare("UPDATE plans SET max_users=10 WHERE id=?").run(await h.pid('pro')); const okb = await act(ob.id); assert.equal(okb.receipt_no, `SUB-${year}-0004`, 'gapless numbering after a rolled-back attempt');
  // سباق: اعتمادان متوازيان
  const rc2 = await h.store(); const oc = await h.paid(rc2, 'basic', 'month', undefined, m.id); const both = await Promise.all([act(oc.id), act(oc.id)]); assert.deepEqual(both.map((x) => x.s).sort(), [200, 409]); assert.equal(h.db.prepare("SELECT COUNT(*) c FROM receipts WHERE order_id=?").get(oc.id).c, 1);
  // الرفض
  const rj = await h.store(); const orj = await h.paid(rj, 'basic', 'month', undefined, m.id); assert.equal((await h.adm('POST', `/payments/${orj.id}/reject`, fin.token, { reason: 'x' })).error, 'REASON_REQUIRED'); assert.equal((await h.adm('POST', `/payments/${orj.id}/reject`, sup.token, { reason: 'سبب كافٍ' })).s, 403);
  assert.equal((await h.adm('POST', `/payments/${orj.id}/reject`, fin.token, { reason: 'لم يصلنا المبلغ في الحساب' })).order.status, 'rejected'); assert.equal((await h.adm('POST', `/payments/${orj.id}/reject`, fin.token, { reason: 'مرة ثانية' })).error, 'ALREADY_DECIDED'); assert.equal((await act(orj.id)).error, 'ALREADY_DECIDED');
  assert.equal((await h.raw('GET', '/payments/order?id=' + orj.id, rj.token)).order.decision_reason, 'لم يصلنا المبلغ في الحساب'); assert.equal((await B.getSubscription(h.db, rj.id)).kind, 'trial');
  const pend = await h.order(rj, 'pro', 'month'); assert.equal((await act(pend.id)).error, 'ALREADY_DECIDED', 'a never-submitted order cannot be approved manually');
  // سنة جديدة = عدّاد جديد
  const db2 = await open(':memory:'), s2 = 'store-y'; db2.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)').run(s2, 'سنة', 1); db2.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('main',?,'م',1)").run(s2); await B.startTrial(db2, s2, { now: Date.UTC(2026, 11, 30) });
  const up = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-y-')); db2.prepare("INSERT INTO payment_methods(id,kind,label,instructions,account_holder,account_ref,active,sort,created_at) VALUES('m','visa','v','','','',1,0,1)").run();
  const T = (y, mo, d) => Date.UTC(y, mo, d, 10); const run = async (now) => { const od = await P.createOrder(db2, s2, null, { plan_id: (await B.getPlanByCode(db2, 'pro')).id, period: 'month' }, now); await P.submitProof(db2, s2, null, { order_id: od.id, method_id: 'm', reference_no: ref(), paid_at: now, amount: od.amount_iqd, proof: proof(PNG()), ack_refund_policy: true }, { uploadDir: up, now }); return (await P.approveOrder(db2, od.id, { actor: 'a', now: now + 1000 })).receipt_no; };
  assert.equal(await run(T(2026, 11, 30)), 'SUB-2026-0001'); assert.equal(await run(T(2027, 0, 5)), 'SUB-2027-0001'); assert.equal(await run(T(2027, 0, 6)), 'SUB-2027-0002'); fs.rmSync(up, { recursive: true, force: true }); h.close();
});

test('توصيف لقطة الإيصال: store_name يُثبَّت باسم المحل الفعلي عند الاعتماد', async () => {
  const h = await harness(); try {
  const owner = await h.mkAdmin('own1', 'owner'), fin = await h.mkAdmin('fin1', 'finance'), m = await h.method(owner);
  const NAME = 'صياغة النجمة الذهبية ٧٤١ - فرع الكرادة'; const st = await h.store(NAME), other = await h.store('محل آخر للمقارنة');
  assert.equal(st.name, NAME); assert.equal(h.db.prepare('SELECT name FROM stores WHERE id=?').get(st.id).name, NAME, 'registration stores the name verbatim');
  const o = await h.paid(st, 'pro', 'month', undefined, m.id); const r = await h.adm('POST', `/payments/${o.id}/approve`, fin.token, { note: 'تمت المطابقة' }); assert.equal(r.s, 200, JSON.stringify(r));
  const row = h.db.prepare('SELECT no, snapshot FROM receipts WHERE order_id=?').get(o.id); assert.ok(row, 'receipt row exists'); assert.equal(row.no, r.receipt_no);
  const snap = JSON.parse(row.snapshot); assert.equal(typeof snap.store_name, 'string', 'store_name is a string, not undefined/Promise'); assert.equal(snap.store_name, NAME, 'snapshot pins the store name');
  const viaFn = await P.receiptFor(h.db, r.receipt_no, st.id); assert.equal(viaFn.store_name, NAME, 'receiptFor returns the snapshot store_name');
  const viaHttp = await h.raw('GET', '/payments/receipt?no=' + r.receipt_no, st.token); assert.equal(viaHttp.s, 200); assert.equal(viaHttp.receipt.store_name, NAME, 'receipt route returns the snapshot store_name');
  assert.notEqual(viaHttp.receipt.store_name, other.name);
  } finally { h.close(); } // يُغلق الخادم حتى عند الفشل كي لا تتعلّق العملية
});

test('المحل في وضع القراءة فقط يستطيع الدفع، وبعد الاعتماد يعود للعمل', async () => {
  const h = await harness(); const owner = await h.mkAdmin('own1', 'owner'), m = await h.method(owner); const st = await h.store(); h.db.prepare("UPDATE subscriptions SET kind='paid',plan_id=?,period='month',period_end=?,grace_ends_at=? WHERE store_id=?").run(await h.pid('pro'), Date.now() - 20 * DAY, Date.now() - 13 * DAY, st.id);
  assert.equal((await B.entitlement(h.db, st.id)).status, 'readonly'); assert.equal((await h.raw('POST', '/users', st.token, { name: 'ب', role: 'seller', password: 'seller-pass-1' })).s, 402);
  const o = await h.paid(st, 'pro', 'month', undefined, m.id); assert.equal(o.kind, 'renew'); const r = await h.adm('POST', `/payments/${o.id}/approve`, owner.token, {}); assert.equal(r.s, 200);
  const sub = await B.getSubscription(h.db, st.id); assert.ok(Math.abs(sub.period_start - Date.now()) < 5000, 'a lapsed renewal starts now'); assert.equal((await B.entitlement(h.db, st.id)).status, 'active'); assert.equal((await h.raw('POST', '/users', st.token, { name: 'ب', role: 'seller', password: 'seller-pass-1' })).s, 200); h.close();
});

test('الاسترداد: الأهلية والأعلام والقرارات وأثرها على الاشتراك', async () => {
  const h = await harness(); const owner = await h.mkAdmin('own1', 'owner'), fin = await h.mkAdmin('fin1', 'finance'), sup = await h.mkAdmin('sup1', 'support'), m = await h.method(owner); const st = await h.store(), other = await h.store();
  const pay = async (s, plan = 'pro', amount) => { const o = await h.order(s, plan, 'month'); await h.submit(s, o.id, m.id, { amount: amount ?? o.amount_iqd }); await h.adm('POST', `/payments/${o.id}/approve`, fin.token, {}); return o; };
  const o1 = await pay(st); const rf = (b, t = st) => h.raw('POST', '/refunds', t.token, b);
  assert.equal((await rf({ order_id: 'ghost', reason: 'duplicate', details: 'دفعتان بالخطأ' })).s, 404); assert.equal((await rf({ order_id: o1.id, reason: 'duplicate', details: 'دفعتان بالخطأ' }, other)).s, 404, 'other stores');
  const pending = await h.order(st, 'pro', 'month'); assert.equal((await rf({ order_id: pending.id, reason: 'duplicate', details: 'دفعتان بالخطأ' })).error, 'NOT_REFUNDABLE'); assert.equal((await rf({ order_id: o1.id, reason: 'changed_mind', details: 'غيرت رأيي تماماً' })).error, 'BAD_REASON'); assert.equal((await rf({ order_id: o1.id, reason: 'duplicate', details: 'x' })).error, 'BAD_DETAILS');
  const sel = await h.raw('POST', '/auth/login', null, { store_id: st.id, name: 'مالك', password: 'password-1' }); await h.raw('POST', '/users', st.token, { name: 'بائع', role: 'seller', password: 'seller-pass-1' }); const sl = (await h.raw('POST', '/auth/login', null, { store_id: st.id, name: 'بائع', password: 'seller-pass-1' })).token; assert.equal((await h.raw('POST', '/refunds', sl, { order_id: o1.id, reason: 'duplicate', details: 'دفعتان بالخطأ' })).s, 403);
  const o2 = await pay(st); const r1 = await rf({ order_id: o2.id, reason: 'duplicate', details: 'دفعت مرتين لنفس الشهر' }); assert.equal(r1.s, 200); assert.equal(r1.refund.status, 'new'); assert.equal((await rf({ order_id: o2.id, reason: 'duplicate', details: 'مرة ثانية للدفعة نفسها' })).error, 'REFUND_EXISTS');
  const det = await h.adm('GET', '/refunds/' + r1.refund.id, fin.token); assert.ok(det.refund.flags.some((f) => f.flag === 'duplicate_candidate' && f.orders.includes(o1.id)), 'twin payment detected automatically'); assert.equal(det.refund.order_amount, 50000);
  const w = await pay(other, 'basic', 25000 - 5000); const r2 = await rf({ order_id: w.id, reason: 'wrong_amount', details: 'المبلغ المخصوم مختلف' }, other); assert.ok((await h.adm('GET', '/refunds/' + r2.refund.id, fin.token)).refund.flags.some((f) => f.flag === 'claimed_differs' && f.claimed === 20000 && f.expected === 25000));
  const D = (id, b, who = fin) => h.adm('POST', `/refunds/${id}/decide`, who.token, b); assert.equal((await D(r1.refund.id, { decision: 'approve', amount: 50000, method: 'زين كاش', ref: 'RF1' }, sup)).s, 403);
  assert.equal((await D(r1.refund.id, { decision: 'approve', amount: 60000, method: 'زين كاش', ref: 'RF1' })).error, 'BAD_AMOUNT'); assert.equal((await D(r1.refund.id, { decision: 'approve', amount: 0, method: 'زين كاش', ref: 'RF1' })).error, 'BAD_AMOUNT'); assert.equal((await D(r1.refund.id, { decision: 'approve', amount: 50000, method: '', ref: 'RF1' })).error, 'BAD_METHOD');
  assert.equal((await D(r1.refund.id, { decision: 'approve', amount: 50000, method: 'زين كاش', ref: '' })).error, 'BAD_REFERENCE'); assert.equal((await D(r1.refund.id, { decision: 'approve', amount: 50000, method: 'زين كاش', ref: 'RF1', action: 'explode' })).error, 'BAD_ACTION'); assert.equal((await D(r1.refund.id, { decision: 'maybe' })).error, 'BAD_DECISION');
  assert.equal((await B.entitlement(h.db, st.id)).status, 'active'); const ok = await D(r1.refund.id, { decision: 'approve', amount: 25000, method: 'زين كاش', ref: 'RF1', action: 'stop_renewal', reason: 'استرداد جزئي' }); assert.equal(ok.refund.status, 'approved'); assert.equal(ok.refund.refund_amount, 25000); assert.equal((await B.entitlement(h.db, st.id)).status, 'cancelled_pending'); assert.equal((await B.entitlement(h.db, st.id)).can_write, true);
  assert.equal((await D(r1.refund.id, { decision: 'reject', reason: 'متأخر' })).error, 'ALREADY_DECIDED'); assert.equal((await rf({ order_id: o2.id, reason: 'duplicate', details: 'بعد الاعتماد أيضاً' })).error, 'REFUND_EXISTS', 'an approved refund blocks another request');
  assert.equal((await D(r2.refund.id, { decision: 'reject', reason: 'x' }, fin)).error, 'REASON_REQUIRED'); assert.equal((await D(r2.refund.id, { decision: 'reject', reason: 'المبلغ مطابق لسعر الباقة' })).refund.status, 'rejected');
  const st3 = await h.store(); const full = await pay(st3, 'advanced'); const r3 = await rf({ order_id: full.id, reason: 'outage', details: 'توقف الخدمة أكثر من يومين' }, st3); await D(r3.refund.id, { decision: 'approve', amount: full.amount_iqd, method: 'تحويل', ref: 'RF3', action: 'cancel_now' }); assert.equal((await B.entitlement(h.db, st3.id)).status, 'readonly', 'cancel_now ends access immediately'); assert.equal((await h.raw('POST', '/users', st3.token, { name: 'ج', role: 'seller', password: 'seller-pass-1' })).s, 402);
  const none = await pay(other, 'basic'); const r4 = await rf({ order_id: none.id, reason: 'duplicate', details: 'تفصيل كافٍ للسبب' }, other); const before = await B.getSubscription(h.db, other.id); assert.equal((await D(r4.refund.id, { decision: 'approve', amount: 1000, method: 'مصرف', ref: 'RF4', action: 'none' })).refund.status, 'approved'); assert.equal((await B.getSubscription(h.db, other.id)).period_end, before.period_end); assert.equal((await B.getSubscription(h.db, other.id)).cancel_at_period_end, false);
  const mine = await h.raw('GET', '/refunds', st.token); assert.ok(mine.refunds.length >= 1 && mine.refunds.every((r) => !('flags' in r) && !('decided_by' in r))); const q = await h.adm('GET', '/refunds?status=new', fin.token); assert.equal(q.rows.length, 0);
  const au = (await h.adm('GET', '/audit?size=200', owner.token)).rows.map((r) => r.action); for (const a of ['payment.approve', 'refund.decide']) assert.ok(au.includes(a), a); assert.ok(sel.s === 200); h.close();
});

test('لوحة الإدارة: قائمة المدفوعات والتفاصيل والإيصال المرفق وحماية المسارات', async () => {
  const h = await harness(); const owner = await h.mkAdmin('own1', 'owner'), fin = await h.mkAdmin('fin1', 'finance'), sup = await h.mkAdmin('sup1', 'support'), m = await h.method(owner); const st = await h.store('محل المدفوعات'), st2 = await h.store('محل آخر');
  const png = PNG(400), o1 = await h.order(st, 'pro', 'month'); await h.submit(st, o1.id, m.id, { amount: 49000, reference_no: 'ZC-9001', proof: proof(png) }); const o2 = await h.order(st2, 'basic', 'month');
  const ov = await h.adm('GET', '/overview', owner.token); assert.equal(ov.pending_payments, 1); assert.equal(ov.pending_refunds, 0);
  for (const p of ['/payments', '/refunds', '/payment-methods']) { assert.equal((await h.adm('GET', p, sup.token)).s, 403, 'support: ' + p); assert.equal((await h.adm('GET', p, fin.token)).s, 200); }
  const list = await h.adm('GET', '/payments?status=submitted', fin.token); assert.equal(list.total, 1); assert.equal(list.rows[0].store_name, 'محل المدفوعات'); assert.equal(list.rows[0].reference_no, 'ZC-9001'); assert.deepEqual(list.rows[0].flags, ['amount_mismatch']); assert.equal(list.counts.submitted, 1); assert.equal(list.counts.pending, 1);
  assert.equal((await h.adm('GET', '/payments?q=zc-90', fin.token)).total, 1); assert.equal((await h.adm('GET', '/payments?flag=amount_mismatch', fin.token)).total, 1); assert.equal((await h.adm('GET', '/payments?q=nothing', fin.token)).total, 0); assert.equal((await h.adm('GET', '/payments?status=all', fin.token)).total, 2);
  const d = await h.adm('GET', '/payments/' + o1.id, fin.token); assert.equal(d.expected.amount_iqd, 50000); assert.equal(d.order.amount_claimed, 49000); assert.equal(d.store.status, 'trial'); assert.equal(d.submission.proof_mime, 'image/png'); assert.equal((await h.adm('GET', '/payments/ghost', fin.token)).s, 404);
  const pr = await fetch(h.base + `/admin/api/payments/${o1.id}/proof`, { headers: { authorization: 'Bearer ' + fin.token } }); assert.equal(pr.status, 200); assert.equal(pr.headers.get('content-type'), 'image/png'); assert.equal(pr.headers.get('x-content-type-options'), 'nosniff'); assert.deepEqual(Buffer.from(await pr.arrayBuffer()), png);
  assert.equal((await fetch(h.base + `/admin/api/payments/${o1.id}/proof`, { headers: { authorization: 'Bearer ' + sup.token } })).status, 403); assert.equal((await fetch(h.base + `/admin/api/payments/${o1.id}/proof`)).status, 401); assert.equal((await fetch(h.base + `/admin/api/payments/${o1.id}/proof`, { headers: { authorization: 'Bearer ' + st.token } })).status, 401, 'store tokens cannot read proofs');
  h.db.prepare('UPDATE payment_submissions SET proof_path=? WHERE order_id=?').run('../../../../etc/passwd', o1.id); assert.equal((await fetch(h.base + `/admin/api/payments/${o1.id}/proof`, { headers: { authorization: 'Bearer ' + fin.token } })).status, 404, 'path traversal is refused');
  assert.equal((await h.adm('GET', '/payments/' + o2.id + '/proof', fin.token)).s, 404);
  const page = await fetch(h.base + '/admin', { redirect: 'manual' }); assert.equal(page.status, 302); assert.equal(page.headers.get('location'), '/app/admin'); h.close();
});

test('واجهة المزوّد: مزوّد وهمي يسوّي الطلب عبر دالة الاعتماد نفسها', async () => {
  const h = await harness(); const owner = await h.mkAdmin('own1', 'owner'), m = await h.method(owner); const st = await h.store();
  assert.throws(() => P.registerProvider('bad', { createOrder() {} }), /must implement/); assert.throws(() => P.getProvider('nope'), (e) => e.code === 'NO_PROVIDER');
  const man = P.getProvider('manual'); assert.throws(() => man.verify({}), (e) => e.code === 'NO_CALLBACK'); assert.equal((await man.refund({}, 1)).status, 'manual_required');
  const calls = []; P.registerProvider('fake', { async createOrder(o) { calls.push(o.id); return { mode: 'redirect', url: 'https://pay.example/' + o.id }; }, verify(payload) { return { ok: payload.sig === 'good', ref: payload.ref }; }, async inquiry(o) { return { status: o.provider_ref ? 'paid' : 'pending' }; }, async refund() { return { status: 'ok' }; } });
  const fake = P.getProvider('fake'); const o = await h.order(st, 'pro', 'month'); assert.equal((await fake.createOrder(o)).url, 'https://pay.example/' + o.id); assert.equal((await fake.inquiry(await P.getOrder(h.db, o.id))).status, 'pending');
  await assert.rejects(() => P.settleFromProvider(h.db, o.id, { provider: 'fake', ref: 'TX9', paid_iqd: 50000 }), (e) => e.code === 'BAD_PROVIDER', 'order is still manual'); h.db.prepare("UPDATE payment_orders SET provider='fake' WHERE id=?").run(o.id);
  await assert.rejects(() => P.settleFromProvider(h.db, o.id, { provider: 'fake', ref: 'TX9', paid_iqd: 49999 }), (e) => e.code === 'AMOUNT_MISMATCH' && e.status === 409); assert.equal((await P.getOrder(h.db, o.id)).status, 'pending');
  assert.equal(fake.verify({ sig: 'bad' }).ok, false); const r = await P.settleFromProvider(h.db, o.id, { provider: 'fake', ref: 'TX9', paid_iqd: 50000 });
  assert.match(r.receipt_no, /^SUB-\d{4}-0001$/); assert.equal((await B.getSubscription(h.db, st.id)).kind, 'paid'); assert.equal((await P.getOrder(h.db, o.id)).provider_ref, 'TX9'); assert.equal((await fake.inquiry(await P.getOrder(h.db, o.id))).status, 'paid');
  assert.equal(JSON.parse(h.db.prepare('SELECT snapshot FROM receipts').get().snapshot).via, 'provider:fake'); await assert.rejects(() => P.settleFromProvider(h.db, o.id, { provider: 'fake', ref: 'TX9', paid_iqd: 50000 }), (e) => e.code === 'ALREADY_DECIDED'); h.close();
});

test('رفع إيصال كبير (~1.9MB) يعمل عبر HTTP ضمن حد الجسم المرفوع لهذا المسار فقط', async () => {
  const h = await harness(); const owner = await h.mkAdmin('own1', 'owner'), m = await h.method(owner); const st = await h.store(); const o = await h.order(st, 'pro', 'month');
  const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(1.9 * 1024 * 1024)]); const r = await h.submit(st, o.id, m.id, { amount: 50000, proof: proof(big) }); assert.equal(r.s, 200, JSON.stringify(r).slice(0, 200));
  const huge = await h.raw('POST', '/users', st.token, { name: 'x'.repeat(2.2e6), role: 'seller', password: 'seller-pass-1' }).catch((e) => ({ s: 0, e })); assert.ok(huge.s === 413 || huge.s === 0, 'other routes keep the 2MB cap'); h.close();
});

// ---- توصيف (M1.2.11d): decideRefund حين يفشل إجراء الاشتراك
async function refundFixture() {
  const h = await harness(), owner = await h.mkAdmin('own1', 'owner'), fin = await h.mkAdmin('fin1', 'finance'), m = await h.method(owner), st = await h.store();
  const o = await h.order(st, 'pro', 'month'); await h.submit(st, o.id, m.id, { amount: o.amount_iqd });
  assert.equal((await h.adm('POST', `/payments/${o.id}/approve`, fin.token, {})).s, 200);
  const rf = await h.raw('POST', '/refunds', st.token, { order_id: o.id, reason: 'duplicate', details: 'دفعت مرتين لنفس الشهر' }); assert.equal(rf.s, 200);
  const tables = () => h.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  const snap = () => Object.fromEntries(tables().map((t) => [t, h.db.prepare(`SELECT * FROM "${t}"`).all().map((r) => JSON.stringify(r)).sort()]));
  const events = () => h.db.prepare('SELECT type FROM subscription_events WHERE store_id=? ORDER BY id').all(st.id).map((r) => r.type);
  return { h, st, o, id: rf.refund.id, snap, events };
}

test('توصيف decideRefund cancel_now حين يفشل cancelNow (NOT_PAID): يرمي BillingError ولا يتغيّر أي جدول', async () => {
  const { h, st, id, snap } = await refundFixture();
  h.db.prepare("UPDATE subscriptions SET kind='trial' WHERE store_id=?").run(st.id); // لا اشتراك مدفوع ليُلغى فوراً
  const before = snap();
  await assert.rejects(() => P.decideRefund(h.db, id, { actor: 'fin1', decision: 'approve', amount: 50000, method: 'زين كاش', ref: 'RF-CN', action: 'cancel_now' }), (e) => e instanceof B.BillingError && e.code === 'NOT_PAID');
  assert.deepEqual(snap(), before, 'كل الجداول كما كانت: طلب الاسترداد ما زال new، لا حدث ولا تعديل اشتراك (الكل أو لا شيء)');
  assert.equal((await P.refundView(h.db, id)).status, 'new');
  h.close();
});

test('توصيف decideRefund stop_renewal حين يفشل requestCancel (BillingError): يُبتلع، والقرار يُثبَّت دون أي أثر على الاشتراك', async () => {
  const { h, st, id, snap, events } = await refundFixture();
  h.db.prepare("UPDATE subscriptions SET kind='trial' WHERE store_id=?").run(st.id); // requestCancel ترمي NOT_PAID
  const subBefore = JSON.stringify(h.db.prepare('SELECT * FROM subscriptions WHERE store_id=?').get(st.id)), evBefore = events();
  let r;
  await assert.doesNotReject(async () => { r = await P.decideRefund(h.db, id, { actor: 'fin1', decision: 'approve', amount: 25000, method: 'زين كاش', ref: 'RF-SR', action: 'stop_renewal', reason: 'استرداد جزئي' }); });
  assert.equal(r.status, 'approved'); assert.equal(r.refund_amount, 25000); assert.equal(r.refund_method, 'زين كاش'); assert.equal(r.refund_ref, 'RF-SR'); assert.equal(r.subscription_action, 'stop_renewal'); assert.equal(r.decided_by, 'fin1');
  assert.equal(JSON.stringify(h.db.prepare('SELECT * FROM subscriptions WHERE store_id=?').get(st.id)), subBefore, 'صف الاشتراك لم يتغيّر');
  const added = events().slice(evBefore.length);
  assert.deepEqual(added, ['refund.approved'], 'حدث واحد فقط؛ لا cancel.requested');
  assert.ok(!events().includes('cancel.requested'));
  h.close();
});
