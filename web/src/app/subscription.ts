// P3-U.3 (docs/migration-plan.md «P3-U: PR plan»): منطق صفحة الاشتراك بلا React. التسميات، ونص الحدث التالي، والاستخدام والمخالفات،
// والمبالغ بالدينار كما يعيدها الخادم بلا تقريب، وتنبيه التصدير (د5) نص الخادم حرفياً. والخادم هو الحكم: الإجراءات من capabilities()
// في GET /subscription وحدها، والممنوع برسالته.
import { bgdt } from './subbar.ts';
import { IQD as DINAR } from './currency.ts';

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

export const STATUS: Record<string, string> = { trial: 'تجربة', active: 'فعّال', grace: 'سماح', readonly: 'قراءة فقط', expired: 'منتهي', suspended: 'موقوف', cancelled_pending: 'إلغاء مجدول', none: '—' };
export const PERIOD: Record<string, string> = { month: 'شهري', quarter: '3 أشهر', year: 'سنوي' };
export const PERIODS = ['month', 'quarter', 'year'] as const;
export const FEATURE: Record<string, string> = { workshop: 'الورشة', suppliers: 'الموردون', analytics: 'التحليلات', amanat: 'الأمانات', customers: 'الزبائن', api: 'واجهة API' };
export const BY: Record<string, string> = { store: 'المتجر', system: 'تلقائي', platform: 'إدارة المنصة' };
export const EVENT: Record<string, string> = {
  'trial.started': 'بدء التجربة', activated: 'تفعيل الاشتراك', renewed: 'تجديد', 'renewed.early': 'تجديد مبكر', upgraded: 'ترقية',
  'cancel.requested': 'طلب إلغاء', 'cancel.undone': 'التراجع عن الإلغاء', 'cancel.now': 'إلغاء', 'change.scheduled': 'جدولة تغيير الباقة',
  'change.unscheduled': 'إلغاء الجدولة', 'payment.order_created': 'طلب دفع', 'payment.submitted': 'إرسال إثبات الدفع', 'payment.approved': 'اعتماد الدفع',
  'payment.rejected': 'رفض الدفع', 'refund.requested': 'طلب استرداد', 'refund.approved': 'اعتماد الاسترداد', 'refund.rejected': 'رفض الاسترداد',
  'partner.assigned': 'اشتراك شريك', 'admin.extended': 'تمديد', 'admin.plan_changed': 'تغيير الباقة', 'admin.trial_changed': 'تعديل مدة التجربة',
  'admin.suspended': 'إيقاف', 'admin.unsuspended': 'إعادة التفعيل',
};
export const eventLabel = (type: string): string => EVENT[type] ?? (type.startsWith('status.') ? 'الحالة: ' + (STATUS[type.slice(7)] ?? type.slice(7)) : type);

// أسعار باقات المنصة بالدينار العراقي دائماً (القاعدة 7)، لا بعملة المتجر، فالرمز IQD من currency.ts لا cur().
export const IQD = (n: number): string => n.toLocaleString('en-US') + ' ' + DINAR;
export const limit = (have: number, max: number | null): string => have + ' من ' + (max == null ? 'بلا حد' : max);
const WHAT: Record<string, string> = { branches: 'الفروع', users: 'المستخدمون' };
export const violations = (p: Plan): string => p.violations.map((v) => `${WHAT[v.what] ?? v.what} ${v.have} من ${v.max}`).join('، ');

/** الحدث التالي المهم في الاشتراك وتاريخه بتوقيت بغداد. */
export function nextEvent(s: Sub): string {
  const d = (t: number | null) => bgdt(Number(t));
  if (s.status === 'suspended') return 'الاشتراك موقوف — تواصل مع إدارة المنصة.';
  if (s.kind === 'partner') return 'اشتراك شريك بلا تاريخ انتهاء.';
  switch (s.status) {
    case 'trial': return 'تنتهي التجربة المجانية ' + d(s.trial_ends_at) + '.';
    case 'active': return 'تنتهي الفترة المدفوعة ' + d(s.period_end) + '، ثم مهلة السماح حتى ' + d(s.grace_ends_at) + '.';
    case 'cancelled_pending': return 'ينتهي الاشتراك ' + d(s.period_end) + ' بطلب الإلغاء.';
    case 'grace': return 'تنتهي مهلة السماح ' + d(s.grace_ends_at) + '، ثم يصير المتجر للقراءة فقط.';
    case 'readonly': return 'المتجر للقراءة فقط منذ ' + d(s.readonly_since) + '.';
    case 'expired': return 'انتهى الاشتراك منذ ' + d(s.readonly_since) + '.';
    default: return '';
  }
}

/** تنبيه ملف التصدير قبل التنزيل (د5)، نص الخادم في lib/domain/export.ts حرفياً. */
export const EXPORT_NOTICE = 'هذا الملف يحوي بيانات حسّاسة: أسماء الزبائن وأرقام هواتفهم وهوياتهم وصورها وتواقيع الأمانات وفواتير المتجر. احفظه في مكان آمن ولا تشاركه.';
export const DOCS = [['terms', 'الشروط'], ['privacy', 'الخصوصية'], ['refund', 'سياسة الاسترداد']] as const;
export const quotePath = (planId: string): string => '/payments/quote?kind=upgrade&plan_id=' + encodeURIComponent(planId);
