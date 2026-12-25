'use strict';
// المرحلة 1: لوحة مالك المنصة — المصادقة والأدوار والباقات والمشتركون والمستندات القانونية والتدقيق
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { open } = require('./db');
const { createApp, totp } = require('./server');
const B = require('./billing');
const A = require('./admin');
const L = require('./legal');
const DAY = B.DAY;

async function harness() {
  const db = await open(':memory:'), srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r)); const base = 'http://localhost:' + srv.address().port;
  const raw = async (method, p, token, body, headers = {}) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }); const ct = r.headers.get('content-type') || ''; return { s: r.status, headers: r.headers, ...(ct.includes('json') ? await r.json() : { text: await r.text() }) }; };
  const adm = (method, p, token, body) => raw(method, '/admin/api' + p, token, body);
  const mk = async (name, role = 'owner') => { const a = await A.createAdmin(db, { name, password: 'admin-pass-123', role }); const r = await adm('POST', '/login', null, { name, password: 'admin-pass-123', code: totp(a.totp_secret) }); assert.equal(r.s, 200, 'login ' + name); return { ...a, token: r.token }; };
  const store = async (name = 'متجر ' + crypto.randomUUID().slice(0, 5), extra = {}) => { const reg = await raw('POST', '/auth/register', null, { store_name: name, name: 'مالك', password: 'password-1', password_confirm: 'password-1', ...extra }); const lg = await raw('POST', '/auth/login', null, { store_id: reg.store_id, name: 'مالك', password: 'password-1' }); return { id: reg.store_id, name, token: lg.token, reg }; };
  return { db, srv, base, raw, adm, mk, store, close: () => srv.close() };
}

