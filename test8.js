'use strict';
// M0.2 — اختبارات العقود لمسارات الخادم (server.js و routes.js):
// لكل مسار: الطريقة، من يُسمح له ومن يُرفض (403)، شكل الاستجابة الناجحة (أسماء الحقول وأنواعها)، وأخطاء مختارة.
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

const ROLES = ['owner', 'accountant', 'seller'];
const ANY = ROLES, PRIV = ['owner', 'accountant'], OWNER = ['owner'], OPEN = 'open';
const FORBID = { s: 403, error: 'FORBIDDEN', message: 'لا تملك الصلاحية' };

// ---------- مطابقة الشكل ----------
// 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array' | 'any' | 'a|b' (اتحاد)
// [عنصر] = مصفوفة عناصرها من الشكل المعطى (يُفحص أول 3 عناصر)
// {مفتاح: شكل} = كائن بالمفاتيح تماماً؛ {'*': شكل} = مفاتيح ديناميكية بالشكل نفسه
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
    if (s.length === 0) return null; // [] = مصفوفة بأي عناصر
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

// ---------- الشكول المشتركة ----------
const ENT = { store_id: 'string', status: 'string', kind: 'string', can_write: 'boolean', readonly_since: 'null', access_ends_at: 'number', days_left: 'number',
  plan: { id: 'string', code: 'string', name: 'string' },
  features: { workshop: 'boolean', suppliers: 'boolean', analytics: 'boolean', amanat: 'boolean', customers: 'boolean', api: 'boolean' },
  limits: { max_branches: 'number|null', max_users: 'number|null' }, period: 'null', trial_ends_at: 'number', period_start: 'null', period_end: 'null', grace_ends_at: 'null',
  cancel_at_period_end: 'boolean', suspended: 'boolean', pending: 'null', server_time: 'number', issued_at: 'number', valid_until: 'number', token: 'string' };
const STORE_S = { name: 'string', stamp_fee: 'number', aml_usd: 'number', aml_enforce: 'number', usd_rate: 'number', scrap_pct: 'number', mithqal_g: 'number', currency: 'string', dial_code: 'string', manager_wa: 'string',
  waste_max_pct: 'number', po_tol_pct: 'number', lead_days: 'number', conc_pct: 'number', pos_verify: 'number', tpl: 'string', price_source: 'string', iqw_license: 'number', iqw_interval: 'number',
  iqw_pause_until: 'number', iqw_override_h: 'number', iqw_has_key: 'boolean', iqw_status: 'object' };
const INVOICE = { no: 'string', type: 'string', t: 'number', by: 'string', lines: ['object'], total: 'number', pay: 'string', card_no: 'null|string', customer: 'null|object', cust_id: 'null|string', branch_id: 'string', ex_ref: 'null|string' };

// ---------- الحالة المشتركة ----------
const C = { tok: {}, store: null, cust: crypto.randomUUID(), item: crypto.randomUUID(), invNo: null, apiKeyId: null, newUserId: null };
let srv, base, db, dirs;
const call = async (m, p, tok, body) => {
  const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: m === 'POST' ? JSON.stringify(body ?? {}) : undefined });
  const ct = r.headers.get('content-type') || '';
  return { s: r.status, ct, j: ct.includes('json') ? await r.json() : null };
};
const push = (tok, ops) => call('POST', '/sync/push', tok, { device: 'dev-contract', ops });
const op = (type, payload) => ({ op_id: crypto.randomUUID(), type, payload, t: Date.now() });
const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: C.store, name, password })).j.token;

