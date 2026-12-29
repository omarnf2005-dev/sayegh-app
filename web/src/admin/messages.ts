// P4-U.3 (docs/migration-plan.md «P4-U: PR plan»): قسم «رسائل المنصة» في اللوحة بلا React: النموذج والاستهداف والأوقات بتوقيت بغداد
// (تُخزَّن UTC)، والفحص قبل الطلب بقواعد validate وparseTarget في lib/domain/messages.ts ورسائلها، والتسميات. والخادم يبقى الحكم.
import type { Shown } from '../msg/MessageView.tsx';

export type Target = { all: true } | { plans: string[] } | { states: string[] } | { stores: string[] };
export type Stats = { targeted: number; delivered: number; read: number; dismissed: number };
export type AdminMsg = Shown & {
  id: string; target: Target; starts_at: number; ends_at: number | null; dismissible: boolean;
  status: string; source: string; created_by: string; created_at: number; stats?: Stats;
};
export type Mode = 'all' | 'plans' | 'states' | 'stores';
export type Form = { title: string; body: string; kind: string; mode: Mode; plans: string[]; states: string[]; stores: string; starts: string; ends: string; dismissible: boolean };

export const TITLE_MAX = 120, BODY_MAX = 2000, TARGET_MAX = 500;
export const STATUS: Record<string, string> = { draft: 'مسودة', scheduled: 'مجدولة', active: 'نشطة', expired: 'منتهية', cancelled: 'ملغاة' };
export const SOURCE: Record<string, string> = { admin: 'من اللوحة', lifecycle: 'تلقائية' };
export const MODE: Record<Mode, string> = { all: 'كل المتاجر', plans: 'باقات', states: 'حالات اشتراك', stores: 'متاجر بعينها' };
export const STATES = ['none', 'trial', 'active', 'cancelled_pending', 'grace', 'readonly', 'expired', 'suspended']; // STATES في الخادم
export const LIFE: Record<string, string> = {
  trial_3d: 'التجربة تنتهي بعد 3 أيام', trial_1d: 'التجربة تنتهي غداً', renew_3d: 'التجديد بعد 3 أيام', grace: 'بدء مهلة السماح',
  readonly: 'بدء القراءة فقط', pay_ok: 'قبول الدفع', pay_no: 'رفض الدفع ({السبب})', refund: 'قرار الاسترداد ({القرار})',
};
export const LIFE_MAX = 500;

// ===== الوقت: بغداد UTC+3 بلا توقيت صيفي =====
const BAGHDAD = 3 * 3600e3;
const two = (n: number) => String(n).padStart(2, '0');
/** وقت UTC إلى قيمة حقل datetime-local بتوقيت بغداد. */
export function toLocal(t: number): string {
  const d = new Date(t + BAGHDAD);
  return d.getUTCFullYear() + '-' + two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate()) + 'T' + two(d.getUTCHours()) + ':' + two(d.getUTCMinutes());
}
/** قيمة حقل datetime-local بتوقيت بغداد إلى UTC، أو null إن لم تكن وقتاً. */
export function fromLocal(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const t = Date.UTC(y, mo - 1, d, h, mi) - BAGHDAD, back = new Date(t + BAGHDAD);
  return back.getUTCMonth() === mo - 1 && back.getUTCDate() === d && h < 24 && mi < 60 ? t : null;
}
const BGDT = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
export const bgdt = (t: number): string => BGDT.format(new Date(t)).replace(',', '');

