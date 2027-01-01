// M3.8.0 (docs/migration-plan.md «M3.8: PR plan»): تسميات لوحة مالك المنصة كما في public/admin.html حرفياً (SL وRL وPL وFL وAL وDS وPS
// وFLG وKL وRR والأقسام NAV بأدوارها)، ويطابقها test-pg/admin-web.test.js بقراءة القديمة نفسها. والخادم هو الحكم في كل صلاحية (القرار 4).
import { t } from '../i18n/ar-admin.ts';

export type Role = 'owner' | 'support' | 'finance';
export type Admin = { id: string; name: string; role: Role };

export const SL: Record<string, string> = { trial: t('adm_labels_m.1'), active: t('adm_labels_m.2'), grace: t('adm_labels_m.3'), readonly: t('adm_labels_m.4'), expired: t('adm_labels_m.5'), suspended: t('adm_labels_m.6'), cancelled_pending: t('adm_labels_m.7'), none: '—' };
export const RL: Record<Role, string> = { owner: t('adm_labels_m.8'), support: t('adm_labels_m.9'), finance: t('adm_labels_m.10') };
export const PL: Record<string, string> = { month: t('adm_labels_m.11'), quarter: t('adm_labels_m.12'), year: t('adm_labels_m.13') };
export const FL: Record<string, string> = { workshop: t('adm_labels_m.14'), suppliers: t('adm_labels_m.15'), analytics: t('adm_labels_m.16'), amanat: t('adm_labels_m.17'), customers: t('adm_labels_m.18'), api: t('adm_labels_m.19') };
export const AL: Record<string, string> = {
  'plan.create': t('adm_labels_m.20'), 'plan.update': t('adm_labels_m.21'), 'settings.update': t('adm_labels_m.22'), 'subscription.extend': t('adm_labels_m.23'),
  'subscription.trial': t('adm_labels_m.24'), 'subscription.plan': t('adm_labels_m.25'), 'subscription.suspend': t('adm_labels_m.26'), 'subscription.unsuspend': t('adm_labels_m.27'),
  'subscriber.meta': t('adm_labels_m.28'), 'legal.draft': t('adm_labels_m.29'), 'legal.edit': t('adm_labels_m.30'), 'legal.publish': t('adm_labels_m.31'), 'admin.create': t('adm_labels_m.32'),
  'admin.update': t('adm_labels_m.33'), 'admin.login': t('adm_labels_m.34'), 'payment.approve': t('adm_labels_m.35'), 'payment.reject': t('adm_labels_m.36'), 'refund.decide': t('adm_labels_m.37'),
  'method.create': t('adm_labels_m.38'), 'method.update': t('adm_labels_m.39'),
  'coupon.create': t('adm_labels_m.67'), 'coupon.update': t('adm_labels_m.68'), 'coupon.deactivate': t('adm_labels_m.69'), 'coupon.activate': t('adm_labels_m.70'), // C.2
};
export const DS: Record<string, string> = { draft: t('adm_labels_m.40'), published: t('adm_labels_m.41'), archived: t('adm_labels_m.42') };
export const PS: Record<string, string> = { pending: t('adm_labels_m.43'), submitted: t('adm_labels_m.44'), approved: t('adm_labels_m.45'), rejected: t('adm_labels_m.46'), expired: t('adm_labels_m.5'), cancelled: t('adm_labels_m.47') };
export const FLG: Record<string, string> = { amount_mismatch: t('adm_labels_m.48'), duplicate_proof: t('adm_labels_m.49') };
export const KL: Record<string, string> = { subscribe: t('adm_labels_m.50'), renew: t('adm_labels_m.51'), upgrade: t('adm_labels_m.52') };
export const RR: Record<string, string> = { duplicate: t('adm_labels_m.53'), wrong_amount: t('adm_labels_m.54'), outage: t('adm_labels_m.55') };

/** أقسام اللوحة بأدوارها كـ NAV في القديمة، بترتيبها، ومعها «التحليلات» بعد «المشتركون» (P5-U.2، لأدوار المنصة الثلاثة كمساراتها). */
export const NAV: ReadonlyArray<readonly [string, string, readonly Role[]]> = [
  ['home', t('adm_labels_m.56'), ['owner', 'support', 'finance']],
  ['subs', t('adm_labels_m.57'), ['owner', 'support', 'finance']],
  ['analytics', t('adm_labels_m.16'), ['owner', 'support', 'finance']],
  ['messages', t('adm_labels_m.58'), ['owner', 'support', 'finance']], // P4-U.3
  ['plans', t('adm_labels_m.59'), ['owner', 'support', 'finance']],
  ['coupons', t('adm_labels_m.66'), ['owner', 'support', 'finance']], // C.2: لا يقابله شيء في القديمة
  ['settings', t('adm_labels_m.60'), ['owner', 'support', 'finance']],
  ['payments', t('adm_labels_m.61'), ['owner', 'finance']],
  ['legal', t('adm_labels_m.62'), ['owner', 'support', 'finance']],
  ['admins', t('adm_labels_m.63'), ['owner']],
  ['backups', t('adm_labels_m.64'), ['owner']], // BK.4 (موافقة المالك الصريحة 2026-12-30)، لا يقابله شيء في القديمة
  ['audit', t('adm_labels_m.65'), ['owner', 'finance']],
];

/** هل لدور المدير أحد الأدوار؟ كـ can في القديمة. */
export const can = (admin: Admin | null, ...roles: Role[]): boolean => !!admin && roles.includes(admin.role);
/** الأقسام التي يراها المدير. */
export const navOf = (admin: Admin | null) => NAV.filter((n) => can(admin, ...n[2]));
