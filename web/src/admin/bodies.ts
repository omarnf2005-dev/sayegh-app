// M3.8.0 (القرار 7): حمولات طلبات لوحة المنصة كما ترسلها public/admin.html، مع رفض قبل الطلب بلا تقريب (القرار 36): الأيام والأسعار
// والحدود والترتيب أعداد صحيحة، والكسر أو النص يُرفض برسالة ولا يُقرَّب. والخادم هو الحكم في المدى والقواعد. كل دالة تعيد { body } أو
// { error }، وما يُطابق القديمة حرفياً يطابقه test-pg/admin-web.test.js.

export type Built<T> = { body: T; error?: undefined } | { body?: undefined; error: string };
const ok = <T>(body: T): Built<T> => ({ body });
const no = <T>(error: string): Built<T> => ({ error });

const INT = /^-?\d+$/;
/** عدد صحيح آمن من نص الحقل، أو null للفارغ، أو undefined لغير الصالح. */
export function intOf(v: string): number | null | undefined {
  const t = v.trim();
  if (t === '') return null;
  if (!INT.test(t)) return undefined;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : undefined;
}

export type SubFilter = { page: number; status: string; plan: string; q: string; expiring: string; sort: string };
export const SUB_DEFAULT: SubFilter = { page: 1, status: '', plan: '', q: '', expiring: '', sort: 'created' };
/** استعلام المشتركين كـ subQuery: الحقول غير الفارغة وحدها بترتيب القديمة. */
export function subQuery(f: SubFilter, page = true): string {
  const p = new URLSearchParams();
  for (const k of ['page', 'status', 'plan', 'q', 'expiring', 'sort'] as const) if (f[k] && (page || k !== 'page')) p.set(k, String(f[k]));
  return p.toString();
}

/** التمديد كـ doExtend: الأيام أولاً، وإلا «حتى تاريخ» إلى آخر ثانية منه بتوقيت UTC، والسبب إلزامي. */
export function extendBody(days: string, until: string, reason: string): Built<{ reason: string; days?: number; until?: number }> {
  if (!reason.trim()) return no('السبب إلزامي');
  const d = intOf(days);
  if (d === undefined || (d !== null && d < 1)) return no('أيام التمديد عدد صحيح من 1 فأكثر');
  if (d !== null) return ok({ reason, days: d });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) return no('أدخل عدد الأيام أو تاريخاً');
  const t = new Date(until + 'T23:59:59Z').getTime();
  return Number.isFinite(t) ? ok({ reason, until: t }) : no('التاريخ غير صالح');
}

/** مدة التجربة لهذا المحل كـ doTrial. */
export function trialBody(days: string, reason: string): Built<{ days: number; reason: string }> {
  const d = intOf(days);
  return d === null || d === undefined || d < 0 ? no('مدة التجربة عدد صحيح من 0 فأكثر') : ok({ days: d, reason });
}

/** بيانات المحل كـ doMeta: الوسوم مفصولة بفاصلة عربية أو إنجليزية. */
export const metaBody = (governorate: string, tags: string, notes: string) =>
  ({ governorate, tags: tags.split(/[,،]/).map((x) => x.trim()).filter(Boolean), notes });

export type PlanForm = {
  code: string; name: string; description: string; sort: string; max_branches: string; max_users: string;
  month: string; quarter: string; year: string; features: Record<string, boolean>; active: boolean; visible: boolean; trial_eligible: boolean;
};
export type PlanBody = {
  code?: string; name: string; description: string; sort: number; max_branches: number | null; max_users: number | null;
  active: boolean; visible: boolean; trial_eligible: boolean; features: Record<string, boolean>;
  prices: { month: number | null; quarter: number | null; year: number | null };
};
/** الباقة كـ savePlan: الحد الفارغ بلا حد، والسعر الفارغ بلا سعر، والرمز للباقة الجديدة وحدها. */
export function planBody(f: PlanForm, isNew: boolean): Built<PlanBody> {
  const sort = intOf(f.sort);
  if (sort === null || sort === undefined) return no('الترتيب عدد صحيح');
  const lim: Record<'max_branches' | 'max_users', number | null> = { max_branches: null, max_users: null };
  for (const [k, l] of [['max_branches', 'حد الفروع'], ['max_users', 'حد المستخدمين']] as const) {
    const n = intOf(f[k]);
    if (n === undefined) return no(l + ': عدد صحيح أو فارغ');
    lim[k] = n;
  }
  const prices: PlanBody['prices'] = { month: null, quarter: null, year: null };
  for (const [k, l] of [['month', 'السعر الشهري'], ['quarter', 'سعر 3 أشهر'], ['year', 'السعر السنوي']] as const) {
    const n = intOf(f[k]);
    if (n === undefined || (n !== null && n < 0)) return no(l + ': عدد صحيح بالدينار أو فارغ');
    prices[k] = n;
  }
  const b: PlanBody = { name: f.name, description: f.description, sort, ...lim, active: f.active, visible: f.visible, trial_eligible: f.trial_eligible, features: { ...f.features }, prices };
  if (isNew) b.code = f.code.trim();
  return ok(b);
}

