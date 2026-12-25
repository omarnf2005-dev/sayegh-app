// P5-S1.2 (docs/migration-plan.md «P5-S1: PR plan»؛ phase-5.md البند 1): اللقطة اليومية لكل متجر، بلا HTTP.
// الجدول store_daily_snapshots في 0006_daily_snapshots.sql وdb.js (P5-S1.1)، للمنصة وحدها: لا يقرؤه طلب متجر ولا يكتبه، والوصول كله
// بدوال DEFINER المسجّلة في CROSS_FUNCTIONS (والعبارة نفسها على SQLite).
//
// - takeDailySnapshots: rev 1 لكل متجر ليس له صف في يوم now بتوقيت بغداد (منذ P5-S2.1: UTC+3 بلا توقيت صيفي، يبدأ 21:00 UTC، لأن
//   المالك يقرأ لوحته بأيام بغداد؛ والوقت المخزّن UTC بالمللي ثانية كما هو)، بـ ON CONFLICT DO NOTHING،
//   فالتشغيل مرتين في اليوم، أو من نسختين معاً، لا يكتب صفاً ثانياً. ويوم فات (الخادم متوقف) يبقى فارغاً، لأن قيم اليوم ليست قيمه.
// - مساهمة MRR (موافقة المالك الصريحة 2026-12-25): للمدفوع في active وcancelled_pending وgrace، السعر مقسوماً على أشهر المدة مقرَّباً
//   نصفاً إلى أعلى بعدد صحيح؛ وصفر لغيرها. ومجموع grace وحده «معرّض للخسارة» (atRisk)، جزء من MRR لا يُضاف إليه. والسعر والمدة
//   والحالة تُحفظ كما هي، فيعاد الحساب للتاريخ كله إن تغيّرت القاعدة.
// - correctSnapshot: صف بـ rev التالي وسبب إلزامي، والحقول التي لم تُعطَ من آخر rev، ويُسجَّل في platform_audit. بلا مسار HTTP بعد.
import * as billing from './billing.ts';
import { subscriberRows } from './admin.ts';
import { clientOf } from '../db/client-of.ts';
import { cross, crossDo } from '../db/cross-store.ts';

type Rec = Record<string, any>;
export const MONTHS: Rec = { month: 1, quarter: 3, year: 12 };
export const MRR_STATES = new Set(['active', 'cancelled_pending', 'grace']);
export const REASON_MAX = 500;
const COLS = ['store_id', 'day', 'rev', 'status', 'plan_id', 'plan_code', 'kind', 'period', 'price_iqd', 'mrr_iqd', 'branches', 'users', 'last_activity', 'open_orders', 'taken_at', 'taken_by', 'reason'];
// ما يجوز للتصحيح أن يغيّره؛ والمفتاح والوقت والكاتب والسبب يكتبها التصحيح نفسه
export const CORRECTABLE = ['status', 'plan_id', 'plan_code', 'kind', 'period', 'price_iqd', 'mrr_iqd', 'branches', 'users', 'last_activity', 'open_orders'];
const INTS = new Set(['price_iqd', 'mrr_iqd', 'branches', 'users', 'last_activity', 'open_orders']);
const NULLABLE = new Set(['plan_id', 'plan_code', 'kind', 'period', 'price_iqd', 'last_activity']);
const STATES = new Set(['none', 'trial', 'active', 'cancelled_pending', 'grace', 'readonly', 'expired', 'suspended']);

const err = (code: string, message: string, status = 400) => new billing.BillingError(code, message, status);
const need = (c: unknown, code: string, message: string, status = 400) => { if (!c) throw err(code, message, status); };

const BAGHDAD = 3 * 3600e3; // P5-S2.1 (قرار المنسّق التقني بتفويض المالك العام): يوم بغداد كيوم حد الترويجية في messages.ts
/** يوم now بتوقيت بغداد، نصاً YYYY-MM-DD. */
export const dayOf = (now: number) => new Date(now + BAGHDAD).toISOString().slice(0, 10);

/** مساهمة الاشتراك في الدخل الشهري المتكرر، عدداً صحيحاً من الدنانير. */
export function mrrOf(status: string, kind: string | null, period: string | null, price: number | null): number {
  const d = MONTHS[period as string];
  if (kind !== 'paid' || !MRR_STATES.has(status) || !d || !Number.isSafeInteger(price) || (price as number) < 0) return 0;
  return Math.floor((2 * (price as number) + d) / (2 * d));
}

async function insert(c: any, row: Rec): Promise<number> {
  const vals = COLS.map((k) => row[k] ?? null);
  const r: any = await crossDo(c, 'dhahab_snap_insert', vals, async () =>
    c.run('INSERT INTO store_daily_snapshots(store_id,day,rev,status,plan_id,plan_code,kind,period,price_iqd,mrr_iqd,branches,users,last_activity,open_orders,taken_at,taken_by,reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING', vals));
  return Array.isArray(r) ? Number(r[0]?.n ?? 0) : Number(r.changes);
}

