// لوحة مالك المنصة: واجهة برمجية منفصلة تماماً (/admin/api) بمصادقة وصلاحيات وتدقيق خاصة بها
// M1.4.9 (docs/migration-plan.md, M1.4): نُقل من admin.js بلا تغيير منطق ولا حذف سطر. admin.js غلاف من سطر للاختبارات، والإنتاج
// (server.js وbin/admin-create.js) يستورد هذا الملف. استيراد server الكسول لـ b32enc وverifyTotp يبقى كسولاً عبر createRequire حتى
// M1.5، فلا حلقة عند التحميل (ومنذ M1.5.3 يستوردهما ثابتاً من lib/auth/totp.ts، ورقة بلا استيراد داخلي). و__dirname لصفحة public/admin.html صار مجلد جذر المستودع من import.meta.url. الأنواع تصف ولا تغيّر.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import * as billing from './billing.ts';
import './legal.ts'; // M1.6.8: المسارات التي تستعمل legal في lib/api/admin.ts؛ يبقى الاستيراد لترتيب التحميل نفسه
import './payments.ts'; // M1.6.8: كذلك payments
// M1.5.3: b32enc وverifyTotp من lib/auth/totp.ts استيراداً ثابتاً، بدل الاستيراد الكسول من server.js (وهي الدالتان نفسهما)
import { b32enc, sealSeed } from '../auth/totp.ts'; // M1.6.8: verifyTotp يستعمله المعالج في lib/api/admin.ts
import '../auth/keys.ts'; // M1.6.8: keys يستعمله رمز المدير في lib/auth/admin-token.ts؛ يبقى الاستيراد لترتيب التحميل نفسه
import { clientOf, withTx } from '../db/client-of.ts';
import { lockRows } from '../db/store-lock.ts'; // M1.6.8: withStoreTx تستعمله المسارات في lib/api/admin.ts
import '../db/store-context.ts'; // M1.6.8: withStore وwithoutStore تستعملهما المسارات في lib/api/admin.ts
import { cross } from '../db/cross-store.ts';
import '../db/errors.ts'; // M1.6.8: dbErrorKind تستعمله المسارات في lib/api/admin.ts
import { strictNum } from '../../validate.js';
// M1.6.8: رمز جلسة المدير في lib/auth/admin-token.ts، ويُعاد تصديره من هنا بالاسمين نفسيهما (جدول الصادرات)
import { makeToken, readToken } from '../auth/admin-token.ts';
import { carry, srv } from '../i18n/srv.ts';

type Rec = Record<string, any>;


const { DAY, PERIODS, FEATURES } = billing;
class AdminError extends Error { declare status: any; declare code: any; declare details: any; constructor(status?: any, code?: any, message?: any, details?: any) { super(message); this.status = status; this.code = code; this.details = details; carry(this, message); } } // L.11
const bad = (msg?: any, code: any = 'BAD_REQUEST', details?: any) => new AdminError(400, code, msg, details);
const need = (c?: any, msg?: any, code?: any) => { if (!c) throw bad(msg, code); };
const jp = (s?: any, d?: any) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch { return d; } };
// FX.5a (جزء SEC-3): crypto.scrypt غير المتزامن مكان scryptSync في كل طلب. وبصمة المدير الوهمي تُحسب مرة عند التحميل متزامنةً
// (لا await في أعلى وحدة يستوردها require)، فلا تحجب طلباً.
const scrypt = promisify(crypto.scrypt) as (pw: any, salt: any, len: number) => Promise<Buffer>;
const hashPw = async (pw?: any, salt?: any) => (await scrypt(String(pw), salt, 64)).toString('hex');
const pwOk = async (a?: any, pw?: any) => { const x = Buffer.from(await hashPw(pw, a.salt), 'hex'), y = Buffer.from(a.hash, 'hex'); return x.length === y.length && crypto.timingSafeEqual(x, y); };
// حساب وهمي ثابت (ليس سراً): يُستخدم عند غياب المدير ليُنفَّذ scrypt في كل محاولة فيتساوى العمل والزمن
const DUMMY_ADMIN: Rec = { salt: '00112233445566778899aabbccddeeff' }; DUMMY_ADMIN.hash = crypto.scryptSync('dummy-admin-password', DUMMY_ADMIN.salt, 64).toString('hex');

