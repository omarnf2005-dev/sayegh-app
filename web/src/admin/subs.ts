// M3.8.2 (خطة M3.8، التصميم المعتمد Admin.dc.html): ما تعرضه الرئيسية والمشتركون بلا React: التواريخ كـ dt وdd في public/admin.html،
// وشريط الحالات القابل للنقر للتصفية، وطوابير القرار (الإيصالات والاسترداد وما ينتهي خلال 7 أيام بحدّ الخادم 20، القرار 6)، و«المتبقي».
import { can, SL, type Admin } from './labels.ts';
import { t } from '../i18n/ar-admin.ts';

const pad = (n: number) => String(n).padStart(2, '0');
/** التاريخ والوقت المحليان كـ dt في القديمة، و«—» لغيابه. */
export const dt = (tv: unknown): string => {
  if (!tv) return '—';
  const d = new Date(Number(tv));
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
};
/** التاريخ وحده كـ dd في القديمة. */
export const dd = (tv: unknown): string => (tv ? dt(tv).slice(0, 10) : '—');
/** المتبقي كالقديمة: «—» لغيابه، وإلا «N يوم». */
export const left = (d: unknown): string => (d == null ? '—' : d + ' ' + t('adm_subs_m.1'));
/** المال بالدينار كما يعيده الخادم، كـ money في القديمة. */
export const money = (n: unknown): string => (n == null ? '—' : Number(n).toLocaleString('en-US'));

/** ترتيب الحالات في الشريط كما في التصميم، و«إلغاء مجدول» حين يكون عدده أكثر من صفر وحده. */
export const STRIP = ['active', 'trial', 'grace', 'readonly', 'expired', 'suspended'] as const;
export type StripItem = { status: string; label: string; count: number };
export function strip(by: Record<string, number>, total: number): StripItem[] {
  const out: StripItem[] = [{ status: '', label: t('adm_subs_m.2'), count: total }];
  for (const k of STRIP) out.push({ status: k, label: SL[k] as string, count: by[k] || 0 });
  if ((by.cancelled_pending || 0) > 0) out.push({ status: 'cancelled_pending', label: SL.cancelled_pending as string, count: by.cancelled_pending as number });
  return out;
}

/** حدّ الخادم لقوائم الرئيسية (/overview، أول 20). */
export const CAP = 20;
export const CAPPED = t('adm_subs_m.3');
/** العدد بصيغته العربية: [لا شيء، واحد، اثنان، من 3 إلى 10، من 11]. */
export function count(n: number, w: readonly [string, string, string, string, string]): string {
  if (n === 0) return w[0];
  if (n === 1) return w[1];
  if (n === 2) return w[2];
  return n + ' ' + (n % 100 >= 3 && n % 100 <= 10 ? w[3] : w[4]);
}
const PAYS = [t('adm_subs_m.4'), t('adm_subs_m.5'), t('adm_subs_m.6'), t('adm_subs_m.7'), t('adm_subs_m.8')] as const;
const REFS = [t('adm_subs_m.9'), t('adm_subs_m.10'), t('adm_subs_m.11'), t('adm_subs_m.12'), t('adm_subs_m.13')] as const;
const SUBS = [t('adm_subs_m.14'), t('adm_subs_m.15'), t('adm_subs_m.16'), t('adm_subs_m.17'), t('adm_subs_m.18')] as const;
export type Queue = { key: 'payments' | 'refunds' | 'expiring'; title: string; note: string; action: string; to: string };
/** طوابير القرار أعلى الصفحة. الإيصالات والاسترداد لمن يرى المدفوعات وحده (المالك والمالية). */
export function queues(o: { pending_payments?: number; pending_refunds?: number; expiring_paid?: unknown[] }, admin: Admin | null): Queue[] {
  const out: Queue[] = [];
  if (can(admin, 'owner', 'finance')) {
    const p = o.pending_payments || 0, r = o.pending_refunds || 0;
    out.push({ key: 'payments', title: count(p, PAYS), note: t('adm_subs_m.19'), action: t('adm_subs_m.20'), to: '/admin/payments' });
    out.push({ key: 'refunds', title: count(r, REFS), note: t('adm_subs_m.21'), action: t('adm_subs_m.22'), to: '/admin/payments?tab=refunds' });
  }
  const n = (o.expiring_paid || []).length;
  out.push({ key: 'expiring', title: n >= CAP ? t('adm_subs_m.23') : count(n, SUBS), note: t('adm_subs_m.24') + (n >= CAP ? ' · ' + CAPPED : ''), action: t('adm_subs_m.25'), to: '/admin/subs?expiring=7' });
  return out;
}
/** خيارات «ينتهي خلال» والترتيب كالقديمة. */
export const EXPIRING: ReadonlyArray<readonly [string, string]> = [['', '—'], ['3', t('adm_subs_m.26')], ['7', t('adm_subs_m.27')], ['14', t('adm_subs_m.28')], ['30', t('adm_subs_m.29')]];
export const SORTS: ReadonlyArray<readonly [string, string]> = [['created', t('adm_subs_m.30')], ['expiry', t('adm_subs_m.31')], ['name', t('adm_subs_m.32')], ['activity', t('adm_subs_m.33')]];
/** تصفية «ينتهي خلال» في الخادم تشمل التجارب أيضاً. */
export const EXPIRING_NOTE = t('adm_subs_m.34');
