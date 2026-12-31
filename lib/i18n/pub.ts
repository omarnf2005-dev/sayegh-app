// L.13.2 (docs/migration-plan.md «17. L»؛ أجوبة المالك 22 و23، واختياره 2026-12-31 «كردية وعربية معاً ... والكوردية أولاً»): نصوص
// الصفحات العامة التي يرسمها الخادم (بوابة الزبون وبوابة الورشة في lib/api/public.ts)، بالعربية كما كانت حرفاً بحرف، وبالكوردية ثم
// العربية لمتجر شغّل «المحل في إقليم كوردستان»، كالفاتورة المطبوعة (L.13.1). الإعداد إعداد المتجر، فالزائر بلا لغة شاشة.
// والرابط غير الصالح لا متجر له، فيبقى عربياً.
import { both } from './both.ts';

export const PUB_AR = {
  'pub.brand': 'ذَهَب',
  'pub.invalid': 'الرابط غير صالح',
  'pub.more': 'المزيد',
  'pub.c.hello': 'أهلاً {name}',
  'pub.c.amanat': 'أماناتكم لدينا',
  'pub.c.wk': '{w}غ · عيار {k}',
  'pub.c.due': 'موعد الاستلام {due}',
  'pub.c.none': 'لا أمانات مفتوحة.',
  'pub.c.shown': 'قطع معروضة',
  'pub.c.karat': 'عيار {k}',
  'pub.c.gram': '{w} غرام',
  'pub.c.from': 'يبدأ من {v}',
  'pub.c.wa': 'تواصل عبر واتساب',
  'pub.c.book': 'السلام عليكم، أرغب بحجز: {name} {w}غ عيار {k} ({barcode})',
  'pub.c.none_shown': 'لا قطع معروضة حالياً.',
  'pub.reason.check': 'فحص',
  'pub.reason.repair': 'إصلاح',
  'pub.reason.warranty': 'ضمان',
  'pub.reason.other': 'أخرى',
  'pub.w.from': 'أوامر الشغل من {store}',
  'pub.w.open': 'جديد',
  'pub.w.in_production': 'قيد التصنيع',
  'pub.w.ready': 'جاهز',
  'pub.w.line': 'داخل {w_in}غ عيار {k} · متوقع {w_exp}غ · تسليم {due}',
  'pub.w.b_production': 'قيد التصنيع',
  'pub.w.b_ready': 'جاهز للاستلام',
  'pub.w.none': 'لا أوامر مفتوحة.',
} as const;
export type PubKey = keyof typeof PUB_AR;

/** الكوردية (السورانية) بالخانات نفسها، يراجعها المنسّق (docs/review/ckb-L13.2.md). */
export const PUB_CKB: Readonly<Record<PubKey, string>> = {
  'pub.brand': 'ذَهَب',
  'pub.invalid': 'بەستەرەکە دروست نییە',
  'pub.more': 'زیاتر',
  'pub.c.hello': 'بەخێربێیت {name}',
  'pub.c.amanat': 'ئەمانەتەکانتان لای ئێمە',
  'pub.c.wk': '{w}گ · عەیار {k}',
  'pub.c.due': 'کاتی وەرگرتنەوە {due}',
  'pub.c.none': 'هیچ ئەمانەتێکی کراوە نییە.',
  'pub.c.shown': 'پارچە پیشاندراوەکان',
  'pub.c.karat': 'عەیار {k}',
  'pub.c.gram': '{w} گرام',
  'pub.c.from': 'دەست پێدەکات لە {v}',
  'pub.c.wa': 'پەیوەندی لە ڕێگەی واتساپەوە',
  'pub.c.book': 'سڵاو، دەمەوێت ئەمەم بۆ ڕابگرن: {name} {w}گ عەیار {k} ({barcode})',
  'pub.c.none_shown': 'لە ئێستادا هیچ پارچەیەک پیشان نادرێت.',
  'pub.reason.check': 'پشکنین',
  'pub.reason.repair': 'چاککردنەوە',
  'pub.reason.warranty': 'گەرەنتی',
  'pub.reason.other': 'هی تر',
  'pub.w.from': 'فەرمانەکانی کار لە {store}',
  'pub.w.open': 'نوێ',
  'pub.w.in_production': 'لە دروستکردندایە',
  'pub.w.ready': 'ئامادەیە',
  'pub.w.line': 'هاتوو {w_in}گ عەیار {k} · چاوەڕوانکراو {w_exp}گ · ڕادەستکردن {due}',
  'pub.w.b_production': 'لە دروستکردندایە',
  'pub.w.b_ready': 'ئامادەی وەرگرتنە',
  'pub.w.none': 'هیچ فەرمانێکی کراوە نییە.',
};

export type PubLang = 'ar' | 'ckb_ar';
export type PubVars = Readonly<Record<string, string | number>>;

/** لغة الصفحة من إعداد المتجر inv_kurdistan (0012)، كالفاتورة المطبوعة. */
export const pubLangOf = (st: { inv_kurdistan?: unknown } | null | undefined): PubLang => (st && Number(st.inv_kurdistan) === 1 ? 'ckb_ar' : 'ar');

const fill = (s: string, vars?: PubVars): string =>
  !vars ? s : s.replace(/\{(\w+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));

/** النص بلغة الصفحة، قبل الترميز لـ HTML: العربية كما كانت، أو الكوردية مع العربية (both). */
export function pt(l: PubLang, key: PubKey, vars?: PubVars): string {
  return fill(l === 'ckb_ar' ? both(PUB_CKB[key], PUB_AR[key]) : PUB_AR[key], vars);
}

/** رسالة كاملة (نص واتساب الجاهز): الكوردية سطراً ثم العربية سطراً، لا كلمة كلمة. */
export function ptLines(l: PubLang, key: PubKey, vars?: PubVars): string {
  return l === 'ckb_ar' ? fill(PUB_CKB[key], vars) + '\n' + fill(PUB_AR[key], vars) : fill(PUB_AR[key], vars);
}

const REASON: Record<string, PubKey> = { 'فحص': 'pub.reason.check', 'إصلاح': 'pub.reason.repair', 'ضمان': 'pub.reason.warranty', 'أخرى': 'pub.reason.other' };
/** سبب الأمانة المخزَّن (lib/domain/ops.ts) بلغة الصفحة، وغيره كما خُزّن. */
export const reasonOf = (l: PubLang, v: string): string => (REASON[v] ? pt(l, REASON[v]) : v);
