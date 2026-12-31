// P4-U.3 (docs/migration-plan.md «P4-U: PR plan»): قسم «رسائل المنصة» في اللوحة بلا React: النموذج والاستهداف والأوقات بتوقيت بغداد
// (تُخزَّن UTC)، والفحص قبل الطلب بقواعد validate وparseTarget في lib/domain/messages.ts ورسائلها، والتسميات. والخادم يبقى الحكم.
import type { Shown } from '../msg/MessageView.tsx';
import { t } from '../i18n/ar-admin.ts';

export type Target = { all: true } | { plans: string[] } | { states: string[] } | { stores: string[] };
export type Stats = { targeted: number; delivered: number; read: number; dismissed: number };
export type AdminMsg = Shown & {
  id: string; target: Target; starts_at: number; ends_at: number | null; dismissible: boolean;
  status: string; source: string; created_by: string; created_at: number; stats?: Stats;
  title_ckb?: string; body_ckb?: string; // L.12.18: بالكردية، اختياريان معاً
};
export type Mode = 'all' | 'plans' | 'states' | 'stores';
export type Form = { title: string; body: string; title_ckb: string; body_ckb: string; kind: string; mode: Mode; plans: string[]; states: string[]; stores: string; starts: string; ends: string; dismissible: boolean };

export const TITLE_MAX = 120, BODY_MAX = 2000, TARGET_MAX = 500;
export const STATUS: Record<string, string> = { draft: t('adm_messages_m.1'), scheduled: t('adm_messages_m.2'), active: t('adm_messages_m.3'), expired: t('adm_messages_m.4'), cancelled: t('adm_messages_m.5') };
export const SOURCE: Record<string, string> = { admin: t('adm_messages_m.6'), lifecycle: t('adm_messages_m.7') };
export const MODE: Record<Mode, string> = { all: t('adm_messages_m.8'), plans: t('adm_messages_m.9'), states: t('adm_messages_m.10'), stores: t('adm_messages_m.11') };
export const STATES = ['none', 'trial', 'active', 'cancelled_pending', 'grace', 'readonly', 'expired', 'suspended']; // STATES في الخادم
export const LIFE: Record<string, string> = {
  trial_3d: t('adm_messages_m.12'), trial_1d: t('adm_messages_m.13'), renew_3d: t('adm_messages_m.14'), grace: t('adm_messages_m.15'),
  readonly: t('adm_messages_m.16'), pay_ok: t('adm_messages_m.17'), pay_no: t('adm_messages_m.18'), refund: t('adm_messages_m.19'),
};
export const LIFE_MAX = 500;

// ===== الوقت: بغداد UTC+3 بلا توقيت صيفي =====
const BAGHDAD = 3 * 3600e3;
const two = (n: number) => String(n).padStart(2, '0');
/** وقت UTC إلى قيمة حقل datetime-local بتوقيت بغداد. */
export function toLocal(tv: number): string {
  const d = new Date(tv + BAGHDAD);
  return d.getUTCFullYear() + '-' + two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate()) + 'T' + two(d.getUTCHours()) + ':' + two(d.getUTCMinutes());
}
/** قيمة حقل datetime-local بتوقيت بغداد إلى UTC، أو null إن لم تكن وقتاً. */
export function fromLocal(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const tv = Date.UTC(y, mo - 1, d, h, mi) - BAGHDAD, back = new Date(tv + BAGHDAD);
  return back.getUTCMonth() === mo - 1 && back.getUTCDate() === d && h < 24 && mi < 60 ? tv : null;
}
const BGDT = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
export const bgdt = (tv: number): string => BGDT.format(new Date(tv)).replace(',', '');

