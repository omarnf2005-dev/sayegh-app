// محرك الاشتراكات والباقات: حالات الاشتراك، التجربة والسماح والقراءة فقط، تغيير الباقة، الإلغاء، والتصريح (Entitlement)
// المصدر الوحيد للوقت هو وقت الخادم؛ كل الدوال تقبل now للاختبار.
// M1.4.2 (docs/migration-plan.md, M1.4): نُقل من billing.js بلا تغيير منطق ولا حذف سطر. billing.js غلاف من سطر للاختبارات، والإنتاج
// يستورد هذا الملف. الأنواع تصف ولا تغيّر: معاملات الدوال وصفوف القاعدة من النوع any، كما في lib/domain/analytics.ts.
import crypto from 'node:crypto';
import * as keys from '../auth/keys.ts';
import { clientOf, withTx } from '../db/client-of.ts';
import { withStoreTx } from '../db/store-lock.ts';
import { withStore } from '../db/store-context.ts';
import { cross, crossDo } from '../db/cross-store.ts';
import { capabilities, assertCan } from './capabilities.ts'; // P3-S.1: حراس الإجراءات من دالة واحدة
import { carry, srv, keyedResult } from '../i18n/srv.ts';
import { LIFE_TEXTS_CKB } from '../i18n/life-ckb.ts';

type Rec = Record<string, any>;

const DAY = 864e5, MIN = 6e4;
const PERIODS: Rec = { month: 1, quarter: 3, year: 12 };
const PERIOD_DAYS: Rec = { month: 30, quarter: 90, year: 365 }; // لحساب السعر اليومي في الترقية فقط
const FEATURES = ['workshop', 'suppliers', 'analytics', 'amanat', 'customers', 'api'];
const DEFAULTS: Rec = {
  trial_days: 14, grace_days: 7, readonly_retention_days: 90, expiry_notice_days: [7, 3, 1, 0], usd_rate: 1500,
  max_offline_days: 7, entitlement_ttl_days: 7, order_ttl_hours: 48, outage_hours: 48, review_days_min: 3, review_days_max: 5,
  payout_days_min: 5, payout_days_max: 10, trial_plan_code: 'trial', currency: 'IQD',
  promo_per_day: 1, // P4-S.2: رسائل المنصة الترويجية لكل متجر في يوم بغداد (phase-4.md البند 5؛ قرار المنسّق التقني إلى حين قرار المالك د2)
  // P5-S2.3: أوزان إشارات درجة صحة المتجر (phase-5.md البند 3)، أعداد صحيحة مجموعها 100، تُعدَّل من اللوحة (قراري التقني)
  health_weights: { login: 20, activity: 20, invoices: 25, inventory: 10, sync: 10, payment: 15 },
  // P4-S.3: نصوص رسائل دورة الاشتراك (phase-4.md البند 4)، تُعدَّل من اللوحة. مسودة د1 تعرضها المنسّق على المالك
  lifecycle_texts: {
    trial_3d: 'تبقّى 3 أيام على نهاية تجربتك المجانية. اشترك الآن ليستمر عملك بلا انقطاع.',
    trial_1d: 'تنتهي تجربتك المجانية غداً. اشترك اليوم لتبقى بياناتك وعملك كما هما.',
    renew_3d: 'يحين تجديد اشتراكك بعد 3 أيام. جدّده من صفحة الاشتراك.',
    grace: 'انتهت مدة اشتراكك، وبدأت مهلة السماح. جدّد قبل نهايتها ليبقى التعديل متاحاً.',
    readonly: 'متجرك الآن في وضع القراءة فقط. بياناتك محفوظة ويمكنك تصديرها، وجدّد اشتراكك لتعود إلى العمل.',
    pay_ok: 'وصلنا دفعتك وفعّلنا اشتراكك. شكراً لك.',
    pay_no: 'لم نقبل إيصال الدفع: {السبب}. أرسل إيصالاً صحيحاً من صفحة الاشتراك.',
    refund: 'قرّرنا طلب الاسترداد: {القرار}.',
  },
  // L.12.19: النصوص نفسها بالكوردية لمتجر يستعمل الكوردية (lib/i18n/life-ckb.ts)، تُعدَّل من اللوحة كالعربية
  lifecycle_texts_ckb: { ...LIFE_TEXTS_CKB },
};
const LIFECYCLE_MAX = 500;
const RANGES: Rec = { trial_days: [0, 365], grace_days: [0, 60], readonly_retention_days: [0, 3650], usd_rate: [1, 100000], max_offline_days: [1, 30], entitlement_ttl_days: [1, 30], order_ttl_hours: [1, 720],
  outage_hours: [1, 720], review_days_min: [1, 60], review_days_max: [1, 60], payout_days_min: [1, 90], payout_days_max: [1, 90], promo_per_day: [0, 10] };

class BillingError extends Error {
  declare code: string; declare status: number; declare details: any;
  constructor(code?: any, message?: any, status: any = 400, details?: any) { super(message); this.code = code; this.status = status; this.details = details; carry(this, message); } // L.11
}
const jp = (s?: any, d?: any) => { try { return JSON.parse(s); } catch { return d; } };
// M1.5.7 (SEC-1، الملاحظة (ب) من M1.5.6): بلا مزوّد يقرأ الجذر نفسه من lib/auth/keys.ts، بدل 'dev-only-secret' الثابت
let secretProvider = () => keys.root();
const setSecretProvider = (f?: any) => { secretProvider = f; };
const getSecret = () => secretProvider();

// ---------- الوقت: أشهر ميلادية بتوقيت UTC مع قص نهاية الشهر ----------
function addMonths(ts?: any, n?: any) {
  const d = new Date(ts), day = d.getUTCDate(), y = d.getUTCFullYear(), m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(), r = new Date(ts);
  r.setUTCDate(1); r.setUTCFullYear(y); r.setUTCMonth(m); r.setUTCDate(Math.min(day, last));
  return r.getTime();
}

