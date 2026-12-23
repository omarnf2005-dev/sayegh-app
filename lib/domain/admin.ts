// لوحة مالك المنصة: واجهة برمجية منفصلة تماماً (/admin/api) بمصادقة وصلاحيات وتدقيق خاصة بها
// M1.4.9 (docs/migration-plan.md, M1.4): نُقل من admin.js بلا تغيير منطق ولا حذف سطر. admin.js غلاف من سطر للاختبارات، والإنتاج
// (server.js وbin/admin-create.js) يستورد هذا الملف. استيراد server الكسول لـ b32enc وverifyTotp يبقى كسولاً عبر createRequire حتى
// M1.5، فلا حلقة عند التحميل (ومنذ M1.5.3 يستوردهما ثابتاً من lib/auth/totp.ts، ورقة بلا استيراد داخلي). و__dirname لصفحة public/admin.html صار مجلد جذر المستودع من import.meta.url. الأنواع تصف ولا تغيّر.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as billing from './billing.ts';
import * as legal from './legal.ts';
import * as payments from './payments.ts';
// M1.5.3: b32enc وverifyTotp من lib/auth/totp.ts استيراداً ثابتاً، بدل الاستيراد الكسول من server.js (وهي الدالتان نفسهما)
import { b32enc, verifyTotp } from '../auth/totp.ts';
import * as keys from '../auth/keys.ts';
import { clientOf, withTx } from '../db/client-of.ts';
import { withStoreTx, lockRows } from '../db/store-lock.ts';
import { withStore, withoutStore } from '../db/store-context.ts';
import { cross } from '../db/cross-store.ts';
import { dbErrorKind } from '../db/errors.ts';
import { strictNum } from '../../validate.js';

type Rec = Record<string, any>;

const __dirname = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'); // جذر المستودع، كما كان __dirname لـ admin.js

const { DAY, PERIODS, FEATURES } = billing;
const SESSION_MS = 8 * 3600e3, MAX_BODY = 1e6;
class AdminError extends Error { declare status: any; declare code: any; declare details: any; constructor(status?: any, code?: any, message?: any, details?: any) { super(message); this.status = status; this.code = code; this.details = details; } }
const bad = (msg?: any, code: any = 'BAD_REQUEST', details?: any) => new AdminError(400, code, msg, details);
const need = (c?: any, msg?: any, code?: any) => { if (!c) throw bad(msg, code); };
const jp = (s?: any, d?: any) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch { return d; } };
const hashPw = (pw?: any, salt?: any) => crypto.scryptSync(String(pw), salt, 64).toString('hex');
const pwOk = (a?: any, pw?: any) => { const x = Buffer.from(hashPw(pw, a.salt), 'hex'), y = Buffer.from(a.hash, 'hex'); return x.length === y.length && crypto.timingSafeEqual(x, y); };
// حساب وهمي ثابت (ليس سراً): يُستخدم عند غياب المدير ليُنفَّذ scrypt في كل محاولة فيتساوى العمل والزمن
const DUMMY_ADMIN: Rec = { salt: '00112233445566778899aabbccddeeff' }; DUMMY_ADMIN.hash = hashPw('dummy-admin-password', DUMMY_ADMIN.salt);
const b64 = (o?: any) => Buffer.from(JSON.stringify(o)).toString('base64url');
// M1.5.7 (SEC-1): يوقَّع بمفتاح جلسة المدير المشتق، وkid حقل في الجسم الموقَّع. والرمز بلا kid (بالاشتقاق القديم: السر مع
// '|admin-session') يُقبل حتى exp المكتوب فيه، وبشرط ألا يتجاوز SESSION_MS (8 ساعات) من الآن؛ ويُحذف هذا المسار في P8a.
function makeToken(a?: any, now: any = Date.now()) {
  const { kid, key } = keys.current('admin-session'), body = b64({ aud: 'admin', sub: a.id, role: a.role, exp: now + SESSION_MS, kid });
  return body + '.' + keys.mac(key, body);
}
function readToken(tok?: any, now: any = Date.now()) {
  const [body, m] = String(tok || '').split('.'); if (!body || !m) return null;
  const p = keys.jsonOf(body); if (!p) return null;
  if (p.kid !== undefined) { const key = keys.forVerify('admin-session', p.kid); if (!key || !keys.macOk(key, body, m)) return null; }
  else if (!keys.macOk(billing.getSecret() + '|admin-session', body, m) || !(p.exp <= now + SESSION_MS)) return null;
  return p.aud === 'admin' && p.exp > now ? p : null;
}

// ---------- إنشاء المديرين (يُستعمل من CLI ومن لوحة المالك) ----------
function newTotpSecret() { return b32enc(crypto.randomBytes(20)); }
const otpauth = (name?: any, secret?: any) => `otpauth://totp/Dhahab-Admin:${encodeURIComponent(name)}?secret=${secret}&issuer=Dhahab-Admin`;
async function createAdmin(db: any, { name, password, role = 'owner' }: any, now: any = Date.now(), tx?: any) { // tx اختياري (داخل معاملة مفتوحة يُمرَّر)
  name = String(name || '').trim(); need(name.length >= 3 && name.length <= 40, 'اسم المدير من 3 إلى 40 حرفاً', 'BAD_NAME');
  need(['owner', 'support', 'finance'].includes(role), 'دور غير صالح', 'BAD_ROLE'); need(String(password || '').length >= 10, 'كلمة المرور 10 أحرف على الأقل', 'WEAK_PASSWORD');
  return withTx(db, tx, async (t?: any) => { // R5: فحص الاسم ثم الإدراج معاملة واحدة (كانا متزامنين بلا await بينهما)
    if (await t.one('SELECT 1 FROM platform_admins WHERE name=?', [name])) throw new AdminError(409, 'EXISTS', 'اسم المدير مستخدم');
    const id = crypto.randomUUID(), salt = crypto.randomBytes(16).toString('hex'), secret = newTotpSecret();
    await t.run('INSERT INTO platform_admins(id,name,salt,hash,role,totp_secret,active,created_at) VALUES(?,?,?,?,?,?,1,?)', [id, name, salt, hashPw(password, salt), role, secret, now]);
    return { id, name, role, totp_secret: secret, otpauth: otpauth(name, secret) };
  });
}

// ---------- أدوات ----------
function paginate(rows?: any, q?: any) {
  const size = Math.min(200, Math.max(1, parseInt(q.size) || 25)), page = Math.max(1, parseInt(q.page) || 1), total = rows.length;
  return { rows: rows.slice((page - 1) * size, page * size), total, page, pages: Math.max(1, Math.ceil(total / size)), size };
}
const csvCell = (v?: any) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const isoD = (t?: any) => (t ? new Date(t).toISOString() : '');

