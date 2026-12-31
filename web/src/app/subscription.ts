// P3-U.3 (docs/migration-plan.md «P3-U: PR plan»): منطق صفحة الاشتراك بلا React. التسميات، ونص الحدث التالي، والاستخدام والمخالفات،
// والمبالغ بالدينار كما يعيدها الخادم بلا تقريب، وتنبيه التصدير (د5) نص الخادم حرفياً. والخادم هو الحكم: الإجراءات من capabilities()
// في GET /subscription وحدها، والممنوع برسالته.
import { bgdt } from './subbar.ts';
import { IQD as DINAR } from './currency.ts';
import { t } from '../i18n/t.ts';

export type Cap = { ok: boolean; code?: string; message?: string };
export type Plan = {
  id: string; code: string; name: string; description?: string | null; max_branches: number | null; max_users: number | null;
  features: Record<string, boolean>; prices: Record<string, number | null>; current: boolean; violations: { what: string; have: number; max: number }[]; selectable: boolean;
};
export type Sub = {
  status: string; kind: string; plan: { id: string; code: string; name: string } | null; period: string | null; trial_ends_at: number | null;
  period_end: number | null; grace_ends_at: number | null; readonly_since: number | null; access_ends_at: number | null; cancel_at_period_end: unknown;
  pending: { plan_id: string; period: string } | null; limits: { max_branches: number | null; max_users: number | null };
};
export type View = { subscription: Sub; cancel: { reason: string; note: string; requested_at: number | null } | null; usage: { branches: number; users: number }; capabilities: Record<string, Cap>; plans: Plan[] };
export type Ev = { t: number; type: string; by: string; reason: string | null };

export const STATUS: Record<string, string> = { trial: t('sub_m.1'), active: t('sub_m.2'), grace: t('sub_m.3'), readonly: t('sub_m.4'), expired: t('sub_m.5'), suspended: t('sub_m.6'), cancelled_pending: t('sub_m.7'), none: '—' };
export const PERIOD: Record<string, string> = { month: t('sub_m.8'), quarter: t('sub_m.9'), year: t('sub_m.10') };
export const PERIODS = ['month', 'quarter', 'year'] as const;
export const FEATURE: Record<string, string> = { workshop: t('sub_m.11'), suppliers: t('sub_m.12'), analytics: t('sub_m.13'), amanat: t('sub_m.14'), customers: t('sub_m.15'), api: t('sub_m.16') };
export const BY: Record<string, string> = { store: t('sub_m.17'), system: t('sub_m.18'), platform: t('sub_m.19') };
export const EVENT: Record<string, string> = {
  'trial.started': t('sub_m.20'), activated: t('sub_m.21'), renewed: t('sub_m.22'), 'renewed.early': t('sub_m.23'), upgraded: t('sub_m.24'),
  'cancel.requested': t('sub_m.25'), 'cancel.undone': t('sub_m.26'), 'cancel.now': t('common.cancel'), 'change.scheduled': t('sub_m.27'),
  'change.unscheduled': t('sub_m.28'), 'payment.order_created': t('sub_m.29'), 'payment.submitted': t('sub_m.30'), 'payment.approved': t('sub_m.31'),
  'payment.rejected': t('sub_m.32'), 'refund.requested': t('sub_m.33'), 'refund.approved': t('sub_m.34'), 'refund.rejected': t('sub_m.35'),
  'partner.assigned': t('sub_m.36'), 'admin.extended': t('sub_m.37'), 'admin.plan_changed': t('sub_m.38'), 'admin.trial_changed': t('sub_m.39'),
  'admin.suspended': t('sub_m.40'), 'admin.unsuspended': t('sub_m.41'),
};
export const eventLabel = (type: string): string => EVENT[type] ?? (type.startsWith('status.') ? t('sub_m.42') + ' ' + (STATUS[type.slice(7)] ?? type.slice(7)) : type);

// أسعار باقات المنصة بالدينار العراقي دائماً (القاعدة 7)، لا بعملة المتجر، فالرمز IQD من currency.ts لا cur().
export const IQD = (n: number): string => n.toLocaleString('en-US') + ' ' + DINAR;
export const limit = (have: number, max: number | null): string => have + ' ' + t('sub_m.43') + ' ' + (max == null ? t('sub_m.44') : max);
const WHAT: Record<string, string> = { branches: t('sub_m.45'), users: t('sub_m.46') };
export const violations = (p: Plan): string => p.violations.map((v) => t('sub_m.47', { v0: WHAT[v.what] ?? v.what, have: v.have, max: v.max })).join('، ');