// ===== النموذج =====
export const emptyForm = (now: number): Form => ({ title: '', body: '', title_ckb: '', body_ckb: '', kind: 'info', mode: 'all', plans: [], states: [], stores: '', starts: toLocal(now), ends: '', dismissible: true });
export function formOf(m: AdminMsg): Form {
  const tv = m.target as Record<string, unknown>, mode = (['plans', 'states', 'stores'].find((k) => k in tv) || 'all') as Mode;
  return {
    title: m.title, body: m.body, title_ckb: m.title_ckb || '', body_ckb: m.body_ckb || '', kind: m.kind, mode, plans: mode === 'plans' ? [...(tv.plans as string[])] : [], states: mode === 'states' ? [...(tv.states as string[])] : [],
    stores: mode === 'stores' ? (tv.stores as string[]).join('\n') : '', starts: toLocal(m.starts_at), ends: m.ends_at == null ? '' : toLocal(m.ends_at), dismissible: m.dismissible,
  };
}
const storeIds = (s: string): string[] => [...new Set(s.split(/[\s,،]+/).map((x) => x.trim()).filter(Boolean))];
/** الاستهداف من النموذج، أو رسالة الخادم إن لم يصح. */
export function targetOf(f: Form): { target: Target } | { error: string } {
  if (f.mode === 'all') return { target: { all: true } };
  const list = f.mode === 'plans' ? f.plans : f.mode === 'states' ? f.states : storeIds(f.stores);
  if (list.length < 1 || list.length > TARGET_MAX) return { error: t('adm_messages_m.20', { TARGET_MAX }) };
  if (list.some((x) => x.length > 100)) return { error: t('adm_messages_m.21') };
  if (f.mode === 'states' && !list.every((x) => STATES.includes(x))) return { error: t('adm_messages_m.22') };
  return { target: { [f.mode]: [...list].sort() } as Target };
}
// كـ checkText في الخادم
const MARKUP = /<\s*[a-zA-Z!/?]/;
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/; // eslint-disable-line no-control-regex
export function textProblem(v: string, label: string, max: number, lines: boolean): string {
  const s = v.replace(/\r\n?/g, '\n').trim();
  if (s.length < 1 || s.length > max) return t('adm_messages_m.23', { label, max });
  if (MARKUP.test(s)) return t('adm_messages_m.24', { label });
  if (CONTROL.test(s) || (!lines && s.includes('\n'))) return t('adm_messages_m.25', { label });
  return '';
}
export type Body = { title: string; body: string; title_ckb?: string; body_ckb?: string; kind: string; target: Target; starts_at: number; ends_at: number | null; dismissible: boolean };
/** حمولة الإنشاء والتعديل، أو أول رسالة رفض كرسالة الخادم، قبل أي طلب. */
export function bodyOf(f: Form): { body: Body } | { error: string } {
  const p = textProblem(f.title, t('adm_messages_m.26'), TITLE_MAX, false) || textProblem(f.body, t('adm_messages_m.27'), BODY_MAX, true);
  if (p) return { error: p };
  // L.12.18: العنوان والنص بالكردية، كـ ckbPair في الخادم: كلاهما أو لا شيء، وبفحص العربي نفسه
  const tk = f.title_ckb.trim(), bk = f.body_ckb.trim();
  if (!tk !== !bk) return { error: t('adm_messages_m.36') };
  const pk = tk ? textProblem(f.title_ckb, t('adm_messages_m.37'), TITLE_MAX, false) || textProblem(f.body_ckb, t('adm_messages_m.38'), BODY_MAX, true) : '';
  if (pk) return { error: pk };
  const tv = targetOf(f);
  if ('error' in tv) return tv;
  const starts = fromLocal(f.starts);
  if (starts == null) return { error: t('adm_messages_m.28') };
  const ends = f.ends.trim() ? fromLocal(f.ends) : null;
  if (f.ends.trim() && (ends == null || ends <= starts)) return { error: t('adm_messages_m.29') };
  const ckb = tk ? { title_ckb: f.title_ckb.replace(/\r\n?/g, '\n').trim(), body_ckb: f.body_ckb.replace(/\r\n?/g, '\n').trim() } : {};
  return { body: { title: f.title.replace(/\r\n?/g, '\n').trim(), body: f.body.replace(/\r\n?/g, '\n').trim(), ...ckb, kind: f.kind, target: tv.target, starts_at: starts, ends_at: ends, dismissible: f.dismissible } };
}
/** الرسالة كما يراها المتجر، للمعاينة. */
/** L.12.18: المعاينة بالكردية حين كُتب العنوان أو النص بالكردية، وإلا null. */
export const previewCkbOf = (f: Form): Shown | null => (f.title_ckb.trim() || f.body_ckb.trim() ? { title: f.title_ckb.trim() || t('adm_messages_m.30'), body: f.body_ckb.trim() || t('adm_messages_m.31'), kind: f.kind, starts_at: fromLocal(f.starts) } : null);
export const previewOf = (f: Form): Shown => ({ title: f.title.trim() || t('adm_messages_m.30'), body: f.body.trim() || t('adm_messages_m.31'), kind: f.kind, starts_at: fromLocal(f.starts) });
/** هل تظهر في الشريط (التحذير والحرجة، كـ BANNER في الخادم). */
export const inBanner = (kind: string): boolean => kind === 'warning' || kind === 'critical';
/** وصف الاستهداف للقائمة. */
export function targetText(tv: Target, planName: (c: string) => string, stateName: (s: string) => string): string {
  const x = tv as Record<string, unknown>;
  if (x.all) return MODE.all;
  if (x.plans) return t('adm_messages_m.32') + ' ' + (x.plans as string[]).map(planName).join('، ');
  if (x.states) return t('adm_messages_m.33') + ' ' + (x.states as string[]).map(stateName).join('، ');
  return t('adm_messages_m.34') + ' ' + (x.stores as string[]).length;
}
/** نصوص الرسائل التلقائية قبل الطلب، كـ setSettings في الخادم. */
export function lifeProblem(texts: Record<string, string>, labels: Record<string, string> = LIFE): string { // L.12.19: والكوردية بتسمياتها
  for (const [k, l] of Object.entries(labels)) {
    const v = (texts[k] ?? '').trim();
    if (!v || v.length > LIFE_MAX || MARKUP.test(v) || /[\u0000-\u001f\u007f]/.test(v)) return t('adm_messages_m.35', { l, LIFE_MAX }); // كرسالة setSettings بالتسمية بدل المفتاح
  }
  return '';
}
