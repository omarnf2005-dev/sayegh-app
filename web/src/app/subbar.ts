// P3-U.2 (docs/migration-plan.md «P3-U: PR plan»): نص شريط حالة الاشتراك، بلا React. من حالة المتجر على الجهاز (storeStatus في
// client/entitlement.ts، بالوقت الفعّال) والدور. التجربة: الأيام الباقية. والإلغاء المجدول: تاريخ الانتهاء. والسماح: تاريخ نهايته.
// والقراءة فقط والمنتهي والموقوف: الحالة، ولغير المالك «تواصل مع مالك المتجر». والفعّال بلا ما يُقال: لا شريط. والتواريخ بتوقيت بغداد.
// والتصريح بعد valid_until (stale) يضيف متى آخر تحقق. والشريط عرض فقط: لا يمنع إدخالاً ولا مزامنة ولا إرسالاً. والحالة من تصريح لا
// يُتحقق من توقيعه على الجهاز، فمتصلاً يتجدّد مع كل قراءة من الخادم، ورفض الخادم هو الحكم.
import type { Status } from '../client/index.ts';

export type Tone = 'info' | 'warn' | 'bad';
export type Bar = { tone: Tone; text: string; hint: string; stale: string } | null;

/** تاريخ ووقت بتوقيت بغداد، بالأرقام كبقية الشاشات (en-GB): 01/07/2026 09:30. */
export const bgdt = (t: number): string => new Date(t).toLocaleString('en-GB', { timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '');

/** العدد بصيغته العربية: يوم واحد، يومان، 3 أيام، 11 يوماً. */
export function days(n: number): string {
  if (n <= 0) return 'أقل من يوم';
  if (n === 1) return 'يوم واحد';
  if (n === 2) return 'يومان';
  return n + ' ' + (n % 100 >= 3 && n % 100 <= 10 ? 'أيام' : 'يوماً');
}

export const CONTACT_OWNER = 'تواصل مع مالك المتجر.';

type In = (Status & { ent: { server_time: number }; now: number; stale: boolean }) | null;
export function barOf(x: In, role: string): Bar {
  if (!x) return null;
  const owner = role === 'owner', end = x.access_ends_at;
  const stale = x.stale ? 'آخر تحقق من الاشتراك ' + bgdt(x.ent.server_time) + '، ويُحدَّث عند الاتصال.' : '';
  const mk = (tone: Tone, text: string, contact = false): Bar => ({ tone, text, hint: contact && !owner ? CONTACT_OWNER : '', stale });
  switch (x.status) {
    case 'trial': return mk('info', 'التجربة المجانية: المتبقي ' + days(Number(x.days_left)) + '، وتنتهي ' + bgdt(Number(end)) + '.');
    case 'cancelled_pending': return mk('warn', 'الاشتراك ملغى، ويبقى فعّالاً حتى ' + bgdt(Number(end)) + '.');
    case 'grace': return mk('warn', 'انتهت مدة الاشتراك. مهلة السماح حتى ' + bgdt(Number(end)) + '، ثم يصير المتجر للقراءة فقط.', true);
    case 'readonly': return mk('bad', 'المتجر للقراءة فقط منذ ' + bgdt(Number(x.readonly_since)) + '. بياناتك محفوظة ويمكن تصديرها.', true);
    case 'expired': return mk('bad', 'انتهى الاشتراك. بياناتك محفوظة ويمكن تصديرها.', true);
    case 'suspended': return mk('bad', 'الاشتراك موقوف — تواصل مع إدارة المنصة.', true);
    default: return x.stale ? mk('info', 'الاشتراك فعّال.') : null;
  }
}