// ---------- الإعدادات ----------
async function getSettings(db?: any, tx?: any) {
  const out = { ...DEFAULTS };
  for (const r of await (tx || clientOf(db)).all('SELECT key,value FROM platform_settings')) if (r.key in DEFAULTS) out[r.key] = jp(r.value, DEFAULTS[r.key]);
  out.lifecycle_texts = { ...DEFAULTS.lifecycle_texts, ...(out.lifecycle_texts || {}) }; // P4-S.3: نص أُضيف بعد حفظ الإعداد يأخذ افتراضه
  out.lifecycle_texts_ckb = { ...DEFAULTS.lifecycle_texts_ckb, ...(out.lifecycle_texts_ckb || {}) }; // L.12.19: كذلك
  return out;
}
async function setSettings(db?: any, patch?: any, now: any = Date.now()) {
  const UP = ('INSERT INTO platform_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at');
  await clientOf(db).tx(async (tx?: any) => {
    for (const [k, v] of Object.entries(patch || {})) {
      if (!(k in DEFAULTS)) throw new BillingError('UNKNOWN_SETTING', srv('billing.unknown_setting', { k }));
      if (RANGES[k]) { const n = Number(v); if (!Number.isFinite(n) || n < RANGES[k][0] || n > RANGES[k][1] || (k !== 'usd_rate' && !Number.isInteger(n))) throw new BillingError('BAD_SETTING', srv('billing.setting_range', { k, min: RANGES[k][0], max: RANGES[k][1] })); await tx.run(UP, [k, JSON.stringify(n), now]); }
      else if (k === 'expiry_notice_days') {
        if (!Array.isArray(v) || v.length > 8 || v.some((x?: any) => !Number.isInteger(x) || x < 0 || x > 90)) throw new BillingError('BAD_SETTING', srv('billing.alert_days_invalid'));
        await tx.run(UP, [k, JSON.stringify([...new Set(v)].sort((a?: any, b?: any) => b - a)), now]);
      } else if (k === 'health_weights') { // P5-S2.3: الإشارات الست كلها، أعداداً صحيحة من 0 إلى 100، مجموعها 100
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new BillingError('BAD_SETTING', srv('billing.health_weights_object'));
        const keys = Object.keys(DEFAULTS.health_weights), next: Rec = {};
        for (const hk of Object.keys(v as Rec)) if (!keys.includes(hk)) throw new BillingError('BAD_SETTING', srv('billing.unknown_signal', { k: hk }));
        for (const hk of keys) {
          const w = (v as Rec)[hk];
          if (!Number.isSafeInteger(w) || w < 0 || w > 100) throw new BillingError('BAD_SETTING', srv('billing.weight_range', { k: hk }));
          next[hk] = w;
        }
        if (keys.reduce((s, hk) => s + next[hk], 0) !== 100) throw new BillingError('BAD_SETTING', srv('billing.health_weights_sum'));
        await tx.run(UP, [k, JSON.stringify(next), now]);
      } else if (k === 'lifecycle_texts' || k === 'lifecycle_texts_ckb') { // P4-S.3: نصوص معروفة المفاتيح، كل نص من 1 إلى 500 حرف، بلا HTML، ويُدمج مع الحالي؛ والكوردية مثلها (L.12.19)
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new BillingError('BAD_SETTING', srv('billing.lifecycle_texts_object'));
        const cur = (await getSettings(db, tx))[k], next: Rec = { ...cur };
        for (const [tk, tv] of Object.entries(v as Rec)) {
          if (!(tk in DEFAULTS[k])) throw new BillingError('BAD_SETTING', srv('billing.unknown_text', { k: tk }));
          const s = typeof tv === 'string' ? tv.trim() : '';
          if (!s || s.length > LIFECYCLE_MAX || /<\s*[a-zA-Z!/?]/.test(s) || /[\u0000-\u001f\u007f]/.test(s)) throw new BillingError('BAD_SETTING', srv('billing.text_len', { k: tk, max: LIFECYCLE_MAX }));
          next[tk] = s;
        }
        await tx.run(UP, [k, JSON.stringify(next), now]);
      } else if (k === 'trial_plan_code') {
        if (!(await tx.one('SELECT 1 FROM plans WHERE code=? AND active=1', [String(v)]))) throw new BillingError('BAD_SETTING', srv('billing.trial_plan_inactive'));
        await tx.run(UP, [k, JSON.stringify(String(v)), now]);
      } else await tx.run(UP, [k, JSON.stringify(String(v).slice(0, 10)), now]);
    }
    const s = await getSettings(db, tx);
    if (s.review_days_min > s.review_days_max || s.payout_days_min > s.payout_days_max) throw new BillingError('BAD_SETTING', srv('billing.min_over_max'));
  });
  return await getSettings(db);
}

// ---------- الباقات ----------
const planRow = (r?: any) => r && { ...r, active: !!r.active, visible: !!r.visible, internal: !!r.internal, trial_eligible: !!r.trial_eligible, features: jp(r.features, {}) };
const getPlan = async (db?: any, id?: any, tx?: any) => planRow(await (tx || clientOf(db)).one('SELECT * FROM plans WHERE id=?', [id]));
const getPlanByCode = async (db?: any, code?: any, tx?: any) => planRow(await (tx || clientOf(db)).one('SELECT * FROM plans WHERE code=?', [code]));
async function getPrice(db?: any, planId?: any, period?: any, tx?: any) {
  return (await (tx || clientOf(db)).one('SELECT price_iqd, version FROM plan_prices WHERE plan_id=? AND period=? AND active=1 ORDER BY version DESC LIMIT 1', [planId, period])) || null;
}
async function listPlans(db?: any, { visibleOnly = false, includeInternal = true }: any = {}) {
  const out = [];
  for (const p of (await clientOf(db).all('SELECT * FROM plans ORDER BY sort,created_at,id')).map(planRow)
    .filter((p?: any) => (!visibleOnly || (p.visible && p.active)) && (includeInternal || !p.internal))) {
    const prices: Rec = {};
    for (const k of Object.keys(PERIODS)) prices[k] = ((await getPrice(db, p.id, k)) || {}).price_iqd ?? null;
    out.push({ ...p, prices });
  }
  return out;
}
async function seedPlans(tx?: any, now?: any) {
  if ((await tx.one('SELECT COUNT(*) c FROM plans')).c) return;
  const all = Object.fromEntries(FEATURES.map((f?: any) => [f, true]));
  const mk = async (code?: any, name?: any, description?: any, o?: any) => {
    const id = crypto.randomUUID();
    await tx.run('INSERT INTO plans(id,code,name,description,active,visible,internal,sort,trial_eligible,max_branches,max_users,features,created_at) VALUES(?,?,?,?,1,?,?,?,?,?,?,?,?)',
      [id, code, name, description, o.visible ? 1 : 0, o.internal ? 1 : 0, o.sort, o.trial ? 1 : 0, o.branches, o.users, JSON.stringify(o.features), now]);
    for (const [period, price] of Object.entries(o.prices || {})) await tx.run('INSERT INTO plan_prices(plan_id,period,price_iqd,active,version,created_at) VALUES(?,?,?,1,1,?)', [id, period, price, now]);
  };
  await mk('trial', 'تجربة مجانية', 'كل الميزات خلال فترة التجربة', { visible: false, internal: true, sort: 0, trial: true, branches: 10, users: 20, features: all });
  await mk('partner', 'شريك تجريبي', 'اشتراك مجاني بلا انتهاء للشركاء الأوائل', { visible: false, internal: true, sort: 1, trial: false, branches: null, users: null, features: all });
  await mk('basic', 'الأساسية', 'مخزون وبيع وامتثال شرعي وتقارير أساسية', { visible: true, sort: 10, trial: true, branches: 1, users: 3, features: { customers: true }, prices: { month: 25000, quarter: 70000, year: 250000 } });
  await mk('pro', 'الاحترافية', 'الأساسية + ورشة وموردون وتحليلات وأمانات', { visible: true, sort: 20, trial: true, branches: 3, users: 10, features: { customers: true, workshop: true, suppliers: true, analytics: true, amanat: true }, prices: { month: 50000, quarter: 140000, year: 500000 } });
  await mk('advanced', 'المتقدمة', 'الاحترافية + واجهة API وفروع أكثر', { visible: true, sort: 30, trial: true, branches: 10, users: 50, features: all, prices: { month: 100000, quarter: 280000, year: 1000000 } });
}

