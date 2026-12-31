// L.12.0 (docs/migration-plan.md «17. L»): لغة الشاشات. العربية هي الأصل، والكردية السورانية (ckb) قاموس جزئي في ckb.ts يُحمَّل عند
// الطلب قبل أول رسم، فلا يدخل الجزء الرئيسي ولا يثقل على من يستعمل العربية. ومفتاح بلا نص كردي يظهر بالعربية. ومنتقي اللغة مخفي
// حتى تُراجع كل النصوص الكردية (قرار المالك 2026-12-31)، فلا يضبط اللغة اليوم إلا dhahab_lang في التخزين المحلي (للاختبار).
// والاتجاه من اليمين إلى اليسار في اللغتين، فلا يتغيّر dir.
import type { Key } from './ar.ts';

export type Lang = 'ar' | 'ckb';
export const LANG_KEY = 'dhahab_lang';
export type Catalogue = Readonly<Partial<Record<string, string>>>;

let cur: Lang = 'ar';
let ckbMain: Catalogue = {};

export const lang = (): Lang => cur;

/** النص الكردي للمفتاح إن كانت اللغة كردية وللمفتاح نص فيها؛ وإلا undefined فيُستعمل العربي. */
export function local(key: Key | string, part?: Catalogue): string | undefined {
  if (cur !== 'ckb') return undefined;
  const own = part && Object.prototype.hasOwnProperty.call(part, key) ? part[key] : undefined;
  if (own !== undefined) return own;
  return Object.prototype.hasOwnProperty.call(ckbMain, key) ? ckbMain[key] : undefined;
}

export function langOf(ls: Pick<Storage, 'getItem'>): Lang {
  let v: string | null = null;
  try { v = ls.getItem(LANG_KEY); } catch { v = null; }
  return v === 'ckb' ? 'ckb' : 'ar';
}

/** يضبط اللغة ويحمّل قاموسها (للاختبارات ولبدء التشغيل). */
export async function useLang(l: Lang, doc?: Document): Promise<void> {
  if (l === 'ckb') ckbMain = (await import('./ckb.ts')).ckb;
  cur = l;
  if (doc) doc.documentElement.lang = l;
}

/** عند بدء الواجهة: اللغة المحفوظة، وقاموسها محمّل، قبل أول رسم. وإن تعذّر تحميله تبقى العربية. */
export function startLang(doc: Document = document, ls: Pick<Storage, 'getItem'> = localStorage): Promise<void> {
  const l = langOf(ls);
  return l === 'ar' ? Promise.resolve() : useLang(l, doc).catch(() => { cur = 'ar'; });
}
