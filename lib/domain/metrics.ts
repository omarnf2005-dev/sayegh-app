// P5-S2.2 (docs/migration-plan.md «P5-S2: PR plan»؛ phase-5.md البند 2): مقاييس المنصة لمالكها، بلا HTTP، أعداداً صحيحة بالدينار.
// الأيام أيام بغداد (كاللقطة اليومية منذ P5-S2.1)، والفترة من يوم إلى يوم شاملةً، والوقت المخزّن UTC بالمللي ثانية.
//
// - يوم: الأعداد لكل حالة، وMRR وARR (MRR × 12) و«معرّض للخسارة» من لقطة ذلك اليوم (PERF-4: لا مسح للجداول).
// - فترة: التدفقات من subscription_events في الفترة وحدها (dhahab_metric_events، فهرس ix_sub_events_t):
//   جديد (trial.started أو partner.assigned)، وتفعيل (activated: أول دفع لمتجر تجربة)، وchurn (status.readonly أو status.expired
//   من حالة مدفوعة: active أو cancelled_pending أو grace)، وإيقاف (status.suspended، وحده لا churn)، وعودة (إلى حالة مدفوعة من
//   readonly أو expired)، وترقية (upgraded) وتخفيض (تجديد طبّق باقة مجدولة غير باقته)، وأثرهما في MRR من لقطتَي اليوم قبل الحدث
//   واليوم بعده.
//   نسبة churn = churn الفترة ÷ المدفوعون في الحالات الثلاث في لقطة أول يوم منها، و null حين لا لقطة أو المقام صفر.
//   الاستردادات: المدفوعة في الفترة (refunded_at)، ونسبتها إلى مجموع الدفعات المقبولة في الفترة (decided_at).
// - القمع: من بدأ تجربة في الفترة: دفع قبل نهاية تجربته، أو خلال 30 يوماً بعدها، أو بعدها، أو لم يدفع حتى now.
// - الاحتفاظ: مجموعة شهر التفعيل، ومن بقي مدفوعاً في لقطة اليوم نفسه بعد 1 و3 و6 أشهر (آخر الشهر إن قصر)، و null حين لم يحن
//   ذلك اليوم أو لا لقطة له.
// - النسب أجزاء من الألف أعداداً صحيحة، مقرَّبة نصفاً إلى أعلى: Math.floor((2·n·1000 + d) / (2·d)).
// تعريفات churn والعودة والقمع والاحتفاظ قرارات المنسّق التقنية بتفويض المالك العام (مراجعته على #325).
import * as billing from './billing.ts';
import { clientOf } from '../db/client-of.ts';
import { cross } from '../db/cross-store.ts';
import { snapshotsFor, totals, dayOf, MRR_STATES } from './snapshots.ts';

type Rec = Record<string, any>;
const DAY = 86400e3, BAGHDAD = 3 * 3600e3;
export const MAX_DAYS = 366;
export const STATES = ['none', 'trial', 'active', 'cancelled_pending', 'grace', 'readonly', 'expired', 'suspended'];
const LAPSED = new Set(['readonly', 'expired']);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const err = (code: string, message: string, status = 400) => new billing.BillingError(code, message, status);
const jp = (s: unknown) => { try { return JSON.parse(String(s)) || {}; } catch { return {}; } };

/** بداية يوم بغداد بالمللي ثانية UTC، أو NaN لنص غير يوم صالح. */
export function dayStart(day: string): number {
  if (typeof day !== 'string' || !DAY_RE.test(day)) return NaN;
  const t = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day ? t - BAGHDAD : NaN;
}
/** أجزاء من الألف، نصفاً إلى أعلى، أو null للمقام الصفر. */
export const permille = (n: number, d: number) => (d > 0 ? Math.floor((2 * n * 1000 + d) / (2 * d)) : null);
/** اليوم نفسه بعد k أشهر، وآخر الشهر إن قصر. */
export function addMonthsDay(day: string, k: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const mm = m - 1 + k, ty = y + Math.floor(mm / 12), tm = ((mm % 12) + 12) % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ty, tm, Math.min(d, last))).toISOString().slice(0, 10);
}
const nextDay = (day: string, k = 1) => new Date(Date.parse(day + 'T00:00:00Z') + k * DAY).toISOString().slice(0, 10);