// ---------- الاشتراك ----------
const subRow = (r?: any) => r ? { ...r, price_snapshot: jp(r.price_snapshot, {}), suspended: !!r.suspended, cancel_at_period_end: !!r.cancel_at_period_end } : null;
const getSubscription = async (db?: any, store?: any, tx?: any) => subRow(await (tx || clientOf(db)).one('SELECT * FROM subscriptions WHERE store_id=?', [store]));
// M1.2b-3b PR 5 (القرار 23، L2/L3): كل كتابة على اشتراك متجر أو أحداثه تجري تحت قفل صف ذلك المتجر. بلا tx: معاملة جذرية أول
// عبارة فيها القفل (withStoreTx). مع tx: نقطة حفظ في معاملة المستدعي بشرط أن تكون قد قفلت المتجر نفسه، وإلا ترمي قبل أي عبارة
// (3b PR 12: الفحص الذي اشترطه إقرار انحرافات PR 5؛ كل المستدعين يقفلون، وcreateStore يقفل صف متجره الجديد بعد إدراجه).
const storeTx = (db?: any, store?: any, tx?: any, fn?: any) => withStoreTx(db, store, tx || null, fn);
async function logEvent(db?: any, store?: any, type?: any, actor?: any, reason?: any, before?: any, after?: any, now?: any, tx?: any): Promise<any> {
  if (!tx) return withStoreTx(db, store, null, (t?: any) => logEvent(db, store, type, actor, reason, before, after, now, t));
  await tx.run('INSERT INTO subscription_events(store_id,t,type,actor,reason,before,after) VALUES(?,?,?,?,?,?,?)',
    [store, now, type, actor || 'system', reason || '', before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null]);
}
const brief = (s?: any) => s && { plan_id: s.plan_id, kind: s.kind, period: s.period, trial_ends_at: s.trial_ends_at, period_start: s.period_start, period_end: s.period_end, grace_ends_at: s.grace_ends_at,
  suspended: !!s.suspended, cancel_at_period_end: !!s.cancel_at_period_end, pending_plan_id: s.pending_plan_id, pending_period: s.pending_period };
const need = (cond?: any, code?: any, msg?: any, status: any = 400, details?: any) => { if (!cond) throw new BillingError(code, msg, status, details); };
const needReason = (r?: any) => need(String(r || '').trim().length >= 3, 'REASON_REQUIRED', srv('billing.reason_required'));

// اشتراك المتاجر القديمة/المُدخلة مباشرة: شريك مجاني بلا انتهاء كي لا يُقفل عملاء حاليون
// 3b PR 5 (31-د): يُستدعى على مسارات القراءة (لكل طلب)، فالقراءة بلا قفل. الإدراج النادر عند الغياب تحت قفل المتجر وبـ ON CONFLICT
// DO NOTHING، فطلبان متوازيان لمتجر بلا اشتراك يُدرجان صفاً واحداً، والحدث partner.assigned يُسجَّل فقط لمن أدرج فعلاً.
async function ensureSubscription(db?: any, store?: any, now: any = Date.now(), tx?: any) {
  const s = await getSubscription(db, store, tx);
  if (s) return s;
  const plan = await getPlanByCode(db, 'partner', tx); need(plan, 'NO_PLAN', srv('billing.partner_plan_missing'), 500);
  const add = async (t?: any) => {
    const r = await t.run("INSERT INTO subscriptions(store_id,plan_id,kind,started_at,last_status,updated_at) VALUES(?,?,'partner',?,'active',?) ON CONFLICT(store_id) DO NOTHING", [store, plan.id, now, now]);
    if (Number(r.changes) === 1) await logEvent(db, store, 'partner.assigned', 'system', 'متجر قائم قبل نظام الاشتراكات', null, null, now, t);
  };
  if (tx) await add(tx); else await withStoreTx(db, store, null, add);
  return await getSubscription(db, store, tx);
}
async function startTrial(db?: any, store?: any, { now = Date.now(), days, actor = 'system', tx }: any = {}) {
  return storeTx(db, store, tx, async (t?: any) => {
    need(!(await getSubscription(db, store, t)), 'EXISTS', srv('billing.subscription_exists'), 409);
    const S = await getSettings(db, t), plan = await getPlanByCode(db, S.trial_plan_code, t); need(plan, 'NO_PLAN', srv('billing.trial_plan_missing'), 500);
    const d = days == null ? S.trial_days : days; need(Number.isInteger(d) && d >= 0 && d <= 365, 'BAD_DAYS', srv('billing.trial_days_invalid'));
    await t.run("INSERT INTO subscriptions(store_id,plan_id,kind,started_at,trial_ends_at,last_status,updated_at) VALUES(?,?,'trial',?,?,'trial',?)", [store, plan.id, now, now + d * DAY, now]);
    await logEvent(db, store, 'trial.started', actor, `${d} يوماً`, null, brief(await getSubscription(db, store, t)), now, t);
    return await getSubscription(db, store, t);
  });
}

