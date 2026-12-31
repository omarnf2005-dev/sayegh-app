// L.12.20 (docs/migration-plan.md «17. L»، الخطوة 8 من خطة تبديل اللغة): أسئلة المساعد الذكي في التحليلات بالكوردية (السورانية).
// answer() (lib/domain/analytics.ts) يجيب بلغة السؤال: كوردي إن كان فيه حرف سوراني خاص (ە ڕ ڵ ێ ۆ ڤ)، أو جاءت الشاشة بـ lang
// 'ckb' ولا كلمة عربية من قواعد المساعد في السؤال؛ وإلا فالعربية كما كانت حرفاً بحرف (golden/cases-analytics.js). وطيّ الحروف
// والأرقام هنا للسؤال الكوردي وحده، فلا يتغير جواب عربي. والكلمات من شاشات الكوردية نفسها (کۆگا، پسوولە، ئەمانەت، زێڕی شکاو،
// عەیار، گرام، پارچە، کڕیاران). يراجعها المنسّق (docs/review/ckb-L12.20.md).

/** حروف لا تكون إلا في الكوردية السورانية، فوجود واحد منها يجعل السؤال كوردياً. */
export const SORANI_ONLY = /[ەڕڵێۆڤ]/;

/** كلمات القواعد العربية للمساعد (بعد norm())، فسؤال فيه واحدة منها عربي وإن جاءت الشاشة بـ lang 'ckb'. */
export const AR_WORDS = /امس|اليوم|الاسبوع|الشهر|السنه|العام|تغطيه|يكفي|ينفد|نفاد|ربح|هامش|امان|سعر|زبائن|عملاء|زبون|فواتير|فاتوره|اشتريت|شراء|كسر|مخزون|عندي|لدي|متوفر|متبقي|بعت|مبيع|بيع|بعنا|عيار/;

/** طيّ السؤال الكوردي للمطابقة وحدها: بلا تشكيل، وحروف السورانية إلى أقرب حرف عربي تطويه norm()، والأرقام الهندية والفارسية
 * إلى اللاتينية. ويُطوى اسم المنشأ بالدالة نفسها فيُطابَق كيفما كُتب. */
export function foldCkb(s: unknown): string {
  return String(s || '')
    .replace(/[\u064B-\u0652\u0640\u200C\u200D]/g, '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/[أإآئ]/g, 'ا').replace(/[ىیێ]/g, 'ي').replace(/ک/g, 'ك').replace(/[ەھة]/g, 'ه').replace(/ۆ/g, 'و')
    .replace(/ڕ/g, 'ر').replace(/ڵ/g, 'ل').replace(/ڤ/g, 'ف').toLowerCase();
}

const words = (...w: string[]): RegExp => new RegExp(w.map((x) => foldCkb(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'));

/** الكلمات الكوردية لكل نية، بترتيب القواعد العربية نفسه (الأول يغلب)، وتُطابَق على السؤال بعد foldCkb. */
export const CKB_RULES = {
  yesterday: words('دوێنێ'),
  today: words('ئەمڕۆ'),
  last_week: words('هەفتەی ڕابردوو', 'هەفتەی پێشوو'),
  week: words('هەفتە'),
  last_month: words('مانگی ڕابردوو', 'مانگی پێشوو'),
  year: words('ئەمساڵ', 'ساڵ'),
  cover: words('بەش دەکات', 'بەشی', 'بەسە', 'تەواو دەبێت', 'کۆتایی دێت'),
  margin: words('قازانج', 'پەراوێز'),
  amanat: words('ئەمانەت'),
  price: words('نرخ'),
  customers: words('کڕیار'),
  invoices: words('پسوولە', 'فاکتور'),
  scrap: words('کڕیم', 'کڕین', 'شکاو'),
  stock: words('کۆگا', 'هەمە', 'ماوە', 'بەردەست'),
  sales: words('فرۆشتم', 'فرۆشت', 'فرۆش'),
  karat: new RegExp(foldCkb('عەیار') + '\\s*(\\d+)|عيار\\s*(\\d+)'),
} as const;

/** أسماء المدد بالكوردية، بمفاتيح period() نفسها. */
export const CKB_PERIOD: Readonly<Record<string, string>> = {
  yesterday: 'دوێنێ', today: 'ئەمڕۆ', last_week: 'هەفتەی ڕابردوو', week: 'دوایین 7 ڕۆژ', last_month: 'مانگی ڕابردوو', year: 'ئەمساڵ', month: 'ئەم مانگە',
};

/** قوالب الأجوبة بالكوردية، بالأرقام نفسها التي تحسبها القواعد العربية، وخاناتها {name}. */
export const CKB_ANSWER: Readonly<Record<string, string>> = {
  karat: 'عەیار {k}',
  cover_line: '{origin} عەیار {k}: {cover} ({g} گرام)',
  cover_days: 'بەشی {n} ڕۆژ دەکات',
  cover_none_sold: 'بێ فرۆشتنی ئەم دواییە',
  cover_none: 'هیچ جۆرێکی گونجاو نییە.',
  margin_line: '{origin}: سافی {net} {cur}/گرام (پەراوێز {pct}%){est}',
  margin_est: ' — خەمڵێنراو',
  margin_none: 'فرۆشتنی پێویست نییە بۆ هەژمارکردنی پەراوێز.',
  amanat: '{n} ئەمانەتی کراوەت هەیە، {due} دانەیان کاتیان هاتووە یان دواکەوتوون.',
  price_line: 'عەیار {k}: {p} {cur}',
  price_none: 'هیچ نرخێک نەنووسراوە.',
  customers: '{n} کڕیاری تۆمارکراوت هەیە.',
  invoices: '{label}: {n} پسوولەی فرۆشتن بە کۆی {total} {cur}.',
  scrap: '{label}: {g} گرام زێڕی شکاوت کڕی لە {n} مامەڵەدا بە بڕی {total} {cur}.',
  stock: 'کۆگا{tag}: {n} پارچە بە کێشی {g} گرام.',
  sales: '{label}{tag}: {g} گرامت فرۆشت ({n} پارچە) بە بەهای {total} {cur}.',
  unknown: 'لە پرسیارەکە تێنەگەیشتم. بۆ نموونە ئەمانە تاقی بکەرەوە: «چەندم لە ئیماراتی فرۆشت ئەم مانگە؟» یان «کۆگای عەیار 21 بەشی چەند ڕۆژ دەکات؟» یان «چەند ئەمانەتی کراوە هەیە؟» یان «پەراوێزی قازانج چەندە؟».',
};

/** يملأ قالباً كوردياً: كل {name} بقيمتها، وما لا قيمة له يبقى كما هو. */
export const ck = (key: keyof typeof CKB_ANSWER | string, vars: Record<string, unknown> = {}): string =>
  String(CKB_ANSWER[key] ?? key).replace(/\{([a-z_]+)\}/g, (m, n) => (n in vars ? String(vars[n]) : m));
