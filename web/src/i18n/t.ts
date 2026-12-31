// L.1 (docs/migration-plan.md «17. L»): t(مفتاح، متغيرات) تعيد النص العربي من القاموس بعد ملء خاناته {name}، فالنص المبني مثل الذي
// كانت الشيفرة تبنيه حرفاً بحرف. والمفتاح غير الموجود يرفضه TypeScript، والخانة بلا قيمة تبقى كما هي فيظهر الخطأ ولا يُخفى.
import { ar, type Key } from './ar.ts';

export type { Key };
export type Vars = Readonly<Record<string, string | number>>;

const fill = (s: string, vars?: Vars): string =>
  !vars ? s : s.replace(/\{(\w+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));

export function t(key: Key, vars?: Vars): string {
  return fill(ar[key], vars);
}

/** L.7: قاموس جزء يُحمَّل عند الطلب (شاشات lazy.ts ولوحة المنصة) في ملف `ar-<الجزء>.ts`، فتبقى نصوص الشاشة في جزئها ولا تدخل
 *  الجزء الرئيسي (يثبته e2e/app-lazy.js). و t الجزء تبحث في قاموسه ثم في القاموس العام. */
export function partT<P extends Readonly<Record<string, string>>>(part: P): (key: Key | (keyof P & string), vars?: Vars) => string {
  return (key, vars) => fill(Object.prototype.hasOwnProperty.call(part, key) ? (part[key] as string) : ar[key as Key], vars);
}