// ---------- حساب الحالة (دالة نقية) ----------
function computeStatus(sub?: any, S?: any, now: any = Date.now()) {
  const left = (end?: any) => Math.max(0, Math.ceil((end - now) / DAY));
  const lapsed = (since?: any) => ({ status: now - since > S.readonly_retention_days * DAY ? 'expired' : 'readonly', can_write: false, readonly_since: since, access_ends_at: since, days_left: 0 });
  if (!sub) return { status: 'none', can_write: false, readonly_since: null, access_ends_at: null, days_left: 0 };
  if (sub.suspended) return { status: 'suspended', can_write: false, readonly_since: sub.suspended_at || now, access_ends_at: null, days_left: 0 };
  if (sub.kind === 'partner') return { status: 'active', can_write: true, readonly_since: null, access_ends_at: null, days_left: null };
  if (sub.kind === 'trial') return now < sub.trial_ends_at ? { status: 'trial', can_write: true, readonly_since: null, access_ends_at: sub.trial_ends_at, days_left: left(sub.trial_ends_at) } : lapsed(sub.trial_ends_at);
  if (now < sub.period_end) return { status: sub.cancel_at_period_end ? 'cancelled_pending' : 'active', can_write: true, readonly_since: null, access_ends_at: sub.period_end, days_left: left(sub.period_end) };
  if (!sub.cancel_at_period_end && now < sub.grace_ends_at) return { status: 'grace', can_write: true, readonly_since: null, access_ends_at: sub.grace_ends_at, days_left: left(sub.grace_ends_at) };
  return lapsed(sub.cancel_at_period_end ? sub.period_end : sub.grace_ends_at);
}

// ---------- الاستخدام والحدود ----------
const usage = async (db?: any, store?: any, tx?: any) => ({
  branches: (await (tx || clientOf(db)).one('SELECT COUNT(*) c FROM branches WHERE store_id=? AND active=1', [store])).c,
  users: (await (tx || clientOf(db)).one('SELECT COUNT(*) c FROM users WHERE store_id=? AND active=1', [store])).c,
});
async function checkLimits(db?: any, store?: any, plan?: any, tx?: any) {
  const u = await usage(db, store, tx), v = [];
  if (plan.max_branches != null && u.branches > plan.max_branches) v.push({ what: 'branches', have: u.branches, max: plan.max_branches });
  if (plan.max_users != null && u.users > plan.max_users) v.push({ what: 'users', have: u.users, max: plan.max_users });
  return v;
}
const LIMIT_MSG: Rec = { branches: 'الفروع', users: 'المستخدمين' };
const limitsError = (v?: any) => new BillingError('LIMITS_EXCEEDED', srv('billing.limits_exceeded', { over: v.map((x?: any) => String(srv('billing.limit_line', { what: LIMIT_MSG[x.what], have: x.have, max: x.max }))).join('، ') }), 409, v);

async function purchasable(db?: any, planId?: any, tx?: any) {
  const plan = await getPlan(db, planId, tx); need(plan && plan.active && !plan.internal, 'BAD_PLAN', srv('billing.plan_unavailable'));
  return plan;
}

// ---------- التفعيل والتجديد ----------
async function activate(db?: any, store?: any, { planId, period, now = Date.now(), actor = 'system', reason = '', via = 'manual', force = false, tx }: any = {}) {
  return storeTx(db, store, tx, async (t?: any) => {
    const S = await getSettings(db, t), sub = await ensureSubscription(db, store, now, t);
    const early = sub.kind === 'paid' && sub.period_end > now && !sub.suspended;
    const pid = planId || (sub.pending_plan_id && !early ? sub.pending_plan_id : sub.plan_id), per = period || (sub.pending_period && !early ? sub.pending_period : sub.period) || 'month';
    need(PERIODS[per], 'BAD_PERIOD', srv('billing.period_invalid'));
    const plan = await purchasable(db, pid, t), price = await getPrice(db, plan.id, per, t);
    need(price, 'NO_PRICE', srv('billing.no_price'));
    if (early && !force) {
      need(sub.plan_id === plan.id, 'USE_UPGRADE_OR_SCHEDULE', srv('billing.use_upgrade_or_schedule'));
      need(!sub.pending_plan_id, 'PENDING_CHANGE', srv('billing.pending_change'), 409);
    }
    const fit = await checkLimits(db, store, plan, t); if (fit.length) throw limitsError(fit);
    const start = early ? sub.period_end : now, end = addMonths(start, PERIODS[per]), grace = end + S.grace_days * DAY, before = brief(sub);
    need(Number.isSafeInteger(grace), 'BAD_DATE', srv('common.total_over_limit')); // M1.2b-H1b: سقف تقني على BIGINT (التجديد المبكر يبدأ من period_end الذي قد يكون بعيداً جداً؛ وNaN خارج مدى Date يُرفض أيضاً)
    const snap = { plan_code: plan.code, period: per, price_iqd: price.price_iqd, version: price.version, via };
    await t.run("UPDATE subscriptions SET plan_id=?,kind='paid',period=?,price_snapshot=?,period_start=?,period_end=?,grace_ends_at=?,cancel_at_period_end=0,cancel_reason=NULL,cancel_note=NULL,cancel_requested_at=NULL,pending_plan_id=NULL,pending_period=NULL,updated_at=? WHERE store_id=?",
      [plan.id, per, JSON.stringify(snap), start, end, grace, now, store]);
    const after = await getSubscription(db, store, t);
    await logEvent(db, store, sub.kind === 'paid' ? (early ? 'renewed.early' : 'renewed') : 'activated', actor, reason || `${plan.code}/${per}`, before, brief(after), now, t);
    return after;
  });
}

