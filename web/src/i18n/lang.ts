// L.12.0 (docs/migration-plan.md «17. L»): لغة الشاشات. العربية هي الأصل، والكردية السورانية (ckb) قاموس جزئي في ckb.ts يُحمَّل عند
// الطلب قبل أول رسم، فلا يدخل الجزء الرئيسي ولا يثقل على من يستعمل العربية. ومفتاح بلا نص كردي يظهر بالعربية. وكان منتقي اللغة مخفياً
// حتى تُراجع كل النصوص الكردية (قرار المالك 2026-12-31)، وظهر في «حسابي» (L.12.22) بعد مراجعتها: يحفظ dhahab_lang لهذا الجهاز ويُعاد الفتح.
// والاتجاه من اليمين إلى اليسار في اللغتين، فلا يتغيّر dir.
import type { Key } from './ar.ts';

export type Lang = 'ar' | 'ckb';
export const LANG_KEY = 'dhahab_lang';
export type Catalogue = Readonly<Partial<Record<string, string>>>;

// L.12.11: كل قاموس جزء كردي هنا، والحارس يثبت أن كل ملف ckb-<الجزء>.ts مذكور.
const CKB_PARTS: ReadonlyArray<() => Promise<{ ckb: Catalogue }>> = [
  () => import('./ckb-workshop.ts'),
  () => import('./ckb-suppliers.ts'),
  () => import('./ckb-reports.ts'),
  () => import('./ckb-analytics.ts'),
  () => import('./ckb-admin.ts'),
];

let cur: Lang = 'ar';
let ckbMain: Catalogue = {};
// L.12.17: رسائل الخادم بالكردية، برموز lib/i18n/srv-ar.ts (srv-ckb.ts)، في قاموس منفصل لأن رموزها قد تشبه مفاتيح الشاشات.
let ckbSrv: Catalogue = {};

export const lang = (): Lang => cur;

/** L.12.17: قالب رسالة الخادم بالكردية لرمزها إن كانت اللغة كردية وله نص؛ وإلا undefined فتبقى رسالة الخادم العربية. */
export function srvLocal(key: string): string | undefined {
  if (cur !== 'ckb') return undefined;
  return Object.prototype.hasOwnProperty.call(ckbSrv, key) ? ckbSrv[key] : undefined;
}

/** النص الكردي للمفتاح إن كانت اللغة كردية وللمفتاح نص فيها؛ وإلا undefined فيُستعمل العربي. */
export function local(key: Key | string, part?: Catalogue): string | undefined {
  if (cur !== 'ckb') return undefined;
  const own = part && Object.prototype.hasOwnProperty.call(part, key) ? part[key] : undefined;
  if (own !== undefined) return own;
  return Object.prototype.hasOwnProperty.call(ckbMain, key) ? ckbMain[key] : undefined;
}

/** L.12.22: يحفظ اختيار اللغة لهذا الجهاز؛ وتظهر عند الفتح التالي (startLang). */
export function chooseLang(ls: Pick<Storage, 'setItem'>, l: Lang): void { try { ls.setItem(LANG_KEY, l); } catch { /* تخزين ممنوع: تبقى اللغة كما هي */ } }

export function langOf(ls: Pick<Storage, 'getItem'>): Lang {
  let v: string | null = null;
  try { v = ls.getItem(LANG_KEY); } catch { v = null; }
  return v === 'ckb' ? 'ckb' : 'ar';
}

// L.12.1: خط Tajawal بلا حروف السورانية (ە ڕ ڵ ێ ۆ گ چ ژ ی ک)، فالكردية بخط Noto Sans Arabic من مضيف Tajawal نفسه وبأوزانه المستعملة،
// يُحمَّل حين تُختار الكردية وحدها فلا يحمّل مستعمل العربية شيئاً جديداً. ويطبّقه index.css على :root:lang(ckb)، وعامل الخدمة يخزّنه.
export const CKB_FONT = 'https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@400;500;700;800&display=swap';
export function ckbFont(doc: Document): void {
  if (doc.querySelector('link[data-ckb-font]')) return;
  const l = doc.createElement('link');
  l.rel = 'stylesheet'; l.href = CKB_FONT; l.dataset.ckbFont = '';
  doc.head.appendChild(l);
}

/** يضبط اللغة ويحمّل قاموسها وخطها (للاختبارات ولبدء التشغيل). */
export async function useLang(l: Lang, doc?: Document): Promise<void> {
  if (l === 'ckb') {
    // L.12.11: قواميس الأجزاء الكردية (ckb-<الجزء>.ts) تُحمَّل مع الرئيسي، ومفاتيحها لا تتكرر بين القواميس (يثبته الحارس)، فتُجمع في واحد
    const [srvM, ...all] = await Promise.all([import('./srv-ckb.ts'), import('./ckb.ts'), ...CKB_PARTS.map((f) => f())]);
    ckbMain = Object.assign({}, ...all.map((m) => m.ckb));
    ckbSrv = srvM.ckb;
  }
  cur = l;
  if (doc) { doc.documentElement.lang = l; if (l === 'ckb') ckbFont(doc); }
}

/** عند بدء الواجهة: اللغة المحفوظة، وقاموسها محمّل، قبل أول رسم. وإن تعذّر تحميله تبقى العربية. */
export function startLang(doc: Document = document, ls: Pick<Storage, 'getItem'> = localStorage): Promise<void> {
  const l = langOf(ls);
  return l === 'ar' ? Promise.resolve() : useLang(l, doc).catch(() => { cur = 'ar'; });
}