async function subscriberRows(db?: any, now?: any) {
  const S = await billing.getSettings(db);
  // الدفعة 4 PR 4.8b ((س4)): تجميعات لوحة المنصة عابرة للمتاجر: دالة DEFINER لكل عبارة على PostgreSQL، والعبارة نفسها على SQLite
  const c = clientOf(db), cnt = async (fn?: any, sql?: any, args: any = []) => new Map((await cross(c, 'all', fn, args, sql, args)).map((r?: any) => [r.k, r.c]));
  const branches = await cnt('dhahab_admin_branch_counts', 'SELECT store_id k, COUNT(*) c FROM branches WHERE active=1 GROUP BY store_id'), users = await cnt('dhahab_admin_user_counts', 'SELECT store_id k, COUNT(*) c FROM users WHERE active=1 GROUP BY store_id');
  const inv30 = await cnt('dhahab_admin_invoice_counts', 'SELECT store_id k, COUNT(*) c FROM invoices WHERE t>=? GROUP BY store_id', [now - 30 * DAY]);
  const last = await cnt('dhahab_admin_last_activity', 'SELECT store_id k, MAX(t) c FROM audit GROUP BY store_id');
  const meta = new Map((await cross(c, 'all', 'dhahab_admin_store_meta', [], 'SELECT * FROM store_meta', [])).map((r?: any) => [r.store_id, r]));
  return (await cross(c, 'all', 'dhahab_admin_subscribers', [], `SELECT s.id store_id, s.name, s.created_at, sub.plan_id, sub.kind, sub.period, sub.trial_ends_at, sub.period_end, sub.grace_ends_at, sub.suspended, sub.suspended_at, sub.cancel_at_period_end, sub.pending_plan_id,
      p.code plan_code, p.name plan_name FROM stores s LEFT JOIN subscriptions sub ON sub.store_id=s.id LEFT JOIN plans p ON p.id=sub.plan_id ORDER BY s.created_at, s.id`, [])).map((r?: any) => {
    const st = billing.computeStatus({ ...r, suspended: !!r.suspended, cancel_at_period_end: !!r.cancel_at_period_end }, S, now), m = meta.get(r.store_id) || {};
    return { store_id: r.store_id, name: r.name, created_at: r.created_at, plan_code: r.plan_code, plan_name: r.plan_name, kind: r.kind, status: st.status, can_write: st.can_write, days_left: st.days_left, access_ends_at: st.access_ends_at,
      branches: branches.get(r.store_id) || 0, users: users.get(r.store_id) || 0, invoices_30d: inv30.get(r.store_id) || 0, last_activity: last.get(r.store_id) || null,
      governorate: m.governorate || '', tags: jp(m.tags, []), cancel_at_period_end: !!r.cancel_at_period_end, pending_plan_id: r.pending_plan_id || null };
  });
}
function filterSubs(rows?: any, q?: any, now?: any) {
  const text = String(q.q || '').trim().toLowerCase(), exp = parseInt(q.expiring);
  let out = rows.filter((r?: any) => (!q.status || q.status === 'all' || r.status === q.status) && (!q.plan || r.plan_code === q.plan) && (!q.gov || r.governorate === q.gov) && (!q.tag || r.tags.includes(q.tag))
    && (!text || r.name.toLowerCase().includes(text) || r.store_id.startsWith(text))
    && (!(exp > 0) || (r.can_write && r.access_ends_at != null && r.access_ends_at <= now + exp * DAY)));
  const key = { expiry: (r?: any) => r.access_ends_at ?? Infinity, name: (r?: any) => r.name, created: (r?: any) => -r.created_at, activity: (r?: any) => -(r.last_activity || 0) }[q.sort as 'name'] || ((r?: any) => -r.created_at);
  return out.sort((a?: any, b?: any) => { const x = key(a), y = key(b); return x < y ? -1 : x > y ? 1 : 0; });
}

// ---------- الباقات ----------
async function validatePlan(db?: any, b?: any, existing?: any) {
  const out: Rec = {};
  const code = String(b.code ?? (existing && existing.code) ?? '').trim();
  need(/^[a-z0-9_-]{2,30}$/.test(code), 'رمز الباقة: حروف إنجليزية صغيرة وأرقام و - _ (2 إلى 30)', 'BAD_CODE');
  if (existing) need(code === existing.code, 'لا يمكن تغيير رمز الباقة', 'CODE_LOCKED');
  else if (await clientOf(db).one('SELECT 1 FROM plans WHERE code=?', [code])) throw new AdminError(409, 'EXISTS', 'رمز الباقة مستخدم');
  out.code = code;
  const name = String(b.name ?? (existing && existing.name) ?? '').trim(); need(name.length >= 2 && name.length <= 60, 'اسم الباقة من 2 إلى 60 حرفاً', 'BAD_NAME'); out.name = name;
  out.description = String(b.description ?? (existing ? existing.description : '')).slice(0, 300);
  for (const k of ['active', 'visible', 'trial_eligible']) out[k] = (k in b ? !!b[k] : existing ? existing[k] : k !== 'trial_eligible' || true) ? 1 : 0;
  out.sort = 'sort' in b ? strictNum(b.sort) : existing ? existing.sort : 100; need(Number.isInteger(out.sort) && out.sort >= 0 && out.sort <= 100000, 'ترتيب غير صالح', 'BAD_SORT');
  for (const k of ['max_branches', 'max_users']) {
    const v = k in b ? b[k] : existing ? existing[k] : null;
    if (v === null || v === '' || v === undefined) out[k] = null; else { const n = Number(v); need(Number.isInteger(n) && n >= 1 && n <= 100000, `${k === 'max_branches' ? 'حد الفروع' : 'حد المستخدمين'}: عدد صحيح من 1 (أو فارغ = بلا حد)`, 'BAD_LIMIT'); out[k] = n; }
  }
  const feats = 'features' in b ? b.features : existing ? existing.features : {}; need(feats && typeof feats === 'object', 'الميزات غير صالحة', 'BAD_FEATURES');
  out.features = Object.fromEntries(FEATURES.map((f?: any) => [f, !!feats[f]]));
  if ('prices' in b) {
    need(b.prices && typeof b.prices === 'object', 'الأسعار غير صالحة', 'BAD_PRICE'); out.prices = {};
    for (const [per, v] of Object.entries(b.prices)) {
      need(PERIODS[per], 'مدة غير صالحة: ' + per, 'BAD_PERIOD');
      if (v === null || v === '') out.prices[per] = null; else { const n = Number(v); need(Number.isInteger(n) && n >= 0 && n <= 1e9, 'السعر عدد صحيح بالدينار (0 إلى مليار)', 'BAD_PRICE'); out.prices[per] = n; }
    }
  }
  return out;
}
async function writePrices(db?: any, tx?: any, planId?: any, prices?: any, now?: any) { // db: المقبض الخام، tx: عميل المعاملة للقراءة والكتابة (getPrice غير متزامنة منذ M1.2.11-H3)
  // 3b PR 11: صف الباقة يُقفل أولاً (أول عبارة في معاملة التعديل)، فتعديلا سعر متوازيان يقرآن MAX(version) واحداً بعد الآخر
  await lockRows(tx, 'SELECT id FROM plans WHERE id=? ORDER BY id', [planId]);
  for (const [per, v] of Object.entries(prices || {})) {
    const cur = await billing.getPrice(db, planId, per, tx);
    if (v === null) await tx.run('UPDATE plan_prices SET active=0 WHERE plan_id=? AND period=?', [planId, per]);
    else if (!cur || cur.price_iqd !== v) {
      const ver = ((await tx.one('SELECT MAX(version) v FROM plan_prices WHERE plan_id=? AND period=?', [planId, per])).v || 0) + 1;
      await tx.run('INSERT INTO plan_prices(plan_id,period,price_iqd,active,version,created_at) VALUES(?,?,?,1,?,?)', [planId, per, v, ver, now]);
    }
  }
}
const planView = async (db?: any, p?: any) => {
  const subscribers = (await cross(clientOf(db), 'one', 'dhahab_admin_plan_subscribers', [p.id], 'SELECT COUNT(*) c FROM subscriptions WHERE plan_id=?', [p.id]))!.c, prices: Rec = {};
  for (const k of Object.keys(PERIODS)) prices[k] = ((await billing.getPrice(db, p.id, k)) || {}).price_iqd ?? null;
  return { ...p, subscribers, prices };
};