// ---------- أدوات المدير: تمديد وتعديل ----------
async function extend(db?: any, store?: any, { days, until, now = Date.now(), actor = 'admin', reason, tx: parent }: any = {}) {
  needReason(reason);
  return storeTx(db, store, parent, async (tx?: any) => {
    const S = await getSettings(db, tx), sub = await ensureSubscription(db, store, now, tx); need(sub.kind !== 'partner', 'NOT_EXTENDABLE', srv('billing.partner_not_extendable'));
    need((days != null) !== (until != null), 'BAD_ARGS', srv('billing.days_or_date'));
    if (days != null) need(Number.isInteger(days) && days >= 1 && days <= 3650, 'BAD_DAYS', srv('billing.days_1_3650'));
    if (until != null) need(Number.isSafeInteger(until) && until > now, 'BAD_DATE', srv('billing.date_future'));
    const before = brief(sub);
    if (sub.kind === 'trial') {
      const t = until != null ? until : Math.max(sub.trial_ends_at, now) + days * DAY;
      need(Number.isSafeInteger(t), 'BAD_DATE', srv('common.total_over_limit')); // M1.2b-H1b: سقف تقني على BIGINT (trial_ends_at آمن، وإضافة الأيام قد تتجاوزه)
      await tx.run('UPDATE subscriptions SET trial_ends_at=?,updated_at=? WHERE store_id=?', [t, now, store]);
    } else {
      const e = until != null ? until : Math.max(sub.period_end, now) + days * DAY, g = e + S.grace_days * DAY;
      need(Number.isSafeInteger(g), 'BAD_DATE', srv('common.total_over_limit')); // M1.2b-H1b: سقف تقني على BIGINT (until آمن لكن until + أيام السماح قد لا يكون)
      await tx.run('UPDATE subscriptions SET period_end=?,grace_ends_at=?,updated_at=? WHERE store_id=?', [e, g, now, store]);
    }
    const after = await getSubscription(db, store, tx); await logEvent(db, store, 'admin.extended', actor, reason, before, brief(after), now, tx); return after;
  });
}
async function setTrialDays(db?: any, store?: any, days?: any, { now = Date.now(), actor = 'admin', reason, tx: parent }: any = {}) {
  needReason(reason); need(Number.isInteger(days) && days >= 0 && days <= 365, 'BAD_DAYS', srv('billing.trial_days_0_365'));
  return storeTx(db, store, parent, async (tx?: any) => {
    const sub = await ensureSubscription(db, store, now, tx); need(sub.kind === 'trial', 'NOT_TRIAL', srv('billing.not_trial')); const before = brief(sub);
    await tx.run('UPDATE subscriptions SET trial_ends_at=?,updated_at=? WHERE store_id=?', [sub.started_at + days * DAY, now, store]);
    const after = await getSubscription(db, store, tx); await logEvent(db, store, 'admin.trial_changed', actor, reason, before, brief(after), now, tx); return after;
  });
}
async function changePlan(db?: any, store?: any, planId?: any, { now = Date.now(), actor = 'admin', reason, force = false, tx: parent }: any = {}) {
  needReason(reason);
  return storeTx(db, store, parent, async (tx?: any) => {
    const sub = await ensureSubscription(db, store, now, tx), plan = await getPlan(db, planId, tx); need(plan && plan.active, 'BAD_PLAN', srv('billing.plan_inactive'));
    if (!force) { const fit = await checkLimits(db, store, plan, tx); if (fit.length) throw limitsError(fit); }
    const before = brief(sub);
    let snap = sub.price_snapshot; const price = sub.period ? await getPrice(db, plan.id, sub.period, tx) : null;
    if (sub.kind === 'paid' && price) snap = { plan_code: plan.code, period: sub.period, price_iqd: price.price_iqd, version: price.version, via: 'admin' };
    await tx.run('UPDATE subscriptions SET plan_id=?,price_snapshot=?,pending_plan_id=NULL,pending_period=NULL,updated_at=? WHERE store_id=?', [plan.id, JSON.stringify(snap), now, store]);
    const after = await getSubscription(db, store, tx); await logEvent(db, store, 'admin.plan_changed', actor, reason, before, brief(after), now, tx); return after;
  });
}
async function setSuspended(db?: any, store?: any, on?: any, { now = Date.now(), actor = 'admin', reason, tx: parent }: any = {}) {
  needReason(reason);
  return storeTx(db, store, parent, async (tx?: any) => {
    const sub = await ensureSubscription(db, store, now, tx); const before = brief(sub);
    await tx.run('UPDATE subscriptions SET suspended=?,suspended_at=?,suspended_reason=?,updated_at=? WHERE store_id=?', [on ? 1 : 0, on ? now : null, on ? reason : null, now, store]);
    const after = await getSubscription(db, store, tx); await logEvent(db, store, on ? 'admin.suspended' : 'admin.unsuspended', actor, reason, before, brief(after), now, tx); return after;
  });
}

// ---------- الإلغاء ----------
async function requestCancel(db?: any, store?: any, { reason, note = '', now = Date.now(), actor = 'owner', tx }: any = {}) {
  need(String(reason || '').trim().length >= 2, 'REASON_REQUIRED', srv('billing.cancel_reason'));
  return storeTx(db, store, tx, async (t?: any) => {
    const S = await getSettings(db, t), sub = await ensureSubscription(db, store, now, t), st = computeStatus(sub, S, now);
    assertCan(capabilities(sub, st, now), 'cancel', BillingError); // P3-S.1، ود2 (موافقة المالك الصريحة 2026-12-25): لا إلغاء في السماح
    const before = brief(sub);
    await t.run('UPDATE subscriptions SET cancel_at_period_end=1,cancel_reason=?,cancel_note=?,cancel_requested_at=?,pending_plan_id=NULL,pending_period=NULL,updated_at=? WHERE store_id=?', [String(reason).slice(0, 80), String(note).slice(0, 500), now, now, store]);
    const after = await getSubscription(db, store, t); await logEvent(db, store, 'cancel.requested', actor, reason, before, brief(after), now, t); return after;
  });
}
async function undoCancel(db?: any, store?: any, { now = Date.now(), actor = 'owner' }: any = {}) {
  return withStoreTx(db, store, null, async (tx?: any) => {
    const S = await getSettings(db, tx), sub = await ensureSubscription(db, store, now, tx);
    assertCan(capabilities(sub, computeStatus(sub, S, now), now), 'undo_cancel', BillingError); // P3-S.1
    const before = brief(sub);
    await tx.run('UPDATE subscriptions SET cancel_at_period_end=0,cancel_reason=NULL,cancel_note=NULL,cancel_requested_at=NULL,updated_at=? WHERE store_id=?', [now, store]);
    const after = await getSubscription(db, store, tx); await logEvent(db, store, 'cancel.undone', actor, '', before, brief(after), now, tx); return after;
  });
}

