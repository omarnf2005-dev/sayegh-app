// L.11.6 (docs/migration-plan.md «17. L»): القيم التي يحفظها الخادم ويقارنها بالعربية (حالات القطعة وأنواع سطور سجل المراجعة) لا
// تتغيّر في القاعدة ولا في العمليات. ولعرضها: vlabel(قيمة) تبحث عن القيمة في مفاتيح val.* من القاموس، فتعيد تسميتها بلغة القاموس،
// والتسمية العربية هي القيمة نفسها، فلا يتغيّر شيء على الشاشة بالعربية. وقيمة ليست في الجدول (منشأ أو فرع سمّاه المحل) تظهر كما هي.
// والحارس test-pg/i18n.test.js: كل نوع تدقيق يكتبه الخادم وكل حالة قطعة في الجدول.
import { ar, type Key } from './ar.ts';
import { t } from './t.ts';

const BY_VALUE: ReadonlyMap<string, Key> = new Map(
  (Object.keys(ar) as Key[]).filter((k) => k.startsWith('val.')).map((k) => [ar[k] as string, k] as const),
);

/** تسمية قيمة مخزّنة للعرض؛ القيمة نفسها إن لم تكن في الجدول. */
export function vlabel(v: unknown): string {
  const s = v == null ? '' : String(v);
  const k = BY_VALUE.get(s);
  return k ? t(k) : s;
}
