// M3.2.0: أسماء العمليات كما LBL في public/core.js، لسجل الجهاز (auL) وسجل المزامنة (sl) والمرفوضات (rej).
/** أسماء العمليات في سجل المزامنة (sl) والمرفوضات (rej)، كما LBL في core.js. */
export const LBL: Record<string, string> = {
  'item.add': 'إضافة مخزون', 'item.stamp': 'وسم قطعة', 'price.set': 'تحديث سعر', 'wage.set': 'تعديل أجور', sale: 'بيع', 'scrap.buy': 'شراء كسر',
  'attempt.log': 'تسجيل محاولة', 'item.setstatus': 'تغيير حالة', 'amanah.add': 'استلام أمانة', 'amanah.return': 'تسليم أمانة',
  'settings.set': 'تعديل إعدادات', 'origin.set': 'تعديل منشأ', 'review.mark': 'تمت المراجعة',
  'labels.set': 'إعدادات الملصقات', 'label.printed': 'طباعة ملصق', // M3.4c.2، وفي LBL بـ core.js أيضاً
  'invoice_info.set': 'معلومات الفاتورة', // INV.5
  'sale.return': 'مرتجع بيع', // INV.7، كنوع سطر التدقيق في ops.ts
};
export const label = (t: string): string => LBL[t] || t;

/** اسم العملية في سجل الجهاز كما enq في core.js: attempt.log باسم نوعه، والباقي من LBL. */
export const auLabel = (type: string, payload: unknown): string =>
  type === 'attempt.log'
    ? (((k) => (k === 'abandoned' ? 'قبض غير مؤكد' : k === 'unstamped' ? 'تنبيه وسم' : 'محاولة منع'))((payload as { kind?: string } | null)?.kind))
    : label(type);