// ---------- الترقية والتخفيض ----------
// تناسب الترقية: (فرق اليوم × الأيام المتبقية) ÷ أيام المدة، يُقرَّب إلى أقرب 1 IQD والنصف لأعلى، بأعداد صحيحة فقط
const proratedHalfUp = (diffIqd?: any, remainingDays?: any, periodDays?: any) => {
  const d = BigInt(periodDays);
  return Number((2n * BigInt(diffIqd * remainingDays) + d) / (2n * d));
};
async function quoteUpgrade(db?: any, store?: any, planId?: any, now: any = Date.now(), tx?: any) {
  const S = await getSettings(db, tx), sub = await ensureSubscription(db, store, now, tx), st = computeStatus(sub, S, now);
  assertCan(capabilities(sub, st, now), 'upgrade', BillingError); // P3-S.1
  need(sub.plan_id !== planId, 'SAME_PLAN', srv('billing.same_plan'));
  const plan = await purchasable(db, planId, tx), price = await getPrice(db, plan.id, sub.period, tx); need(price, 'NO_PRICE', srv('billing.no_price_target'));
  const cur = sub.price_snapshot.price_iqd; need(price.price_iqd > cur, 'NOT_AN_UPGRADE', srv('billing.not_an_upgrade'));
  const days = PERIOD_DAYS[sub.period], remaining = Math.ceil((sub.period_end - now) / DAY);
  const diff = price.price_iqd - cur;
  need(Number.isSafeInteger(diff * remaining), 'BAD_DATE', srv('common.total_over_limit')); // M1.2b-H1b: سقف تقني على BIGINT (payment_orders.amount_iqd). الفرق×الأيام المتبقية يسبق BigInt (غير آمن = غير دقيق) والمبلغ ≤ ذلك الجداء؛ انتهاء الاشتراك بعد زمن بعيد جداً (extend until) يجعله كذلك
  const amount = proratedHalfUp(diff, remaining, days);
  return { amount_iqd: Math.max(0, amount), remaining_days: remaining, period: sub.period, from: { plan_id: sub.plan_id, price_iqd: cur }, to: { plan_id: plan.id, price_iqd: price.price_iqd, code: plan.code }, daily_diff: (price.price_iqd - cur) / days, effective: 'now', period_end: sub.period_end };
}
async function applyUpgrade(db?: any, store?: any, planId?: any, { now = Date.now(), actor = 'system', via = 'manual', tx }: any = {}) {
  return storeTx(db, store, tx, async (t?: any) => {
    const q = await quoteUpgrade(db, store, planId, now, t), sub = await getSubscription(db, store, t), plan = await getPlan(db, planId, t), before = brief(sub);
    const price = await getPrice(db, plan.id, sub.period, t), snap = { plan_code: plan.code, period: sub.period, price_iqd: price.price_iqd, version: price.version, via, upgraded_from: sub.plan_id, prorated_iqd: q.amount_iqd };
    await t.run('UPDATE subscriptions SET plan_id=?,price_snapshot=?,pending_plan_id=NULL,pending_period=NULL,updated_at=? WHERE store_id=?', [plan.id, JSON.stringify(snap), now, store]);
    const after = await getSubscription(db, store, t); await logEvent(db, store, 'upgraded', actor, `${q.amount_iqd} IQD`, before, brief(after), now, t); return { subscription: after, quote: q };
  });
}
async function scheduleChange(db?: any, store?: any, { planId, period, now = Date.now(), actor = 'owner' }: any = {}) {
  return withStoreTx(db, store, null, async (tx?: any) => {
    const S = await getSettings(db, tx), sub = await ensureSubscription(db, store, now, tx), st = computeStatus(sub, S, now);
    assertCan(capabilities(sub, st, now), 'schedule', BillingError); // P3-S.1
    const plan = await purchasable(db, planId, tx), per = period || sub.period; need(PERIODS[per], 'BAD_PERIOD', srv('billing.period_invalid')); need(await getPrice(db, plan.id, per, tx), 'NO_PRICE', srv('billing.no_price_period'));
    need(plan.id !== sub.plan_id || per !== sub.period, 'SAME_PLAN', srv('billing.no_change'));
    const fit = await checkLimits(db, store, plan, tx); if (fit.length) throw limitsError(fit);
    const before = brief(sub); await tx.run('UPDATE subscriptions SET pending_plan_id=?,pending_period=?,cancel_at_period_end=0,cancel_reason=NULL,updated_at=? WHERE store_id=?', [plan.id, per, now, store]);
    const after = await getSubscription(db, store, tx); await logEvent(db, store, 'change.scheduled', actor, `${plan.code}/${per}`, before, brief(after), now, tx); return after;
  });
}
async function cancelScheduled(db?: any, store?: any, { now = Date.now(), actor = 'owner' }: any = {}) {
  return withStoreTx(db, store, null, async (tx?: any) => {
    const S = await getSettings(db, tx), sub = await ensureSubscription(db, store, now, tx);
    assertCan(capabilities(sub, computeStatus(sub, S, now), now), 'cancel_schedule', BillingError); const before = brief(sub); // P3-S.1
    await tx.run('UPDATE subscriptions SET pending_plan_id=NULL,pending_period=NULL,updated_at=? WHERE store_id=?', [now, store]);
    const after = await getSubscription(db, store, tx); await logEvent(db, store, 'change.unscheduled', actor, '', before, brief(after), now, tx); return after;
  });
}

// الإلغاء الفوري (قرار إداري، مثلاً بعد استرداد كامل): قراءة فقط من الآن
async function cancelNow(db?: any, store?: any, { reason, actor = 'admin', now = Date.now(), tx }: any = {}) {
  needReason(reason);
  return storeTx(db, store, tx, async (t?: any) => {
    const sub = await ensureSubscription(db, store, now, t); need(sub.kind === 'paid', 'NOT_PAID', srv('billing.not_paid')); const before = brief(sub);
    await t.run('UPDATE subscriptions SET cancel_at_period_end=1,cancel_reason=?,cancel_requested_at=?,period_end=?,grace_ends_at=?,pending_plan_id=NULL,pending_period=NULL,updated_at=? WHERE store_id=?', [String(reason).slice(0, 80), now, Math.min(sub.period_end, now), Math.min(sub.grace_ends_at || now, now), now, store]);
    const after = await getSubscription(db, store, t); await logEvent(db, store, 'cancel.now', actor, reason, before, brief(after), now, t); return after;
  });
}
// تشغيل تجريبي: يطبّق نفس التحقق الحقيقي ثم يتراجع عن كل شيء
class DryRun extends Error { declare value: any; constructor(v?: any) { super('dry-run'); this.value = v; } }
async function preview(db?: any, fn?: any, tx?: any) {
  try { await withTx(db, tx, async (t?: any) => { throw new DryRun(await fn(t)); }); }
  catch (e) { if (e instanceof DryRun) return e.value; throw e; }
  return undefined;
}