/** فترة من يوم إلى يوم شاملةً: [بداية from، بداية اليوم بعد to). */
export function period(from: unknown, to: unknown) {
  const a = dayStart(from as string), b = dayStart(to as string);
  if (!Number.isFinite(a) || !Number.isFinite(b)) throw err('BAD_PERIOD', 'الفترة: يومان بصيغة YYYY-MM-DD');
  if (b < a) throw err('BAD_PERIOD', 'بداية الفترة بعد نهايتها');
  if ((b - a) / DAY + 1 > MAX_DAYS) throw err('BAD_PERIOD', `الفترة ${MAX_DAYS} يوماً على الأكثر`);
  return { from: from as string, to: to as string, start: a, end: b + DAY };
}

const paidRow = (r: Rec | undefined) => !!r && r.kind === 'paid' && MRR_STATES.has(r.status);

/** يوم: الأعداد لكل حالة، والمدفوعون، وMRR وARR و«معرّض للخسارة»، من لقطة اليوم. taken=false حين لا لقطة له. */
export async function dayMetrics(db: any, day: string) {
  if (!Number.isFinite(dayStart(day))) throw err('BAD_PERIOD', 'اليوم بصيغة YYYY-MM-DD');
  const rows = await snapshotsFor(db, day), counts: Rec = Object.fromEntries(STATES.map((s) => [s, 0]));
  for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;
  return { day, taken: rows.length > 0, stores: rows.length, counts, paying: rows.filter(paidRow).length, ...totals(rows) };
}

const readEvents = (db: any, start: number, end: number) => cross(clientOf(db), 'all', 'dhahab_metric_events', [start, end],
  'SELECT id, store_id, t, type, before, after FROM subscription_events WHERE t>=? AND t<? ORDER BY t, id', [start, end]);

/** تدفقات فترة، ونسبة churn، والاستردادات. */
export async function flowMetrics(db: any, from: unknown, to: unknown) {
  const p = period(from, to), c = clientOf(db);
  const events = (await readEvents(db, p.start, p.end)) as Rec[];
  const n: Rec = { new: 0, activations: 0, churned: 0, suspended: 0, reactivated: 0, upgrades: 0, downgrades: 0 };
  const moves: Rec[] = [];
  for (const e of events) {
    const b = jp(e.before), a = jp(e.after);
    if (e.type === 'trial.started' || e.type === 'partner.assigned') n.new++;
    else if (e.type === 'activated') n.activations++;
    else if ((e.type === 'status.readonly' || e.type === 'status.expired') && MRR_STATES.has(b.status)) n.churned++;
    else if (e.type === 'status.suspended') n.suspended++;
    else if (e.type.startsWith('status.') && LAPSED.has(b.status) && MRR_STATES.has(a.status)) n.reactivated++;
    else if (e.type === 'upgraded') { n.upgrades++; moves.push(e); }
    else if ((e.type === 'renewed' || e.type === 'renewed.early') && b.pending_plan_id && a.plan_id === b.pending_plan_id && b.plan_id !== a.plan_id) { n.downgrades++; moves.push(e); }
  }
  // أثر الترقية والتخفيض في MRR: لقطة اليوم بعد الحدث ناقص لقطة اليوم قبله؛ وما لا لقطتين له يُعدّ ولا يُجمع
  const snap = new Map<string, Map<string, Rec>>();
  const at = async (day: string) => { if (!snap.has(day)) snap.set(day, new Map((await snapshotsFor(db, day)).map((r) => [r.store_id, r]))); return snap.get(day)!; };
  let net = 0, unknown = 0;
  for (const e of moves) {
    const d = dayOf(Number(e.t)), before = (await at(nextDay(d, -1))).get(e.store_id), after = (await at(nextDay(d, 1))).get(e.store_id);
    if (before && after) net += Number(after.mrr_iqd) - Number(before.mrr_iqd); else unknown++;
  }
  const first = await dayMetrics(db, p.from);
  const paid = (await cross(c, 'all', 'dhahab_metric_paid', [p.start, p.end], "SELECT id, store_id, kind, amount_iqd, decided_at FROM payment_orders WHERE status='approved' AND decided_at>=? AND decided_at<? ORDER BY decided_at NULLS FIRST, id", [p.start, p.end])) as Rec[];
  const refunds = (await cross(c, 'all', 'dhahab_metric_refunds', [p.start, p.end], "SELECT id, store_id, refund_amount, refunded_at FROM refund_requests WHERE status='approved' AND refunded_at>=? AND refunded_at<? ORDER BY refunded_at NULLS FIRST, id", [p.start, p.end])) as Rec[];
  const paidSum = paid.reduce((s, o) => s + Number(o.amount_iqd), 0), refundSum = refunds.reduce((s, r) => s + Number(r.refund_amount || 0), 0);
  return {
    from: p.from, to: p.to, ...n,
    churn_base: first.taken ? first.paying : null, churn_rate: first.taken ? permille(n.churned, first.paying) : null,
    plan_moves: { net_mrr_iqd: net, without_snapshots: unknown },
    payments: { count: paid.length, total_iqd: paidSum },
    refunds: { count: refunds.length, total_iqd: refundSum, rate: permille(refundSum, paidSum) },
  };
}