before(async () => {
  dirs = { archive: fs.mkdtempSync(path.join(os.tmpdir(), 'dh-m02-a-')), upload: fs.mkdtempSync(path.join(os.tmpdir(), 'dh-m02-u-')) };
  db = await open(':memory:');
  srv = http.createServer(createApp(db, { archiveDir: dirs.archive, uploadDir: dirs.upload, googleClientId: '' }));
  await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await call('POST', '/auth/register', null, { store_name: 'متجر العقود', name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1' });
  C.store = reg.j.store_id;
  C.tok.owner = await login('المالك', 'owner-pass-1');
  await call('POST', '/users', C.tok.owner, { name: 'سارة', role: 'accountant', password: 'acct-pass-12' });
  await call('POST', '/users', C.tok.owner, { name: 'علي', role: 'seller', password: 'seller-pass-1' });
  C.tok.accountant = await login('سارة', 'acct-pass-12');
  C.tok.seller = await login('علي', 'seller-pass-1');
  await push(C.tok.owner, [op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } }), op('wage.set', { origin: 'إماراتي', k: 21, fee: 35000 })]);
  await push(C.tok.seller, [op('customer.set', { id: C.cust, name: 'زبون العقد', phone: '9647701234567' })]);
  await push(C.tok.seller, [op('item.add', { item: { id: C.item, name: 'خاتم', w: 5, k: 21, origin: 'إماراتي', stamped: true } })]);
  const sale = await push(C.tok.seller, [op('sale', { item_id: C.item, pay: 'cash', received: true })]);
  C.invNo = sale.j.results[0].invoice_no; // فاتورة بيع نقدي بلا زبون
  const item2 = crypto.randomUUID();
  await push(C.tok.seller, [op('item.add', { item: { id: item2, name: 'سلسلة', w: 3, k: 21, origin: 'إماراتي', stamped: true } })]);
  const sale2 = await push(C.tok.seller, [op('sale', { item_id: item2, pay: 'cash', received: true, cust_id: C.cust, customer: { name: 'زبون العقد', phone: '9647701234567', id_no: '1234567' } })]);
  C.invNoC = sale2.j.results[0].invoice_no; // فاتورة بزبون
});
after(() => { srv.close(); for (const d of Object.values(dirs)) fs.rmSync(d, { recursive: true, force: true }); });

