// C.2 (docs/migration-plan.md «9. P6» و«18»): أدوات شاشة «الكوبونات» في لوحة المنصة، بلا React لتُختبر وحدها. الخادم الحكم في كل قيمة
// (lib/domain/coupons.ts validate)، فالنموذج يرسل ما كُتب، والرقم غير الصحيح يصل كما هو ليرفضه الخادم برسالته.
import { money } from './subs.ts';
import { PL } from './labels.ts';
import { t } from '../i18n/ar-admin.ts';

const SEP = '\u060c '; // the Arabic comma and a space, as featureText (catalog.ts)

export type Coupon = {
  id: string; code: string; kind: 'percent' | 'fixed'; value: number; max_uses: number; reserved: number; used: number;
  plan_ids: string[]; periods: string[]; expires_on: string | null; active: boolean; note: string; locked: boolean; created_at: number; updated_at: number;
};
export type CouponUse = { store_id: string; store_name: string; order_id: string; status: 'reserved' | 'used' | 'released'; list_price_iqd: number; discount_iqd: number; created_at: number; decided_at: number | null };
export type CouponForm = { code: string; kind: 'percent' | 'fixed'; value: string; max_uses: string; all_plans: boolean; plan_ids: string[]; all_periods: boolean; periods: string[]; expires_on: string; note: string; active: boolean };

export const formOf = (c: Coupon | null): CouponForm => c
  ? { code: c.code, kind: c.kind, value: String(c.value), max_uses: String(c.max_uses), all_plans: !c.plan_ids.length, plan_ids: c.plan_ids, all_periods: !c.periods.length, periods: c.periods, expires_on: c.expires_on || '', note: c.note, active: c.active }
  : { code: '', kind: 'percent', value: '', max_uses: '', all_plans: true, plan_ids: [], all_periods: true, periods: [], expires_on: '', note: '', active: true };

/** الحقل الرقمي: أرقام صحيحة كما هي، وغيرها نص يرفضه الخادم (لا تقريب). */
const num = (s: string): number | string => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : s.trim());

/** جسم الطلب: للجديد كل الحقول، وللمقفل (بعد أول حجز) ما يجوز تعديله وحده، فلا يُرسل ما يرفضه الخادم. */
export function bodyOf(f: CouponForm, c: Coupon | null): Record<string, unknown> {
  const open = { expires_on: f.expires_on || null, note: f.note, active: f.active, max_uses: num(f.max_uses) };
  if (c && c.locked) return open;
  return { ...open, code: f.code.trim(), kind: f.kind, value: num(f.value), plan_ids: f.all_plans ? [] : f.plan_ids, periods: f.all_periods ? [] : f.periods };
}

/** الخصم كما يُقرأ: «20%» أو «5,000 د.ع». */
export const discountText = (c: Pick<Coupon, 'kind' | 'value'>): string => (c.kind === 'percent' ? c.value + '%' : money(c.value) + ' ' + t('adm_coupons.42'));
/** الباقات بأسمائها، أو «كل الباقات». */
export const plansText = (ids: string[], names: Record<string, string>): string => (ids.length ? ids.map((id) => names[id] || id).join(SEP) : t('adm_coupons.12'));
export const periodsText = (ps: string[]): string => (ps.length ? ps.map((p) => PL[p] || p).join(SEP) : t('adm_coupons.14'));
/** «استُعمل 3 من 10»، ومعه المحجوز إن وُجد. */
export const usesText = (c: Pick<Coupon, 'used' | 'max_uses' | 'reserved'>): string =>
  t('adm_coupons.23') + ' ' + c.used + ' ' + t('adm_coupons.24') + ' ' + c.max_uses + (c.reserved ? ' · ' + t('adm_coupons.25') + ' ' + c.reserved : '');
export const USE_STATUS: Record<string, string> = { reserved: t('adm_coupons.33'), used: t('adm_coupons.34'), released: t('adm_coupons.35') };