// ---------- إنشاء المديرين (يُستعمل من CLI ومن لوحة المالك) ----------
function newTotpSecret() { return b32enc(crypto.randomBytes(20)); }
const otpauth = (name?: any, secret?: any) => `otpauth://totp/Dhahab-Admin:${encodeURIComponent(name)}?secret=${secret}&issuer=Dhahab-Admin`;
async function createAdmin(db: any, { name, password, role = 'owner' }: any, now: any = Date.now(), tx?: any) { // tx اختياري (داخل معاملة مفتوحة يُمرَّر)
  name = String(name || '').trim(); need(name.length >= 3 && name.length <= 40, srv('admin.admin_name_len'), 'BAD_NAME');
  need(['owner', 'support', 'finance'].includes(role), srv('admin.role_invalid'), 'BAD_ROLE'); need(String(password || '').length >= 10, srv('admin.weak_password'), 'WEAK_PASSWORD');
  return withTx(db, tx, async (t?: any) => { // R5: فحص الاسم ثم الإدراج معاملة واحدة (كانا متزامنين بلا await بينهما)
    if (await t.one('SELECT 1 FROM platform_admins WHERE name=?', [name])) throw new AdminError(409, 'EXISTS', srv('admin.admin_name_taken'));
    const id = crypto.randomUUID(), salt = crypto.randomBytes(16).toString('hex'), secret = newTotpSecret();
    await t.run('INSERT INTO platform_admins(id,name,salt,hash,role,totp_secret,active,created_at) VALUES(?,?,?,?,?,?,1,?)', [id, name, salt, await hashPw(password, salt), role, sealSeed(secret), now]); // FX.7b (SEC-6): مشفّرة في الراحة، والصريحة تُعاد مرة واحدة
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
  need(/^[a-z0-9_-]{2,30}$/.test(code), srv('admin.plan_code_invalid'), 'BAD_CODE');
  if (existing) need(code === existing.code, srv('admin.code_locked'), 'CODE_LOCKED');
  else if (await clientOf(db).one('SELECT 1 FROM plans WHERE code=?', [code])) throw new AdminError(409, 'EXISTS', srv('admin.plan_code_taken'));
  out.code = code;
  const name = String(b.name ?? (existing && existing.name) ?? '').trim(); need(name.length >= 2 && name.length <= 60, srv('admin.plan_name_len'), 'BAD_NAME'); out.name = name;
  out.description = String(b.description ?? (existing ? existing.description : '')).slice(0, 300);
  for (const k of ['active', 'visible', 'trial_eligible']) out[k] = (k in b ? !!b[k] : existing ? existing[k] : k !== 'trial_eligible' || true) ? 1 : 0;
  out.sort = 'sort' in b ? strictNum(b.sort) : existing ? existing.sort : 100; need(Number.isInteger(out.sort) && out.sort >= 0 && out.sort <= 100000, srv('payments.sort_invalid'), 'BAD_SORT');
  for (const k of ['max_branches', 'max_users']) {
    const v = k in b ? b[k] : existing ? existing[k] : null;
    if (v === null || v === '' || v === undefined) out[k] = null; else { const n = Number(v); need(Number.isInteger(n) && n >= 1 && n <= 100000, (k === 'max_branches' ? srv('admin.limit_branches_invalid') : srv('admin.limit_users_invalid')), 'BAD_LIMIT'); out[k] = n; }
  }
  const feats = 'features' in b ? b.features : existing ? existing.features : {}; need(feats && typeof feats === 'object', srv('admin.features_invalid'), 'BAD_FEATURES');
  out.features = Object.fromEntries(FEATURES.map((f?: any) => [f, !!feats[f]]));
  if ('prices' in b) {
    need(b.prices && typeof b.prices === 'object', srv('admin.prices_invalid'), 'BAD_PRICE'); out.prices = {};
    for (const [per, v] of Object.entries(b.prices)) {
      need(PERIODS[per], srv('admin.period_invalid', { per }), 'BAD_PERIOD');
      if (v === null || v === '') out.prices[per] = null; else { const n = Number(v); need(Number.isInteger(n) && n >= 0 && n <= 1e9, srv('admin.price_integer'), 'BAD_PRICE'); out.prices[per] = n; }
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

export { createAdmin, readToken, makeToken, AdminError, bad, need, jp, hashPw, pwOk, DUMMY_ADMIN, newTotpSecret, otpauth, paginate, csvCell, isoD, subscriberRows, filterSubs, validatePlan, writePrices, planView };
