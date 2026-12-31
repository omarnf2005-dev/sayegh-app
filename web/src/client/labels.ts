// M3.2.0: أسماء العمليات كما LBL في public/core.js، لسجل الجهاز (auL) وسجل المزامنة (sl) والمرفوضات (rej).
/** أسماء العمليات في سجل المزامنة (sl) والمرفوضات (rej)، كما LBL في core.js. */
import { t } from '../i18n/t.ts';
export const LBL: Record<string, string> = {
  'item.add': t('op.item_add'), 'item.stamp': t('op.item_stamp'), 'price.set': t('op.price_set'), 'wage.set': t('op.wage_set'), sale: t('op.sale'), 'scrap.buy': t('op.scrap_buy'),
  'attempt.log': t('op.attempt_log'), 'item.setstatus': t('op.item_setstatus'), 'amanah.add': t('op.amanah_add'), 'amanah.return': t('op.amanah_return'),
  'settings.set': t('op.settings_set'), 'origin.set': t('op.origin_set'), 'review.mark': t('op.review_mark'),
  'labels.set': t('op.labels_set'), 'label.printed': t('op.label_printed'), // M3.4c.2، وفي LBL بـ core.js أيضاً
  'invoice_info.set': t('op.invoice_info_set'), // INV.5
  'sale.return': t('op.sale_return'), // INV.7، كنوع سطر التدقيق في ops.ts
};
export const label = (type: string): string => LBL[type] || type;

/** اسم العملية في سجل الجهاز كما enq في core.js: attempt.log باسم نوعه، والباقي من LBL. */
export const auLabel = (type: string, payload: unknown): string =>
  type === 'attempt.log'
    ? (((k) => (k === 'abandoned' ? t('op.abandoned') : k === 'unstamped' ? t('op.unstamped') : t('op.blocked')))((payload as { kind?: string } | null)?.kind))
    : label(type);