// ---------- جدول المسارات: الطريقة، الصلاحيات، الاستدعاء، والشكل الناجح للمالك ----------
// s: حالة المالك المتوقعة (افتراضياً 200). الأدوار المسموحة الأخرى تُفحص بأنها ليست 401/403 فقط.
const ROUTES = [
  // --- مفتوحة (بلا رمز) ---
  { name: 'الصحة', m: 'GET', p: '/health', roles: OPEN, shape: { ok: 'boolean', t: 'number' } },
  { name: 'إعدادات المصادقة', m: 'GET', p: '/auth/config', roles: OPEN, shape: { google_client_id: 'null' } },
  { name: 'الشروط الحالية بلا منشور', m: 'GET', p: '/legal/current?kind=terms', roles: OPEN, s: 404 },
  { name: 'التسجيل باسم متجر مكرر', m: 'POST', p: '/auth/register', roles: OPEN, body: { store_name: 'متجر العقود', name: 'مالك', password: 'password-1' }, s: 409 },
  { name: 'الدخول بكلمة مرور خاطئة', m: 'POST', p: '/auth/login', roles: OPEN, body: () => ({ store_id: C.store, name: 'المالك', password: 'wrong-password' }), s: 401 },
  { name: 'تسجيل Google بلا إعداد', m: 'POST', p: '/auth/google/register', roles: OPEN, s: 503 },
  { name: 'دخول Google بلا إعداد', m: 'POST', p: '/auth/google/login', roles: OPEN, s: 503 },
  // --- أي دور ---
  { name: 'حالة الشروط للمستخدم', m: 'GET', p: '/legal/status', roles: ANY, shape: { pending: ['object'], signup_kinds: ['string'] } },
  { name: 'حالة المتجر الكاملة', m: 'GET', p: '/state', roles: ANY, shape: { entitlement: ENT, store: STORE_S, me: { name: 'string', email: 'string', google: 'boolean', has_pw: 'boolean' }, totp: 'boolean', branch: 'string', role: 'string',
    branches: [{ id: 'string', name: 'string', active: 'boolean' }], origins: [{ name: 'string', active: 'boolean' }], amanat: 'array', customers: 'array', wa: 'array', items: 'array',
    wages: { '*': { '*': 'number' } }, prices: { '*': 'number' }, prices_at: 'number', prices_t: { '*': 'number' }, cursor: 'number', server_time: 'number' } },
  { name: 'دفعة عمليات فارغة', m: 'POST', p: '/sync/push', roles: ANY, body: { device: 'dev-contract', ops: [] }, shape: { results: [], cursor: 'number' } },
  { name: 'الاستحقاق الحالي', m: 'GET', p: '/subscription/entitlement', roles: ANY, shape: ENT },
  { name: 'سحب التغييرات', m: 'GET', p: '/sync/pull?since=0', roles: ANY, shape: { changes: [{ cursor: 'number', entity: 'string', data: 'any' }], cursor: 'number' } },
  { name: 'الفواتير', m: 'GET', p: '/invoices', roles: ANY, shape: { rows: [INVOICE] } },
  { name: 'سجل الأسعار', m: 'GET', p: '/prices/history?days=30', roles: ANY, shape: { rows: [{ t: 'number', by: 'string', source: 'string', prices: 'object' }] } },
  { name: 'إعداد التحقق الثنائي', m: 'POST', p: '/auth/totp/setup', roles: ANY, shape: { secret: 'string', uri: 'string' } },
  { name: 'تفعيل التحقق الثنائي برمز خاطئ', m: 'POST', p: '/auth/totp/enable', roles: ANY, body: { code: 'abcdef' }, s: 400 }, // رمز غير رقمي: مرفوض دائماً فلا يتعلق الاختبار بالوقت
  { name: 'إيقاف التحقق الثنائي بكلمة مرور خاطئة', m: 'POST', p: '/auth/totp/disable', roles: ANY, body: { password: 'wrong-password' }, s: 401 },
  { name: 'تغيير كلمة المرور بالقديمة الخاطئة', m: 'POST', p: '/auth/password', roles: ANY, body: { old: 'wrong-password', new: 'new-password-1' }, s: 401 },
  { name: 'ربط Google بلا إعداد', m: 'POST', p: '/auth/google/link', roles: ANY, s: 503 },
  { name: 'إحصاءات الزبائن', m: 'GET', p: '/customers/stats', roles: ANY, shape: { stats: 'object' } },
  { name: 'ملف الزبون', m: 'GET', p: () => `/customers/profile?id=${C.cust}`, roles: ANY, shape: { customer: { id: 'string', name: 'string', phone: 'string', id_no: 'null|string', notes: 'null|string', created_at: 'number', has_img: 'boolean' },
    stats: 'any', invoices: 'array', amanat: 'array' } },
  { name: 'مطابقة الزبائن مع قطعة', m: 'GET', p: () => `/customers/match?item_id=${C.item}`, roles: ANY, shape: { count: 'number', customers: 'array' } },
  // --- المحاسب والمالك ---
  { name: 'سجل التدقيق', m: 'GET', p: '/audit', roles: PRIV, shape: { rows: [{ seq: 'number', t: 'number', type: 'string', user: 'string', det: 'string', reviewed: 'boolean' }] } },
  { name: 'التحقق من سلسلة التدقيق', m: 'GET', p: '/audit/verify', roles: PRIV, shape: { ok: 'boolean', count: 'number' } },
  { name: 'تقرير اليوم', m: 'GET', p: '/reports/daily', roles: PRIV, shape: { date: 'string', invoices: 'number', total: 'number', grams: 'number', by_carat: 'object', by_origin: 'object', by_payment: { cash: 'number', card: 'number' }, scrap: { count: 'number', paid: 'number' }, refunds: { count: 'number', total: 'number' } } },
  { name: 'قطع غير مدموغة', m: 'GET', p: '/reports/unstamped', roles: PRIV, shape: { items: 'array' } },
  { name: 'محاولات منع المخالفة', m: 'GET', p: '/reports/attempts', roles: PRIV, shape: { rows: 'array' } },
  { name: 'نظرة التشغيل', m: 'GET', p: '/ops/overview', roles: PRIV, shape: { workshops: 'array', orders: 'array', suppliers: 'array', pos: 'array', receipts: 'array', payments: 'array', eval: { suppliers: 'array', workshops: 'array' }, eval_error: 'null', server_time: 'number' } },
  { name: 'التحليلات', m: 'GET', p: '/analytics', roles: PRIV, shape: { generated: 'number', currency: 'string', turnover: 'array', aging: 'array', dead: 'array', dead_value: 'number', margins: 'array', monthly: 'array', yoy: 'array', season_tip: 'string', exchange: 'object', forecast: 'array', reorder: 'array', suppliers: 'array', workshops: 'array', concentration: 'object', cust_stats: 'object', recs: 'array', anomalies: 'array', baseline: 'array', scrap_base: 'object', weekly: 'object' } },
  { name: 'المساعد', m: 'POST', p: '/assistant', roles: PRIV, body: { q: 'كم مبيعات اليوم؟' }, shape: { text: 'string' } },
  { name: 'سجل العمليات الكبيرة', m: 'GET', p: '/reports/large', roles: PRIV, shape: { limit: 'number', currency: 'string', rows: 'array' } },
  { name: 'تصدير GoAML لفاتورة بزبون', m: 'GET', p: () => `/goaml/export?no=${C.invNoC}`, roles: PRIV, shape: { format: 'string', note: 'string', reporting_entity: 'string', transaction: { reference: 'string', date: 'string', type: 'string', amount: 'number', currency: 'string', amount_usd_est: 'number', payment: 'string', staff: 'string' },
    party: { name: 'string', id_number: 'string', phone: 'string' }, items: [{ description: 'string', weight_g: 'number', karat: 'number', value: 'number' }] } },
  { name: 'قائمة GoAML', m: 'GET', p: '/goaml', roles: PRIV, shape: { rows: 'array' } },
  { name: 'قائمة الأرشيف', m: 'GET', p: '/archive/list', roles: PRIV, shape: { rows: 'array' } },
  { name: 'قراءة أرشيف شهر بلا أرشيف', m: 'GET', p: '/archive/get?m=2020-01', roles: PRIV, s: 400 },
  { name: 'سجل نقاط البيع', m: 'GET', p: '/pos/tx', roles: PRIV, shape: { rows: 'array' } },
  // --- المالك فقط ---
  { name: 'صورة هوية الزبون بلا صورة', m: 'GET', p: () => `/customers/image?id=${C.cust}`, roles: OWNER, s: 400 },
  { name: 'تشغيل الأرشفة الشهرية', m: 'POST', p: '/archive/run', roles: OWNER, shape: { created: 'number' } },
  { name: 'تحديد مصدر الأسعار', m: 'POST', p: '/prices/source', roles: OWNER, body: { source: 'manual' }, shape: { ok: 'boolean' } },
  { name: 'اختبار مزوّد الأسعار بلا مفتاح', m: 'POST', p: '/prices/test', roles: OWNER, shape: { ok: 'boolean', message: 'string' } },
  { name: 'مزامنة الأسعار الآن والمصدر يدوي', m: 'POST', p: '/prices/sync-now', roles: OWNER, s: 400 },
  { name: 'تطبيق الأسعار المعلّقة بلا معلّقات', m: 'POST', p: '/prices/apply-pending', roles: OWNER, s: 400 },
  { name: 'قائمة مفاتيح API', m: 'GET', p: '/apikeys', roles: OWNER, shape: { rows: [{ id: 'string', name: 'string', prefix: 'string', sandbox: 'boolean', scopes: 'string', created_at: 'number', last_used: 'null|number', active: 'boolean' }] } },
  { name: 'إنشاء مفتاح API', m: 'POST', p: '/apikeys', roles: OWNER, body: { name: 'مفتاح العقد', scopes: 'read', sandbox: true }, shape: { id: 'string', key: 'string', note: 'string' }, after: (j) => { C.apiKeyId = j.id; } },
  { name: 'إلغاء مفتاح API', m: 'POST', p: '/apikeys/revoke', roles: OWNER, body: () => ({ id: C.apiKeyId }), shape: { ok: 'boolean' } },
  { name: 'طرق الدفع للمحل', m: 'GET', p: '/payments/methods', roles: OWNER, shape: { methods: 'array' } },
  { name: 'تسعير باقة بمعرّف خاطئ', m: 'GET', p: '/payments/quote?kind=plan&plan_id=x&period=month', roles: OWNER, s: 400 },
  { name: 'إنشاء طلب دفع بلا طرق دفع مُهيأة', m: 'POST', p: '/payments/orders', roles: OWNER, s: 503 },
  { name: 'طلبات الدفع', m: 'GET', p: '/payments/orders', roles: OWNER, shape: { orders: 'array' } },
  { name: 'طلب دفع غير موجود', m: 'GET', p: '/payments/order?id=nope', roles: OWNER, s: 404 },
  { name: 'إلغاء طلب دفع غير موجود', m: 'POST', p: '/payments/orders/cancel', roles: OWNER, s: 404 },
  { name: 'تأكيد دفع لطلب غير موجود', m: 'POST', p: '/payments/orders/submit', roles: OWNER, s: 404 },
  { name: 'إيصال غير موجود', m: 'GET', p: '/payments/receipt?no=X', roles: OWNER, s: 404 },
  { name: 'طلب استرداد لدفعة غير موجودة', m: 'POST', p: '/refunds', roles: OWNER, s: 404 },
  { name: 'طلبات الاسترداد', m: 'GET', p: '/refunds', roles: OWNER, shape: { refunds: 'array' } },
  { name: 'موافقة على شروط بلا مستندات', m: 'POST', p: '/legal/accept', roles: OWNER, s: 400 },
  { name: 'قائمة التعارضات', m: 'GET', p: '/conflicts', roles: OWNER, shape: { rows: 'array' } },
  { name: 'حل تعارض غير موجود', m: 'POST', p: '/conflicts/resolve', roles: OWNER, body: { id: 999 }, s: 400 },
  { name: 'قائمة المستخدمين', m: 'GET', p: '/users', roles: OWNER, shape: { users: [{ id: 'string', name: 'string', role: 'string', active: 'number', branch_id: 'string', totp_on: 'number' }] } },
  { name: 'إنشاء مستخدم', m: 'POST', p: '/users', roles: OWNER, body: { name: 'قيس', role: 'seller', password: 'seller-pass-2' }, shape: { id: 'string', name: 'string', role: 'string' }, after: (j) => { C.newUserId = j.id; } },
  { name: 'تحديث مستخدم غير موجود', m: 'POST', p: '/users/update', roles: OWNER, s: 400 },
  { name: 'تحديث مستخدم موجود', m: 'POST', p: '/users/update', roles: OWNER, body: () => ({ id: C.newUserId, active: true }), shape: { ok: 'boolean' } },
];

