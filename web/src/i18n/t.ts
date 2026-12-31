// L.1 (docs/migration-plan.md «17. L»): t(مفتاح، متغيرات) تعيد النص العربي من القاموس بعد ملء خاناته {name}، فالنص المبني مثل الذي
// كانت الشيفرة تبنيه حرفاً بحرف. والمفتاح غير الموجود يرفضه TypeScript، والخانة بلا قيمة تبقى كما هي فيظهر الخطأ ولا يُخفى.
import { ar, type Key } from './ar.ts';

export type { Key };
export type Vars = Readonly<Record<string, string | number>>;

export function t(key: Key, vars?: Vars): string {
  const s: string = ar[key];
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
}
