// M3.8.4 (خطة M3.8): ما تعرضه الباقات والإعدادات والمستندات القانونية في لوحة المنصة بلا React، كـ plansView وsettingsView وlegalView في
// public/admin.html: قيم نموذج الباقة (الجديدة بافتراضيات القديمة)، والحد «∞» بلا حد، والميزات بأسمائها، ولون حالة المستند، وقيم نموذج
// الإعدادات كما يعيدها الخادم. والحمولات نفسها في bodies.ts (planBody وsettingsBody).
import { FL } from './labels.ts';
import { SF_ALL, type PlanForm } from './bodies.ts';
import { t } from '../i18n/ar-admin.ts';

export type Plan = {
  id: string; code: string; name: string; description: string; active: boolean | number; visible: boolean | number; internal?: boolean | number; sort: number;
  trial_eligible: boolean | number; max_branches: number | null; max_users: number | null; features: Record<string, boolean>;
  prices: { month: number | null; quarter: number | null; year: number | null }; subscribers: number;
};
const str = (n: number | null | undefined) => (n == null ? '' : String(n));
/** نموذج الباقة كـ planForm: الموجودة بقيمها، والجديدة بافتراضيات القديمة (ترتيب 100، وفرع واحد، و3 مستخدمين، ومفعّلة وظاهرة وتسمح بالتجربة). */
export function planFormOf(p: Plan | null): PlanForm {
  if (!p) return { code: '', name: '', description: '', sort: '100', max_branches: '1', max_users: '3', month: '', quarter: '', year: '', features: {}, active: true, visible: true, trial_eligible: true };
  return {
    code: p.code, name: p.name, description: p.description || '', sort: String(p.sort), max_branches: str(p.max_branches), max_users: str(p.max_users),
    month: str(p.prices.month), quarter: str(p.prices.quarter), year: str(p.prices.year), features: { ...p.features }, active: !!p.active, visible: !!p.visible, trial_eligible: !!p.trial_eligible,
  };
}
/** الحد كالقديمة: «∞» بلا حد. */
export const lim = (n: number | null | undefined): string => (n == null ? '∞' : String(n));
/** الميزات المفعّلة بأسمائها مفصولة بفاصلة عربية، و«—» لغيابها. */
export const featureText = (f: Record<string, boolean>): string => Object.keys(f).filter((k) => f[k]).map((k) => FL[k] || k).join('، ') || '—';

/** لون حالة المستند القانوني بلغة وسم الحالة، كالقديمة. */
export const LCOL: Record<string, string> = { published: 'active', draft: 'trial', archived: 'readonly' };
/** المتغيرات التي يقبلها النص عند النشر، كما في القديمة. */
export const LEGAL_VARS = '{trial_days} {outage_hours} {review_days_min} {review_days_max} {payout_days_min} {payout_days_max} {last_updated}';
export const PUBLISH_CONFIRM = t('adm_catalog_m.1');

export type Settings = Record<string, unknown> & { expiry_notice_days: number[]; trial_plan_code: string };
/** قيم نموذج الإعدادات كما يعيدها الخادم: الحقول العددية نصاً، وأيام التنبيه مفصولة بفاصلة كالقديمة. */
export function settingsFormOf(s: Settings): { values: Record<string, string>; notice: string; trial: string } {
  const values: Record<string, string> = {};
  for (const [k] of SF_ALL) values[k] = s[k] == null ? '' : String(s[k]);
  return { values, notice: (s.expiry_notice_days || []).join(', '), trial: s.trial_plan_code || '' };
}