// ---------- جدول المسارات ----------
const ROUTES: any[] = [];
const R = (method?: any, pattern?: any, roles?: any, fn?: any) => ROUTES.push({ method, roles, fn, keys: [...pattern.matchAll(/:(\w+)/g)].map((m?: any) => m[1]), re: new RegExp('^' + pattern.replace(/:(\w+)/g, '([^/]+)') + '$') });
const ALL = ['owner', 'support', 'finance'], OWN = ['owner'];

R('GET', '/me', ALL, async (c?: any) => ({ admin: c.admin }));
R('GET', '/overview', ALL, async (c?: any) => {
  const rows = await subscriberRows(c.db, c.now), by: Rec = {}; for (const r of rows) by[r.status] = (by[r.status] || 0) + 1;
  const pick = (f?: any, sort?: any) => rows.filter(f).sort(sort).slice(0, 20).map((r?: any) => ({ store_id: r.store_id, name: r.name, plan_name: r.plan_name, status: r.status, days_left: r.days_left, access_ends_at: r.access_ends_at }));
  return { total: rows.length, by_status: by,
    expiring_paid: pick((r?: any) => r.kind === 'paid' && r.can_write && r.access_ends_at <= c.now + 7 * DAY, (a?: any, b?: any) => a.access_ends_at - b.access_ends_at),
    ending_trials: pick((r?: any) => r.kind === 'trial' && r.can_write && r.access_ends_at <= c.now + 3 * DAY, (a?: any, b?: any) => a.access_ends_at - b.access_ends_at),
    recently_lapsed: pick((r?: any) => ['readonly', 'grace'].includes(r.status) && r.access_ends_at && Math.abs(r.access_ends_at - c.now) <= 7 * DAY, (a?: any, b?: any) => a.access_ends_at - b.access_ends_at),
    pending_payments: (await cross(clientOf(c.db), 'one', 'dhahab_admin_submitted_orders', [], "SELECT COUNT(*) c FROM payment_orders WHERE status='submitted'", []))!.c, pending_refunds: (await cross(clientOf(c.db), 'one', 'dhahab_admin_new_refunds', [], "SELECT COUNT(*) c FROM refund_requests WHERE status='new'", []))!.c };
});
R('GET', '/subscribers', ALL, async (c?: any) => ({ ...paginate(filterSubs(await subscriberRows(c.db, c.now), c.query, c.now), c.query), plans: (await billing.listPlans(c.db)).map((p?: any) => ({ code: p.code, name: p.name })) }));
R('GET', '/subscribers.csv', ALL, async (c?: any) => {
  const head = ['store_id', 'name', 'plan', 'status', 'days_left', 'access_ends_at', 'branches', 'users', 'invoices_30d', 'last_activity', 'governorate', 'created_at'];
  const lines = [head.join(',')].concat(filterSubs(await subscriberRows(c.db, c.now), c.query, c.now).map((r?: any) => [r.store_id, r.name, r.plan_code, r.status, r.days_left, isoD(r.access_ends_at), r.branches, r.users, r.invoices_30d, isoD(r.last_activity), r.governorate, isoD(r.created_at)].map(csvCell).join(',')));
  return { __csv: '\ufeff' + lines.join('\r\n') + '\r\n' };
});
// الدفعة 4 PR 4.6: تفاصيل المشترك تُقرأ في سياق متجره؛ وصفّه في قائمة المشتركين (عابر للمتاجر، 4.8) يُحسب خارج السياق
R('GET', '/subscribers/:id', ALL, async (c?: any) => withStore(c.params.id, async () => {
  const id = c.params.id, store = await clientOf(c.db).one('SELECT id,name,created_at FROM stores WHERE id=?', [id]); if (!store) throw new AdminError(404, 'NOT_FOUND', 'المتجر غير موجود');
  const sub = await billing.ensureSubscription(c.db, id, c.now), ent = await billing.entitlement(c.db, id, c.now), row = (await withoutStore(() => subscriberRows(c.db, c.now))).find((r?: any) => r.store_id === id)!, meta = (await clientOf(c.db).one('SELECT * FROM store_meta WHERE store_id=?', [id])) || {};
  const owner = (await clientOf(c.db).one("SELECT name,email FROM users WHERE store_id=? AND role='owner' AND active=1 ORDER BY rowid LIMIT 1", [id])) || {}, mw = (await clientOf(c.db).one('SELECT manager_wa FROM stores WHERE id=?', [id])) || {};
  return {
    store: { ...store, governorate: meta.governorate || '', tags: jp(meta.tags, []), notes: meta.notes || '' }, contact: { owner_name: owner.name || '', owner_email: owner.email || '', manager_wa: mw.manager_wa || '' },
    subscription: { ...sub, price_snapshot: sub.price_snapshot }, entitlement: { ...ent },
    // عدّادات استخدام فقط: لا قيم مالية ولا أسماء زبائن ولا مخزون (مبدأ الخصوصية)
    usage: { branches: row.branches, users: row.users, invoices_30d: row.invoices_30d, last_activity: row.last_activity, items: (await clientOf(c.db).one("SELECT COUNT(*) c FROM items WHERE store_id=? AND status NOT IN('مباع','مُسلَّمة')", [id]))!.c },
    events: (await clientOf(c.db).all('SELECT t,type,actor,reason,before,after FROM subscription_events WHERE store_id=? ORDER BY id DESC LIMIT 200', [id])).map((e?: any) => ({ ...e, before: jp(e.before, null), after: jp(e.after, null) })),
    legal: await clientOf(c.db).all('SELECT kind, MAX(version) version, MAX(accepted_at) accepted_at FROM legal_acceptances WHERE store_id=? GROUP BY kind ORDER BY kind', [id]),
  };
}));
R('POST', '/subscribers/:id/extend', ['owner', 'support'], async (c?: any) => {
  const b = c.body;
  const { before, after } = await withStoreTx(c.db, c.params.id, null, async (t?: any) => { // 3b PR 11: before وحدّ الدعم والتمديد معاملة مقفلة واحدة
    const before = await billing.getSubscription(c.db, c.params.id, t); if (!before) throw new AdminError(404, 'NOT_FOUND', 'المتجر غير موجود');
    if (c.admin.role === 'support') { // الدعم: حتى 30 يوماً
      const cur = before.kind === 'trial' ? before.trial_ends_at : before.period_end;
      need(b.days != null ? Number(b.days) <= 30 : (b.until != null && cur != null && Number(b.until) <= Math.max(cur, c.now) + 30 * DAY), 'صلاحية الدعم: تمديد حتى 30 يوماً فقط', 'SUPPORT_LIMIT');
    }
    return { before, after: await billing.extend(c.db, c.params.id, { days: b.days == null ? undefined : Number(b.days), until: b.until == null ? undefined : Number(b.until), reason: b.reason, actor: c.admin.name, now: c.now, tx: t }) };
  });
  await c.audit('subscription.extend', { store: c.params.id, before, after, reason: b.reason }); return { subscription: after };
});
// 3b PR 11: لكلٍّ من الثلاثة before والتغيير معاملة مقفلة واحدة (sub يمرّر tx إلى دالة billing، R3)
const sub = (c?: any, fn?: any) => withStoreTx(c.db, c.params.id, null, async (t?: any) => ({ before: await billing.getSubscription(c.db, c.params.id, t), after: await fn(t) }));
R('POST', '/subscribers/:id/trial', OWN, async (c?: any) => { const { before, after } = await sub(c, (tx?: any) => billing.setTrialDays(c.db, c.params.id, Number(c.body.days), { reason: c.body.reason, actor: c.admin.name, now: c.now, tx })); await c.audit('subscription.trial', { store: c.params.id, before, after, reason: c.body.reason }); return { subscription: after }; });
R('POST', '/subscribers/:id/plan', OWN, async (c?: any) => { const { before, after } = await sub(c, (tx?: any) => billing.changePlan(c.db, c.params.id, String(c.body.plan_id || ''), { reason: c.body.reason, actor: c.admin.name, now: c.now, force: c.body.force === true, tx })); await c.audit('subscription.plan', { store: c.params.id, before, after, reason: c.body.reason }); return { subscription: after }; });
R('POST', '/subscribers/:id/suspend', OWN, async (c?: any) => { const { before, after } = await sub(c, (tx?: any) => billing.setSuspended(c.db, c.params.id, c.body.on === true, { reason: c.body.reason, actor: c.admin.name, now: c.now, tx })); await c.audit(c.body.on === true ? 'subscription.suspend' : 'subscription.unsuspend', { store: c.params.id, before, after, reason: c.body.reason }); return { subscription: after }; });
R('POST', '/subscribers/:id/meta', ['owner', 'support'], async (c?: any) => {
  const b = c.body, id = c.params.id;
  // R5: فحص المتجر وقراءة الوسوم والملاحظات الحالية ثم الكتابة معاملة واحدة (كانت متزامنة بلا await بينها)، فلا يضيع حقل كتبه طلب متوازٍ؛
  // ومقفلة أولاً منذ 3b PR 11
  const { cur, tags, notes, gov } = await withStoreTx(c.db, id, null, async (tx?: any) => {
    if (!(await tx.one('SELECT 1 FROM stores WHERE id=?', [id]))) throw new AdminError(404, 'NOT_FOUND', 'المتجر غير موجود');
    const cur = (await tx.one('SELECT * FROM store_meta WHERE store_id=?', [id])) || { tags: '[]', notes: '', governorate: '' };
    const tags = 'tags' in b ? [...new Set((Array.isArray(b.tags) ? b.tags : []).map((t?: any) => String(t).trim().slice(0, 24)).filter(Boolean))].slice(0, 10) : jp(cur.tags, []);
    const notes = 'notes' in b ? String(b.notes).slice(0, 2000) : cur.notes, gov = 'governorate' in b ? String(b.governorate).trim().slice(0, 40) : cur.governorate;
    await tx.run('INSERT INTO store_meta(store_id,tags,notes,governorate) VALUES(?,?,?,?) ON CONFLICT(store_id) DO UPDATE SET tags=excluded.tags,notes=excluded.notes,governorate=excluded.governorate', [id, JSON.stringify(tags), notes, gov]);
    return { cur, tags, notes, gov };
  });
  await c.audit('subscriber.meta', { store: id, before: { tags: jp(cur.tags, []), governorate: cur.governorate }, after: { tags, governorate: gov } }); return { ok: true, tags, notes, governorate: gov };
});
R('GET', '/plans', ALL, async (c?: any) => { const plans = []; for (const p of await billing.listPlans(c.db)) plans.push(await planView(c.db, p)); return { plans, features: FEATURES, periods: Object.keys(PERIODS) }; });
R('POST', '/plans', OWN, async (c?: any) => {
  const v = await validatePlan(c.db, c.body, null), now = c.now, id = crypto.randomUUID();
  try {
    await clientOf(c.db).tx(async (tx?: any) => {
      await tx.run('INSERT INTO plans(id,code,name,description,active,visible,internal,sort,trial_eligible,max_branches,max_users,features,created_at) VALUES(?,?,?,?,?,?,0,?,?,?,?,?,?)', [id, v.code, v.name, v.description, v.active, v.visible, v.sort, v.trial_eligible, v.max_branches, v.max_users, JSON.stringify(v.features), now]);
      await writePrices(c.db, tx, id, v.prices, now);
    });
  } catch (e) { // 3b PR 11 (ح2-2): باقة بالرمز نفسه أُنشئت بعد فحص validatePlan ⇒ الرفض نفسه للفحص (409)، لا 500؛ المعاملة تراجعت كلها
    if (dbErrorKind(e) === 'unique') throw new AdminError(409, 'EXISTS', 'رمز الباقة مستخدم');
    throw e;
  }
  const plan = await planView(c.db, await billing.getPlan(c.db, id)); await c.audit('plan.create', { target: v.code, after: plan }); return { plan };
});
R('POST', '/plans/:id', OWN, async (c?: any) => {
  const cur = await billing.getPlan(c.db, c.params.id); if (!cur) throw new AdminError(404, 'NOT_FOUND', 'الباقة غير موجودة');
  const v = await validatePlan(c.db, c.body, cur), S = await billing.getSettings(c.db);
  if (!v.active && cur.code === S.trial_plan_code) throw bad('لا يمكن تعطيل باقة التجربة المعتمدة', 'TRIAL_PLAN');
  const before = await planView(c.db, cur);
  await clientOf(c.db).tx(async (tx?: any) => {
    await tx.run('UPDATE plans SET name=?,description=?,active=?,visible=?,sort=?,trial_eligible=?,max_branches=?,max_users=?,features=? WHERE id=?', [v.name, v.description, v.active, cur.internal ? 0 : v.visible, v.sort, v.trial_eligible, v.max_branches, v.max_users, JSON.stringify(v.features), cur.id]);
    await writePrices(c.db, tx, cur.id, v.prices, c.now);
  });
  const after = await planView(c.db, await billing.getPlan(c.db, cur.id)); await c.audit('plan.update', { target: cur.code, before, after }); return { plan: after };
});
R('GET', '/settings', ALL, async (c?: any) => ({ settings: await billing.getSettings(c.db), plans: (await billing.listPlans(c.db)).map((p?: any) => ({ code: p.code, name: p.name, internal: p.internal })) }));
R('POST', '/settings', OWN, async (c?: any) => { const before = await billing.getSettings(c.db), after = await billing.setSettings(c.db, c.body.settings, c.now); await c.audit('settings.update', { before, after }); return { settings: after }; });

