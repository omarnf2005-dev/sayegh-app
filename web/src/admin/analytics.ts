// P5-U.1 (docs/migration-plan.md «P5-U: PR plan»): أساس قسم «التحليلات» في لوحة المنصة، بلا React. القراءات من مسارات
// /admin/api/analytics/* (P5-S2.4) كما هي، والفحص قبل الطلب بقواعد الخادم نفسها ورسائله (metrics.ts)، وعرض النسب من أجزاء الألف
// بمنزلة واحدة بلا تقريب جديد، والتسميات، وروابط CSV. والخادم هو الحكم في كل صلاحية وكل رفض.
import { KL, SL } from './labels.ts';
import { count } from './subs.ts';
import { t } from '../i18n/ar-admin.ts';

const DAY = 86400e3;
export const MAX_DAYS = 366;
export const DEFAULT_DAYS = 30;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/, MONTH_RE = /^\d{4}-\d{2}$/;

/** هل النص يوم حقيقي بصيغة YYYY-MM-DD؟ كـ dayStart في metrics.ts (يرفض 2026-02-30). */
export function isDay(s: unknown): s is string {
  if (typeof s !== 'string' || !DAY_RE.test(s)) return false;
  const tv = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(tv) && new Date(tv).toISOString().slice(0, 10) === s;
}
/** هل النص شهر بصيغة YYYY-MM؟ */
export const isMonth = (s: unknown): s is string => typeof s === 'string' && MONTH_RE.test(s) && isDay(s + '-01');

const spanDays = (from: string, to: string) => (Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY + 1;

/** رسالة رفض اليوم قبل الطلب، أو null. */
export const dayProblem = (day: string): string | null => (day === '' || isDay(day) ? null : t('adm_analytics_m.1'));
/** رسالة رفض الفترة قبل الطلب بقواعد period() في الخادم، أو null. والحقلان الفارغان يتركان للخادم فترته الافتراضية. */
export function periodProblem(from: string, to: string): string | null {
  if (from === '' && to === '') return null;
  if (!isDay(from) || !isDay(to)) return t('adm_analytics_m.2');
  if (to < from) return t('adm_analytics_m.3');
  if (spanDays(from, to) > MAX_DAYS) return t('adm_analytics_m.4', { MAX_DAYS });
  return null;
}
/** رسالة رفض الأشهر قبل الطلب بقواعد retention() في الخادم، أو null. */
export function monthsProblem(from: string, to: string): string | null {
  if (from === '' && to === '') return null;
  if (!isMonth(from) || !isMonth(to) || to < from) return t('adm_analytics_m.5');
  // كالخادم حرفاً: من أول شهر البداية إلى أول الشهر بعد النهاية، 366 + 31 يوماً على الأكثر
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  const end = Date.UTC(ty, tm, 1), start = Date.parse(from + '-01T00:00:00Z');
  if ((end - start) / DAY > MAX_DAYS + 31) return t('adm_analytics_m.6');
  return null;
}

const q = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? '?' + s : '';
};
/** مسارات القراءة تحت /admin/api. والقيمة الفارغة تُترك للخادم (يومه وفتراته الافتراضية بيوم بغداد). */
export const paths = {
  day: (day = '') => '/analytics/day' + q({ day }),
  flows: (from = '', to = '') => '/analytics/flows' + q({ from, to }),
  funnel: (from = '', to = '') => '/analytics/funnel' + q({ from, to }),
  retention: (from = '', to = '') => '/analytics/retention' + q({ from, to }),
  health: (page = 1, size = 25) => '/analytics/health' + q({ page, size }),
  actions: () => '/analytics/actions',
  snapshots: (day = '', page = 1, size = 25) => '/analytics/snapshots' + q({ day, page, size }),
  correct: () => '/snapshots/correct',
};
/** ملفات CSV كما يخدمها الخادم (BOM وcsvCell). */
export const csv = {
  health: () => '/analytics/health.csv',
  retention: (from = '', to = '') => '/analytics/retention.csv' + q({ from, to }),
  actions: (list: ActionList) => '/analytics/actions.csv' + q({ list }),
};

