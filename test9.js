'use strict';
// M0.2 — اختبارات العقود لواجهة مالك المنصة (/admin/api) والواجهات العامة:
// واجهة API المفتوح (/api/v1)، إشعار POS، بوابة الزبون، بوابة الورشة، والوثيقة القانونية العامة.
// قاعدة بيانات في الذاكرة ومجلدات مؤقتة لكل تشغيل؛ لا تُستعمل dhahab.db أبداً.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open } = require('./db');
const { createApp, totp } = require('./server');
const A = require('./admin');
const B = require('./billing');

const ALL = ['owner', 'support', 'finance'], OWN = ['owner'], PAY = ['owner', 'finance'], OWN_SUP = ['owner', 'support'];
const ROLES = ['owner', 'finance', 'support'];
const FORBID_ADMIN = { s: 403, error: 'FORBIDDEN', message: 'لا تملك صلاحية هذا الإجراء' };
const PNG = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(200)]);

// ---------- مطابقة الشكل (نسخة مطابقة لـ test8.js) ----------
function shapeErr(v, s, at = '$') {
  if (typeof s === 'string') {
    if (s === 'any') return null;
    const ok = s.split('|').some((t) => (t === 'null' ? v === null
      : t === 'array' ? Array.isArray(v)
        : t === 'object' ? v !== null && typeof v === 'object' && !Array.isArray(v)
          : typeof v === t));
    return ok ? null : `${at}: متوقع ${s} والقيمة ${v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v}`;
  }
  if (Array.isArray(s)) {
    if (!Array.isArray(v)) return `${at}: متوقع مصفوفة`;
    if (s.length === 0) return null;
    for (let i = 0; i < Math.min(v.length, 3); i++) { const e = shapeErr(v[i], s[0], `${at}[${i}]`); if (e) return e; }
    return null;
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return `${at}: متوقع كائناً`;
  if ('*' in s) { for (const k of Object.keys(v)) { const e = shapeErr(v[k], s['*'], `${at}.${k}`); if (e) return e; } return null; }
  const want = Object.keys(s).sort(), got = Object.keys(v).sort();
  if (want.join('|') !== got.join('|')) return `${at}: الحقول [${got.join(', ')}] والمتوقع [${want.join(', ')}]`;
  for (const k of want) { const e = shapeErr(v[k], s[k], `${at}.${k}`); if (e) return e; }
  return null;
}
const assertShape = (v, s) => { const e = shapeErr(v, s); assert.equal(e, null, e || undefined); };

// ---------- أشكال مشتركة ----------
const SUBROW = { store_id: 'string', name: 'string', created_at: 'number', plan_code: 'string|null', plan_name: 'string|null', kind: 'string|null', status: 'string', can_write: 'boolean', days_left: 'number|null',
  access_ends_at: 'number|null', branches: 'number', users: 'number', invoices_30d: 'number', last_activity: 'number|null', governorate: 'string', tags: 'array', cancel_at_period_end: 'boolean', pending_plan_id: 'string|null' };
// features: خريطة جزئية في البيانات المزروعة (ليست كل الميزات مفعَّلة في كل باقة) — شكلها كائن بقيم منطقية
const PLAN = { id: 'string', code: 'string', name: 'string', description: 'string', active: 'boolean', visible: 'boolean', internal: 'boolean', sort: 'number', trial_eligible: 'boolean', max_branches: 'number|null', max_users: 'number|null',
  features: { '*': 'boolean' }, created_at: 'number', prices: { '*': 'number|null' }, subscribers: 'number' };
// الاعتماد والرفض يعيدان عرض الطلب الإداري (orderView) لا صف القائمة
const ORDER_VIEW = { id: 'string', kind: 'string', plan_id: 'string', plan_name: 'string|null', period: 'string|null', amount_iqd: 'number', status: 'string', created_at: 'number', expires_at: 'number|null', submitted_at: 'number|null',
  decided_at: 'number|null', decision_reason: 'string|null', receipt_no: 'string|null', new_period_end: 'number|null', submission: 'object|null' };
const AUDIT_ROW = { id: 'number', t: 'number', admin_name: 'string', role: 'string', action: 'string', store_id: 'string|null', target: 'string|null', before: 'any', after: 'any', reason: 'string|null', ip: 'string' };
const ORDER = { id: 'string', store_id: 'string', store_name: 'string', kind: 'string', plan_code: 'string|null', plan_name: 'string|null', period: 'string|null', amount_iqd: 'number', status: 'string', created_at: 'number', expires_at: 'number|null',
  submitted_at: 'number|null', decided_at: 'number|null', decided_by: 'string|null', decision_reason: 'string|null', receipt_no: 'string|null', method: 'string|null', reference_no: 'string|null', paid_at: 'number|null',
  amount_claimed: 'number|null', flags: 'array' };
const PAGED = { total: 'number', page: 'number', pages: 'number', size: 'number' };

// ---------- الحالة ----------
const C = { adm: {}, store: null, owner: null, cust: crypto.randomUUID(), ws: crypto.randomUUID(), planPro: null, methodId: null, orderA: null, orderB: null, orderSubmitted: null, newAdminId: null, planId: null, legalId: null, apiKeyFull: null, apiKeyRead: null, apiKeyRateKey: null };
let srv, base, db, dirs;
const call = async (m, p, tok, body, headers = {}) => {
  const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...headers }, body: m === 'POST' ? JSON.stringify(body ?? {}) : undefined });
  const ct = r.headers.get('content-type') || '';
  const text = ct.includes('json') ? null : await r.text();
  return { s: r.status, ct, text, j: ct.includes('json') ? await r.json() : null };
};
const adm = (m, p, tok, body) => call(m, '/admin/api' + p, tok, body);
const mkAdmin = async (name, role) => {
  const a = await A.createAdmin(db, { name, password: 'admin-pass-123', role });
  const r = await adm('POST', '/login', null, { name, password: 'admin-pass-123', code: totp(a.totp_secret) });
  return { id: a.id, token: r.j.token };
};
const op = (type, payload) => ({ op_id: crypto.randomUUID(), type, payload, t: Date.now() });
const pickPlan = async (code) => (await B.getPlanByCode(db, code)).id;