// المستندات القانونية
R('GET', '/legal', ALL, async (c?: any) => ({ kinds: legal.KINDS.map((k?: any) => ({ kind: k, label: legal.KIND_LABEL[k] })), docs: await clientOf(c.db).all('SELECT id,kind,version,title,status,requires_reacceptance,published_at,created_by,created_at FROM legal_documents ORDER BY kind,version DESC') }));
R('GET', '/legal/:id', ALL, async (c?: any) => { const d = await clientOf(c.db).one('SELECT * FROM legal_documents WHERE id=?', [c.params.id]); if (!d) throw new AdminError(404, 'NOT_FOUND', 'المستند غير موجود'); return { doc: d, preview: await legal.render(c.db, d) }; });
R('POST', '/legal', OWN, async (c?: any) => {
  const b = c.body; need(legal.KINDS.includes(b.kind), 'نوع المستند غير صالح', 'BAD_KIND'); const title = String(b.title || '').trim(), body = String(b.body || '');
  need(title.length >= 2 && title.length <= 120, 'العنوان من 2 إلى 120 حرفاً', 'BAD_TITLE'); need(body.trim().length >= 20 && body.length <= 200000, 'النص قصير جداً أو طويل جداً', 'BAD_BODY');
  const id = crypto.randomUUID();
  let ver;
  try {
    ver = await clientOf(c.db).tx(async (tx?: any) => { // R5: قراءة آخر إصدار للنوع ثم إدراج المسودة معاملة واحدة؛ وصفوف النوع مقفلة أولاً (3b PR 11)
      await lockRows(tx, 'SELECT id FROM legal_documents WHERE kind=? ORDER BY id', [b.kind]);
      const ver = ((await tx.one('SELECT MAX(version) v FROM legal_documents WHERE kind=?', [b.kind])).v || 0) + 1;
      await tx.run("INSERT INTO legal_documents(id,kind,version,title,body,status,requires_reacceptance,created_by,created_at) VALUES(?,?,?,?,?,'draft',?,?,?)", [id, b.kind, ver, title, body, b.requires_reacceptance ? 1 : 0, c.admin.name, c.now]);
      return ver;
    });
  } catch (e) { // نوع بلا صفوف لا يُقفل شيئاً: مسودتان أوليان متوازيتان تتصادمان على (kind, version) ⇒ 409 لا 500
    if (dbErrorKind(e) === 'unique') throw new AdminError(409, 'EXISTS', 'أُنشئ إصدار آخر من هذا المستند للتو، أعد المحاولة');
    throw e;
  }
  await c.audit('legal.draft', { target: b.kind + ' v' + ver }); return { id, version: ver };
});
R('POST', '/legal/:id', OWN, async (c?: any) => {
  const d = await clientOf(c.db).tx(async (tx?: any) => { // R5: القراءة وفحص «مسودة» ثم التحديث معاملة واحدة (كانت متزامنة بلا await بينها)
    const d = await tx.one('SELECT * FROM legal_documents WHERE id=?', [c.params.id]); if (!d) throw new AdminError(404, 'NOT_FOUND', 'المستند غير موجود');
    need(d.status === 'draft', 'المستند المنشور لا يُعدَّل؛ أنشئ إصداراً جديداً', 'IMMUTABLE');
    const title = 'title' in c.body ? String(c.body.title).trim() : d.title, body = 'body' in c.body ? String(c.body.body) : d.body;
    need(title.length >= 2 && title.length <= 120, 'العنوان من 2 إلى 120 حرفاً', 'BAD_TITLE'); need(body.trim().length >= 20 && body.length <= 200000, 'النص قصير جداً أو طويل جداً', 'BAD_BODY');
    await tx.run('UPDATE legal_documents SET title=?,body=?,requires_reacceptance=? WHERE id=?', [title, body, ('requires_reacceptance' in c.body ? c.body.requires_reacceptance : d.requires_reacceptance) ? 1 : 0, d.id]);
    return d;
  });
  await c.audit('legal.edit', { target: d.kind + ' v' + d.version }); return { ok: true };
});
R('POST', '/legal/:id/publish', OWN, async (c?: any) => {
  const d: any = await clientOf(c.db).one('SELECT * FROM legal_documents WHERE id=?', [c.params.id]); if (!d) throw new AdminError(404, 'NOT_FOUND', 'المستند غير موجود'); need(d.status === 'draft', 'المستند منشور بالفعل', 'IMMUTABLE');
  const unknown = []; // for...of بدل filter: getSettings غير متزامنة، وتُستدعى لكل متغير بالترتيب نفسه كما كانت
  for (const k of [...String(d.body).matchAll(/\{([a-z_]+)\}/g)].map((m?: any) => m[1])) if (!(k in await billing.getSettings(c.db)) && k !== 'last_updated') unknown.push(k);
  need(!unknown.length, 'متغيرات غير معروفة في النص: ' + [...new Set(unknown)].join('، '), 'UNKNOWN_VARS');
  await clientOf(c.db).tx(async (tx?: any) => { // 3b PR 11 (ح2-1): صفوف النوع مقفلة أولاً، والنشر محروس بـ status='draft'، فنشران متوازيان لمسودتين من النوع نفسه لا يتركان منشورَين
    await lockRows(tx, 'SELECT id FROM legal_documents WHERE kind=? ORDER BY id', [d.kind]);
    await tx.run("UPDATE legal_documents SET status='archived' WHERE kind=? AND status='published'", [d.kind]);
    const up = await tx.run("UPDATE legal_documents SET status='published',published_at=? WHERE id=? AND status='draft'", [c.now, d.id]);
    need(Number(up.changes) === 1, 'المستند منشور بالفعل', 'IMMUTABLE'); // الحارس (L6): الرفض نفسه للفحص أعلاه، والمعاملة تتراجع كلها
  });
  await c.audit('legal.publish', { target: d.kind + ' v' + d.version, after: { requires_reacceptance: !!d.requires_reacceptance } }); return { ok: true, version: d.version };
});