test('إنشاء المدير: تحقق المدخلات وسر التحقق الثنائي', async () => {
  const db = await open(':memory:'); const bad = (o, code) => assert.rejects(() => A.createAdmin(db, o), (e) => e instanceof A.AdminError && e.code === code);
  await bad({ name: 'ab', password: 'long-enough-1' }, 'BAD_NAME'); await bad({ name: 'owner1', password: 'short' }, 'WEAK_PASSWORD'); await bad({ name: 'owner1', password: 'long-enough-1', role: 'god' }, 'BAD_ROLE');
  const a = await A.createAdmin(db, { name: 'owner1', password: 'long-enough-1' }); assert.match(a.totp_secret, /^[A-Z2-7]{32}$/); assert.match(a.otpauth, /^otpauth:\/\/totp\//); await bad({ name: 'owner1', password: 'long-enough-1' }, 'EXISTS');
  const row = db.prepare('SELECT hash,salt FROM platform_admins').get(); assert.ok(!row.hash.includes('long-enough') && row.salt.length === 32);
});

test('الدخول: التحقق الثنائي إلزامي، القفل، وعزل الرموز في الاتجاهين', async () => {
  const h = await harness(); const a = await A.createAdmin(h.db, { name: 'boss', password: 'admin-pass-123', role: 'owner' }), st = await h.store();
  const login = (o) => h.adm('POST', '/login', null, { name: 'boss', password: 'admin-pass-123', code: totp(a.totp_secret), ...o });
  assert.equal((await login({ code: '' })).s, 401, 'no TOTP'); assert.equal((await login({ code: '000000' })).s, 401); assert.equal((await login({ password: 'wrong-pass-123' })).s, 401);
  const ok = await login({}); assert.equal(ok.s, 200); assert.equal(ok.admin.role, 'owner'); assert.ok(ok.token.split('.').length === 2);
  assert.equal((await h.adm('GET', '/me', ok.token)).admin.name, 'boss'); assert.equal((await h.adm('GET', '/me')).s, 401); assert.equal((await h.adm('GET', '/me', 'x.y')).s, 401);
  assert.equal((await h.adm('GET', '/me', st.token)).s, 401, 'store token rejected by admin API'); assert.equal((await h.raw('GET', '/state', ok.token)).s, 401, 'admin token rejected by store API');
  assert.equal((await h.raw('GET', '/subscription/entitlement', ok.token)).s, 401);
  const exp = Buffer.from(JSON.stringify({ aud: 'admin', sub: 'x', role: 'owner', exp: Date.now() - 1 })).toString('base64url'); assert.equal(A.readToken(exp + '.' + 'AAAA'), null);
  assert.equal(A.readToken(ok.token, Date.now() + 8 * 3600e3 + 1), null, 'expires after 8 hours'); assert.ok(A.readToken(ok.token));
  for (let i = 0; i < 5; i++) await login({ password: 'bad-password-1' }); const locked = await login({}); assert.equal(locked.s, 429); assert.equal(locked.error, 'LOCKED');
  assert.ok(h.db.prepare("SELECT COUNT(*) c FROM platform_audit WHERE action='admin.login'").get().c >= 1);
  h.db.prepare('UPDATE platform_admins SET active=0').run(); assert.equal((await h.adm('GET', '/me', ok.token)).s, 401, 'deactivated admin loses access immediately'); h.close();
});

test('مصفوفة الأدوار على كل مسار', async () => {
  const h = await harness(); const owner = await h.mk('owner1', 'owner'), sup = await h.mk('support1', 'support'), fin = await h.mk('finance1', 'finance'); const st = await h.store();
  const code = async (m, p, who, body) => (await h.adm(m, p, who.token, body)).s;
  for (const who of [owner, sup, fin]) { for (const p of ['/me', '/overview', '/subscribers', '/plans', '/settings', '/legal']) assert.equal(await code('GET', p, who), 200, `${who.role} GET ${p}`); assert.equal(await code('GET', '/subscribers/' + st.id, who), 200); }
  assert.deepEqual([await code('GET', '/admins', owner), await code('GET', '/admins', sup), await code('GET', '/admins', fin)], [200, 403, 403]);
  assert.deepEqual([await code('GET', '/audit', owner), await code('GET', '/audit', sup), await code('GET', '/audit', fin)], [200, 403, 200]);
  const plan = { code: 'gold1', name: 'ذهبية', max_branches: 2, max_users: 5, prices: { month: 1000 } };
  assert.deepEqual([await code('POST', '/plans', sup, plan), await code('POST', '/plans', fin, plan), await code('POST', '/plans', owner, plan)], [403, 403, 200]);
  assert.deepEqual([await code('POST', '/settings', sup, { settings: { trial_days: 20 } }), await code('POST', '/settings', owner, { settings: { trial_days: 20 } })], [403, 200]);
  const x = { days: 3, reason: 'تعويض بسيط' }; assert.deepEqual([await code('POST', `/subscribers/${st.id}/extend`, fin, x), await code('POST', `/subscribers/${st.id}/extend`, sup, x), await code('POST', `/subscribers/${st.id}/extend`, owner, x)], [403, 200, 200]);
  for (const act of ['trial', 'plan', 'suspend']) assert.equal(await code('POST', `/subscribers/${st.id}/${act}`, sup, { reason: 'سبب كافٍ' }), 403, 'support cannot ' + act);
  assert.deepEqual([await code('POST', `/subscribers/${st.id}/meta`, fin, { notes: 'x' }), await code('POST', `/subscribers/${st.id}/meta`, sup, { notes: 'x' })], [403, 200]);
  assert.deepEqual([await code('POST', '/legal', sup, {}), await code('POST', '/admins', sup, {})], [403, 403]);
  assert.equal((await h.adm('GET', '/nope', owner.token)).s, 404); h.close();
});

test('الباقات: إنشاء وتحقق وإصدارات الأسعار والتعطيل بدل الحذف', async () => {
  const h = await harness(); const o = await h.mk('owner1'); const P = (b) => h.adm('POST', '/plans', o.token, b);
  for (const [b, code] of [[{ code: 'X', name: 'اسم' }, 'BAD_CODE'], [{ code: 'ok1', name: 'ا' }, 'BAD_NAME'], [{ code: 'ok1', name: 'اسم', max_branches: 0 }, 'BAD_LIMIT'], [{ code: 'ok1', name: 'اسم', max_users: 1.5 }, 'BAD_LIMIT'],
    [{ code: 'ok1', name: 'اسم', prices: { month: -5 } }, 'BAD_PRICE'], [{ code: 'ok1', name: 'اسم', prices: { week: 5 } }, 'BAD_PERIOD'], [{ code: 'basic', name: 'مكرر' }, 'EXISTS']]) { const r = await P(b); assert.equal(r.error, code, code); assert.ok([400, 409].includes(r.s)); }
  const cr = await P({ code: 'gold1', name: 'ذهبية', description: 'وصف', max_branches: 4, max_users: null, features: { workshop: true, api: true, bogus: true }, prices: { month: 80000, year: 800000 }, visible: true });
  assert.equal(cr.s, 200); const id = cr.plan.id; assert.deepEqual(cr.plan.prices, { month: 80000, quarter: null, year: 800000 }); assert.equal(cr.plan.max_users, null); assert.equal(cr.plan.features.bogus, undefined); assert.equal(cr.plan.features.api, true);
  // اشتراك على الباقة ثم تغيير السعر: المشتركون القدامى يبقون على لقطتهم
  const st = await h.store(); await h.adm('POST', `/subscribers/${st.id}/plan`, o.token, { plan_id: id, reason: 'تجربة الباقة' }); await B.activate(h.db, st.id, { planId: id, period: 'month' });
  assert.equal((await B.getSubscription(h.db, st.id)).price_snapshot.price_iqd, 80000);
  const up = await h.adm('POST', '/plans/' + id, o.token, { name: 'ذهبية+', prices: { month: 90000, quarter: 250000 } }); assert.equal(up.s, 200); assert.deepEqual(up.plan.prices, { month: 90000, quarter: 250000, year: 800000 });
  assert.equal(h.db.prepare("SELECT COUNT(*) c FROM plan_prices WHERE plan_id=? AND period='month'").get(id).c, 2, 'new version row'); assert.equal((await B.getSubscription(h.db, st.id)).price_snapshot.price_iqd, 80000, 'existing subscriber keeps the old price');
  assert.equal(up.plan.subscribers, 1); const nxt = await h.store(); await B.activate(h.db, nxt.id, { planId: id, period: 'month' }); assert.equal((await B.getSubscription(h.db, nxt.id)).price_snapshot.price_iqd, 90000, 'new subscribers get the new price');
  const rm = await h.adm('POST', '/plans/' + id, o.token, { prices: { year: null } }); assert.equal(rm.plan.prices.year, null); assert.equal((await h.adm('POST', '/plans/' + id, o.token, { code: 'other' })).error, 'CODE_LOCKED');
  assert.equal((await h.adm('POST', '/plans/' + id, o.token, { active: false })).plan.active, false); assert.equal(h.db.prepare('SELECT COUNT(*) c FROM plans WHERE id=?').get(id).c, 1, 'disabled, never deleted');
  const dis = await h.adm('POST', '/plans/' + id, o.token, { active: false }); assert.equal(dis.s, 200); assert.equal((await h.adm('POST', `/subscribers/${st.id}/plan`, o.token, { plan_id: id, reason: 'سبب كافٍ' })).error, 'BAD_PLAN');
  const trial = await B.getPlanByCode(h.db, 'trial'); assert.equal((await h.adm('POST', '/plans/' + trial.id, o.token, { active: false })).error, 'TRIAL_PLAN');
  assert.equal((await B.activate(h.db, st.id, { planId: (await B.getPlanByCode(h.db, 'basic')).id, period: 'month', now: Date.now() + 40 * DAY })).plan_id, (await B.getPlanByCode(h.db, 'basic')).id);
  assert.equal((await h.adm('POST', '/plans/ghost', o.token, { name: 'x' })).s, 404);
  const lim = await h.adm('POST', '/plans/' + (await B.getPlanByCode(h.db, 'pro')).id, o.token, { max_branches: 1 }); assert.equal(lim.plan.max_branches, 1);
  assert.ok((await h.adm('GET', '/audit?action=plan.', o.token)).rows.length >= 3, 'plan edits are audited'); h.close();
});

test('المشتركون: بحث وفلاتر وترقيم وتصدير، وخلوّ الاستجابة من البيانات المالية', async () => {
  const h = await harness(); const o = await h.mk('owner1'); const names = ['ألف', 'باء', 'جيم', 'دال', 'هاء']; const stores = []; for (const n of names) stores.push(await h.store('محل ' + n));
  const [s1, s2, s3, s4] = stores; const now = Date.now();
  await B.activate(h.db, s1.id, { planId: (await B.getPlanByCode(h.db, 'pro')).id, period: 'month' }); await B.activate(h.db, s2.id, { planId: (await B.getPlanByCode(h.db, 'basic')).id, period: 'month' });
  h.db.prepare("UPDATE subscriptions SET period_end=?,grace_ends_at=? WHERE store_id=?").run(now + 2 * DAY, now + 9 * DAY, s2.id); // ينتهي قريباً
  h.db.prepare("UPDATE subscriptions SET trial_ends_at=? WHERE store_id=?").run(now - DAY, s3.id); // انتهت تجربته
  await B.setSuspended(h.db, s4.id, true, { reason: 'اختبار الإيقاف' });
  h.db.prepare("INSERT INTO store_meta(store_id,tags,notes,governorate) VALUES(?,?,?,?)").run(s1.id, '["vip"]', 'x', 'بغداد');
  const all = await h.adm('GET', '/subscribers?size=100', o.token); assert.equal(all.total, 5); assert.ok(all.plans.length >= 5);
  const by = (q) => h.adm('GET', '/subscribers?' + q, o.token).then((r) => r.rows.map((x) => x.name).sort());
  assert.deepEqual(await by('status=readonly'), ['محل جيم']); assert.deepEqual(await by('status=suspended'), ['محل دال']); assert.deepEqual(await by('plan=basic'), ['محل باء']); assert.deepEqual(await by('plan=pro'), ['محل ألف']);
  assert.deepEqual(await by('expiring=3'), ['محل باء']); assert.deepEqual(await by('q=' + encodeURIComponent('هاء')), ['محل هاء']); assert.deepEqual(await by('gov=' + encodeURIComponent('بغداد')), ['محل ألف']); assert.deepEqual(await by('tag=vip'), ['محل ألف']); assert.equal((await by('status=trial')).length, 1);
  const p1 = await h.adm('GET', '/subscribers?size=2&page=1&sort=name', o.token), p3 = await h.adm('GET', '/subscribers?size=2&page=3&sort=name', o.token); assert.equal(p1.rows.length, 2); assert.equal(p1.pages, 3); assert.equal(p3.rows.length, 1); assert.equal(p1.total, 5);
  const row = all.rows.find((x) => x.name === 'محل ألف'); assert.deepEqual(Object.keys(row).sort(), ['access_ends_at', 'branches', 'can_write', 'cancel_at_period_end', 'created_at', 'days_left', 'governorate', 'invoices_30d', 'kind', 'last_activity', 'name', 'pending_plan_id', 'plan_code', 'plan_name', 'status', 'store_id', 'tags', 'users']);
  const prof = await h.adm('GET', '/subscribers/' + s1.id, o.token); const flat = JSON.stringify(prof);
  assert.deepEqual(Object.keys(prof.usage).sort(), ['branches', 'invoices_30d', 'items', 'last_activity', 'users']); assert.ok(!/cost|total|price_iqd_sold|customers|balance/i.test(JSON.stringify(prof.usage)), 'usage counters only');
  assert.equal(prof.contact.owner_name, 'مالك'); assert.ok(prof.events.length >= 2 && prof.events.every((e) => e.type)); assert.equal(prof.entitlement.status, 'active'); assert.equal((await h.adm('GET', '/subscribers/ghost', o.token)).s, 404);
  const csv = await h.raw('GET', '/admin/api/subscribers.csv', o.token); assert.equal(csv.s, 200); assert.ok(csv.headers.get('content-type').startsWith('text/csv')); assert.ok(csv.text.startsWith('store_id,name,plan,status')); const bytes = Buffer.from(await (await fetch(h.base + '/admin/api/subscribers.csv', { headers: { authorization: 'Bearer ' + o.token } })).arrayBuffer()); assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM so Excel reads Arabic'); assert.equal(csv.text.trim().split('\r\n').length, 6);
  h.db.prepare('UPDATE stores SET name=? WHERE id=?').run('=HYPERLINK("x")', s1.id); assert.ok((await h.raw('GET', '/admin/api/subscribers.csv', o.token)).text.includes("'=HYPERLINK"), 'CSV formula injection is neutralised');
  const ov = await h.adm('GET', '/overview', o.token); assert.equal(ov.total, 5); assert.equal(ov.by_status.suspended, 1); assert.equal(ov.expiring_paid.length, 1); assert.equal(ov.recently_lapsed.length, 1); assert.ok(flat.length > 100); h.close();
});

test('إجراءات المشترك: تمديد (حد الدعم)، تجربة، باقة، إيقاف، وسوم — وكلها مدقَّقة', async () => {
  const h = await harness(); const o = await h.mk('owner1'), sp = await h.mk('support1', 'support'); const st = await h.store(); const url = (a) => `/subscribers/${st.id}/${a}`;
  assert.equal((await h.adm('POST', url('extend'), o.token, { days: 5 })).error, 'REASON_REQUIRED');
  const e1 = await h.adm('POST', url('extend'), o.token, { days: 5, reason: 'تعويض عطل' }); assert.equal(e1.s, 200); const trialEnd = (await B.getSubscription(h.db, st.id)).trial_ends_at; assert.ok(trialEnd > Date.now() + 18 * DAY && trialEnd < Date.now() + 19.1 * DAY);
  assert.equal((await h.adm('POST', url('extend'), sp.token, { days: 31, reason: 'سبب كافٍ' })).error, 'SUPPORT_LIMIT'); assert.equal((await h.adm('POST', url('extend'), sp.token, { days: 30, reason: 'سبب كافٍ' })).s, 200);
  assert.equal((await h.adm('POST', url('extend'), sp.token, { until: Date.now() + 400 * DAY, reason: 'سبب كافٍ' })).error, 'SUPPORT_LIMIT');
  assert.equal((await h.adm('POST', url('trial'), o.token, { days: 30, reason: 'عرض خاص' })).s, 200); const s = await B.getSubscription(h.db, st.id); assert.equal(s.trial_ends_at, s.started_at + 30 * DAY);
  assert.equal((await h.adm('POST', url('trial'), o.token, { days: -2, reason: 'عرض خاص' })).error, 'BAD_DAYS');
  const pro = (await B.getPlanByCode(h.db, 'pro')).id; assert.equal((await h.adm('POST', url('plan'), o.token, { plan_id: pro, reason: 'ترقية' })).subscription.plan_id, pro);
  h.db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('b2',?,'2',1),('b3',?,'3',1),('b4',?,'4',1)").run(st.id, st.id, st.id);
  const lim = await h.adm('POST', url('plan'), o.token, { plan_id: (await B.getPlanByCode(h.db, 'basic')).id, reason: 'تخفيض' }); assert.equal(lim.error, 'LIMITS_EXCEEDED'); assert.equal(lim.s, 409); assert.equal(lim.details[0].what, 'branches');
  assert.equal((await h.adm('POST', url('plan'), o.token, { plan_id: (await B.getPlanByCode(h.db, 'basic')).id, reason: 'تخفيض', force: true })).s, 200);
  assert.equal((await h.adm('POST', url('suspend'), o.token, { on: true, reason: 'مخالفة' })).subscription.suspended, true); assert.equal((await B.entitlement(h.db, st.id)).status, 'suspended');
  assert.equal((await h.raw('POST', '/users', st.token, { name: 'ب', role: 'seller', password: 'seller-pass-1' })).error, 'SUBSCRIPTION_READONLY'); assert.equal((await h.adm('POST', url('suspend'), o.token, { on: false, reason: 'سُوّيت' })).s, 200);
  const meta = await h.adm('POST', url('meta'), sp.token, { tags: ['vip', 'vip', ' جديد '], governorate: 'البصرة', notes: 'يفضل واتساب' }); assert.deepEqual(meta.tags, ['vip', 'جديد']);
  const au = await h.adm('GET', '/audit?size=100', o.token); const acts = au.rows.map((r) => r.action);
  for (const a of ['subscription.extend', 'subscription.trial', 'subscription.plan', 'subscription.suspend', 'subscription.unsuspend', 'subscriber.meta']) assert.ok(acts.includes(a), a);
  const ext = au.rows.find((r) => r.action === 'subscription.extend'); assert.ok(ext.admin_name && ext.reason && ext.store_id === st.id && ext.before && ext.after && ext.ip !== undefined);
  assert.throws(() => h.db.prepare("UPDATE platform_audit SET reason='x'").run(), /append-only/); assert.throws(() => h.db.prepare('DELETE FROM platform_audit').run(), /append-only/);
  assert.equal((await h.adm('GET', '/audit?action=subscription.', sp.token)).s, 403); h.close();
});

test('المستندات القانونية: نسخ، نشر غير قابل للتعديل، متغيرات، وموافقة المحلات', async () => {
  const h = await harness(); const o = await h.mk('owner1');
  const cur = await h.raw('GET', '/legal/current?kind=refund'); assert.equal(cur.s, 200); assert.equal(cur.version, 1); assert.match(cur.text, /لمدة 14 يوماً/); assert.match(cur.text, /تتجاوز 48 ساعة/); assert.match(cur.text, /خلال 3 إلى 5 أيام عمل/); assert.match(cur.text, /خلال 5 إلى 10 أيام عمل/); assert.ok(!/\{[a-z_]+\}/.test(cur.text), 'no raw placeholders'); assert.match(cur.text, /تاريخ آخر تحديث: \d{4}-\d{2}-\d{2}/);
  await h.adm('POST', '/settings', o.token, { settings: { trial_days: 21, outage_hours: 72, review_days_min: 2, review_days_max: 4 } }); const c2 = await h.raw('GET', '/legal/current?kind=refund'); assert.match(c2.text, /لمدة 21 يوماً/); assert.match(c2.text, /تتجاوز 72 ساعة/); assert.match(c2.text, /خلال 2 إلى 4 أيام عمل/, 'settings drive the policy text');
  assert.equal((await h.raw('GET', '/legal/current?kind=terms')).s, 404); assert.equal((await h.raw('GET', '/legal/current?kind=zzz')).s, 400);
  const body = 'هذه شروط الاستخدام الخاصة بالنظام ويجب الالتزام بها. تاريخ: {last_updated} ومدة التجربة {trial_days} يوماً.';
  assert.equal((await h.adm('POST', '/legal', o.token, { kind: 'terms', title: 'ش', body })).error, 'BAD_TITLE'); assert.equal((await h.adm('POST', '/legal', o.token, { kind: 'terms', title: 'الشروط', body: 'قصير' })).error, 'BAD_BODY'); assert.equal((await h.adm('POST', '/legal', o.token, { kind: 'x', title: 'الشروط', body })).error, 'BAD_KIND');
  const d1 = await h.adm('POST', '/legal', o.token, { kind: 'terms', title: 'شروط الاستخدام', body }); assert.equal(d1.version, 1);
  assert.equal((await h.raw('GET', '/legal/current?kind=terms')).s, 404, 'a draft is not public'); assert.equal((await h.adm('POST', '/legal/' + d1.id, o.token, { body: body + ' تعديل المسودة.' })).s, 200);
  const bad = await h.adm('POST', '/legal', o.token, { kind: 'privacy', title: 'الخصوصية', body: 'نص يحتوي متغيراً غير معروف {nope} وكلاماً كافياً للطول' }); assert.equal((await h.adm('POST', `/legal/${bad.id}/publish`, o.token)).error, 'UNKNOWN_VARS');
  assert.equal((await h.adm('POST', `/legal/${d1.id}/publish`, o.token)).s, 200); const pub = await h.raw('GET', '/legal/current?kind=terms'); assert.equal(pub.version, 1); assert.match(pub.text, /مدة التجربة 21 يوماً/);
  assert.equal((await h.adm('POST', '/legal/' + d1.id, o.token, { body: 'محاولة تعديل بعد النشر تتجاوز الحد الأدنى للطول' })).error, 'IMMUTABLE'); assert.throws(() => h.db.prepare('UPDATE legal_documents SET body=? WHERE id=?').run('x', d1.id), /immutable/); assert.throws(() => h.db.prepare('DELETE FROM legal_documents WHERE id=?').run(d1.id), /cannot be deleted/);
  // التسجيل يشترط الموافقة بعد نشر الشروط
  const noAccept = await h.raw('POST', '/auth/register', null, { store_name: 'بلا موافقة', name: 'مالك', password: 'password-1', password_confirm: 'password-1' }); assert.equal(noAccept.s, 400); assert.equal(noAccept.error, 'LEGAL_REQUIRED'); assert.equal(h.db.prepare("SELECT COUNT(*) c FROM stores WHERE name='بلا موافقة'").get().c, 0);
  const st = await h.store('بموافقة', { accept_legal: true }); assert.equal(st.reg.s, 200); const acc = h.db.prepare('SELECT kind,version,user_id FROM legal_acceptances WHERE store_id=?').all(st.id); assert.deepEqual(acc.map((a) => [a.kind, a.version]), [['terms', 1]]); assert.ok(acc[0].user_id);
  assert.deepEqual((await h.raw('GET', '/legal/status', st.token)).pending, []);
  // إصدار جديد يتطلب إعادة موافقة
  const d2 = await h.adm('POST', '/legal', o.token, { kind: 'terms', title: 'شروط الاستخدام — محدّثة', body: body + ' أُضيف بند جديد مهم.', requires_reacceptance: true }); assert.equal(d2.version, 2); await h.adm('POST', `/legal/${d2.id}/publish`, o.token);
  assert.equal(h.db.prepare("SELECT status FROM legal_documents WHERE id=?").get(d1.id).status, 'archived'); assert.equal((await h.raw('GET', '/legal/current?kind=terms')).version, 2);
  const pend = (await h.raw('GET', '/legal/status', st.token)).pending; assert.deepEqual(pend.map((p) => [p.kind, p.version]), [['terms', 2]]);
  assert.equal((await h.raw('POST', '/legal/accept', st.token, { docs: [{ kind: 'terms', version: 1 }] })).s, 400, 'stale version refused'); assert.equal((await h.raw('POST', '/legal/accept', st.token, { docs: [{ kind: 'terms', version: 2 }] })).ok, true);
  assert.deepEqual((await h.raw('GET', '/legal/status', st.token)).pending, []);
  const d3 = await h.adm('POST', '/legal', o.token, { kind: 'terms', title: 'تعديل طفيف', body: body + ' تصحيح إملائي فقط.', requires_reacceptance: false }); await h.adm('POST', `/legal/${d3.id}/publish`, o.token); assert.deepEqual((await h.raw('GET', '/legal/status', st.token)).pending, [], 'no re-acceptance when not required');
  const prof = await h.adm('GET', '/subscribers/' + st.id, o.token); assert.equal(prof.legal[0].kind, 'terms'); assert.equal(prof.legal[0].version, 2);
  const stateless = await h.raw('POST', '/legal/accept', null, { docs: [] }); assert.equal(stateless.s, 401);
  // قبول المستند في وضع القراءة فقط مسموح
  h.db.prepare("UPDATE subscriptions SET kind='paid',period='month',period_end=?,grace_ends_at=? WHERE store_id=?").run(Date.now() - 20 * DAY, Date.now() - 10 * DAY, st.id); const d4 = await h.adm('POST', '/legal', o.token, { kind: 'terms', title: 'رابع', body: body + ' نسخة رابعة ملزمة.', requires_reacceptance: true }); await h.adm('POST', `/legal/${d4.id}/publish`, o.token);
  assert.equal((await h.raw('POST', '/legal/accept', st.token, { docs: [{ kind: 'terms', version: 4 }] })).ok, true, 'accepting terms works even when read-only'); h.close();
});

test('المستندات القانونية: فشل تسجيل الموافقة يُعاد خطأً ولا يُخزَّن شيء', async () => {
  const h = await harness(); const o = await h.mk('owner1');
  const st = await h.store('بلا موافقة');
  const body = 'نص الشروط الكافي للطول المطلوب لنشر المستند القانوني في هذا الاختبار.'; const d = await h.adm('POST', '/legal', o.token, { kind: 'terms', title: 'شروط الاستخدام', body }); await h.adm('POST', `/legal/${d.id}/publish`, o.token);
  const before = h.db.prepare('SELECT COUNT(*) n FROM legal_acceptances WHERE store_id=?').get(st.id).n;
  h.db.exec("CREATE TRIGGER t_fail_accept BEFORE INSERT ON legal_acceptances BEGIN SELECT RAISE(ABORT,'forced acceptance failure'); END");
  const r = await h.raw('POST', '/legal/accept', st.token, { docs: [{ kind: 'terms', version: 1 }] });
  assert.ok(r.s >= 400 && r.ok !== true, 'the failure reaches the caller as an error'); assert.equal(h.db.prepare('SELECT COUNT(*) n FROM legal_acceptances WHERE store_id=?').get(st.id).n, before, 'no acceptance row stored'); h.close();
});

test('المستندات القانونية: فشل تسجيل الموافقة أثناء إنشاء الحساب يُعاد خطأً ولا تُخزَّن موافقة', async () => {
  const h = await harness(); const o = await h.mk('owner1');
  const body = 'نص الشروط الكافي للطول المطلوب لنشر المستند القانوني في هذا الاختبار.'; const d = await h.adm('POST', '/legal', o.token, { kind: 'terms', title: 'شروط الاستخدام', body }); await h.adm('POST', `/legal/${d.id}/publish`, o.token);
  h.db.exec("CREATE TRIGGER t_fail_signup_accept BEFORE INSERT ON legal_acceptances BEGIN SELECT RAISE(ABORT,'forced acceptance failure'); END");
  const r = await h.raw('POST', '/auth/register', null, { store_name: 'متجر فاشل', name: 'مالك', password: 'password-1', password_confirm: 'password-1', accept_legal: true });
  assert.ok(r.s >= 400 && !r.token && r.ok !== true, 'the failure reaches the caller as an error'); assert.equal(h.db.prepare('SELECT COUNT(*) n FROM legal_acceptances').get().n, 0, 'no acceptance row stored'); h.close();
});

test('المديرون: إنشاء من اللوحة، آخر مالك محمي، وتصفير التحقق الثنائي', async () => {
  const h = await harness(); const o = await h.mk('owner1');
  const c = await h.adm('POST', '/admins', o.token, { name: 'support9', password: 'long-enough-pw', role: 'support' }); assert.equal(c.s, 200); assert.match(c.totp_secret, /^[A-Z2-7]{32}$/); assert.ok(c.note);
  const l = await h.adm('POST', '/login', null, { name: 'support9', password: 'long-enough-pw', code: totp(c.totp_secret) }); assert.equal(l.s, 200); assert.equal(l.admin.role, 'support');
  assert.equal((await h.adm('POST', '/admins', o.token, { name: 'support9', password: 'long-enough-pw' })).s, 409); assert.equal((await h.adm('POST', '/admins', o.token, { name: 'weak1', password: '123' })).error, 'WEAK_PASSWORD');
  assert.equal((await h.adm('POST', '/admins/' + o.id, o.token, { active: false })).error, 'LAST_OWNER'); assert.equal((await h.adm('POST', '/admins/' + o.id, o.token, { role: 'support' })).error, 'LAST_OWNER');
  const list = await h.adm('GET', '/admins', o.token); assert.ok(list.admins.every((a) => !('hash' in a) && !('totp_secret' in a) && !('salt' in a)), 'no secrets in the admin list');
  const rt = await h.adm('POST', '/admins/' + c.admin.id, o.token, { reset_totp: true, new_password: 'another-long-pass' }); assert.match(rt.totp_secret, /^[A-Z2-7]{32}$/); assert.notEqual(rt.totp_secret, c.totp_secret);
  assert.equal((await h.adm('POST', '/login', null, { name: 'support9', password: 'long-enough-pw', code: totp(c.totp_secret) })).s, 401); assert.equal((await h.adm('POST', '/login', null, { name: 'support9', password: 'another-long-pass', code: totp(rt.totp_secret) })).s, 200);
  assert.equal((await h.adm('POST', '/admins/' + c.admin.id, o.token, { active: false })).ok, true); assert.equal((await h.adm('POST', '/login', null, { name: 'support9', password: 'another-long-pass', code: totp(rt.totp_secret) })).s, 401);
  const page = await h.raw('GET', '/admin'); assert.equal(page.s, 200); assert.ok(page.headers.get('content-type').startsWith('text/html')); assert.equal(page.headers.get('x-frame-options'), 'DENY'); const rd = await fetch(h.base + '/admin', { redirect: 'manual' }); assert.equal(rd.status, 302); assert.equal(rd.headers.get('location'), '/app/admin'); assert.ok(!page.text.includes('dhahab-store'), 'standalone page'); h.close();
});

test('الإعدادات: التحقق والتطبيق على المتاجر الجديدة، وحماية وقت التجربة', async () => {
  const h = await harness(); const o = await h.mk('owner1');
  assert.equal((await h.adm('POST', '/settings', o.token, { settings: { trial_days: 30, grace_days: 3 } })).settings.trial_days, 30);
  assert.equal((await h.adm('POST', '/settings', o.token, { settings: { trial_days: 'abc' } })).error, 'BAD_SETTING'); assert.equal((await h.adm('POST', '/settings', o.token, { settings: { review_days_min: 9, review_days_max: 2 } })).error, 'BAD_SETTING');
  const st = await h.store(); assert.equal((await B.entitlement(h.db, st.id)).days_left, 30, 'new stores get the new default trial'); assert.equal((await B.getSettings(h.db)).review_days_min, 3, 'a rejected patch applies nothing');
  const g = await h.adm('GET', '/settings', o.token); assert.equal(g.settings.grace_days, 3); assert.ok(g.plans.some((p) => p.code === 'trial')); h.close();
});

test('تدقيق تعديل الباقة: قيمة before مُعبّأة بلقطة الباقة قبل التعديل لا كائناً فارغاً', async () => {
  const h = await harness(); const o = await h.mk('owner1');
  const cr = await h.adm('POST', '/plans', o.token, { code: 'aud1', name: 'باقة التدقيق', max_branches: 2, prices: { month: 70000 } }); assert.equal(cr.s, 200);
  const up = await h.adm('POST', '/plans/' + cr.plan.id, o.token, { name: 'باقة التدقيق+', max_branches: 5, prices: { month: 75000 } }); assert.equal(up.s, 200);
  const row = (await h.adm('GET', '/audit?action=plan.update', o.token)).rows.find((r) => r.target === 'aud1'); assert.ok(row, 'يوجد سجل تدقيق لتعديل الباقة');
  assert.ok(row.before && typeof row.before === 'object' && Object.keys(row.before).length > 0, 'before ليست كائناً فارغاً');
  assert.equal(row.before.code, 'aud1'); assert.equal(row.before.name, 'باقة التدقيق'); assert.equal(row.before.max_branches, 2);
  assert.equal(row.before.prices.month, 70000, 'before يحمل السعر القديم');
  assert.equal(row.after.name, 'باقة التدقيق+'); assert.equal(row.after.prices.month, 75000); h.close();
});

test('الباقات: فشل آخر كتابة في إنشاء الباقة يتراجع عن إدراج الباقة ولا يُدقَّق شيء', async () => {
  const h = await harness(); const o = await h.mk('owner1');
  h.db.exec("CREATE TRIGGER t_fail_price_ins BEFORE INSERT ON plan_prices WHEN NEW.price_iqd = 7777 BEGIN SELECT RAISE(ABORT,'forced price failure'); END");
  const r = await h.adm('POST', '/plans', o.token, { code: 'rb1', name: 'باقة التراجع', prices: { month: 7777 } });
  assert.ok(r.s >= 400 && !r.plan, 'the failure reaches the caller as an error'); assert.equal(h.db.prepare("SELECT COUNT(*) c FROM plans WHERE code='rb1'").get().c, 0, 'plans insert rolled back');
  assert.equal((await h.adm('GET', '/audit?action=plan.create', o.token)).rows.filter((x) => x.target === 'rb1').length, 0, 'no plan.create audit'); h.close();
});

test('الباقات: فشل آخر كتابة في تعديل الباقة يتراجع عن تعديل الباقة ولا يُدقَّق شيء', async () => {
  const h = await harness(); const o = await h.mk('owner1');
  const cr = await h.adm('POST', '/plans', o.token, { code: 'rb2', name: 'باقة أصلية', max_branches: 2, prices: { month: 5000 } }); assert.equal(cr.s, 200);
  h.db.exec("CREATE TRIGGER t_fail_price_upd BEFORE INSERT ON plan_prices WHEN NEW.price_iqd = 7777 BEGIN SELECT RAISE(ABORT,'forced price failure'); END");
  const r = await h.adm('POST', '/plans/' + cr.plan.id, o.token, { name: 'اسم جديد', max_branches: 9, prices: { month: 7777 } });
  assert.ok(r.s >= 400 && !r.plan, 'the failure reaches the caller as an error'); const row = h.db.prepare('SELECT name,max_branches FROM plans WHERE id=?').get(cr.plan.id); assert.deepEqual([row.name, row.max_branches], ['باقة أصلية', 2], 'plans update rolled back');
  assert.deepEqual(h.db.prepare('SELECT price_iqd,version FROM plan_prices WHERE plan_id=?').all(cr.plan.id).map((x) => [x.price_iqd, x.version]), [[5000, 1]], 'prices unchanged');
  assert.equal((await h.adm('GET', '/audit?action=plan.update', o.token)).rows.filter((x) => x.target === 'rb2').length, 0, 'no plan.update audit'); h.close();
});

test('المستندات القانونية: فشل آخر كتابة في النشر يتراجع عن أرشفة المنشور ويبقى المستند مسودة', async () => {
  const h = await harness(); const o = await h.mk('owner1');
  const body = 'نص الشروط الكافي للطول المطلوب لنشر المستند القانوني في هذا الاختبار.';
  const d1 = await h.adm('POST', '/legal', o.token, { kind: 'terms', title: 'شروط الاستخدام', body }); assert.equal((await h.adm('POST', `/legal/${d1.id}/publish`, o.token)).s, 200);
  const d2 = await h.adm('POST', '/legal', o.token, { kind: 'terms', title: 'شروط محدّثة', body: body + ' بند جديد.' });
  h.db.exec("CREATE TRIGGER t_fail_publish BEFORE UPDATE ON legal_documents WHEN NEW.status = 'published' AND OLD.status = 'draft' BEGIN SELECT RAISE(ABORT,'forced publish failure'); END");
  const r = await h.adm('POST', `/legal/${d2.id}/publish`, o.token); assert.ok(r.s >= 400 && r.ok !== true, 'the failure reaches the caller as an error');
  const st = (id) => h.db.prepare('SELECT status FROM legal_documents WHERE id=?').get(id).status; assert.equal(st(d1.id), 'published', 'archive rolled back'); assert.equal(st(d2.id), 'draft');
  assert.equal((await h.adm('GET', '/audit?action=legal.publish', o.token)).rows.filter((x) => x.target === 'terms v2').length, 0, 'no legal.publish audit for v2'); h.close();
});


// ---- توصيف (قبل M1.2.11-H3): مسارات النتيجة المستعملة في admin.js — اختبارات توصيف فقط، لا تغيير في شيفرة الإنتاج ----
test('توصيف: قائمة المشتركين تصنّف من تجاوز مهلة الإبقاء «منتهٍ» ومن داخلها «قراءة فقط»', async () => {
  const h = await harness();
  try {
    const o = await h.mk('owner1'), old = await h.store('محل تجاوز المهلة'), recent = await h.store('محل داخل المهلة'), now = Date.now();
    assert.equal((await B.getSettings(h.db)).readonly_retention_days, 90, 'الافتراضي: 90 يوماً');
    h.db.prepare('UPDATE subscriptions SET trial_ends_at=? WHERE store_id=?').run(now - 91 * DAY, old.id); // انتهت تجربته قبل 91 يوماً: أبعد من 90
    h.db.prepare('UPDATE subscriptions SET trial_ends_at=? WHERE store_id=?').run(now - 89 * DAY, recent.id); // قبل 89 يوماً: داخل المهلة
    const all = await h.adm('GET', '/subscribers?size=100', o.token), row = (s) => all.rows.find((r) => r.store_id === s.id);
    assert.equal(row(old).status, 'expired'); assert.equal(row(old).can_write, false); assert.equal(row(recent).status, 'readonly'); assert.equal(row(recent).can_write, false);
    const by = async (q) => (await h.adm('GET', '/subscribers?' + q, o.token)).rows.map((r) => r.name);
    assert.deepEqual(await by('status=expired'), ['محل تجاوز المهلة']); assert.deepEqual(await by('status=readonly'), ['محل داخل المهلة']);
  } finally { h.close(); }
});

test('توصيف: حفظ سعر لم يتغيّر عبر POST /plans/:id لا يضيف إصداراً في plan_prices، والمتغيّر يضيف إصداراً واحداً', async () => {
  const h = await harness();
  try {
    const o = await h.mk('owner1'), cr = await h.adm('POST', '/plans', o.token, { code: 'chr1', name: 'باقة التوصيف', max_branches: 2, prices: { month: 80000 } }); assert.equal(cr.s, 200);
    const id = cr.plan.id, n = (per = 'month') => h.db.prepare('SELECT COUNT(*) c FROM plan_prices WHERE plan_id=? AND period=?').get(id, per).c, ver = () => h.db.prepare("SELECT MAX(version) v FROM plan_prices WHERE plan_id=? AND period='month'").get(id).v;
    assert.equal(n(), 1); assert.equal(ver(), 1);
    const same = await h.adm('POST', '/plans/' + id, o.token, { prices: { month: 80000 } }); assert.equal(same.s, 200); assert.equal(same.plan.prices.month, 80000);
    assert.equal(n(), 1, 'السعر نفسه: لا إصدار جديد'); assert.equal(ver(), 1);
    const again = await h.adm('POST', '/plans/' + id, o.token, { name: 'باقة التوصيف+', prices: { month: 80000 } }); assert.equal(again.s, 200); assert.equal(n(), 1, 'حفظ مكرر: ما زال إصداراً واحداً');
    const chg = await h.adm('POST', '/plans/' + id, o.token, { prices: { month: 90000 } }); assert.equal(chg.s, 200); assert.equal(chg.plan.prices.month, 90000);
    assert.equal(n(), 2, 'السعر المتغيّر: إصدار واحد بالضبط'); assert.equal(ver(), 2); assert.equal(h.db.prepare("SELECT price_iqd FROM plan_prices WHERE plan_id=? AND period='month' AND version=2").get(id).price_iqd, 90000);
    assert.equal(n('quarter'), 0, 'مدة لم تُرسل: لا صفوف');
  } finally { h.close(); }
});

test('توصيف: GET /subscribers/:id يعيد الاشتراك الفعلي (الباقة والنوع واللقطة) لا كائناً فارغاً', async () => {
  const h = await harness();
  try {
    const o = await h.mk('owner1'), st = await h.store(), pro = (await B.getPlanByCode(h.db, 'pro')).id, trialP = (await B.getPlanByCode(h.db, 'trial')).id;
    const real = async () => JSON.parse(JSON.stringify(await B.getSubscription(h.db, st.id)));
    let p = await h.adm('GET', '/subscribers/' + st.id, o.token), r = await real(); assert.equal(p.s, 200);
    assert.equal(p.subscription.plan_id, trialP); assert.equal(p.subscription.kind, 'trial'); assert.equal(p.subscription.trial_ends_at, r.trial_ends_at); assert.equal(p.subscription.store_id, st.id); assert.deepEqual(p.subscription, r);
    await B.activate(h.db, st.id, { planId: pro, period: 'month' }); p = await h.adm('GET', '/subscribers/' + st.id, o.token); r = await real();
    assert.equal(p.subscription.plan_id, pro); assert.equal(p.subscription.kind, 'paid'); assert.equal(p.subscription.period, 'month'); assert.equal(p.subscription.period_end, r.period_end);
    assert.equal(p.subscription.price_snapshot.price_iqd, 50000); assert.equal(p.subscription.price_snapshot.plan_code, 'pro'); assert.deepEqual(p.subscription, r);
  } finally { h.close(); }
});

test('توصيف: تمديد المشترك — متجر مجهول 404 NOT_FOUND، والتدقيق يحفظ الحالة السابقة، وحد الدعم 30 يوماً من نهاية الفترة', async () => {
  const h = await harness();
  try {
    const o = await h.mk('owner1'), sp = await h.mk('support1', 'support'), st = await h.store(), url = `/subscribers/${st.id}/extend`, trialP = (await B.getPlanByCode(h.db, 'trial')).id;
    const unk = await h.adm('POST', '/subscribers/ghost-store/extend', o.token, { days: 2, reason: 'متجر غير موجود' }); assert.equal(unk.s, 404); assert.equal(unk.error, 'NOT_FOUND');
    assert.equal(h.db.prepare("SELECT COUNT(*) c FROM subscriptions WHERE store_id='ghost-store'").get().c, 0, 'لا اشتراك يُنشأ لمتجر مجهول');
    const pre = (await B.getSubscription(h.db, st.id)).trial_ends_at;
    const ex = await h.adm('POST', url, o.token, { days: 2, reason: 'توصيف تمديد المالك' }); assert.equal(ex.s, 200);
    const row = (await h.adm('GET', '/audit?action=subscription.extend&size=100', o.token)).rows.find((r) => r.store_id === st.id && r.reason === 'توصيف تمديد المالك'); assert.ok(row, 'سجل تدقيق التمديد');
    assert.equal(row.before.trial_ends_at, pre, 'before = نهاية التجربة قبل الاستدعاء'); assert.equal(row.before.kind, 'trial'); assert.equal(row.before.plan_id, trialP); assert.equal(row.after.trial_ends_at, pre + 2 * DAY);
    // حد الدعم: يُقاس من نهاية الفترة الحالية (30 يوماً مسموحة بالضبط، وبعدها بمللي ثانية مرفوضة)
    let cur = (await B.getSubscription(h.db, st.id)).trial_ends_at;
    const inside = await h.adm('POST', url, sp.token, { until: cur + 20 * DAY, reason: 'ضمن حد الدعم' }); assert.equal(inside.s, 200); assert.equal(inside.subscription.trial_ends_at, cur + 20 * DAY);
    cur += 20 * DAY; const edge = await h.adm('POST', url, sp.token, { until: cur + 30 * DAY, reason: 'على حد الدعم' }); assert.equal(edge.s, 200); assert.equal((await B.getSubscription(h.db, st.id)).trial_ends_at, cur + 30 * DAY);
    cur += 30 * DAY; const beyond = await h.adm('POST', url, sp.token, { until: cur + 30 * DAY + 1, reason: 'خارج حد الدعم' }); assert.equal(beyond.error, 'SUPPORT_LIMIT'); assert.equal((await B.getSubscription(h.db, st.id)).trial_ends_at, cur, 'المرفوض لا يغيّر شيئاً');
    assert.equal((await h.adm('POST', url, sp.token, { days: 30, reason: 'أيام ضمن الحد' })).s, 200); assert.equal((await h.adm('POST', url, sp.token, { days: 31, reason: 'أيام خارج الحد' })).error, 'SUPPORT_LIMIT');
  } finally { h.close(); }
});

test('توصيف: تدقيق المنصة يحفظ الحالة السابقة في before لإجراءات المشترك والإعدادات', async () => {
  const h = await harness();
  try {
    const o = await h.mk('owner1'), st = await h.store(), url = (a) => `/subscribers/${st.id}/${a}`, pro = (await B.getPlanByCode(h.db, 'pro')).id;
    const last = async (action, store = st.id) => (await h.adm('GET', `/audit?action=${action}&size=100`, o.token)).rows.find((r) => (store == null || r.store_id === store));
    // الإجراء تجربة: before = نهاية التجربة قبل التغيير
    let pre = await B.getSubscription(h.db, st.id); assert.equal((await h.adm('POST', url('trial'), o.token, { days: 30, reason: 'توصيف التجربة' })).s, 200);
    let a = await last('subscription.trial'); assert.equal(a.before.trial_ends_at, pre.trial_ends_at); assert.equal(a.before.plan_id, pre.plan_id); assert.equal(a.before.kind, 'trial'); assert.equal(a.after.trial_ends_at, pre.started_at + 30 * DAY);
    // الإجراء باقة: before.plan_id = الباقة السابقة
    pre = await B.getSubscription(h.db, st.id); assert.equal((await h.adm('POST', url('plan'), o.token, { plan_id: pro, reason: 'توصيف الباقة' })).s, 200);
    a = await last('subscription.plan'); assert.equal(a.before.plan_id, pre.plan_id); assert.notEqual(pre.plan_id, pro); assert.equal(a.after.plan_id, pro);
    // الإجراء إيقاف ثم رفع الإيقاف
    pre = await B.getSubscription(h.db, st.id); assert.equal(pre.suspended, false); assert.equal((await h.adm('POST', url('suspend'), o.token, { on: true, reason: 'توصيف الإيقاف' })).s, 200);
    a = await last('subscription.suspend'); assert.equal(a.before.suspended, false); assert.equal(a.before.plan_id, pro); assert.equal(a.after.suspended, true);
    assert.equal((await h.adm('POST', url('suspend'), o.token, { on: false, reason: 'توصيف رفع الإيقاف' })).s, 200); a = await last('subscription.unsuspend'); assert.equal(a.before.suspended, true); assert.equal(a.after.suspended, false);
    // الإعدادات: before.trial_days = القيمة السابقة (14 افتراضياً) ثم 21
    assert.equal((await h.adm('POST', '/settings', o.token, { settings: { trial_days: 21 } })).settings.trial_days, 21);
    a = await last('settings.update', null); assert.equal(a.before.trial_days, 14); assert.equal(a.after.trial_days, 21); assert.equal(a.before.grace_days, 7);
    assert.equal((await h.adm('POST', '/settings', o.token, { settings: { trial_days: 25 } })).settings.trial_days, 25);
    a = await last('settings.update', null); assert.equal(a.before.trial_days, 21, 'before = القيمة السابقة مباشرة'); assert.equal(a.after.trial_days, 25);
  } finally { h.close(); }
});

test('توصيف: GET /admin/api/payments/:id يعيد store.usage بأعداد الفروع والمستخدمين الفعلية', async () => {
  const h = await harness();
  try {
    const o = await h.mk('owner1'), st = await h.store(), pro = (await B.getPlanByCode(h.db, 'pro')).id;
    const m = await h.adm('POST', '/payment-methods', o.token, { kind: 'visa', label: 'بطاقة فيزا', instructions: 'حوّل المبلغ ثم أرسل الإيصال', account_holder: 'المالك', account_ref: '4111 1111 1111 1234' }); assert.equal(m.s, 200);
    const ord = await h.raw('POST', '/payments/orders', st.token, { plan_id: pro, period: 'month' }); assert.equal(ord.s, 200, JSON.stringify(ord));
    // فرع فعّال ثانٍ وفرع معطّل، ومستخدم فعّال ثانٍ ومستخدم معطّل: المطلوب العدّ الفعّال فقط
    h.db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('b2',?,'فرع 2',1),('b3',?,'فرع 3',0)").run(st.id, st.id);
    for (const n of ['بائع أ', 'بائع ب']) assert.equal((await h.raw('POST', '/users', st.token, { name: n, role: 'seller', password: 'seller-pass-1' })).s, 200);
    h.db.prepare("UPDATE users SET active=0 WHERE store_id=? AND name='بائع ب'").run(st.id);
    const nB = h.db.prepare('SELECT COUNT(*) c FROM branches WHERE store_id=? AND active=1').get(st.id).c, nU = h.db.prepare('SELECT COUNT(*) c FROM users WHERE store_id=? AND active=1').get(st.id).c;
    assert.deepEqual([nB, nU], [2, 2]);
    const d = await h.adm('GET', '/payments/' + ord.order.id, o.token); assert.equal(d.s, 200); assert.equal(d.store.id, st.id);
    assert.deepEqual(d.store.usage, { branches: nB, users: nU }); assert.equal(d.store.usage.branches, 2); assert.equal(d.store.usage.users, 2); assert.equal(d.store.status, 'trial'); assert.equal(d.store.plan.code, 'trial');
  } finally { h.close(); }
});