before(async () => {
  dirs = { upload: fs.mkdtempSync(path.join(os.tmpdir(), 'dh-m02-up-')), archive: fs.mkdtempSync(path.join(os.tmpdir(), 'dh-m02-ar-')) };
  db = await open(':memory:');
  srv = http.createServer(createApp(db, { uploadDir: dirs.upload, archiveDir: dirs.archive, googleClientId: '' }));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  C.adm.owner = await mkAdmin('مدير العقد', 'owner');
  C.adm.finance = await mkAdmin('مالية العقد', 'finance');
  C.adm.support = await mkAdmin('دعم العقد', 'support');
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر لوحة المالك', name: 'مالك المحل', password: 'owner-pass-1', password_confirm: 'owner-pass-1' });
  C.store = reg.j.store_id;
  C.owner = (await call('POST', '/auth/login', null, { store_id: C.store, name: 'مالك المحل', password: 'owner-pass-1' })).j.token;
  // متجر ثانٍ يبقى على باقة التجربة (تملك API): لاختبارات الواجهة العامة، لأن تغيير باقة المتجر الأول في اختبارات الإدارة يُسقط ميزة API
  const reg2 = await call('POST', '/auth/register', null, { store_name: 'متجر واجهة المفاتيح', name: 'مالك الواجهة', password: 'owner-pass-2', password_confirm: 'owner-pass-2' });
  C.store2 = reg2.j.store_id;
  C.owner2 = (await call('POST', '/auth/login', null, { store_id: C.store2, name: 'مالك الواجهة', password: 'owner-pass-2' })).j.token;
  await call('POST', '/sync/push', C.owner2, { device: 'd', ops: [op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } })] });
  C.planPro = await pickPlan('pro');
  // طريقة دفع وطلبان مُقدَّمان (للموافقة والرفض)، بالمسار نفسه الذي تستعمله اختبارات الدفع
  const m = await adm('POST', '/payment-methods', C.adm.owner.token, { kind: 'visa', label: 'بطاقة تجريبية', instructions: 'حوّل المبلغ ثم أرسل الإيصال', account_holder: 'المالك', account_ref: '4111 1111 1111 1234' });
  C.methodId = m.j.method.id;
  const submitOrder = async () => {
    const o = await call('POST', '/payments/orders', C.owner, { plan_id: C.planPro, period: 'month' });
    assert.equal(o.s, 200, JSON.stringify(o.j));
    const s = await call('POST', '/payments/orders/submit', C.owner, { order_id: o.j.order.id, method_id: C.methodId, reference_no: 'REF' + crypto.randomUUID().slice(0, 8), paid_at: Date.now(), amount: o.j.order.amount_iqd,
      proof: { name: 'receipt', data: PNG().toString('base64') }, ack_refund_policy: true });
    assert.equal(s.s, 200, JSON.stringify(s.j));
    return o.j.order.id;
  };
  C.orderA = await submitOrder(); C.orderB = await submitOrder();
  // بيانات للواجهة العامة: سعر، زبون، ورشة
  await call('POST', '/sync/push', C.owner, { device: 'd', ops: [op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } }), op('customer.set', { id: C.cust, name: 'زبون البوابة', phone: '9647701234567' }),
    op('workshop.set', { id: C.ws, name: 'ورشة العقد', phone: '9647701234567' })] });
});
after(() => { srv.close(); for (const d of Object.values(dirs)) fs.rmSync(d, { recursive: true, force: true }); });

