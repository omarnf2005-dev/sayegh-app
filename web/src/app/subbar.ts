// P3-U.2 (docs/migration-plan.md «P3-U: PR plan»): نص شريط حالة الاشتراك، بلا React. من حالة المتجر على الجهاز (storeStatus في
// client/entitlement.ts، بالوقت الفعّال) والدور. التجربة: الأيام الباقية. والإلغاء المجدول: تاريخ الانتهاء. والسماح: تاريخ نهايته.
// والقراءة فقط والمنتهي والموقوف: الحالة، ولغير المالك «تواصل مع مالك المتجر». والفعّال بلا ما يُقال: لا شريط. والتواريخ بتوقيت بغداد.
// والتصريح بعد valid_until (stale) يضيف متى آخر تحقق. والشريط عرض فقط: لا يمنع إدخالاً ولا مزامنة ولا إرسالاً. والحالة من تصريح لا
// يُتحقق من توقيعه على الجهاز، فمتصلاً يتجدّد مع كل قراءة من الخادم، ورفض الخادم هو الحكم.
import type { Status } from '../client/index.ts';
import { t } from '../i18n/t.ts';

export type Tone = 'info' | 'warn' | 'bad';
export type Bar = { tone: Tone; text: string; hint: string; stale: string } | null;

/** تاريخ ووقت بتوقيت بغداد، بالأرقام كبقية الشاشات (en-GB): 01/07/2026 09:30. */
export const bgdt = (tv: number): string => new Date(tv).toLocaleString('en-GB', { timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '');
/** The date alone, Baghdad time (U5, design report m3): the trial bar ends on a day, and a time next to the date read as the date. */
export const bgd = (tv: number): string => new Date(tv).toLocaleDateString('en-GB', { timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', year: 'numeric' });

/** العدد بصيغته العربية: يوم واحد، يومان، 3 أيام، 11 يوماً. */
export function days(n: number): string {
  if (n <= 0) return t('subbar_m.1');
  if (n === 1) return t('subbar_m.2');
  if (n === 2) return t('subbar_m.3');
  return n + ' ' + (n % 100 >= 3 && n % 100 <= 10 ? t('subbar_m.4') : t('subbar_m.5'));
}

export const CONTACT_OWNER = t('subbar_m.6');

type In = (Status & { ent: { server_time: number }; now: number; stale: boolean }) | null;
export function barOf(x: In, role: string): Bar {
  if (!x) return null;
  const owner = role === 'owner', end = x.access_ends_at;
  const stale = x.stale ? t('subbar_m.7') + ' ' + bgdt(x.ent.server_time) + t('subbar_m.8') : '';
  const mk = (tone: Tone, text: string, contact = false): Bar => ({ tone, text, hint: contact && !owner ? CONTACT_OWNER : '', stale });
  switch (x.status) {
    case 'trial': return mk('info', t('subbar_m.9') + ' ' + days(Number(x.days_left)) + t('subbar_m.10') + ' ' + bgd(Number(end)) + '.');
    case 'cancelled_pending': return mk('warn', t('subbar_m.11') + ' ' + bgdt(Number(end)) + '.');
    case 'grace': return mk('warn', t('subbar_m.12') + ' ' + bgdt(Number(end)) + t('subbar_m.13'), true);
    case 'readonly': return mk('bad', t('subbar_m.14') + ' ' + bgdt(Number(x.readonly_since)) + t('subbar_m.15'), true);
    case 'expired': return mk('bad', t('subbar_m.16'), true);
    case 'suspended': return mk('bad', t('subbar_m.17'), true);
    default: return x.stale ? mk('info', t('subbar_m.18')) : null;
  }
}
