// P5-S2.4 (docs/migration-plan.md «P5-S2: PR plan»): قوائم الإجراءات للوحة مالك المنصة، بلا HTTP.
// خمس قوائم، كل صف فيها بمعرّف المتجر لرابط المشترك، من حالة الاشتراك الآن ودرجة الصحة (health.ts) وطلبات الدفع المفتوحة.
// الحدود قراراتي التقنية بتفويض المالك العام، وللمالك أن يغيّرها:
//  - المدفوع المعرّض للخطر: مدفوع في active أو cancelled_pending أو grace، ودرجته تحت AT_RISK_SCORE أو هو في السماح.
//  - التجارب التي تنتهي خلال ENDING_DAYS أيام ولا طلب دفع مفتوحاً لها (pending لم ينتهِ، أو submitted).
//  - المتاجر في السماح، الأقرب إلى القراءة فقط أولاً.
//  - مرشحو الترقية: فروع أو مستخدمون بلغوا UPGRADE_PERMILLE من الألف من حد الباقة (والحد الفارغ «بلا حد» لا يُحسب).
//  - الطلبات غير المدفوعة: pending لم تنتهِ مهلتها، الأقدم أولاً.
import * as billing from './billing.ts';
import { clientOf } from '../db/client-of.ts';
import { cross } from '../db/cross-store.ts';
import { healthScores } from './health.ts';
import { MRR_STATES } from './snapshots.ts';

type Rec = Record<string, any>;

const DAY = 86400e3;
export const AT_RISK_SCORE = 40;
export const ENDING_DAYS = 3;
export const UPGRADE_PERMILLE = 800;
export const LISTS = ['at_risk', 'ending_trials', 'grace', 'upgrade', 'unpaid_orders'] as const;
const WRITABLE = new Set(['trial', 'active', 'cancelled_pending', 'grace']);

// العبارة نفسها التي تقرأ بها اللوحة طلبات الدفع (dhahab_admin_payments في 0004)، بحالة واحدة
const ORDERS_SQL = "SELECT o.*, s.name store_name, p.code plan_code, sb.method, sb.reference_no, sb.paid_at, sb.amount_claimed, sb.flags FROM payment_orders o JOIN stores s ON s.id=o.store_id LEFT JOIN plans p ON p.id=o.plan_id LEFT JOIN payment_submissions sb ON sb.order_id=o.id WHERE o.status=? ORDER BY o.created_at, o.id";
const orders = async (db: any, status: string) => (await cross(clientOf(db), 'all', 'dhahab_admin_payments', [status], ORDERS_SQL, [status])) as Rec[];

/** هل بلغ العدد n نسبة UPGRADE_PERMILLE من الحد؟ الحد الفارغ أو الصفر «بلا حد». */
export const nearLimit = (n: number, max: number | null | undefined) => max != null && max > 0 && n * 1000 >= UPGRADE_PERMILLE * max;

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export async function actionLists(db: any, now: number = Date.now()) {
  const rows = await healthScores(db, now);
  const plans = new Map((await billing.listPlans(db)).map((p: Rec) => [p.code, p]));
  const pending = (await orders(db, 'pending')).filter((o) => Number(o.expires_at) > now);
  const open = new Set([...pending, ...(await orders(db, 'submitted'))].map((o) => o.store_id));
  const base = (r: Rec) => ({ store_id: r.store_id, name: r.name, plan_code: r.plan_code, status: r.status });

  const at_risk = rows.filter((r) => r.kind === 'paid' && MRR_STATES.has(r.status) && (r.status === 'grace' || r.score < AT_RISK_SCORE))
    .sort((a, b) => a.score - b.score || byText(a.store_id, b.store_id))
    .map((r) => ({ ...base(r), score: r.score, reason: r.status === 'grace' ? 'grace' : 'low_score', last_login_at: r.last_login_at, last_activity: r.last_activity }));

  const ending_trials = rows.filter((r) => r.status === 'trial' && r.access_ends_at != null && r.access_ends_at > now && r.access_ends_at <= now + ENDING_DAYS * DAY && !open.has(r.store_id))
    .sort((a, b) => a.access_ends_at - b.access_ends_at || byText(a.store_id, b.store_id))
    .map((r) => ({ ...base(r), access_ends_at: r.access_ends_at, days_left: r.days_left, score: r.score }));

  const grace = rows.filter((r) => r.status === 'grace')
    .sort((a, b) => (a.access_ends_at ?? Infinity) - (b.access_ends_at ?? Infinity) || byText(a.store_id, b.store_id))
    .map((r) => ({ ...base(r), access_ends_at: r.access_ends_at, days_left: r.days_left, open_order: open.has(r.store_id) }));

  const upgrade = rows.filter((r) => WRITABLE.has(r.status) && plans.has(r.plan_code)).flatMap((r) => {
    const p = plans.get(r.plan_code)!, over = [nearLimit(r.branches, p.max_branches) && 'branches', nearLimit(r.users, p.max_users) && 'users'].filter(Boolean);
    return over.length ? [{ ...base(r), branches: r.branches, max_branches: p.max_branches ?? null, users: r.users, max_users: p.max_users ?? null, over }] : [];
  }).sort((a, b) => byText(a.store_id, b.store_id));

  const unpaid_orders = pending.sort((a, b) => Number(a.created_at) - Number(b.created_at) || byText(a.id, b.id))
    .map((o) => ({ store_id: o.store_id, name: o.store_name, order_id: o.id, kind: o.kind, plan_code: o.plan_code, period: o.period, amount_iqd: Number(o.amount_iqd), created_at: Number(o.created_at), expires_at: Number(o.expires_at) }));

  return { at: now, at_risk, ending_trials, grace, upgrade, unpaid_orders };
}