// ---------- جدول مسارات الإدارة ----------
const ROUTES = [
  { name: 'هوية المدير', m: 'GET', p: '/me', roles: ALL, shape: { admin: { id: 'string', name: 'string', role: 'string' } } },
  { name: 'لوحة النظرة العامة', m: 'GET', p: '/overview', roles: ALL, shape: { total: 'number', by_status: { '*': 'number' }, expiring_paid: 'array', ending_trials: 'array', recently_lapsed: 'array', pending_payments: 'number', pending_refunds: 'number' } },
  { name: 'قائمة المشتركين', m: 'GET', p: '/subscribers', roles: ALL, shape: { rows: [SUBROW], ...PAGED, plans: [{ code: 'string', name: 'string' }] } },
  { name: 'تصدير المشتركين CSV', m: 'GET', p: '/subscribers.csv', roles: ALL, csv: true },
  { name: 'تفاصيل مشترك', m: 'GET', p: () => `/subscribers/${C.store}`, roles: ALL, shape: { store: { id: 'string', name: 'string', created_at: 'number', governorate: 'string', tags: 'array', notes: 'string' },
    contact: { owner_name: 'string', owner_email: 'string', manager_wa: 'string' }, subscription: 'object', entitlement: 'object', usage: { branches: 'number', users: 'number', invoices_30d: 'number', last_activity: 'number|null', items: 'number' }, events: 'array', legal: 'array' } },
  { name: 'مشترك غير موجود', m: 'GET', p: '/subscribers/nope', roles: ALL, s: 404 },
  { name: 'تمديد اشتراك', m: 'POST', p: () => `/subscribers/${C.store}/extend`, roles: OWN_SUP, body: { days: 3, reason: 'تمديد تجريبي للعقد' }, shape: { subscription: 'object' } },
  { name: 'ضبط تجربة مجانية', m: 'POST', p: () => `/subscribers/${C.store}/trial`, roles: OWN, body: { days: 14, reason: 'ضبط تجريبي للعقد' }, shape: { subscription: 'object' } },
  { name: 'تغيير باقة مشترك', m: 'POST', p: () => `/subscribers/${C.store}/plan`, roles: OWN, body: () => ({ plan_id: C.planPro, reason: 'ترقية تجريبية للعقد' }), shape: { subscription: 'object' } },
  { name: 'تعليق اشتراك', m: 'POST', p: () => `/subscribers/${C.store}/suspend`, roles: OWN, body: { on: true, reason: 'تعليق تجريبي للعقد' }, shape: { subscription: 'object' } },
  { name: 'رفع التعليق', m: 'POST', p: () => `/subscribers/${C.store}/suspend`, roles: OWN, body: { on: false, reason: 'رفع تجريبي للعقد' }, shape: { subscription: 'object' } },
  { name: 'وسوم ومدينة ملاحظات', m: 'POST', p: () => `/subscribers/${C.store}/meta`, roles: OWN_SUP, body: { tags: ['جملة'], notes: 'ملاحظة للعقد', governorate: 'بغداد' }, shape: { ok: 'boolean', tags: 'array', notes: 'string', governorate: 'string' } },
  { name: 'قائمة الباقات', m: 'GET', p: '/plans', roles: ALL, shape: { plans: [PLAN], features: ['string'], periods: ['string'] } },
  { name: 'إنشاء باقة', m: 'POST', p: '/plans', roles: OWN, body: { code: 'contract-plan', name: 'باقة العقد', prices: { month: 5000 } }, shape: { plan: PLAN }, after: (j) => { C.planId = j.plan.id; } },
  { name: 'تعديل باقة', m: 'POST', p: () => `/plans/${C.planId}`, roles: OWN, body: { name: 'باقة العقد المحدثة', features: { api: true } }, shape: { plan: PLAN } },
  { name: 'باقة غير موجودة', m: 'POST', p: '/plans/nope', roles: OWN, s: 404 },
  { name: 'قائمة الإعدادات', m: 'GET', p: '/settings', roles: ALL, shape: { settings: 'object', plans: [{ code: 'string', name: 'string', internal: 'any' }] } },
  { name: 'تعديل الإعدادات', m: 'POST', p: '/settings', roles: OWN, body: { settings: { trial_days: 14 } }, shape: { settings: 'object' } },
  { name: 'قائمة المستندات القانونية', m: 'GET', p: '/legal', roles: ALL, shape: { kinds: [{ kind: 'string', label: 'string' }], docs: ['object'] } },
  { name: 'مسودة مستند قانوني', m: 'POST', p: '/legal', roles: OWN, body: { kind: 'terms', title: 'شروط العقد', body: 'نص قانوني تجريبي لعقد الاختبار بطول كافٍ' }, shape: { id: 'string', version: 'number' }, after: (j) => { C.legalId = j.id; } },
  { name: 'مستند قانوني بالمعرّف', m: 'GET', p: () => `/legal/${C.legalId}`, roles: ALL, shape: { doc: 'object', preview: 'string' } },
  { name: 'تعديل مسودة قانونية', m: 'POST', p: () => `/legal/${C.legalId}`, roles: OWN, body: { title: 'شروط العقد المعدلة' }, shape: { ok: 'boolean' } },
  { name: 'نشر مستند قانوني', m: 'POST', p: () => `/legal/${C.legalId}/publish`, roles: OWN, body: {}, shape: { ok: 'boolean', version: 'number' } },
  { name: 'قائمة المديرين', m: 'GET', p: '/admins', roles: OWN, shape: { admins: [{ id: 'string', name: 'string', role: 'string', active: 'number', last_login: 'number|null', created_at: 'number' }] } },
  { name: 'إنشاء مدير', m: 'POST', p: '/admins', roles: OWN, body: { name: 'مدير جديد', password: 'admin-pass-456', role: 'support' }, shape: { admin: { id: 'string', name: 'string', role: 'string' }, totp_secret: 'string', otpauth: 'string', note: 'string' }, after: (j) => { C.newAdminId = j.admin.id; } },
  { name: 'تعديل دور مدير', m: 'POST', p: () => `/admins/${C.newAdminId}`, roles: OWN, body: { role: 'finance' }, shape: { ok: 'boolean' } },
  { name: 'سجل تدقيق المنصة', m: 'GET', p: '/audit', roles: ['owner', 'finance'], shape: { rows: [AUDIT_ROW], ...PAGED } },
  { name: 'طلبات الدفع', m: 'GET', p: '/payments', roles: PAY, shape: { rows: [ORDER], ...PAGED, counts: 'object' } },
  { name: 'تفاصيل طلب دفع', m: 'GET', p: () => `/payments/${C.orderA}`, roles: PAY, shape: { order: ORDER, submission: 'object', expected: 'object', store: 'object', other_orders: 'array', refunds: 'array' } },
  { name: 'طلب دفع غير موجود', m: 'GET', p: '/payments/nope', roles: PAY, s: 404 },
  { name: 'إيصال غير مرفق', m: 'GET', p: '/payments/nope/proof', roles: PAY, s: 404 },
  { name: 'اعتماد طلب دفع', m: 'POST', p: () => `/payments/${C.orderA}/approve`, roles: PAY, body: { note: 'موافقة تجريبية' }, shape: { order: ORDER_VIEW, receipt_no: 'string' } },
  { name: 'رفض طلب دفع', m: 'POST', p: () => `/payments/${C.orderB}/reject`, roles: PAY, body: { reason: 'سبب رفض تجريبي' }, shape: { order: ORDER_VIEW } },
  { name: 'طلبات الاسترداد', m: 'GET', p: '/refunds', roles: PAY, shape: { rows: 'array', ...PAGED } },
  { name: 'استرداد غير موجود', m: 'GET', p: '/refunds/nope', roles: PAY, s: 404 },
  { name: 'قرار استرداد غير موجود', m: 'POST', p: '/refunds/nope/decide', roles: PAY, s: 404 },
  { name: 'طرق الاستلام للإدارة', m: 'GET', p: '/payment-methods', roles: PAY, shape: { methods: 'array', kinds: [{ kind: 'string', label: 'string' }] } },
  { name: 'إضافة طريقة استلام', m: 'POST', p: '/payment-methods', roles: OWN, body: { kind: 'visa', label: 'بطاقة العقد', instructions: 'حوّل ثم أرسل الإيصال', account_holder: 'المالك', account_ref: '4111 1111 1111 9999' },
    shape: { method: { id: 'string', kind: 'string', kind_label: 'string', label: 'string', instructions: 'string', account_holder: 'string', active: 'boolean', sort: 'number', account_hint: 'string', has_account: 'boolean' } } },
  { name: 'تعديل طريقة استلام', m: 'POST', p: () => `/payment-methods/${C.methodId}`, roles: OWN, body: { label: 'بطاقة تجريبية معدّلة' }, shape: { method: 'object' } },
  { name: 'تعديل طريقة استلام غير موجودة', m: 'POST', p: '/payment-methods/nope', roles: OWN, s: 404 },
];

