// P5-S2.3 (docs/migration-plan.md «P5-S2: PR plan»؛ phase-5.md البند 3): درجة صحة كل متجر من 0 إلى 100، بلا HTTP، تشرح مكوّناتها.
// ست إشارات، لكل منها درجة من 0 إلى 100 (أعداداً صحيحة)، ووزن من الإعداد health_weights (مجموعه 100):
// - login: حداثة آخر دخول ناجح لمستخدم في المتجر (users.last_login_at، منذ 0010)، و activity: حداثة آخر صف في التدقيق.
//   الدرجة max(0, 100 − floor(أيام × 100 / 30))، والأيام floor((now − t) / يوم): اليوم نفسه 100، وبعد 15 يوماً 50، و30 فما فوق 0،
//   وبلا وقت 0.
// - invoices: فواتير آخر 30 يوماً، min(100, floor(n × 100 / 60)) (فاتورتان في اليوم = 100).
// - inventory: القطع المضافة أو المعدّلة في آخر 30 يوماً، min(100, floor(n × 100 / 20)).
// - sync: تعارضات المزامنة المفتوحة، max(0, 100 − 20 × n).
// - payment: 100 ما لم يتأخر الدفع، وفي مهلة السماح نسبة ما بقي منها floor(days_left × 100 / grace_days)، و0 للقراءة فقط
//   والمنتهي والموقوف وبلا اشتراك.
// الدرجة: floor((2 × Σ(وزن × درجة) + 100) / 200)، أي Σ/100 مقرَّباً نصفاً إلى أعلى، فهي من 0 إلى 100.
// الأهداف (60 فاتورة، 20 قطعة، 30 يوماً، 20 لكل تعارض) وصيغ الإشارات قراراتي التقنية بتفويض المالك العام، وللمالك أن يغيّرها.
import * as billing from './billing.ts';
import { subscriberRows } from './admin.ts';
import { clientOf } from '../db/client-of.ts';
import { cross } from '../db/cross-store.ts';

type Rec = Record<string, any>;
const DAY = 86400e3, WINDOW = 30 * DAY;
export const SIGNALS = ['login', 'activity', 'invoices', 'inventory', 'sync', 'payment'] as const;
export const TARGETS = { recency_days: 30, invoices: 60, inventory: 20, per_conflict: 20 };

export function recencyScore(t: number | null | undefined, now: number): number {
  if (t == null || !Number.isFinite(Number(t))) return 0;
  const days = Math.max(0, Math.floor((now - Number(t)) / DAY));
  return Math.max(0, 100 - Math.floor((days * 100) / TARGETS.recency_days));
}
export const countScore = (n: number, target: number) => Math.min(100, Math.floor((Math.max(0, n) * 100) / target));
export const syncScore = (n: number) => Math.max(0, 100 - TARGETS.per_conflict * Math.max(0, n));
export function paymentScore(status: string, daysLeft: number | null, graceDays: number): number {
  if (['trial', 'active', 'cancelled_pending'].includes(status)) return 100;
  if (status === 'grace') return graceDays > 0 ? Math.max(0, Math.min(100, Math.floor(((daysLeft || 0) * 100) / graceDays))) : 0;
  return 0;
}
/** الدرجة من المكوّنات والأوزان: Σ(وزن × درجة)/100 نصفاً إلى أعلى. */
export const weighted = (scores: Rec, weights: Rec) => Math.floor((2 * SIGNALS.reduce((s, k) => s + weights[k] * scores[k], 0) + 100) / 200);

/** درجة الصحة لكل متجر، بمكوّناتها: لكل إشارة قيمتها ودرجتها ووزنها ونقاطها. */
export async function healthScores(db: any, now: number = Date.now()) {
  const S: Rec = await billing.getSettings(db), W: Rec = S.health_weights, c = clientOf(db), since = now - WINDOW;
  const map = async (fn: string, args: any[], sql: string) => new Map(((await cross(c, 'all', fn, args, sql, args)) as Rec[]).map((r) => [r.k, Number(r.c)]));
  const logins = await map('dhahab_health_logins', [], 'SELECT store_id k, MAX(last_login_at) c FROM users WHERE last_login_at IS NOT NULL GROUP BY store_id ORDER BY store_id');
  const items = await map('dhahab_health_items', [since], 'SELECT store_id k, COUNT(*) c FROM items WHERE updated_at>=? GROUP BY store_id ORDER BY store_id');
  const conflicts = await map('dhahab_health_conflicts', [], "SELECT store_id k, COUNT(*) c FROM conflicts WHERE status='open' GROUP BY store_id ORDER BY store_id");
  return (await subscriberRows(db, now)).map((r: Rec) => {
    const value: Rec = {
      login: logins.get(r.store_id) ?? null, activity: r.last_activity ?? null, invoices: r.invoices_30d || 0,
      inventory: items.get(r.store_id) || 0, sync: conflicts.get(r.store_id) || 0, payment: r.status,
    };
    const scores: Rec = {
      login: recencyScore(value.login, now), activity: recencyScore(value.activity, now), invoices: countScore(value.invoices, TARGETS.invoices),
      inventory: countScore(value.inventory, TARGETS.inventory), sync: syncScore(value.sync), payment: paymentScore(r.status, r.days_left, S.grace_days),
    };
    return {
      store_id: r.store_id, name: r.name, status: r.status, kind: r.kind ?? null, plan_code: r.plan_code, plan_name: r.plan_name, score: weighted(scores, W),
      days_left: r.days_left ?? null, access_ends_at: r.access_ends_at ?? null, branches: r.branches, users: r.users, // P5-S2.4: لقوائم الإجراءات
      last_login_at: value.login, last_activity: value.activity,
      components: SIGNALS.map((k) => ({ key: k, value: value[k], score: scores[k], weight: W[k], points: (W[k] * scores[k]) / 100 })),
    };
  });
}
