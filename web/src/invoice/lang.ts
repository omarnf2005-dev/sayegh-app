// L.13.1 (docs/migration-plan.md «17. L»، أجوبة المالك 22 و23 في 2026-12-29، واختياره 2026-12-31 «كردية وعربية معاً في الفاتورة نفسها،
// والكوردية أولاً»): لغة ما يُطبع في الفاتورة وورقة الشراء ومستند المرتجع. تتبع إعداد المتجر «المحل في إقليم كوردستان»، لا لغة الشاشة:
// مربعه مطفأ فالعربية وحدها كما اليوم، ومشغّل فكل تسمية بالكوردية ثم العربية. بلا React فتختبره test-pg مباشرة.
// والقاموس الكردي هو ckb.ts نفسه، جزء يُحمَّل عند الطلب ويخزّنه عامل الخدمة عند التثبيت، فلا يكبر الجزء الرئيسي ويُطبع دون اتصال.
// ولخيار ثالث لاحقاً (الكوردية وحدها) تكفي قيمة ثالثة لـ InvLang وفرع في it().
import { ar, type Key } from '../i18n/ar.ts';
import { ckbFont } from '../i18n/lang.ts';
import type { Vars } from '../i18n/t.ts';
import { both } from '../../../lib/i18n/both.ts';

export { both }; // L.13.2: الضمّ نفسه في صفحات الخادم العامة (lib/i18n/pub.ts)

export type InvLang = 'ar' | 'ckb_ar';
type Cat = Readonly<Record<string, string>>;

let K: Cat | null = null, loading: Promise<void> | null = null;

/** يحمّل القاموس الكردي للفاتورة مرة (وخطه إن أُعطيت الصفحة). وإن تعذّر بقيت الفاتورة بالعربية وتُعاد المحاولة في الطلب التالي. */
export function loadInvCkb(doc?: Document): Promise<void> {
  if (doc) ckbFont(doc);
  if (!loading) loading = import('../i18n/ckb.ts').then((m) => { K = m.ckb; }, () => { loading = null; });
  return loading;
}
export const invCkbReady = (): boolean => K !== null;

/** لغة الفاتورة من «معلومات الفاتورة»: الاثنتان حين المربع مشغّل والقاموس محمّل، وإلا العربية. */
export const invLangOf = (info: { kurdistan: boolean }): InvLang => (info.kurdistan && K ? 'ckb_ar' : 'ar');

const fill = (s: string, vars?: Vars): string =>
  !vars ? s : s.replace(/\{(\w+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));

/** نص الفاتورة المطبوع بلغتها: العربية كما t() (فما يُطبع اليوم لا يتغير حرفاً)، أو الكوردية مع العربية. ومفتاح بلا نص كردي بالعربية. */
export function it(l: InvLang, key: Key, vars?: Vars): string {
  const a = ar[key], k = l === 'ckb_ar' && K ? K[key] : undefined;
  return fill(k ? both(k, a) : a, vars);
}