for (const r of ROUTES) {
  const roleTxt = r.roles.join(' / ');
  test(`ADMIN ${r.m} ${typeof r.p === 'function' ? '(مسار ديناميكي)' : r.p} — ${r.name} [${roleTxt}]`, async () => {
    const p = typeof r.p === 'function' ? r.p() : r.p, body = typeof r.body === 'function' ? r.body() : r.body;
    const anon = await adm(r.m, p, null, body);
    assert.equal(anon.s, 401, 'بلا رمز يجب 401'); assert.equal(anon.j.error, 'UNAUTHENTICATED');
    for (const role of ROLES) {
      const res = await adm(r.m, p, C.adm[role].token, body);
      if (!r.roles.includes(role)) {
        assert.deepEqual({ s: res.s, error: res.j.error, message: res.j.message }, { s: FORBID_ADMIN.s, error: FORBID_ADMIN.error, message: FORBID_ADMIN.message }, `${role} يجب أن يُرفض`);
        continue;
      }
      assert.notEqual(res.j?.error, 'FORBIDDEN', `${role} مسموح`);
      if (role !== 'owner') continue;
      if (r.csv) {
        assert.equal(res.s, 200); assert.ok(res.ct.includes('text/csv'), res.ct);
        const bytes = Buffer.from(await (await fetch(base + '/admin/api' + p, { headers: { authorization: 'Bearer ' + C.adm.owner.token } })).arrayBuffer());
        assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'BOM لفتح Excel بالعربية');
        assert.ok(bytes.subarray(3).toString('utf8').startsWith('store_id,name,plan,status,days_left,access_ends_at,'));
        continue;
      }
      assert.equal(res.s, r.s ?? 200, JSON.stringify(res.j));
      if (res.s === 200 && r.shape) assertShape(res.j, r.shape);
      if (res.s === 200 && r.after) r.after(res.j);
    }
  });
}