/** حقول الإعدادات العددية كـ SF في القديمة، بترتيبها. */
export const SF: ReadonlyArray<readonly [string, string]> = [
  ['trial_days', 'مدة التجربة الافتراضية (أيام)'], ['grace_days', 'مدة السماح بعد انتهاء الاشتراك (أيام)'],
  ['readonly_retention_days', 'مدة بقاء القراءة فقط قبل «منتهي» (أيام)'], ['max_offline_days', 'أقصى مدة أوفلاين تُقبل عملياتها بعد الانتهاء (أيام)'],
  ['entitlement_ttl_days', 'صلاحية تصريح الجهاز (أيام)'], ['usd_rate', 'سعر الدولار (د.ع) للتحليلات'],
  ['outage_hours', 'حد العطل الجسيم (ساعات) — سياسة الاسترداد'], ['review_days_min', 'مراجعة الاسترداد: من (أيام عمل)'],
  ['review_days_max', 'مراجعة الاسترداد: إلى'], ['payout_days_min', 'تحويل المبلغ: من (أيام عمل)'], ['payout_days_max', 'تحويل المبلغ: إلى'],
];
/** الإعدادات كـ saveSettings. سعر الدولار وحده يقبل الكسر كما يقبله الخادم، والباقي أعداد صحيحة. */
/** P4-U.3: حقل لم يكن في القديمة، promo_per_day (من 0 إلى 10 في الخادم)، بعد حقولها. */
export const SF_NEW: ReadonlyArray<readonly [string, string]> = [['promo_per_day', 'حد الرسائل الترويجية لكل متجر في اليوم']];
/** كل الحقول العددية في الشاشة وحمولتها: حقول القديمة ثم الجديدة. */
export const SF_ALL: ReadonlyArray<readonly [string, string]> = [...SF, ...SF_NEW];
export function settingsBody(values: Record<string, string>, notice: string, trialPlan: string): Built<{ settings: Record<string, unknown> }> {
  const s: Record<string, unknown> = {};
  for (const [k, l] of SF_ALL) {
    const v = (values[k] ?? '').trim();
    if (k === 'usd_rate') {
      const n = v === '' ? NaN : Number(v);
      if (!Number.isFinite(n)) return no(l + ': رقم');
      s[k] = n;
    } else {
      const n = intOf(v);
      if (n === null || n === undefined) return no(l + ': عدد صحيح');
      s[k] = n;
    }
  }
  const days = notice.split(/[,،\s]+/).filter(Boolean).map((x) => intOf(x));
  if (days.some((d) => d === null || d === undefined)) return no('أيام التنبيه: أعداد صحيحة مفصولة بفاصلة');
  s.expiry_notice_days = days;
  s.trial_plan_code = trialPlan;
  return ok({ settings: s });
}

/** قرار الدفعة كـ payDecide: ملاحظة اختيارية للاعتماد، وسبب إلزامي للرفض. */
export function decideBody(act: 'approve' | 'reject', note: string, reason: string): Built<{ note: string } | { reason: string }> {
  if (act === 'approve') return ok({ note });
  return reason.trim() ? ok({ reason }) : no('سبب الرفض إلزامي، ويظهر للمحل');
}

/** قرار الاسترداد كـ refundDecide: المبلغ عدد صحيح بالدينار عند الاعتماد، وسبب الرفض إلزامي. */
export function refundBody(decision: 'approve' | 'reject', reason: string, f: { amount: string; method: string; ref: string; action: string }) {
  if (decision === 'reject') return reason.trim() ? ok({ decision, reason }) : no<never>('سبب الرفض إلزامي'); // M3.8.3: الفارغ قبل الطلب، والخادم يشترط 3 أحرف
  const a = intOf(f.amount);
  if (a === null || a === undefined || a < 0) return no<never>('مبلغ الاسترداد عدد صحيح بالدينار');
  return ok({ decision, reason, amount: a, method: f.method, ref: f.ref, action: f.action });
}

/** طريقة الاستلام كـ methodSave: رقم الحساب يُرسل حين يُكتب وحده، ولا يُقرأ أبداً. */
export function methodBody(f: { kind: string; label: string; sort: string; account_holder: string; instructions: string; active: boolean; account_ref: string }) {
  const sort = intOf(f.sort);
  if (sort === undefined) return no<never>('الترتيب عدد صحيح');
  const b: Record<string, unknown> = { kind: f.kind, label: f.label, sort: sort ?? 0, account_holder: f.account_holder, instructions: f.instructions, active: f.active };
  if (f.account_ref.trim()) b.account_ref = f.account_ref.trim();
  return ok(b);
}