// المديرون
R('GET', '/admins', OWN, async (c?: any) => ({ admins: await clientOf(c.db).all('SELECT id,name,role,active,last_login,created_at FROM platform_admins ORDER BY created_at') }));
R('POST', '/admins', OWN, async (c?: any) => { const a = await createAdmin(c.db, c.body, c.now); await c.audit('admin.create', { target: a.name, after: { role: a.role } }); return { admin: { id: a.id, name: a.name, role: a.role }, totp_secret: a.totp_secret, otpauth: a.otpauth, note: 'احتفظ بسر التحقق الثنائي الآن — لن يُعرض مرة أخرى.' }; });
R('POST', '/admins/:id', OWN, async (c?: any) => {
  // R5: القراءة وفحص «مالك فعّال واحد على الأقل» والتحديثات معاملة واحدة (كانت متزامنة بلا await بينها)؛
  // WEAK_PASSWORD يُرمى بعد التثبيت فيبقى إعادة تعيين TOTP المكتوبة قبله كما كانت
  const { a, role, active, out, weak } = await clientOf(c.db).tx(async (tx?: any) => {
    const a = await tx.one('SELECT * FROM platform_admins WHERE id=?', [c.params.id]); if (!a) throw new AdminError(404, 'NOT_FOUND', 'المدير غير موجود');
    const role = 'role' in c.body ? c.body.role : a.role, active = 'active' in c.body ? !!c.body.active : !!a.active; need(['owner', 'support', 'finance'].includes(role), 'دور غير صالح', 'BAD_ROLE');
    const others = (await tx.one("SELECT COUNT(*) c FROM platform_admins WHERE role='owner' AND active=1 AND id!=?", [a.id])).c;
    need(others > 0 || (role === 'owner' && active), 'يجب أن يبقى مالك واحد فعّال على الأقل', 'LAST_OWNER');
    let out: Rec = {};
    if (c.body.reset_totp === true) { const s = newTotpSecret(); await tx.run('UPDATE platform_admins SET totp_secret=? WHERE id=?', [s, a.id]); out = { totp_secret: s, otpauth: otpauth(a.name, s) }; }
    if (c.body.new_password) { if (!(String(c.body.new_password).length >= 10)) return { weak: true }; const salt = crypto.randomBytes(16).toString('hex'); await tx.run('UPDATE platform_admins SET salt=?,hash=? WHERE id=?', [salt, hashPw(c.body.new_password, salt), a.id]); }
    await tx.run('UPDATE platform_admins SET role=?,active=? WHERE id=?', [role, active ? 1 : 0, a.id]);
    return { a, role, active, out, weak: false };
  });
  if (weak) throw bad('كلمة المرور 10 أحرف على الأقل', 'WEAK_PASSWORD');
  await c.audit('admin.update', { target: a.name, before: { role: a.role, active: !!a.active }, after: { role, active, reset_totp: c.body.reset_totp === true, password_changed: !!c.body.new_password } }); return { ok: true, ...out };
});
R('GET', '/audit', ['owner', 'finance'], async (c?: any) => {
  const q = c.query, where = [], args = [];
  if (q.action) { where.push('lower(action) LIKE lower(?)'); args.push(q.action + '%'); } if (q.admin) { where.push('admin_name=?'); args.push(q.admin); } if (q.store) { where.push('store_id=?'); args.push(q.store); }
  const rows = (await clientOf(c.db).all(`SELECT id,t,admin_name,role,action,store_id,target,before,after,reason,ip FROM platform_audit ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 2000`, args)).map((r?: any) => ({ ...r, before: jp(r.before, null), after: jp(r.after, null) }));
  return paginate(rows, q);
});