// ---------- سلوك الإدارة وأخطاؤها ----------
test('ADMIN مسار غير موجود بتوكن صالح: 404 NOT_FOUND', async () => {
  const r = await adm('GET', '/nope', C.adm.owner.token);
  assert.deepEqual({ s: r.s, error: r.j.error, message: r.j.message }, { s: 404, error: 'NOT_FOUND', message: 'غير موجود' });
});
test('ADMIN تسجيل دخول: بيانات خاطئة 401 AUTH برسالة ثابتة', async () => {
  const r = await adm('POST', '/login', null, { name: 'مدير العقد', password: 'wrong-pass-1', code: '000000' });
  assert.deepEqual({ s: r.s, error: r.j.error, message: r.j.message }, { s: 401, error: 'AUTH', message: 'بيانات الدخول أو رمز التحقق غير صحيحة' });
});
test('ADMIN تسجيل دخول: حد القفل — 5 محاولات فاشلة تقفل الاسم، والسادسة 429 LOCKED', async () => {
  const name = 'مجهول القفل';
  for (let i = 1; i <= 4; i++) assert.equal((await adm('POST', '/login', null, { name, password: 'x-pass-12345', code: '000000' })).s, 401, 'محاولة ' + i);
  assert.equal((await adm('POST', '/login', null, { name, password: 'x-pass-12345', code: '000000' })).s, 401, 'المحاولة الخامسة ما زالت 401 وتُفعّل القفل');
  const locked = await adm('POST', '/login', null, { name, password: 'x-pass-12345', code: '000000' });
  assert.deepEqual({ s: locked.s, error: locked.j.error, message: locked.j.message }, { s: 429, error: 'LOCKED', message: 'محاولات كثيرة، انتظر دقيقة' });
});
test('ADMIN تغيير آخر مالك فعّال: 400 LAST_OWNER (قبل إنشاء مالك ثانٍ)', async () => {
  const r = await adm('POST', `/admins/${C.adm.owner.id}`, C.adm.owner.token, { active: false });
  assert.equal(r.s, 400); assert.equal(r.j.error, 'LAST_OWNER');
});
test('ADMIN تسجيل دخول ناجح: الرمز والمدير ومهلة الجلسة', async () => {
  const a = await A.createAdmin(db, { name: 'مدير الدخول', password: 'admin-pass-123', role: 'owner' });
  const r = await adm('POST', '/login', null, { name: 'مدير الدخول', password: 'admin-pass-123', code: totp(a.totp_secret) });
  assert.equal(r.s, 200);
  assertShape(r.j, { token: 'string', admin: { id: 'string', name: 'string', role: 'string' }, expires_at: 'number' });
});
test('ADMIN طلب بلا رمز بمسار غير موجود: 401 قبل 404', async () => {
  const r = await adm('GET', '/nope', null);
  assert.equal(r.s, 401);
});
test('ADMIN إيصال الدفع: يُعاد الملف بنوعه مع سياسة sandbox وبلا كشف المسار', async () => {
  const r = await fetch(base + `/admin/api/payments/${C.orderA}/proof`, { headers: { authorization: 'Bearer ' + C.adm.owner.token } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  assert.equal(r.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await r.arrayBuffer()).byteLength > 8, true);
});
test('ADMIN تعديل مستند منشور: 400 IMMUTABLE', async () => {
  const r = await adm('POST', `/legal/${C.legalId}`, C.adm.owner.token, { title: 'تعديل ممنوع' });
  assert.deepEqual({ s: r.s, error: r.j.error }, { s: 400, error: 'IMMUTABLE' });
});
test('ADMIN الدعم: تمديد يتجاوز 30 يوماً 400 SUPPORT_LIMIT', async () => {
  const r = await adm('POST', `/subscribers/${C.store}/extend`, C.adm.support.token, { days: 31, reason: 'تمديد كبير' });
  assert.deepEqual({ s: r.s, error: r.j.error, message: r.j.message }, { s: 400, error: 'SUPPORT_LIMIT', message: 'صلاحية الدعم: تمديد حتى 30 يوماً فقط' });
});
test('ADMIN رفض بلا سبب (3 أحرف على الأقل): 400 REASON_REQUIRED', async () => {
  const r = await adm('POST', `/payments/${C.orderB}/reject`, C.adm.owner.token, { reason: 'ab' });
  assert.deepEqual({ s: r.s, error: r.j.error, message: r.j.message }, { s: 400, error: 'REASON_REQUIRED', message: 'سبب الرفض إلزامي (3 أحرف على الأقل) ويظهر للمحل' });
});
test('ADMIN المال والباقات: سعر غير صحيح 400 BAD_PRICE', async () => {
  const r = await adm('POST', `/plans/${C.planId}`, C.adm.owner.token, { prices: { month: 1.5 } });
  assert.equal(r.s, 400); assert.equal(r.j.error, 'BAD_PRICE');
});
test('ADMIN كل مدة سعر يجب أن تكون معروفة 400 BAD_PERIOD', async () => {
  const r = await adm('POST', `/plans/${C.planId}`, C.adm.owner.token, { prices: { weekly: 100 } });
  assert.equal(r.s, 400); assert.equal(r.j.error, 'BAD_PERIOD');
});
test('ADMIN رمز الباقة لا يتغير بعد الإنشاء 400 CODE_LOCKED', async () => {
  const r = await adm('POST', `/plans/${C.planId}`, C.adm.owner.token, { code: 'other-code' });
  assert.equal(r.s, 400); assert.equal(r.j.error, 'CODE_LOCKED');
});
test('ADMIN إنشاء باقة برمز مكرر 409 EXISTS', async () => {
  const r = await adm('POST', '/plans', C.adm.owner.token, { code: 'contract-plan', name: 'مكررة' });
  assert.equal(r.s, 409); assert.equal(r.j.error, 'EXISTS');
});
test('ADMIN سلوك موثَّق: خانة trial_eligible تُضبط دائماً true عند الإنشاء بلا قيمة (تعبير `|| true` في admin.js)', async () => {
  const r = await adm('POST', '/plans', C.adm.owner.token, { code: 'no-trial-flag', name: 'بلا علم تجربة' });
  assert.equal(r.s, 200); assert.equal(r.j.plan.trial_eligible, true);
});
test('ADMIN كل تسجيل دخول ناجح يُسجَّل في سجل تدقيق المنصة', async () => {
  const rows = db.prepare("SELECT COUNT(*) c FROM platform_audit WHERE action='admin.login'").get().c;
  assert.ok(rows >= 3, 'عدد تسجيلات الدخول: ' + rows);
});

// ---------- الواجهة العامة: واجهة API المفتوح ----------
const apiCall = async (key, m, p, body) => {
  const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, j: await r.json() };
};
const mkKey = async (scopes, sandbox) => {
  const r = await call('POST', '/apikeys', C.owner2, { name: 'مفتاح ' + scopes + (sandbox ? ' تجريبي' : ''), scopes, sandbox });
  assert.equal(r.s, 200, 'إنشاء مفتاح API: ' + JSON.stringify(r.j));
  return r.j;
};

