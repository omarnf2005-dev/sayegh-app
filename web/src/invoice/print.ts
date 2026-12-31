// INV.6 (docs/migration-plan.md «12. INV»، «الفاتورة المطبوعة»): ما يُطبع في الفاتورة ولا يحتاج React، فتختبره test-pg مباشرة.
import { t } from '../i18n/t.ts';

const BG = 'Asia/Baghdad';
/** التاريخ (اليوم/الشهر/السنة) والساعة بتوقيت بغداد، كما يُطبعان في الفاتورة، أياً كانت منطقة الجهاز. */
export const bdDate = (t: number): string => new Date(t).toLocaleDateString('en-GB', { timeZone: BG });
export const bdTime = (t: number): string => new Date(t).toLocaleTimeString('en-GB', { timeZone: BG, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** «رقم مؤقت» قبل الرقم النهائي: مؤقت- وآخر 6 أحرف من معرّف العملية. لا يُخزَّن ولا يُرسل، ويحلّ محله الرقم عند المزامنة. */
export const tempNo = (opId: string): string => t('inv.temp', { id: opId.slice(-6) });
/** سطر الدفع: نقدي، أو البطاقة بما كُتب من المصرف أو الجهاز وآخر 4 أرقام ورقم عملية الجهاز، ثم القبض. */
export function payLine(inv: { pay: string; card_bank?: string | null; card_last4?: string | null; card_no?: string | null | undefined }): string {
  if (inv.pay !== 'card') return t('inv.cash');
  const no = (inv.card_no || '').trim();
  return t('inv.card') + (inv.card_bank ? ': ' + inv.card_bank : '') + (inv.card_last4 ? ' · ' + t('inv.card_end', { n: inv.card_last4 }) : '') + (no ? ' · ' + t('inv.card_no', { n: no }) : '') + ' · ' + t('inv.paid');
}