/** المهمة اليومية: rev 1 لكل متجر بلا صف في يوم now (بغداد). تعيد اليوم وعدد ما كُتب. */
export async function takeDailySnapshots(db: any, now: number = Date.now()) {
  const c = clientOf(db), day = dayOf(now);
  const taken = new Set((await cross(c, 'all', 'dhahab_snap_taken', [day], 'SELECT DISTINCT store_id FROM store_daily_snapshots WHERE day=? ORDER BY store_id', [day])).map((r: Rec) => r.store_id));
  const subs = new Map(((await cross(c, 'all', 'dhahab_subscriptions_all', [], 'SELECT * FROM subscriptions', [])) as Rec[]).map((s) => [s.store_id, s]));
  const extra = new Map(((await cross(c, 'all', 'dhahab_snap_extra', [], "SELECT s.id store_id, sub.price_snapshot, (SELECT COUNT(*) FROM payment_orders o WHERE o.store_id=s.id AND o.status IN ('pending','submitted')) open_orders FROM stores s LEFT JOIN subscriptions sub ON sub.store_id=s.id ORDER BY s.id", [])) as Rec[]).map((r) => [r.store_id, r]));
  let wrote = 0;
  for (const r of await subscriberRows(db, now)) {
    if (taken.has(r.store_id)) continue;
    const sub: Rec = subs.get(r.store_id) || {}, x: Rec = extra.get(r.store_id) || {};
    let snap: Rec = {}; try { snap = JSON.parse(x.price_snapshot || '{}') || {}; } catch { /* لقطة سعر تالفة: بلا سعر */ }
    const price = Number.isSafeInteger(snap.price_iqd) && snap.price_iqd >= 0 ? snap.price_iqd : null;
    // بلا صف اشتراك: none (subscriberRows يمرّر صف LEFT JOIN الفارغ إلى computeStatus، فيقرؤه منتهياً)
    const status = subs.has(r.store_id) && STATES.has(r.status) ? r.status : 'none', kind = sub.kind ?? null, period = sub.period ?? null;
    wrote += await insert(c, {
      store_id: r.store_id, day, rev: 1, status, plan_id: sub.plan_id ?? null, plan_code: r.plan_code ?? null, kind, period,
      price_iqd: price, mrr_iqd: mrrOf(status, kind, period, price), branches: r.branches, users: r.users, last_activity: r.last_activity ?? null,
      open_orders: Number(x.open_orders || 0), taken_at: now, taken_by: 'system', reason: '',
    });
  }
  return { day, wrote };
}

/** اليوم كما هو: آخر rev لكل متجر. */
export async function snapshotsFor(db: any, day: string): Promise<Rec[]> {
  return cross(clientOf(db), 'all', 'dhahab_snap_day', [day], 'SELECT x.* FROM store_daily_snapshots x WHERE x.day=? AND x.rev=(SELECT MAX(y.rev) FROM store_daily_snapshots y WHERE y.store_id=x.store_id AND y.day=x.day) ORDER BY x.store_id', [day]);
}

/** مجاميع اليوم: MRR وARR، و«معرّض للخسارة» (مساهمة grace، جزء من MRR). */
export function totals(rows: Rec[]) {
  let mrr = 0, atRisk = 0;
  for (const r of rows) { const m = Number(r.mrr_iqd) || 0; mrr += m; if (r.status === 'grace') atRisk += m; }
  return { mrr, arr: mrr * 12, atRisk };
}

/** تصحيح لقطة: صف بـ rev التالي، والحقول الباقية من آخر rev، وسبب إلزامي، ويُسجَّل في platform_audit. */
export async function correctSnapshot(db: any, o: { day: string, store_id: string, fields: Rec, reason: unknown, admin: { id: string, name: string, role: string }, ip?: string }, now: number = Date.now()) {
  const reason = typeof o.reason === 'string' ? o.reason.trim() : '';
  need(reason.length >= 1 && reason.length <= REASON_MAX && !/[\u0000-\u001f\u007f]/.test(reason), 'BAD_REASON', `سبب التصحيح: من 1 إلى ${REASON_MAX} حرف، سطر واحد`);
  need(o.fields && typeof o.fields === 'object' && !Array.isArray(o.fields) && Object.keys(o.fields).length > 0, 'BAD_FIELDS', 'حقول التصحيح: كائن غير فارغ');
  for (const [k, v] of Object.entries(o.fields)) {
    need(CORRECTABLE.includes(k), 'BAD_FIELDS', 'حقل لا يُصحَّح: ' + k);
    if (v === null) need(NULLABLE.has(k), 'BAD_FIELDS', 'حقل لا يكون فارغاً: ' + k);
    else if (INTS.has(k)) need(Number.isSafeInteger(v) && (v as number) >= 0, 'BAD_AMOUNT', 'عدد صحيح غير سالب: ' + k);
    else if (k === 'status') need(STATES.has(v as string), 'BAD_FIELDS', 'حالة غير معروفة');
    else need(typeof v === 'string' && v.length >= 1 && v.length <= 60, 'BAD_FIELDS', 'نص من 1 إلى 60 حرفاً: ' + k);
  }
  return clientOf(db).tx(async (t: any) => {
    const revs = await cross(t, 'all', 'dhahab_snap_revs', [o.store_id, o.day], 'SELECT * FROM store_daily_snapshots WHERE store_id=? AND day=? ORDER BY rev', [o.store_id, o.day]);
    need(revs.length, 'NOT_FOUND', 'لا لقطة لهذا المتجر في هذا اليوم', 404);
    const last = revs[revs.length - 1] as Rec, before: Rec = {}, after: Rec = {};
    for (const k of CORRECTABLE) { before[k] = last[k]; after[k] = k in o.fields ? o.fields[k] : last[k]; }
    const row = { ...after, store_id: o.store_id, day: o.day, rev: Number(last.rev) + 1, taken_at: now, taken_by: o.admin.id, reason };
    need(await insert(t, row) === 1, 'CONFLICT', 'صُحّحت اللقطة في الوقت نفسه؛ أعد المحاولة', 409);
    await t.run('INSERT INTO platform_audit(t,admin_id,admin_name,role,action,store_id,target,before,after,reason,ip) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      [now, o.admin.id, o.admin.name, o.admin.role, 'snapshot.correct', o.store_id, o.day + ':' + row.rev, JSON.stringify(before), JSON.stringify(after), reason, o.ip || null]); // P5-S2.4: عنوان الطلب من المسار
    return { rev: row.rev, before, after };
  });
}