test('API openapi.json عام بلا مفتاح ويصف الإصدار 3.0.3', async () => {
  const r = await call('GET', '/api/v1/openapi.json', null);
  assert.equal(r.s, 200);
  assertShape(r.j, { openapi: 'string', info: { title: 'string', version: 'string', description: 'string' }, components: { securitySchemes: { key: { type: 'string', in: 'string', name: 'string' } } }, security: ['object'], paths: 'object' });
  assert.equal(r.j.openapi, '3.0.3');
});
test('API بلا مفتاح: 401 AUTH', async () => {
  const r = await apiCall(null, 'GET', '/api/v1/prices');
  assert.deepEqual({ s: r.s, error: r.j.error, message: r.j.message }, { s: 401, error: 'AUTH', message: 'مفتاح API غير صالح' });
});
test('API مفتاح خاطئ: 401 AUTH', async () => {
  const r = await apiCall('dhs_live_wrong', 'GET', '/api/v1/prices');
  assert.equal(r.s, 401);
});
test('API مفتاح تجريبي: أسعار ثابتة بشكل Sandbox', async () => {
  C.apiKeyFull = await mkKey('read,pos', true);
  const r = await apiCall(C.apiKeyFull.key, 'GET', '/api/v1/prices');
  assert.equal(r.s, 200);
  assertShape(r.j, { sandbox: 'boolean', prices: { '*': 'number' } });
  assert.equal(r.j.sandbox, true);
});
test('API مفتاح تجريبي: مخزون ومبيعات ويوم ثابتة بالشكل المتوقع', async () => {
  const k = C.apiKeyFull.key;
  assertShape((await apiCall(k, 'GET', '/api/v1/inventory')).j, { sandbox: 'boolean', items: [{ id: 'string', name: 'string', w: 'number', k: 'number', origin: 'string', status: 'string', stamped: 'boolean' }] });
  assertShape((await apiCall(k, 'GET', '/api/v1/sales')).j, { sandbox: 'boolean', sales: [{ no: 'string', type: 'string', t: 'number', total: 'number', pay: 'string', lines: ['object'] }] });
  assertShape((await apiCall(k, 'GET', '/api/v1/reports/daily')).j, { sandbox: 'boolean', date: 'string', invoices: 'number', total: 'number', grams: 'number' });
});
test('API مسار غير معروف للمفتاح التجريبي: 404 NOT_FOUND', async () => {
  const r = await apiCall(C.apiKeyFull.key, 'GET', '/api/v1/nope');
  assert.deepEqual({ s: r.s, j: r.j }, { s: 404, j: { error: 'NOT_FOUND' } });
});
test('API مفتاح الحي للقراءة: أسعار المحل بالشكل المتوقع', async () => {
  C.apiKeyRead = await mkKey('read', false);
  const r = await apiCall(C.apiKeyRead.key, 'GET', '/api/v1/prices');
  assert.equal(r.s, 200);
  assertShape(r.j, { currency: 'string', prices: { '*': { price: 'number', updated: 'number' } } });
  assert.equal(r.j.prices[21].price, 94500);
});
test('API مفتاح الحي: المخزون بلا تكاليف والمبيعات بلا حقل cost في الأسطر', async () => {
  const inv = await apiCall(C.apiKeyRead.key, 'GET', '/api/v1/inventory');
  assert.equal(inv.s, 200); assert.ok(Array.isArray(inv.j.items));
  const sales = await apiCall(C.apiKeyRead.key, 'GET', '/api/v1/sales');
  assert.equal(sales.s, 200); assertShape(sales.j, { sales: 'array' });
  for (const s of sales.j.sales) for (const l of s.lines) assert.equal('cost' in l, false, 'cost لا يجوز أن يظهر');
});
test('API مفتاح الحي: يوم بلا فواتير يعيد صفراً', async () => {
  const r = await apiCall(C.apiKeyRead.key, 'GET', '/api/v1/reports/daily?date=2001-01-01');
  assert.deepEqual(r.j, { date: '2001-01-01', invoices: 0, total: 0, grams: 0 });
});
test('API مفتاح بصلاحية read فقط: POST يُرفض 403 FORBIDDEN', async () => {
  const r = await apiCall(C.apiKeyRead.key, 'POST', '/api/v1/prices', {});
  assert.deepEqual({ s: r.s, error: r.j.error, message: r.j.message }, { s: 403, error: 'FORBIDDEN', message: 'المفتاح لا يملك صلاحية read' });
});
test('API إشعار POS: مفتاح بلا صلاحية pos يُرفض 403 FORBIDDEN', async () => {
  const r = await apiCall(C.apiKeyRead.key, 'POST', '/pos/webhook', { tx_id: 'tx-12345', amount: 100 });
  assert.deepEqual({ s: r.s, error: r.j.error, message: r.j.message }, { s: 403, error: 'FORBIDDEN', message: 'المفتاح لا يملك صلاحية pos' });
});
test('API إشعار POS: مفتاح تجريبي يُرفض 403 حتى لو كان له pos', async () => {
  const r = await apiCall(C.apiKeyFull.key, 'POST', '/pos/webhook', { tx_id: 'tx-12345', amount: 100 });
  assert.equal(r.s, 403); assert.equal(r.j.error, 'FORBIDDEN');
});
test('API إشعار POS: طلب GET على المسار يُرفض 403', async () => {
  const pos = await mkKey('read,pos', false);
  const r = await apiCall(pos.key, 'GET', '/pos/webhook');
  assert.equal(r.s, 403);
});
test('API إشعار POS: بيانات ناقصة أو مبلغ غير صحيح 400 INVALID', async () => {
  const pos = await mkKey('read,pos', false);
  const bad1 = await apiCall(pos.key, 'POST', '/pos/webhook', { tx_id: 'ab', amount: 100 });
  assert.deepEqual({ s: bad1.s, j: bad1.j }, { s: 400, j: { error: 'INVALID', message: 'tx_id وamount (عدد صحيح) مطلوبان' } });
  const bad2 = await apiCall(pos.key, 'POST', '/pos/webhook', { tx_id: 'tx-12345', amount: 10.5 });
  assert.equal(bad2.s, 400);
  const bad3 = await apiCall(pos.key, 'POST', '/pos/webhook', { tx_id: 'tx-12345', amount: 0 });
  assert.equal(bad3.s, 400);
});
test('API إشعار POS صحيح: 200 {ok, matched_invoice} وتكرار المعرّف لا يفشل', async () => {
  const pos = await mkKey('read,pos', false);
  const r1 = await apiCall(pos.key, 'POST', '/pos/webhook', { tx_id: 'tx-abcdef', amount: 250 });
  assert.equal(r1.s, 200); assertShape(r1.j, { ok: 'boolean', matched_invoice: 'null|string' }); assert.equal(r1.j.ok, true);
  const r2 = await apiCall(pos.key, 'POST', '/pos/webhook', { tx_id: 'tx-abcdef', amount: 250 });
  assert.equal(r2.s, 200);
});
test('API حد الطلبات: 120 طلباً في الدقيقة مسموحة، والطلب 121 يُرفض 429 RATE', async () => {
  C.apiKeyRateKey = await mkKey('read', false);
  for (let i = 1; i <= 120; i++) assert.equal((await apiCall(C.apiKeyRateKey.key, 'GET', '/api/v1/prices')).s, 200, 'طلب ' + i);
  const r = await apiCall(C.apiKeyRateKey.key, 'GET', '/api/v1/prices');
  assert.deepEqual({ s: r.s, error: r.j.error, message: r.j.message }, { s: 429, error: 'RATE', message: 'تجاوزت 120 طلباً في الدقيقة' });
});
test('API مفتاح ملغى: 401 AUTH', async () => {
  const k = await mkKey('read', false);
  await call('POST', '/apikeys/revoke', C.owner2, { id: k.id });
  assert.equal((await apiCall(k.key, 'GET', '/api/v1/prices')).s, 401);
});
test('API المحل بلا اشتراك يكتب: إشعار POS يُرفض 402 SUBSCRIPTION_READONLY ثم يعود', async () => {
  const pos = await mkKey('read,pos', false);
  assert.equal((await adm('POST', `/subscribers/${C.store2}/suspend`, C.adm.owner.token, { on: true, reason: 'تعليق اختبار القراءة فقط' })).s, 200);
  const blocked = await apiCall(pos.key, 'POST', '/pos/webhook', { tx_id: 'tx-readonly', amount: 100 });
  assert.deepEqual({ s: blocked.s, error: blocked.j.error, message: blocked.j.message }, { s: 402, error: 'SUBSCRIPTION_READONLY', message: 'اشتراك المتجر في وضع القراءة فقط' });
  assert.equal((await apiCall(pos.key, 'GET', '/api/v1/prices')).s, 200, 'القراءة تبقى متاحة');
  await adm('POST', `/subscribers/${C.store2}/suspend`, C.adm.owner.token, { on: false, reason: 'رفع تعليق اختبار القراءة' });
});
test('API باقة بلا ميزة API: 403 FEATURE_LOCKED ثم تعود بعد إعادة الميزة', async () => {
  const row = db.prepare('SELECT p.id, p.features FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.store_id=?').get(C.store2);
  const before = JSON.parse(row.features);
  assert.equal(before.api, true, 'باقة المتجر الحالية تملك API');
  assert.equal((await adm('POST', `/plans/${row.id}`, C.adm.owner.token, { features: { ...before, api: false } })).s, 200);
  const r = await apiCall(C.apiKeyRead.key, 'GET', '/api/v1/prices');
  assert.deepEqual({ s: r.s, error: r.j.error, message: r.j.message }, { s: 403, error: 'FEATURE_LOCKED', message: 'واجهة API غير متاحة في باقة المتجر' });
  assert.equal((await adm('POST', `/plans/${row.id}`, C.adm.owner.token, { features: before })).s, 200);
  assert.equal((await apiCall(C.apiKeyRead.key, 'GET', '/api/v1/prices')).s, 200);
});