/** النسبة من أجزاء الألف بمنزلة واحدة كما هي (permille ÷ 10، بلا تقريب جديد)، و«—» حين لا تُحسب. */
export function pct(p: unknown): string {
  if (p == null || !Number.isSafeInteger(p)) return '—';
  const n = p as number, a = Math.abs(n);
  return (n < 0 ? '-' : '') + Math.floor(a / 10) + '.' + (a % 10) + '%';
}

/** الحالات الثماني بترتيب شريط اليوم، و«بلا اشتراك» لـ none. */
export const STATES = ['active', 'trial', 'cancelled_pending', 'grace', 'readonly', 'expired', 'suspended', 'none'] as const;
export const stateLabel = (s: string): string => (s === 'none' ? t('adm_analytics_m.7') : (SL[s] as string) || s);
/** لون الرقم في الشريط كلوحة المشتركين المعتمدة: الفعّال أخضر، والسماح والقراءة فقط برتقالي، والمنتهي أحمر. */
export const stateTone = (s: string): 'ok' | 'warn' | 'bad' | '' => (s === 'active' ? 'ok' : s === 'grace' || s === 'readonly' ? 'warn' : s === 'expired' ? 'bad' : '');

/** التدفقات في «الفترة» بأسماء الخادم. */
export const FLOWS: ReadonlyArray<readonly [string, string]> = [
  ['new', t('adm_analytics_m.8')], ['activations', t('adm_analytics_m.9')], ['churned', t('adm_analytics_m.10')], ['suspended', t('adm_analytics_m.11')],
  ['reactivated', t('adm_analytics_m.12')], ['upgrades', t('adm_analytics_m.13')], ['downgrades', t('adm_analytics_m.14')],
];
/** مقام نسبة churn مكتوباً، كما يطلب phase-5.md. */
export function churnBase(base: unknown): string {
  if (base == null) return t('adm_analytics_m.15');
  if (base === 0) return t('adm_analytics_m.16');
  // بصيغة العدد العربية (count في subs.ts): متجر واحد، ومتجران، و3 متاجر، و11 متجراً
  return t('adm_analytics_m.base', { n: count(Number(base), ['', t('adm_analytics_m.paid1'), t('adm_analytics_m.paid2'), t('adm_analytics_m.paid3'), t('adm_analytics_m.paid11')]) });
}

/** مراحل القمع بأسماء الخادم، لأشرطة الرسم وجدوله البديل. */
export const FUNNEL: ReadonlyArray<readonly [string, string]> = [
  ['paid_in_trial', t('adm_analytics_m.17')], ['paid_within_30d', t('adm_analytics_m.18')], ['paid_later', t('adm_analytics_m.19')], ['never', t('adm_analytics_m.20')],
];
export type Funnel = { started: number; rates: Record<string, number | null> } & Record<string, unknown>;
/** أشرطة القمع: لكل مرحلة عددها ونسبتها وطولها من البادئين (0 حين لا بادئ). */
export function funnelBars(f: Funnel) {
  const s = Number(f.started) || 0;
  return FUNNEL.map(([k, label]) => { const n = Number(f[k]) || 0; return { key: k, label, n, rate: pct(f.rates?.[k]), share: s ? n / s : 0 }; });
}

/** خلية الاحتفاظ: النسبة والعدد، و«لم يحن» حين لا تُحسب، وشدة الخلفية من النسبة (والنص دائماً معها). */
export type RetCell = { due: number; retained: number; rate: number | null } | null;
export function retCell(c: RetCell): { text: string; sub: string; level: number } {
  if (!c) return { text: t('adm_analytics_m.21'), sub: '', level: 0 };
  return { text: pct(c.rate), sub: t('adm_analytics_m.22', { retained: c.retained, due: c.due }), level: c.rate == null ? 0 : Math.min(4, Math.floor(c.rate / 250) + (c.rate > 0 ? 1 : 0)) };
}