// ---------- التصريح الموقّع ----------
const b64 = (o?: any) => Buffer.from(JSON.stringify(o)).toString('base64url');
async function entitlement(db?: any, store?: any, now: any = Date.now(), tx?: any) {
  const S = await getSettings(db, tx), sub = await ensureSubscription(db, store, now, tx), st = computeStatus(sub, S, now), plan = await getPlan(db, sub.plan_id, tx);
  return {
    store_id: store, status: st.status, kind: sub.kind, can_write: st.can_write, readonly_since: st.readonly_since, access_ends_at: st.access_ends_at, days_left: st.days_left,
    plan: plan && { id: plan.id, code: plan.code, name: plan.name }, features: Object.fromEntries(FEATURES.map((f?: any) => [f, !!(plan && plan.features[f])])),
    limits: { max_branches: plan ? plan.max_branches : 0, max_users: plan ? plan.max_users : 0 }, period: sub.period, trial_ends_at: sub.trial_ends_at, period_start: sub.period_start, period_end: sub.period_end,
    grace_ends_at: sub.grace_ends_at, cancel_at_period_end: sub.cancel_at_period_end, suspended: sub.suspended,
    pending: sub.pending_plan_id ? { plan_id: sub.pending_plan_id, period: sub.pending_period } : null, server_time: now, issued_at: now, valid_until: now + S.entitlement_ttl_days * DAY,
  };
}
// M1.5.7 (SEC-1): يوقَّع بمفتاح entitlement المشتق، وkid حقل في الجسم الموقَّع، فيبقى شكل body.mac. ومنذ P8a.4 يُرفض الرمز بلا kid
// (كان يُقبل بالاشتقاق القديم، السر مع '|entitlement'، حتى valid_until)؛ والجهاز يأخذ رمزاً جديداً من /state عند أول مزامنة.
const signEntitlement = (ent?: any) => { const { kid, key } = keys.current('entitlement'), body = b64({ ...ent, kid }); return body + '.' + keys.mac(key, body); };
function verifyEntitlement(token?: any, now: any = Date.now()) {
  const [body, mac] = String(token || '').split('.'); if (!body || !mac) return null;
  const e = keys.jsonOf(body); if (!e) return null;
  const key = keys.forVerify('entitlement', e.kid); if (!key || !keys.macOk(key, body, mac)) return null; // P8a.4: لا رمز بلا kid
  return e.valid_until > now ? e : null;
}