// ---------- بوابات الزبون والورشة والوثيقة القانونية العامة ----------
test('بوابة الزبون: رابط صالح يعرض صفحة HTML عربية RTL باسم المحل', async () => {
  const token = (await call('GET', '/state', C.owner)).j.customers.find((x) => x.id === C.cust).token;
  const r = await fetch(base + `/c/${token}`);
  const html = await r.text();
  assert.equal(r.status, 200); assert.ok(r.headers.get('content-type').startsWith('text/html'));
  assert.ok(html.includes('dir="rtl"') && html.includes('lang="ar"'));
  assert.ok(html.includes('متجر لوحة المالك') && html.includes('أهلاً زبون البوابة'));
});
test('بوابة الزبون: رابط غير صالح 404 HTML', async () => {
  const r = await fetch(base + '/c/' + 'a'.repeat(32));
  assert.equal(r.status, 404); assert.ok((await r.text()).includes('الرابط غير صالح'));
});
test('بوابة الورشة: رابط صالح يعرض الصفحة، وغير صالح 404', async () => {
  const token = (await call('GET', '/ops/overview', C.owner)).j.workshops.find((w) => w.name === 'ورشة العقد').token;
  const ok = await fetch(base + `/w/${token}`);
  assert.equal(ok.status, 200); assert.ok((await ok.text()).includes('أوامر الشغل من'));
  const bad = await fetch(base + '/w/' + 'b'.repeat(32));
  assert.equal(bad.status, 404);
});
test('بوابة الورشة: حالة غير معروفة 400 INVALID، ومعرّف أمر غير موجود 404 NOT_FOUND', async () => {
  const token = (await call('GET', '/ops/overview', C.owner)).j.workshops.find((w) => w.name === 'ورشة العقد').token;
  const bad = await fetch(base + `/w/${token}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'x', status: 'done' }) });
  assert.equal(bad.status, 400); assert.deepEqual(await bad.json(), { error: 'INVALID' });
  const missing = await fetch(base + `/w/${token}/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'nope', status: 'ready' }) });
  assert.equal(missing.status, 404); assert.deepEqual(await missing.json(), { error: 'NOT_FOUND' });
});
test('الوثيقة القانونية العامة تعرض المنشور بعد النشر، وإلا 404', async () => {
  const r = await call('GET', '/legal/current?kind=terms', null);
  assert.equal(r.s, 200);
  assertShape(r.j, { id: 'string', kind: 'string', version: 'number', title: 'string', status: 'string', requires_reacceptance: 'boolean', published_at: 'number', text: 'string' });
  assert.equal(r.j.kind, 'terms'); assert.equal(r.j.status, 'published');
  const none = await call('GET', '/legal/current?kind=privacy', null);
  assert.equal(none.s, 404); assert.equal(none.j.error, 'NOT_FOUND');
});
test('صفحة المدير /admin تُعاد بترويسات حماية (X-Frame-Options DENY، no-referrer)', async () => {
  const r = await fetch(base + '/admin');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
});
