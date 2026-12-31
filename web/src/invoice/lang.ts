// L.13.1 (docs/migration-plan.md «17. L»، أجوبة المالك 22 و23 في 2026-12-29، واختياره 2026-12-31 «كردية وعربية معاً في الفاتورة نفسها،
// والكوردية أولاً»): لغة ما يُطبع في الفاتورة وورقة الشراء ومستند المرتجع. تتبع إعداد المتجر «المحل في إقليم كوردستان»، لا لغة الشاشة:
// مربعه مطفأ فالعربية وحدها كما اليوم، ومشغّل فكل تسمية بالكوردية ثم العربية. بلا React فتختبره test-pg مباشرة.
// والقاموس الكردي هو ckb.ts نفسه، جزء يُحمَّل عند الطلب ويخزّنه عامل الخدمة عند التثبيت، فلا يكبر الجزء الرئيسي ويُطبع دون اتصال.
// ولخيار ثالث لاحقاً (الكوردية وحدها) تكفي قيمة ثالثة لـ InvLang وفرع في it().
import { ar, type Key } from '../i18n/ar.ts';
import { ckbFont } from '../i18n/lang.ts';
import type { Vars } from '../i18n/t.ts';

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

// الفواصل التي تبقى مرة واحدة بين الكلمات: · و : و ( و ) و - ، والخانات {…}
const SPLIT = /(\{\w+\}|\s*[·:()-]\s*)/;
const isSep = (x: string) => /^\{\w+\}$/.test(x) || /^\s*[·:()-]\s*$/.test(x);
const words = (x: string) => x.trim().split(/\s+/).filter(Boolean);

/** قطعتان من النص بين الفواصل: المشترك من أولهما وآخرهما مرة، والباقي «کوردی / عربي»، بمسافات القطعة العربية حولها. */
function pair(k: string, a: string): string {
  if (k.trim() === a.trim()) return a;
  const kw = words(k), aw = words(a);
  let pre = 0, suf = 0;
  while (pre < kw.length - 1 && pre < aw.length - 1 && kw[pre] === aw[pre]) pre++;
  while (suf < kw.length - pre - 1 && suf < aw.length - pre - 1 && kw[kw.length - 1 - suf] === aw[aw.length - 1 - suf]) suf++;
  const mid = kw.slice(pre, kw.length - suf).join(' ') + ' / ' + aw.slice(pre, aw.length - suf).join(' ');
  const lead = a.match(/^\s*/)![0], trail = a.match(/\s*$/)![0];
  return lead + [...aw.slice(0, pre), mid, ...aw.slice(aw.length - suf)].join(' ') + trail;
}

/** القالب باللغتين قبل ملء خاناته: الجملة الطويلة سطران (الكوردية ثم العربية)، والتسمية قطعة قطعة بين الفواصل نفسها، وإن اختلف
 *  ترتيب الفواصل أو الخانات بين اللغتين فالقالبان كاملين «کوردی / عربي». */
export function both(k: string, a: string): string {
  if (k === a) return a;
  const kt = k.split(SPLIT), at = a.split(SPLIT);
  if (at.length === 1 && words(a).length > 3) return k + '\n' + a;
  const shape = (t: string[]) => t.filter(isSep).map((x) => x.trim()).join('|');
  if (kt.length !== at.length || shape(kt) !== shape(at)) return k + ' / ' + a;
  if (kt.some((x, i) => !isSep(x) && (x.trim() === '') !== ((at[i] ?? '').trim() === ''))) return k + ' / ' + a;
  return at.map((x, i) => (isSep(x) || x.trim() === '' ? x : pair(kt[i] ?? '', x))).join('');
}

/** نص الفاتورة المطبوع بلغتها: العربية كما t() (فما يُطبع اليوم لا يتغير حرفاً)، أو الكوردية مع العربية. ومفتاح بلا نص كردي بالعربية. */
export function it(l: InvLang, key: Key, vars?: Vars): string {
  const a = ar[key], k = l === 'ckb_ar' && K ? K[key] : undefined;
  return fill(k ? both(k, a) : a, vars);
}