// ---------- الفرض في الخادم ----------
const WRITE_ALLOW = ['/auth/', '/subscription', '/payments', '/refunds', '/legal', '/messages', '/assistant', '/sync/push'];
const ROUTE_FEATURES: [RegExp, string[]][] = [[/^\/analytics/, ['analytics']], [/^\/assistant/, ['analytics']], [/^\/apikeys/, ['api']], [/^\/ops\/overview/, ['workshop', 'suppliers']], [/^\/customers\//, ['customers']]];
const OP_FEATURES: [RegExp, string][] = [[/^workshop\.|^workorder\./, 'workshop'], [/^supplier\.|^po\./, 'suppliers'], [/^amanah\./, 'amanat'], [/^customer\./, 'customers']];
const RO_MSG = srv('billing.readonly'); // L.11: النص في lib/i18n/srv-ar.ts
const featOn = (ent?: any, list?: any) => list.some((f?: any) => ent.features[f]);

async function guardRoute(db?: any, store?: any, method?: any, path?: any, now: any = Date.now()) {
  const ent = await entitlement(db, store, now);
  const feat = ROUTE_FEATURES.find(([re]: any) => re.test(path));
  if (feat && !featOn(ent, feat[1])) return keyedResult({ status: 403, code: 'FEATURE_LOCKED', message: srv('billing.feature_locked_upgrade') });
  if (method !== 'GET' && !ent.can_write && !WRITE_ALLOW.some((p?: any) => path.startsWith(p))) return keyedResult({ status: 402, code: 'SUBSCRIPTION_READONLY', message: RO_MSG });
  return null;
}
async function guardOp(db?: any, store?: any, op?: any, t?: any, now: any = Date.now(), tx?: any) {
  const S = await getSettings(db, tx), ent = await entitlement(db, store, now, tx);
  if (!ent.can_write) {
    const ok = ent.readonly_since != null && t <= ent.readonly_since + 5 * MIN && now - t <= S.max_offline_days * DAY;
    if (!ok) return keyedResult({ code: 'SUBSCRIPTION_READONLY', message: RO_MSG });
  }
  const f = OP_FEATURES.find(([re]: any) => re.test(op.type));
  if (f && !ent.features[f[1]]) return keyedResult({ code: 'FEATURE_LOCKED', message: srv('billing.feature_locked') });
  if (op.type === 'branch.set') {
    const p = op.payload || {}, ex = await (tx || clientOf(db)).one('SELECT active FROM branches WHERE store_id=? AND id=?', [store, String(p.id || '').trim()]);
    if ((!ex || !ex.active) && p.active !== false && ent.limits.max_branches != null && (await usage(db, store, tx)).branches >= ent.limits.max_branches)
      return keyedResult({ code: 'LIMIT_BRANCHES', message: srv('billing.limit_branches', { max: ent.limits.max_branches }) });
  }
  return null;
}
async function assertCanAddUser(db?: any, store?: any, now: any = Date.now(), tx?: any) { // tx (3b PR 7، R3): الفحص داخل معاملة الإدراج المقفلة
  const ent = await entitlement(db, store, now, tx);
  if (ent.limits.max_users != null && (await usage(db, store, tx)).users >= ent.limits.max_users) throw new BillingError('LIMIT_USERS', srv('billing.limit_users', { max: ent.limits.max_users }), 403);
}

// ---------- المهمة الدورية ----------
// 3b PR 5 (L4): لا معاملة حول الحلقة؛ معاملة مقفلة لكل متجر تغيّرت حالته: قفل ثم إعادة قراءة الاشتراك (قد يكون تغيّر منذ القراءة الأولى)
// ثم تحديث محروس بالحالة المقروءة (31-ب)؛ الصفر يعني أن غيره سجّل الانتقال، فلا حدث ثانٍ. COALESCE لأن last_status عمود يقبل NULL.
async function tick(db?: any, now: any = Date.now()) {
  const S = await getSettings(db), out = [];
  for (const sub0 of (await cross(clientOf(db), 'all', 'dhahab_subscriptions_all', [], 'SELECT * FROM subscriptions', [])).map(subRow)) { // 4.8b: عابرة
    if (computeStatus(sub0, S, now).status === sub0.last_status) continue;
    const moved = await withStoreTx(db, sub0.store_id, null, async (tx?: any) => {
      const sub = await getSubscription(db, sub0.store_id, tx); if (!sub) return null;
      const st = computeStatus(sub, S, now); if (st.status === sub.last_status) return null;
      const up = await tx.run("UPDATE subscriptions SET last_status=? WHERE store_id=? AND COALESCE(last_status,'')=?", [st.status, sub.store_id, sub.last_status || '']);
      if (Number(up.changes) !== 1) return null;
      await logEvent(db, sub.store_id, 'status.' + st.status, 'system', '', { status: sub.last_status }, { status: st.status }, now, tx);
      return { store_id: sub.store_id, from: sub.last_status, to: st.status };
    });
    if (moved) out.push(moved);
  }
  return out;
}

// ---------- التهيئة ----------
async function bootstrap(db?: any, now: any = Date.now()) {
  await clientOf(db).tx(async (tx?: any) => {
    await seedPlans(tx, now);
    // الدفعة 4 PR 4.6 ((س1)): المتاجر القديمة بلا اشتراك تأخذ باقة الشريك في معاملة الإقلاع الواحدة نفسها، عابرةً للمتاجر (4.8)، بعبارتين
    // خاصتين بالإقلاع، لا عبر ensureSubscription ولا logEvent اللتين تعملان الآن في سياق متجرهما وحده (والمحوّل يرفض متجرين في معاملة).
    // 4.8b (شرط مراجعة 4.6): على PostgreSQL دالة DEFINER واحدة ضيقة تفعل ذلك كله، وعلى SQLite العبارات نفسها. مراجعة 4.8b: لا ينفّذها
    // دور التطبيق (42501)، فيُشغَّل الإقلاع على PostgreSQL باتصال الترحيلات، والدالة لا تعطي إلا متجراً أُنشئ قبل لحظة تطبيق الترحيل 0004.
    await crossDo(tx, 'dhahab_bootstrap_partners', [now], async () => {
      const ids = (await tx.all('SELECT id FROM stores WHERE id NOT IN (SELECT store_id FROM subscriptions) ORDER BY id')).map((r?: any) => r.id);
      if (!ids.length) return;
      const plan = await getPlanByCode(db, 'partner', tx); need(plan, 'NO_PLAN', srv('billing.partner_plan_missing'), 500);
      for (const id of ids) {
        const r = await tx.run("INSERT INTO subscriptions(store_id,kind,plan_id,started_at,updated_at,last_status) VALUES(?,'partner',?,?,?,'active') ON CONFLICT(store_id) DO NOTHING", [id, plan.id, now, now]);
        if (Number(r.changes) === 1) await tx.run("INSERT INTO subscription_events(store_id,type,actor,reason,t) VALUES(?,'partner.assigned','system',?,?)", [id, 'متجر قائم قبل نظام الاشتراكات', now]);
      }
    });
  });
}

// الدفعة 4 PR 4.6 ((س1)): الدوال المصدَّرة التي تعمل لمتجر (الوسيط الثاني) تعمل في سياقه، أياً كان المستدعي. الاستدعاءات الداخلية
// تبقى على الدوال غير الملفوفة فتعمل في سياق مستدعيها (tick مثلاً يضبطه لكل متجر بمعاملته المقفلة withStoreTx).
const inStore = (fn?: any) => (db?: any, store?: any, ...rest: any[]) => withStore(store, () => fn(db, store, ...rest));
// الأسماء المصدَّرة كما في billing.js: الملفوفة بـ inStore ثوابت محلية تُصدَّر بالاسم القديم، والنداءات الداخلية إلى الدوال نفسها
const getSubscriptionX = inStore(getSubscription), ensureSubscriptionX = inStore(ensureSubscription), startTrialX = inStore(startTrial), usageX = inStore(usage), checkLimitsX = inStore(checkLimits), activateX = inStore(activate), extendX = inStore(extend), setTrialDaysX = inStore(setTrialDays), changePlanX = inStore(changePlan), setSuspendedX = inStore(setSuspended), requestCancelX = inStore(requestCancel), undoCancelX = inStore(undoCancel), cancelNowX = inStore(cancelNow), quoteUpgradeX = inStore(quoteUpgrade), applyUpgradeX = inStore(applyUpgrade), scheduleChangeX = inStore(scheduleChange), cancelScheduledX = inStore(cancelScheduled), entitlementX = inStore(entitlement), guardRouteX = inStore(guardRoute), guardOpX = inStore(guardOp), assertCanAddUserX = inStore(assertCanAddUser), logEventX = inStore(logEvent);
export {
  BillingError, DAY, PERIODS, FEATURES, DEFAULTS, addMonths, getSettings, setSettings, getPlan, getPlanByCode, getPrice, listPlans, getSubscriptionX as getSubscription, ensureSubscriptionX as ensureSubscription, startTrialX as startTrial, computeStatus, usageX as usage, checkLimitsX as checkLimits, activateX as activate, extendX as extend, setTrialDaysX as setTrialDays, changePlanX as changePlan, setSuspendedX as setSuspended, requestCancelX as requestCancel, undoCancelX as undoCancel, cancelNowX as cancelNow, preview, quoteUpgradeX as quoteUpgrade, applyUpgradeX as applyUpgrade, scheduleChangeX as scheduleChange, cancelScheduledX as cancelScheduled, entitlementX as entitlement, signEntitlement, verifyEntitlement, guardRouteX as guardRoute, guardOpX as guardOp, assertCanAddUserX as assertCanAddUser, tick, bootstrap, setSecretProvider, getSecret, logEventX as logEvent,
};