/** القمع لمن بدأ تجربة في الفترة: الدفع قبل نهايتها، وخلال 30 يوماً بعدها، وبعدها، ولم يدفع حتى now. */
export async function trialFunnel(db: any, from: unknown, to: unknown, now: number = Date.now()) {
  const p = period(from, to);
  const started = ((await readEvents(db, p.start, p.end)) as Rec[]).filter((e) => e.type === 'trial.started');
  const activated = new Map<string, number>();
  for (const e of (await readEvents(db, p.start, Math.max(now, p.start) + 1)) as Rec[]) if (e.type === 'activated' && !activated.has(e.store_id)) activated.set(e.store_id, Number(e.t));
  const n = { started: 0, paid_in_trial: 0, paid_within_30d: 0, paid_later: 0, never: 0 };
  const seen = new Set<string>();
  for (const e of started) {
    if (seen.has(e.store_id)) continue; seen.add(e.store_id); n.started++;
    const end = Number(jp(e.after).trial_ends_at) || Number(e.t), paid = activated.get(e.store_id);
    if (paid === undefined) n.never++;
    else if (paid <= end) n.paid_in_trial++;
    else if (paid <= end + 30 * DAY) n.paid_within_30d++;
    else n.paid_later++;
  }
  return { from: p.from, to: p.to, ...n, rates: { paid_in_trial: permille(n.paid_in_trial, n.started), paid_within_30d: permille(n.paid_within_30d, n.started), paid_later: permille(n.paid_later, n.started), never: permille(n.never, n.started) } };
}

/** الاحتفاظ لمجموعات أشهر التفعيل من شهر إلى شهر (YYYY-MM): من بقي مدفوعاً بعد 1 و3 و6 أشهر. */
export async function retention(db: any, fromMonth: unknown, toMonth: unknown, now: number = Date.now()) {
  const okMonth = (m: unknown) => typeof m === 'string' && /^\d{4}-\d{2}$/.test(m) && Number.isFinite(dayStart(m + '-01'));
  if (!okMonth(fromMonth) || !okMonth(toMonth) || (toMonth as string) < (fromMonth as string)) throw err('BAD_PERIOD', 'الأشهر بصيغة YYYY-MM، والبداية قبل النهاية');
  const start = dayStart(fromMonth + '-01'), end = dayStart(addMonthsDay(toMonth + '-01', 1));
  if ((end - start) / DAY > MAX_DAYS + 31) throw err('BAD_PERIOD', 'اثنا عشر شهراً على الأكثر');
  const first = new Map<string, number>();
  for (const e of (await readEvents(db, start, end)) as Rec[]) if (e.type === 'activated' && !first.has(e.store_id)) first.set(e.store_id, Number(e.t));
  const snap = new Map<string, Map<string, Rec>>();
  const at = async (day: string) => { if (!snap.has(day)) snap.set(day, new Map((await snapshotsFor(db, day)).map((r) => [r.store_id, r]))); return snap.get(day)!; };
  const cohorts = new Map<string, { month: string, size: number, k: Rec }>();
  for (const [store, t] of [...first].sort((x, y) => x[1] - y[1])) {
    const day = dayOf(t), month = day.slice(0, 7);
    if (!cohorts.has(month)) cohorts.set(month, { month, size: 0, k: { 1: { due: 0, retained: 0 }, 3: { due: 0, retained: 0 }, 6: { due: 0, retained: 0 } } });
    const co = cohorts.get(month)!; co.size++;
    for (const k of [1, 3, 6]) {
      const target = addMonthsDay(day, k);
      if (dayStart(target) > now) continue;
      const rows = await at(target);
      if (!rows.size) continue;
      co.k[k].due++; if (paidRow(rows.get(store))) co.k[k].retained++;
    }
  }
  return [...cohorts.values()].map((co) => ({ month: co.month, size: co.size,
    ...Object.fromEntries([1, 3, 6].map((k) => [`m${k}`, co.k[k].due ? { due: co.k[k].due, retained: co.k[k].retained, rate: permille(co.k[k].retained, co.k[k].due) } : null])) }));
}