/** الحدث التالي المهم في الاشتراك وتاريخه بتوقيت بغداد. */
export function nextEvent(s: Sub): string {
  const d = (tv: number | null) => bgdt(Number(tv));
  if (s.status === 'suspended') return t('sub_m.48');
  if (s.kind === 'partner') return t('sub_m.49');
  switch (s.status) {
    case 'trial': return t('sub_m.50') + ' ' + d(s.trial_ends_at) + '.';
    case 'active': return t('sub_m.51') + ' ' + d(s.period_end) + t('sub_m.52') + ' ' + d(s.grace_ends_at) + '.';
    case 'cancelled_pending': return t('sub_m.53') + ' ' + d(s.period_end) + ' ' + t('sub_m.54');
    case 'grace': return t('sub_m.55') + ' ' + d(s.grace_ends_at) + t('sub_m.56');
    case 'readonly': return t('sub_m.57') + ' ' + d(s.readonly_since) + '.';
    case 'expired': return t('sub_m.58') + ' ' + d(s.readonly_since) + '.';
    default: return '';
  }
}

/** تنبيه ملف التصدير قبل التنزيل (د5)، نص الخادم في lib/domain/export.ts حرفياً. */
export const EXPORT_NOTICE = t('sub_m.59');
export const DOCS = [['terms', t('sub_m.60')], ['privacy', t('sub_m.61')], ['refund', t('sub_m.62')]] as const;
export const quotePath = (planId: string): string => '/payments/quote?kind=upgrade&plan_id=' + encodeURIComponent(planId);

// P3-U.4: الدفع والطلبات والاسترداد والإلغاء.
export type Order = {
  id: string; kind: string; plan_id: string; plan_name: string; period: string; amount_iqd: number; status: string; created_at: number; expires_at: number;
  submitted_at: number | null; decided_at: number | null; decision_reason: string | null; receipt_no: string | null; new_period_end: number | null;
};
export type Method = { id: string; kind: string; kind_label: string; label: string; instructions?: string | null; account_holder?: string | null; account_ref?: string };
export type Refund = { id: string; order_id: string; reason: string; status: string; decision_reason: string | null; refund_amount: number | null; created_at: number };
export const KIND: Record<string, string> = { subscribe: t('sub_m.63'), renew: t('sub_m.22'), upgrade: t('sub_m.24') };
export const ORDER: Record<string, string> = { pending: t('sub_m.64'), submitted: t('sub_m.65'), approved: t('sub_m.66'), rejected: t('sub_m.67'), expired: t('sub_m.5'), cancelled: t('sub_m.68') };
export const REFUND_REASON: Record<string, string> = { duplicate: t('sub_m.69'), wrong_amount: t('sub_m.70'), outage: t('sub_m.71') };
export const REFUND_STATUS: Record<string, string> = { new: t('sub_m.65'), approved: t('sub_m.66'), rejected: t('sub_m.67') };
/** نص الخادم حرفياً في submitProof حين لا تُعلَّم خانة الإقرار، ولا يُرسل الطلب قبلها. */
export const ACK_MSG = t('sub_m.72');
const REF_RE = /^[A-Z0-9][A-Z0-9\-_/]{3,39}$/;
export const MAX_PROOF = 2 * 1024 * 1024;
export const PROOF_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
/** ما يرفضه submitProof قبل الطلب، برسائله نفسها. والخادم هو الحكم في الباقي (التاريخ والإيصال المكرر). */
export function proofProblem(f: { ack: boolean; method: string; ref: string; amount: string; file: { size: number; type: string } | null }): string | null {
  if (!f.ack) return ACK_MSG;
  if (!f.method) return t('sub_m.73');
  if (!REF_RE.test(f.ref.trim().toUpperCase())) return t('sub_m.74');
  if (!/^\d+$/.test(f.amount.trim()) || !Number.isSafeInteger(+f.amount) || +f.amount > 1e10) return t('sub_m.75');
  if (!f.file) return t('sub_m.76');
  if (f.file.size > MAX_PROOF) return t('sub_m.77');
  if (!PROOF_TYPES.includes(f.file.type)) return t('sub_m.78');
  return null;
}
/** معالج الإلغاء: الاسم مكتوباً كما هو حرفاً بحرف، بلا قصّ ولا تجاهل حالة. */
export const nameMatches = (typed: string, name: string): boolean => !!name && typed === name;
export const reasonOk = (r: string): boolean => r.trim().length >= 3;