// ---------- المدفوعات والاسترداد وطرق الاستلام ----------
const PAY = ['owner', 'finance'];
const payRow = (r?: any) => ({ id: r.id, store_id: r.store_id, store_name: r.store_name, kind: r.kind, plan_code: r.plan_code, plan_name: jp(r.price_snapshot, {}).plan_name, period: r.period, amount_iqd: r.amount_iqd, status: r.status, created_at: r.created_at, expires_at: r.expires_at, submitted_at: r.submitted_at,
  decided_at: r.decided_at, decided_by: r.decided_by, decision_reason: r.decision_reason, receipt_no: r.receipt_no, method: r.method || null, reference_no: r.reference_no || null, paid_at: r.paid_at || null, amount_claimed: r.amount_claimed ?? null, flags: jp(r.flags, []) });
const PAY_SQL = `SELECT o.*, s.name store_name, p.code plan_code, sb.method, sb.reference_no, sb.paid_at, sb.amount_claimed, sb.flags FROM payment_orders o JOIN stores s ON s.id=o.store_id LEFT JOIN plans p ON p.id=o.plan_id LEFT JOIN payment_submissions sb ON sb.order_id=o.id`;
R('GET', '/payments', PAY, async (c?: any) => {
  await payments.expireOrders(c.db, c.now); const q = c.query, text = String(q.q || '').trim().toLowerCase();
  const st = q.status && q.status !== 'all' ? String(q.status) : null; // 4.8b: null = كل الحالات
  let rows = (await cross(clientOf(c.db), 'all', 'dhahab_admin_payments', [st], PAY_SQL + (st ? ' WHERE o.status=?' : '') + " ORDER BY (o.status='submitted') DESC, o.created_at DESC", st ? [st] : [])).map(payRow);
  if (text) rows = rows.filter((r?: any) => r.store_name.toLowerCase().includes(text) || (r.reference_no || '').toLowerCase().includes(text) || (r.receipt_no || '').toLowerCase().includes(text));
  if (q.flag) rows = rows.filter((r?: any) => r.flags.includes(q.flag));
  const counts = Object.fromEntries((await cross(clientOf(c.db), 'all', 'dhahab_admin_payment_counts', [], 'SELECT status, COUNT(*) c FROM payment_orders GROUP BY status', [])).map((x?: any) => [x.status, x.c]));
  return { ...paginate(rows, q), counts };
});
R('GET', '/payments/:id', PAY, async (c?: any) => {
  const r: any = await cross(clientOf(c.db), 'one', 'dhahab_admin_payment', [c.params.id], PAY_SQL + ' WHERE o.id=?', [c.params.id]); if (!r) throw new AdminError(404, 'NOT_FOUND', 'الطلب غير موجود'); // بالمعرّف عابر للمتاجر (4.8b)
  return withStore(r.store_id, async () => { // الدفعة 4 PR 4.6: بقية التفاصيل في سياق متجر الطلب
    const ent = await billing.entitlement(c.db, r.store_id, c.now), sb: any = await clientOf(c.db).one('SELECT proof_mime,proof_hash,policy_version,submitted_at FROM payment_submissions WHERE order_id=?', [r.id]);
    return { order: payRow(r), submission: sb || null, expected: { amount_iqd: r.amount_iqd, new_period_end: jp(r.price_snapshot, {}).new_period_end }, store: { id: r.store_id, name: r.store_name, status: ent.status, plan: ent.plan, period_end: ent.period_end, trial_ends_at: ent.trial_ends_at, usage: await billing.usage(c.db, r.store_id) },
      other_orders: await clientOf(c.db).all('SELECT id,kind,status,amount_iqd,created_at,receipt_no FROM payment_orders WHERE store_id=? AND id!=? ORDER BY created_at DESC LIMIT 5', [r.store_id, r.id]), refunds: await clientOf(c.db).all('SELECT id,reason,status,created_at FROM refund_requests WHERE order_id=? ORDER BY created_at, id', [r.id]) };
  });
});
R('GET', '/payments/:id/proof', PAY, async (c?: any) => {
  // الدفعة 4 PR 4.6: متجر الطلب أولاً (قراءة بالمعرّف عابرة للمتاجر، 4.8)، ثم الإيصال في سياقه
  const o = await payments.getOrder(c.db, c.params.id); if (!o) throw new AdminError(404, 'NOT_FOUND', 'لا يوجد إيصال مرفق');
  const sb: any = await withStore(o.store_id, () => clientOf(c.db).one('SELECT proof_path,proof_mime FROM payment_submissions WHERE order_id=?', [c.params.id])); if (!sb) throw new AdminError(404, 'NOT_FOUND', 'لا يوجد إيصال مرفق');
  const root = path.resolve(c.opts.uploadDir), file = path.resolve(root, sb.proof_path); if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) throw new AdminError(404, 'NOT_FOUND', 'ملف الإيصال غير موجود');
  return { __file: { path: file, mime: sb.proof_mime } };
});
R('POST', '/payments/:id/approve', PAY, async (c?: any) => {
  const r = await payments.approveOrder(c.db, c.params.id, { actor: c.admin.name, reason: String(c.body.note || '').slice(0, 300), now: c.now });
  await c.audit('payment.approve', { store: r.order.store_id, target: r.receipt_no, after: { amount_iqd: r.order.amount_iqd, kind: r.order.kind, receipt_no: r.receipt_no, period_end: r.subscription.period_end }, reason: c.body.note }); return { order: await payments.orderView(c.db, r.order, { admin: true }), receipt_no: r.receipt_no };
});
R('POST', '/payments/:id/reject', PAY, async (c?: any) => { const o = await payments.rejectOrder(c.db, c.params.id, { actor: c.admin.name, reason: c.body.reason, now: c.now }); await c.audit('payment.reject', { store: o.store_id, target: o.id.slice(0, 8), reason: c.body.reason }); return { order: await payments.orderView(c.db, o, { admin: true }) }; });
R('GET', '/refunds', PAY, async (c?: any) => {
  const st = c.query.status ? String(c.query.status) : null; // 4.8b: null = كل الحالات
  const rows = await cross(clientOf(c.db), 'all', 'dhahab_admin_refunds', [st], "SELECT r.id,r.store_id,r.order_id,r.reason,r.status,r.created_at,r.refund_amount,s.name store_name,o.amount_iqd order_amount,o.receipt_no FROM refund_requests r JOIN stores s ON s.id=r.store_id JOIN payment_orders o ON o.id=r.order_id" + (st ? ' WHERE r.status=?' : '') + " ORDER BY (r.status='new') DESC, r.created_at DESC", st ? [st] : []);
  return paginate(rows, c.query);
});
R('GET', '/refunds/:id', PAY, async (c?: any) => { const r = await payments.refundView(c.db, c.params.id); if (!r) throw new AdminError(404, 'NOT_FOUND', 'الطلب غير موجود'); return { refund: r }; });
R('POST', '/refunds/:id/decide', PAY, async (c?: any) => {
  const r = await payments.decideRefund(c.db, c.params.id, { actor: c.admin.name, decision: c.body.decision, reason: c.body.reason, amount: c.body.amount, method: c.body.method, ref: c.body.ref, action: c.body.action || 'stop_renewal', now: c.now });
  await c.audit('refund.decide', { store: r.store_id, target: r.id.slice(0, 8), after: { status: r.status, refund_amount: r.refund_amount, subscription_action: r.subscription_action }, reason: c.body.reason }); return { refund: r };
});
R('GET', '/payment-methods', PAY, async (c?: any) => ({ methods: await payments.listMethods(c.db), kinds: payments.METHOD_KINDS.map((k?: any) => ({ kind: k, label: payments.METHOD_LABEL[k] })) }));
R('POST', '/payment-methods', OWN, async (c?: any) => { const m = await payments.saveMethod(c.db, c.body, null, c.now); await c.audit('method.create', { target: m.label, after: { kind: m.kind, hint: m.account_hint } }); return { method: m }; });
R('POST', '/payment-methods/:id', OWN, async (c?: any) => { const m = await payments.saveMethod(c.db, c.body, c.params.id, c.now); await c.audit('method.update', { target: m.label, after: { kind: m.kind, active: m.active, hint: m.account_hint, account_changed: c.body.account_ref !== undefined && c.body.account_ref !== '' } }); return { method: m }; });