for (const r of ROUTES) {
  const roleTxt = r.roles === OPEN ? 'مفتوح' : r.roles === ANY ? 'كل الأدوار' : r.roles.join(' / ');
  test(`${r.m} ${typeof r.p === 'function' ? '(مسار ديناميكي)' : r.p} — ${r.name} [${roleTxt}]`, async () => {
    const p = typeof r.p === 'function' ? r.p() : r.p, body = typeof r.body === 'function' ? r.body() : r.body;
    if (r.roles === OPEN) {
      const res = await call(r.m, p, null, body);
      assert.equal(res.s, r.s ?? 200, JSON.stringify(res.j));
      if (r.shape && res.s === 200) assertShape(res.j, r.shape);
      return;
    }
    const anon = await call(r.m, p, null, body);
    assert.equal(anon.s, 401, 'بلا رمز يجب 401'); assert.equal(anon.j.error, 'AUTH');
    for (const role of ROLES) {
      const res = await call(r.m, p, C.tok[role], body);
      if (!r.roles.includes(role)) {
        assert.equal(res.s, 403, `${role} يجب أن يُرفض`); assert.deepEqual({ s: res.s, error: res.j.error, message: res.j.message }, { s: FORBID.s, error: FORBID.error, message: FORBID.message });
        continue;
      }
      assert.notEqual(res.s, 403, `${role} مسموح: لا يجوز 403`); assert.notEqual(res.j?.error, 'FORBIDDEN', `${role} مسموح`);
      if (role === 'owner') {
        assert.equal(res.s, r.s ?? 200, JSON.stringify(res.j));
        if (res.s === 200 && r.shape) assertShape(res.j, r.shape);
        if (res.s === 200 && r.after) r.after(res.j);
      }
    }
  });
}