/** الإشارات الست بأسماء health.ts. */
export const SIGNALS: Record<string, string> = { login: t('adm_analytics_m.23'), activity: t('adm_analytics_m.24'), invoices: t('adm_analytics_m.25'), inventory: t('adm_analytics_m.26'), sync: t('adm_analytics_m.27'), payment: t('adm_analytics_m.28') };
/** لون الدرجة: تحت 40 خطر (حدّ قائمة «المعرّض للخطر» في actions.ts)، وتحت 70 انتباه. */
export const AT_RISK_SCORE = 40;
export const scoreTone = (s: number): 'bad' | 'warn' | 'ok' => (s < AT_RISK_SCORE ? 'bad' : s < 70 ? 'warn' : 'ok');
/** فحص أوزان الصحة قبل الطلب بقاعدة setSettings: الإشارات الست وحدها، أعداد صحيحة من 0 إلى 100، مجموعها 100. */
export function weightsProblem(w: Record<string, unknown>): string | null {
  const keys = Object.keys(SIGNALS);
  if (Object.keys(w).length !== keys.length || !keys.every((k) => k in w)) return t('adm_analytics_m.29');
  let sum = 0;
  for (const k of keys) { const v = w[k]; if (!Number.isSafeInteger(v) || (v as number) < 0 || (v as number) > 100) return t('adm_analytics_m.30'); sum += v as number; }
  return sum === 100 ? null : t('adm_analytics_m.31', { sum });
}

/** قوائم الإجراءات الخمس بأسماء actions.ts. */
export type ActionList = 'at_risk' | 'ending_trials' | 'grace' | 'upgrade' | 'unpaid_orders';
export const LISTS: ReadonlyArray<readonly [ActionList, string, string]> = [
  ['at_risk', t('adm_analytics_m.32'), t('adm_analytics_m.33')],
  ['ending_trials', t('adm_analytics_m.34'), t('adm_analytics_m.35')],
  ['grace', t('adm_analytics_m.36'), t('adm_analytics_m.37')],
  ['upgrade', t('adm_analytics_m.38'), t('adm_analytics_m.39')],
  ['unpaid_orders', t('adm_analytics_m.40'), t('adm_analytics_m.41')],
];
/** «عرض الكل» حين يزيد العدد كله على ما عُرض. */
export const more = (shown: number, total: number) => total > shown;
/** رابط المشترك في اللوحة. */
export const subLink = (store: string) => '/admin/subs?id=' + encodeURIComponent(store);

/** الحقول التي تُصحَّح في اللقطة (CORRECTABLE في snapshots.ts) بتسمياتها. */
export const CORRECTABLE: ReadonlyArray<readonly [string, string, 'int' | 'text' | 'status']> = [
  ['status', t('adm_analytics_m.42'), 'status'], ['plan_code', t('adm_analytics_m.43'), 'text'], ['kind', t('adm_analytics_m.44'), 'text'], ['period', t('adm_analytics_m.45'), 'text'],
  ['price_iqd', t('adm_analytics_m.46'), 'int'], ['mrr_iqd', t('adm_analytics_m.47'), 'int'], ['branches', t('adm_analytics_m.48'), 'int'], ['users', t('adm_analytics_m.49'), 'int'], ['open_orders', t('adm_analytics_m.50'), 'int'],
];
const NULLABLE = new Set(['plan_code', 'kind', 'period', 'price_iqd']);
/** حمولة التصحيح من النموذج بقواعد correctSnapshot: الحقول التي تغيّرت وحدها، والأعداد صحيحة غير سالبة بلا تقريب، والنص من 1 إلى 60،
 *  والفارغ null حيث يقبله الخادم، والسبب سطر واحد من 1 إلى 500. */
export function correctionBody(day: string, store: string, row: Record<string, unknown>, form: Record<string, string>, reason: string) {
  const fields: Record<string, unknown> = {};
  for (const [k, , tv] of CORRECTABLE) {
    const raw = (form[k] ?? '').trim(), was = row[k];
    if (raw === (was == null ? '' : String(was))) continue;
    if (raw === '') {
      if (!NULLABLE.has(k)) return { error: t('adm_analytics_m.51') + ' ' + k };
      fields[k] = null;
    } else if (tv === 'int') {
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return { error: t('adm_analytics_m.52') + ' ' + k };
      fields[k] = Number(raw);
    } else if (tv === 'status') {
      if (!(STATES as readonly string[]).includes(raw)) return { error: t('adm_analytics_m.53') };
      fields[k] = raw;
    } else {
      if (raw.length > 60) return { error: t('adm_analytics_m.54') + ' ' + k };
      fields[k] = raw;
    }
  }
  const r = reason.trim();
  if (!Object.keys(fields).length) return { error: t('adm_analytics_m.55') };
  if (!r || r.length > 500 || /[\u0000-\u001f\u007f]/.test(r)) return { error: t('adm_analytics_m.56') };
  return { body: { day, store_id: store, fields, reason: r } };
}

