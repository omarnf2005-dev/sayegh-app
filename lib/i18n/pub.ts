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
  // L.13.3: صفحة التحقق من الإيصال (/r/<رمز>)، نصوص عربية جديدة تنتظر موافقة المالك (docs/review/ckb-L13.3.md)
  'pub.r.title': 'التحقق من الإيصال',
  'pub.r.sale': 'فاتورة بيع',
  'pub.r.scrap': 'ورقة شراء كسر',
  'pub.r.return': 'مرتجع بيع',
  'pub.r.no': 'رقم {no}',
  'pub.r.branch': 'فرع {name}',
  'pub.r.date': 'التاريخ {d} · {h}',
  'pub.r.line': '{name} · {w} غ · عيار {k} · {origin}',
  'pub.r.scrap_line': '{w} غ · عيار {k}',
  'pub.r.total': 'الإجمالي {v}',
  'pub.r.paid': 'المدفوع للزبون {v}',
  'pub.r.refund': 'المبلغ المردود نقداً {v}',
  'pub.r.for': 'عن الفاتورة {no}',
  'pub.r.valid': 'سارٍ: مسجَّل لدى المحل كما هو.',
  'pub.r.part': 'أُرجع منه جزء: {nos}',
  'pub.r.full': 'أُرجع كاملاً: {nos}',
  'pub.r.exchanged': 'استُعمل في استبدال: الفاتورة {no}',
  'pub.r.none': 'لم يُعثر على هذا الإيصال. إن طُبع الآن فقد يظهر بعد أن يتصل المحل بالخادم.',
  'pub.r.busy': 'طلبات كثيرة من هذا الجهاز. حاول بعد دقيقة.',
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
  'pub.r.title': 'پشتڕاستکردنەوەی پسوولە',
  'pub.r.sale': 'پسوولەی فرۆشتن',
  'pub.r.scrap': 'پەڕەی کڕینی زێڕی شکاو',
  'pub.r.return': 'گەڕاندنەوەی فرۆشتن',
  'pub.r.no': 'ژمارە {no}',
  'pub.r.branch': 'لق {name}',
  'pub.r.date': 'بەروار {d} · {h}',
  'pub.r.line': '{name} · {w} گ · عەیار {k} · {origin}',
  'pub.r.scrap_line': '{w} گ · عەیار {k}',
  'pub.r.total': 'کۆی گشتی {v}',
  'pub.r.paid': 'پارەی دراو بە کڕیار {v}',
  'pub.r.refund': 'بڕی گەڕێندراو بە نەختینە {v}',
  'pub.r.for': 'بۆ پسوولەی {no}',
  'pub.r.valid': 'دروستە: وەک خۆی لای فرۆشگا تۆمار کراوە.',
  'pub.r.part': 'بەشێکی گەڕێندرایەوە: {nos}',
  'pub.r.full': 'بە تەواوی گەڕێندرایەوە: {nos}',
  'pub.r.exchanged': 'لە گۆڕینەوەدا بەکارهات: پسوولەی {no}',
  'pub.r.none': 'ئەم پسوولەیە نەدۆزرایەوە. ئەگەر ئێستا چاپ کرابێت، لەوانەیە دوای ئەوەی فرۆشگاکە پەیوەندی بە ڕاژەکارەوە کرد دەربکەوێت.',
  'pub.r.busy': 'داواکاری زۆر لەم ئامێرەوە. دوای خولەکێک هەوڵ بدەرەوە.',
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
