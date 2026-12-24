// M3.8.2 (خطة M3.8، التصميم المعتمد Admin.dc.html): ما تعرضه الرئيسية والمشتركون بلا React: التواريخ كـ dt وdd في public/admin.html،
// وشريط الحالات القابل للنقر للتصفية، وطوابير القرار (الإيصالات والاسترداد وما ينتهي خلال 7 أيام بحدّ الخادم 20، القرار 6)، و«المتبقي».
import { can, SL, type Admin } from './labels.ts';

const pad = (n: number) => String(n).padStart(2, '0');
/** التاريخ والوقت المحليان كـ dt في القديمة، و«—» لغيابه. */
export const dt = (t: unknown): string => {
  if (!t) return '—';
  const d = new Date(Number(t));
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
};
/** التاريخ وحده كـ dd في القديمة. */
export const dd = (t: unknown): string => (t ? dt(t).slice(0, 10) : '—');
/** المتبقي كالقديمة: «—» لغيابه، وإلا «N يوم». */
export const left = (d: unknown): string => (d == null ? '—' : d + ' يوم');
/** المال بالدينار كما يعيده الخادم، كـ money في القديمة. */
export const money = (n: unknown): string => (n == null ? '—' : Number(n).toLocaleString('en-US'));

/** ترتيب الحالات في الشريط كما في التصميم، و«إلغاء مجدول» حين يكون عدده أكثر من صفر وحده. */
export const STRIP = ['active', 'trial', 'grace', 'readonly', 'expired', 'suspended'] as const;
export type StripItem = { status: string; label: string; count: number };
export function strip(by: Record<string, number>, total: number): StripItem[] {
  const out: StripItem[] = [{ status: '', label: 'الكل', count: total }];
  for (const k of STRIP) out.push({ status: k, label: SL[k] as string, count: by[k] || 0 });
  if ((by.cancelled_pending || 0) > 0) out.push({ status: 'cancelled_pending', label: SL.cancelled_pending as string, count: by.cancelled_pending as number });
  return out;
}

/** حدّ الخادم لقوائم الرئيسية (/overview، أول 20). */
export const CAP = 20;
export const CAPPED = 'يُعرض أول 20 فقط.';
/** العدد بصيغته العربية: [لا شيء، واحد، اثنان، من 3 إلى 10، من 11]. */
export function count(n: number, w: readonly [string, string, string, string, string]): string {
  if (n === 0) return w[0];
  if (n === 1) return w[1];
  if (n === 2) return w[2];
  return n + ' ' + (n % 100 >= 3 && n % 100 <= 10 ? w[3] : w[4]);
}
const PAYS = ['لا إيصالات دفع', 'إيصال دفع واحد', 'إيصالا دفع', 'إيصالات دفع', 'إيصال دفع'] as const;
const REFS = ['لا طلبات استرداد', 'طلب استرداد واحد', 'طلبا استرداد', 'طلبات استرداد', 'طلب استرداد'] as const;
const SUBS = ['لا اشتراكات', 'اشتراك واحد', 'اشتراكان', 'اشتراكات', 'اشتراكاً'] as const;
export type Queue = { key: 'payments' | 'refunds' | 'expiring'; title: string; note: string; action: string; to: string };
/** طوابير القرار أعلى الصفحة. الإيصالات والاسترداد لمن يرى المدفوعات وحده (المالك والمالية). */
export function queues(o: { pending_payments?: number; pending_refunds?: number; expiring_paid?: unknown[] }, admin: Admin | null): Queue[] {
  const out: Queue[] = [];
  if (can(admin, 'owner', 'finance')) {
    const p = o.pending_payments || 0, r = o.pending_refunds || 0;
    out.push({ key: 'payments', title: count(p, PAYS), note: 'بانتظار المراجعة', action: 'مراجعة', to: '/admin/payments' });
    out.push({ key: 'refunds', title: count(r, REFS), note: 'جديدة', action: 'فتح', to: '/admin/payments?tab=refunds' });
  }
  const n = (o.expiring_paid || []).length;
  out.push({ key: 'expiring', title: n >= CAP ? '20 اشتراكاً أو أكثر' : count(n, SUBS), note: 'تنتهي خلال 7 أيام' + (n >= CAP ? ' · ' + CAPPED : ''), action: 'عرض', to: '/admin/subs?expiring=7' });
  return out;
}
/** خيارات «ينتهي خلال» والترتيب كالقديمة. */
export const EXPIRING: ReadonlyArray<readonly [string, string]> = [['', '—'], ['3', '3 أيام'], ['7', '7 أيام'], ['14', '14 يوماً'], ['30', '30 يوماً']];
export const SORTS: ReadonlyArray<readonly [string, string]> = [['created', 'الأحدث'], ['expiry', 'الأقرب انتهاءً'], ['name', 'الاسم'], ['activity', 'آخر نشاط']];
/** تصفية «ينتهي خلال» في الخادم تشمل التجارب أيضاً. */
export const EXPIRING_NOTE = '«ينتهي خلال» يشمل التجارب والاشتراكات المدفوعة.';