// ---------- أخطاء مختارة وسلوكيات موثَّقة (تُثبَّت كما هي؛ أي تغيير فيها يُفسَّر في الـ PR) ----------
test('تصدير GoAML لفاتورة نقدية بلا زبون: 200 والطرف بحقول نصية فارغة (لا 500)', async () => {
  // jp(null, {}) يعيد null لا القيمة الافتراضية؛ الإصلاح في معالج التصدير نفسه (routes.js) لا في jp
  const r = await call('GET', `/goaml/export?no=${C.invNo}`, C.tok.owner);
  assert.equal(r.s, 200);
  assert.equal(r.j.transaction.payment, 'نقد');
  assert.equal(r.j.transaction.reference, C.invNo);
  assert.deepEqual(r.j.party, { name: '', id_number: '', phone: '' });
  assert.equal(r.j.items.length, 1);
});
test('تصدير GoAML لفاتورة بزبون: بيانات الطرف من سجل الزبون', async () => {
  const r = await call('GET', `/goaml/export?no=${C.invNoC}`, C.tok.owner);
  assert.equal(r.s, 200);
  assert.deepEqual(r.j.party, { name: 'زبون العقد', id_number: '1234567', phone: '9647701234567' });
  assert.equal(r.j.transaction.payment, 'نقد');
});
test('مسار غير موجود: 404 NOT_FOUND', async () => {
  const r = await call('GET', '/nope', C.tok.owner);
  assert.deepEqual({ s: r.s, error: r.j.error, message: r.j.message }, { s: 404, error: 'NOT_FOUND', message: 'غير موجود' });
});
test('الدخول بكلمة مرور خاطئة: 401 AUTH برسالة ثابتة', async () => {
  const r = await call('POST', '/auth/login', null, { store_id: C.store, name: 'المالك', password: 'nope-nope-1' });
  assert.equal(r.s, 401); assert.equal(r.j.error, 'AUTH');
  assert.equal(r.j.message, 'بيانات الدخول غير صحيحة — تأكد من اسم المتجر (أو رمزه) واسم المستخدم وكلمة المرور');
});
test('دخول ناجح: الرمز والمستخدم واسم المتجر بالشكل المتوقع', async () => {
  const r = await call('POST', '/auth/login', null, { store_id: C.store, name: 'المالك', password: 'owner-pass-1' });
  assert.equal(r.s, 200);
  assertShape(r.j, { token: 'string', user: { name: 'string', role: 'string' }, store_id: 'string', store_name: 'string' });
});
test('تسجيل متجر: اسم مستخدم/متجر قصير أو كلمة مرور قصيرة 400 INVALID', async () => {
  const r = await call('POST', '/auth/register', null, { store_name: 'متجر قصير', name: 'مالك', password: 'short' });
  assert.equal(r.s, 400); assert.equal(r.j.error, 'INVALID'); assert.equal(r.j.message, 'كلمة المرور 8 أحرف على الأقل');
});
test('تسجيل متجر: حد اسم المتجر 80 حرفاً (الحد نفسه 81 يُرفض)', async () => {
  const ok = await call('POST', '/auth/register', null, { store_name: 'م'.repeat(80), name: 'مالك', password: 'password-1' });
  assert.equal(ok.s, 200);
  const bad = await call('POST', '/auth/register', null, { store_name: 'م'.repeat(81), name: 'مالك', password: 'password-1' });
  assert.equal(bad.s, 400); assert.equal(bad.j.message, 'اسم المتجر من 2 إلى 80 حرفاً');
});
test('إنشاء مستخدم بالاسم نفسه: 409 EXISTS', async () => {
  const r = await call('POST', '/users', C.tok.owner, { name: 'سارة', role: 'seller', password: 'seller-pass-3' });
  assert.deepEqual({ s: r.s, error: r.j.error, message: r.j.message }, { s: 409, error: 'EXISTS', message: 'الاسم مستخدم' });
});
test('إنشاء مستخدم بدور غير معروف: 400 INVALID', async () => {
  const r = await call('POST', '/users', C.tok.owner, { name: 'ابن', role: 'boss', password: 'seller-pass-3' });
  assert.deepEqual({ s: r.s, error: r.j.error, message: r.j.message }, { s: 400, error: 'INVALID', message: 'بيانات المستخدم غير صالحة' });
});
test('المالك لا يعطّل حسابه: 400 INVALID', async () => {
  const me = (await call('GET', '/state', C.tok.owner)).j.me;
  const owner = (await call('GET', '/users', C.tok.owner)).j.users.find((u) => u.name === 'المالك');
  assert.ok(me && owner);
  const r = await call('POST', '/users/update', C.tok.owner, { id: owner.id, active: false });
  assert.equal(r.s, 400); assert.equal(r.j.message, 'لا يمكنك تعطيل حسابك');
});
test('تحديث الكلمة دون 8 أحرف: 400 INVALID', async () => {
  const r = await call('POST', '/users/update', C.tok.owner, { id: C.newUserId, password: 'short' });
  assert.equal(r.s, 400); assert.equal(r.j.message, 'كلمة المرور 8 أحرف على الأقل');
});
test('سحب التغييرات بلا رقم: يعيد المؤشر صفراً ولا يفشل', async () => {
  const r = await call('GET', '/sync/pull', C.tok.seller);
  assert.equal(r.s, 200); assert.equal(typeof r.j.cursor, 'number');
});
test('دفعة عمليات بلا مصفوفة ops: 400 INVALID', async () => {
  const r = await call('POST', '/sync/push', C.tok.owner, { device: 'd' });
  assert.equal(r.s, 400); assert.equal(r.j.message, 'ops مطلوبة (حتى 200)');
});
test('دفعة عمليات بأكثر من 200 عملية: 400 INVALID', async () => {
  const r = await call('POST', '/sync/push', C.tok.owner, { device: 'd', ops: Array.from({ length: 201 }, () => op('price.set', { prices: {} })) });
  assert.equal(r.s, 400); assert.equal(r.j.message, 'ops مطلوبة (حتى 200)');
});
test('جسم JSON غير صالح: 400 INVALID', async () => {
  const r = await fetch(base + '/sync/push', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + C.tok.owner }, body: '{bad json' });
  assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: 'INVALID', message: 'JSON غير صالح' });
});
test('عملية لا يملكها الدور: تُرفض داخل الدفعة بـ FORBIDDEN مع 200', async () => {
  const r = await push(C.tok.seller, [op('price.set', { prices: { 21: 1 } })]);
  assert.equal(r.s, 200);
  assert.equal(r.j.results[0].status, 'rejected'); assert.equal(r.j.results[0].code, 'FORBIDDEN');
});
test('عملية بمعرّف غير صالح: تُرفض داخل الدفعة بـ INVALID مع 200', async () => {
  const r = await push(C.tok.owner, [{ op_id: 'x', type: 'price.set', payload: {} }]);
  assert.equal(r.s, 200); assert.equal(r.j.results[0].status, 'rejected'); assert.equal(r.j.results[0].code, 'INVALID');
});
test('سلوك موثَّق: نوع عملية غير معروف يُرفض بـ FORBIDDEN لا UNKNOWN (ترتيب الفحص يسبق نوع العملية)', async () => {
  const r = await push(C.tok.owner, [op('no.such.type', {})]);
  assert.equal(r.j.results[0].status, 'rejected'); assert.equal(r.j.results[0].code, 'FORBIDDEN');
});
test('سلوك موثَّق: الرفض في /prices/test يعيد 200 مع ok:false لا خطأ HTTP', async () => {
  const r = await call('POST', '/prices/test', C.tok.owner, { api_key: 'short' });
  assert.equal(r.s, 200); assert.equal(r.j.ok, false);
});
test('تحديد مصدر أسعار بقيمة غير معروفة: 400 INVALID', async () => {
  const r = await call('POST', '/prices/source', C.tok.owner, { source: 'x' });
  assert.deepEqual({ s: r.s, error: r.j.error, message: r.j.message }, { s: 400, error: 'INVALID', message: 'مصدر غير صالح' });
});
test('فترة مزامنة أسعار خارج 20–720 دقيقة: 400 INVALID', async () => {
  const r = await call('POST', '/prices/source', C.tok.owner, { source: 'manual', interval: 19 });
  assert.equal(r.s, 400); assert.equal(r.j.message, 'الفترة بين 20 و720 دقيقة (حصة الخطة المجانية 100 طلب/يوم)');
});
test('مصدر IQWealth بلا مفتاح: 400 INVALID', async () => {
  const r = await call('POST', '/prices/source', C.tok.owner, { source: 'iqwealth', license: true });
  assert.equal(r.s, 400); assert.equal(r.j.message, 'أدخل مفتاح API أولاً');
});
test('إلغاء مفتاح API غير موجود: 400 INVALID', async () => {
  const r = await call('POST', '/apikeys/revoke', C.tok.owner, { id: 'nope' });
  assert.equal(r.s, 400); assert.equal(r.j.message, 'مفتاح غير موجود');
});
test('مفتاح API بلا اسم أو باسم أطول من 60: 400 INVALID', async () => {
  const r = await call('POST', '/apikeys', C.tok.owner, { name: 'ا'.repeat(61) });
  assert.equal(r.s, 400); assert.equal(r.j.message, 'اسم المفتاح مطلوب');
});
test('سلوك موثَّق: الزبون غير الموجود يعيد 400 INVALID لا 404', async () => {
  const r = await call('GET', '/customers/profile?id=nope', C.tok.owner);
  assert.equal(r.s, 400); assert.equal(r.j.message, 'زبون غير موجود');
});
test('سلوك موثَّق: فاتورة GoAML غير موجودة تعيد 400 INVALID لا 404', async () => {
  const r = await call('GET', '/goaml/export?no=nope', C.tok.owner);
  assert.equal(r.s, 400); assert.equal(r.j.message, 'فاتورة غير موجودة');
});
test('سلوك موثَّق: المستخدمون يُعادون بحقلي active و totp_on رقمين (0/1) لا منطقيين', async () => {
  const users = (await call('GET', '/users', C.tok.owner)).j.users;
  assert.ok(users.length >= 3);
  for (const u of users) { assert.equal(typeof u.active, 'number'); assert.equal(typeof u.totp_on, 'number'); }
});
// ---------- التحقق الثنائي: إعادة الإعداد لمستخدم مفعّل تتطلب رمزاً صالحاً ----------
let sellerTotpSecret = null, sellerTok = null; // قيس يُسجَّل دخوله مرة واحدة قبل تفعيل 2FA لأن تسجيل الدخول بعده يتطلب رمزاً
test('سلوك موثَّق: التحقق الثنائي — تفعيل 2FA لقيس كمقدمة لاختبارات إعادة الإعداد', async () => {
  const tok = sellerTok || (sellerTok = await login('قيس', 'seller-pass-2'));
  assert.ok(tok, 'تسجيل مستخدم قيس');
  sellerTotpSecret = (await call('POST', '/auth/totp/setup', tok, {})).j.secret;
  assert.equal((await call('POST', '/auth/totp/enable', tok, { code: totp(sellerTotpSecret) })).s, 200);
  assert.equal((await call('GET', '/state', tok)).j.totp, true);
});
test('التحقق الثنائي: إعادة الإعداد بلا رمز مرفوضة (401 TOTP_REQUIRED) ولا يتغير شيء', async () => {
  const tok = sellerTok;
  const r = await call('POST', '/auth/totp/setup', tok, {});
  assert.equal(r.s, 401); assert.equal(r.j.error, 'TOTP_REQUIRED');
  assert.equal((await call('GET', '/state', tok)).j.totp, true);
});
test('التحقق الثنائي: إعادة الإعداد برمز خاطئ مرفوضة (401 AUTH) ولا يتغير السر', async () => {
  const tok = sellerTok;
  const wrong = totp(sellerTotpSecret) === '000000' ? '111111' : '000000';
  const r = await call('POST', '/auth/totp/setup', tok, { code: wrong });
  assert.equal(r.s, 401); assert.equal(r.j.error, 'AUTH'); assert.equal(r.j.message, 'رمز التحقق غير صحيح');
  assert.equal((await call('GET', '/state', tok)).j.totp, true);
});
test('التحقق الثنائي: إعادة الإعداد برمز صالح تنجح بسر جديد، وتوقف 2FA حتى يُؤكَّد الإعداد', async () => {
  const tok = sellerTok;
  const r = await call('POST', '/auth/totp/setup', tok, { code: totp(sellerTotpSecret) });
  assert.equal(r.s, 200); assert.notEqual(r.j.secret, sellerTotpSecret);
  assert.equal((await call('GET', '/state', tok)).j.totp, false);
});
test('التحقق الثنائي: مستخدم بلا 2FA يعيد الإعداد بلا رمز كما كان', async () => {
  const r = await call('POST', '/auth/totp/setup', C.tok.owner, {});
  assert.equal(r.s, 200); assert.match(r.j.secret, /^[A-Z2-7]+$/);
  assert.equal((await call('GET', '/state', C.tok.owner)).j.totp, false);
});