// ---------- المعالج ----------
const fails = new Map();
function handler(db?: any, opts: any = {}) {
  const page = () => fs.readFileSync(path.join(__dirname, 'public', 'admin.html'));
  return async (req?: any, res?: any, url?: any) => {
    const p = url.pathname;
    if (p === '/admin' || p === '/admin/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' }); res.end(page()); return true; }
    if (!p.startsWith('/admin/api/')) return false;
    const send = (s?: any, o?: any, extra: any = {}) => { res.writeHead(s, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', ...extra }); res.end(JSON.stringify(o)); };
    try {
      const sub = p.slice('/admin/api'.length), now = Date.now(), ip = req.socket.remoteAddress || '';
      let body: Rec = {};
      if (req.method === 'POST') {
        const chunks = []; let n = 0; for await (const ch of req) { n += ch.length; if (n > MAX_BODY) throw new AdminError(413, 'TOO_LARGE', 'الطلب كبير جداً'); chunks.push(ch); }
        try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { throw bad('JSON غير صالح', 'BAD_JSON'); } if (body === null || typeof body !== 'object') body = {};
      }
      if (sub === '/login' && req.method === 'POST') {
        const name = String(body.name || '').trim(), key = name.toLowerCase();
        if ((fails.get(key) || { n: 0, until: 0 }).until > now) throw new AdminError(429, 'LOCKED', 'محاولات كثيرة، انتظر دقيقة'); // رفض مبكر رخيص؛ القرار الحاسم أدناه بعد القراءة
        const a: any = await clientOf(db).one('SELECT * FROM platform_admins WHERE name=? AND active=1', [name]);
        // بعد القراءة (await) مقطع متزامن واحد بلا await: قراءة f والتحقق من القفل والمطابقة وتحديث العدّاد، كما في users.login،
        // فلا تضيع زيادات العدّاد ولا يمرّ تدفّق متوازٍ من القفل (قبل التحويل كان المقطع كله متزامناً)
        const f = fails.get(key) || { n: 0, until: 0 };
        if (f.until > now) throw new AdminError(429, 'LOCKED', 'محاولات كثيرة، انتظر دقيقة');
        const pwGood = pwOk(a || DUMMY_ADMIN, body.password), codeGood = verifyTotp(a ? a.totp_secret : 'JBSWY3DPEHPK3PXP', String(body.code || '')); // بلا short-circuit: نفس العمل لكل محاولة
        const good = !!a && pwGood && codeGood;
        if (!good) {
          f.n++; if (f.n >= 5) { f.until = now + 60e3; f.n = 0; } fails.set(key, f);
          await clientOf(db).run("INSERT INTO platform_audit(t,admin_id,admin_name,role,action,reason) VALUES(?,NULL,?,'','admin.login_failed','')", [now, name.slice(0, 80)]); // الاسم المُدخَل فقط، بلا كلمة مرور أو رمز
          throw new AdminError(401, 'AUTH', 'بيانات الدخول أو رمز التحقق غير صحيحة'); }
        fails.delete(key); await clientOf(db).run('UPDATE platform_admins SET last_login=? WHERE id=?', [now, a.id]);
        await clientOf(db).run("INSERT INTO platform_audit(t,admin_id,admin_name,role,action,reason,ip) VALUES(?,?,?,?,'admin.login','',?)", [now, a.id, a.name, a.role, ip]);
        return send(200, { token: makeToken(a, now), admin: { id: a.id, name: a.name, role: a.role }, expires_at: now + SESSION_MS }), true;
      }
      const tok = readToken((req.headers.authorization || '').replace(/^Bearer /, ''), now), adm = tok && await clientOf(db).one('SELECT id,name,role FROM platform_admins WHERE id=? AND active=1', [tok.sub]);
      if (!adm) throw new AdminError(401, 'UNAUTHENTICATED', 'سجّل الدخول من جديد');
      const q = Object.fromEntries(url.searchParams); let m = null, route = null;
      for (const r of ROUTES) { if (r.method !== req.method) continue; const mm = r.re.exec(sub); if (mm) { m = mm; route = r; break; } }
      if (!route) throw new AdminError(404, 'NOT_FOUND', 'غير موجود');
      if (!route.roles.includes(adm.role)) throw new AdminError(403, 'FORBIDDEN', 'لا تملك صلاحية هذا الإجراء');
      const audit = async (action?: any, o: any = {}) => clientOf(db).run('INSERT INTO platform_audit(t,admin_id,admin_name,role,action,store_id,target,before,after,reason,ip) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        [now, adm.id, adm.name, adm.role, action, o.store || null, o.target || null, o.before ? JSON.stringify(o.before) : null, o.after ? JSON.stringify(o.after) : null, String(o.reason || ''), ip]); // غير متزامن: كل مستدعٍ يكتب await c.audit
      const out = await route.fn({ db, opts, admin: adm, body, query: q, params: Object.fromEntries(route.keys.map((k?: any, i?: any) => [k, decodeURIComponent(m[i + 1])])), now, audit });
      if (out && out.__csv) { res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="subscribers.csv"', 'cache-control': 'no-store' }); res.end(out.__csv); return true; }
      if (out && out.__file) { res.writeHead(200, { 'content-type': out.__file.mime, 'content-disposition': 'inline', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; sandbox" }); res.end(fs.readFileSync(out.__file.path)); return true; }
      send(200, out); return true;
    } catch (e) {
      if (e instanceof AdminError || e instanceof billing.BillingError) { send(e.status || 400, { error: e.code, message: e.message, details: e.details }); return true; }
      console.error('[admin]', e); send(500, { error: 'SERVER', message: 'خطأ داخلي' }); return true;
    }
  };
}
export { handler, createAdmin, readToken, makeToken, AdminError };