// ===== النموذج =====
export const emptyForm = (now: number): Form => ({ title: '', body: '', kind: 'info', mode: 'all', plans: [], states: [], stores: '', starts: toLocal(now), ends: '', dismissible: true });
export function formOf(m: AdminMsg): Form {
  const t = m.target as Record<string, unknown>, mode = (['plans', 'states', 'stores'].find((k) => k in t) || 'all') as Mode;
  return {
    title: m.title, body: m.body, kind: m.kind, mode, plans: mode === 'plans' ? [...(t.plans as string[])] : [], states: mode === 'states' ? [...(t.states as string[])] : [],
    stores: mode === 'stores' ? (t.stores as string[]).join('\n') : '', starts: toLocal(m.starts_at), ends: m.ends_at == null ? '' : toLocal(m.ends_at), dismissible: m.dismissible,
  };
}
const storeIds = (s: string): string[] => [...new Set(s.split(/[\s,،]+/).map((x) => x.trim()).filter(Boolean))];
/** الاستهداف من النموذج، أو رسالة الخادم إن لم يصح. */
export function targetOf(f: Form): { target: Target } | { error: string } {
  if (f.mode === 'all') return { target: { all: true } };
  const list = f.mode === 'plans' ? f.plans : f.mode === 'states' ? f.states : storeIds(f.stores);
  if (list.length < 1 || list.length > TARGET_MAX) return { error: `الاستهداف: من 1 إلى ${TARGET_MAX}` };
  if (list.some((x) => x.length > 100)) return { error: 'الاستهداف غير صالح' };
  if (f.mode === 'states' && !list.every((x) => STATES.includes(x))) return { error: 'حالة اشتراك غير معروفة' };
  return { target: { [f.mode]: [...list].sort() } as Target };
}
// كـ checkText في الخادم
const MARKUP = /<\s*[a-zA-Z!/?]/;
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/; // eslint-disable-line no-control-regex
export function textProblem(v: string, label: string, max: number, lines: boolean): string {
  const s = v.replace(/\r\n?/g, '\n').trim();
  if (s.length < 1 || s.length > max) return `${label}: من 1 إلى ${max} حرف`;
  if (MARKUP.test(s)) return `${label}: لا يُقبل HTML، اكتب نصاً عادياً`;
  if (CONTROL.test(s) || (!lines && s.includes('\n'))) return `${label}: محارف غير مقبولة`;
  return '';
}
export type Body = { title: string; body: string; kind: string; target: Target; starts_at: number; ends_at: number | null; dismissible: boolean };
/** حمولة الإنشاء والتعديل، أو أول رسالة رفض كرسالة الخادم، قبل أي طلب. */
export function bodyOf(f: Form): { body: Body } | { error: string } {
  const p = textProblem(f.title, 'العنوان', TITLE_MAX, false) || textProblem(f.body, 'النص', BODY_MAX, true);
  if (p) return { error: p };
  const t = targetOf(f);
  if ('error' in t) return t;
  const starts = fromLocal(f.starts);
  if (starts == null) return { error: 'وقت البداية غير صالح' };
  const ends = f.ends.trim() ? fromLocal(f.ends) : null;
  if (f.ends.trim() && (ends == null || ends <= starts)) return { error: 'وقت النهاية بعد البداية' };
  return { body: { title: f.title.replace(/\r\n?/g, '\n').trim(), body: f.body.replace(/\r\n?/g, '\n').trim(), kind: f.kind, target: t.target, starts_at: starts, ends_at: ends, dismissible: f.dismissible } };
}
/** الرسالة كما يراها المتجر، للمعاينة. */
export const previewOf = (f: Form): Shown => ({ title: f.title.trim() || 'عنوان الرسالة', body: f.body.trim() || 'نص الرسالة', kind: f.kind, starts_at: fromLocal(f.starts) });
/** هل تظهر في الشريط (التحذير والحرجة، كـ BANNER في الخادم). */
export const inBanner = (kind: string): boolean => kind === 'warning' || kind === 'critical';
/** وصف الاستهداف للقائمة. */
export function targetText(t: Target, planName: (c: string) => string, stateName: (s: string) => string): string {
  const x = t as Record<string, unknown>;
  if (x.all) return MODE.all;
  if (x.plans) return 'الباقات: ' + (x.plans as string[]).map(planName).join('، ');
  if (x.states) return 'الحالات: ' + (x.states as string[]).map(stateName).join('، ');
  return 'متاجر: ' + (x.stores as string[]).length;
}
/** نصوص الرسائل التلقائية قبل الطلب، كـ setSettings في الخادم. */
export function lifeProblem(texts: Record<string, string>): string {
  for (const [k, l] of Object.entries(LIFE)) {
    const v = (texts[k] ?? '').trim();
    if (!v || v.length > LIFE_MAX || MARKUP.test(v) || /[\u0000-\u001f\u007f]/.test(v)) return `نص الرسالة «${l}»: من 1 إلى ${LIFE_MAX} حرف، سطر واحد بلا HTML`; // كرسالة setSettings بالتسمية بدل المفتاح
  }
  return '';
}