/** P5-U.3: نموذج الأوزان نصاً من قيم الخادم، وقيمه أعداداً لـ weightsProblem وللطلب: الرقم الصحيح عدداً، وغيره يبقى نصاً فيرفضه الفحص. */
export const weightsForm = (w: Record<string, unknown> | null | undefined): Record<string, string> =>
  Object.fromEntries(Object.keys(SIGNALS).map((k) => [k, w && w[k] != null ? String(w[k]) : '']));
export const weightsOf = (form: Record<string, string>): Record<string, unknown> =>
  Object.fromEntries(Object.keys(SIGNALS).map((k) => { const s = (form[k] ?? '').trim(); return [k, /^\d{1,3}$/.test(s) ? Number(s) : s]; }));
/** مجموع الأوزان كما كُتبت الآن، أو null حين لا يكون كلها أعداداً. */
export function weightsSum(form: Record<string, string>): number | null {
  let s = 0;
  for (const v of Object.values(weightsOf(form))) { if (typeof v !== 'number') return null; s += v; }
  return s;
}
/** قيمة الإشارة كما تُعرض: الوقت لآخر دخول وآخر نشاط، والعدد، والحالة للدفع. */
export function signalValue(key: string, v: unknown, time: (tv: unknown) => string): string {
  if (key === 'login' || key === 'activity') return v == null ? t('adm_analytics_m.57') : time(v);
  if (key === 'payment') return stateLabel(String(v ?? 'none'));
  return String(Number(v) || 0);
}
/** النقاط كما يحسبها الخادم (الوزن × الدرجة ÷ 100)، بلا تقريب جديد. */
export const points = (p: unknown): string => (typeof p === 'number' && Number.isFinite(p) ? String(p) : '—');

/** P5-U.4: كم صفاً تُعرض في بطاقة القائمة قبل «عرض الكل». والخادم يعيد أول 200 من كل قائمة، والقائمة كاملة في CSV. */
export const CARD_ROWS = 5;
export const SERVER_ROWS = 200;
/** سطر الصف في بطاقته: ما يجعل المتجر في هذه القائمة، بقيم الخادم كما هي. */
export function actionLine(list: ActionList, r: Record<string, unknown>, time: (tv: unknown) => string): string {
  const n = (v: unknown) => String(v ?? '—');
  if (list === 'at_risk') return (r.reason === 'grace' ? t('adm_analytics_m.36') : t('adm_analytics_m.58')) + ' ' + t('adm_analytics_m.59') + ' ' + n(r.score);
  if (list === 'ending_trials') return t('adm_analytics_m.60') + ' ' + time(r.access_ends_at) + (r.days_left == null ? '' : ' ' + t('adm_analytics_m.61') + ' ' + n(r.days_left) + ' ' + t('adm_analytics_m.62'));
  if (list === 'grace') return t('adm_analytics_m.63') + ' ' + time(r.access_ends_at) + (r.open_order ? ' ' + t('adm_analytics_m.64') : ' ' + t('adm_analytics_m.65'));
  if (list === 'upgrade') {
    const over = Array.isArray(r.over) ? r.over : [];
    return [over.includes('branches') ? t('adm_analytics_m.66', { v0: n(r.branches), v1: n(r.max_branches) }) : '', over.includes('users') ? t('adm_analytics_m.67', { v0: n(r.users), v1: n(r.max_users) }) : ''].filter(Boolean).join(' · ');
  }
  return (KL[String(r.kind)] || n(r.kind)) + ' · ' + (r.amount_iqd == null ? '—' : Number(r.amount_iqd).toLocaleString('en-US')) + ' ' + t('adm_analytics_m.68') + ' ' + time(r.created_at) + ' ' + t('adm_analytics_m.69') + ' ' + time(r.expires_at);
}
