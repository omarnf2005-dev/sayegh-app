// محرك التسعير والامتثال — دوال نقية بلا قاعدة بيانات، وهي المرجع الوحيد للقواعد.
// M1.3.1 (docs/migration-plan.md، بند M1.3): نُقل من engine.js بلا تغيير منطق. السلوك حرفاً بحرف، ومنه التحويلات الضمنية
// (Number(total) وString(card || '') و!(gramPrice > 0)) والتقريب Math.round. الأنواع تصف ما يصل اليوم ولا تضيف تحققاً:
// المدخلات تأتي من حمولة العمليات ومن حالات golden/cases-engine.js الشاذة، فتُقبل كما هي.
// لا import ولا require هنا، ولا وقت ولا عشوائية ولا قاعدة بيانات (قاعدة checkAml في CLAUDE.md؛ يفحصها test-pg/domain-ts.test.js).
// engine.js غلاف من سطر يعيد تصدير هذه الوحدة للاختبارات والذهبية؛ والإنتاج يستوردها مباشرة.

export const CARATS: readonly number[] = [9, 14, 18, 21, 22, 24];
export const REQUIRED_CARATS: readonly number[] = [18, 21, 24]; // أسعارها إلزامية؛ عيارات 22 و14 و9 اختيارية
export const BLOCKED: readonly string[] = ['أمانة', 'محجوزة', 'عند الورشة'];
export const SCRAP = 'كسر'; const UNKNOWN_ORIGIN = 'غير محدد'; // المنشأ «غير محدد»: بلا وسم في priceItem
export const UNAVAILABLE: readonly string[] = [...BLOCKED, 'مُسلَّمة'];
export const HOLD_STATUSES: readonly string[] = ['جديد', 'محجوزة', 'عند الورشة'];
const PAYMENTS: ReadonlySet<unknown> = new Set(['cash', 'card']);
const NETTING_KEYS = ['diff', 'difference', 'net', 'balance', 'الفرق'] as const;

// L.11: رمز الرسالة وخاناتها من نص srv() (lib/i18n/srv.ts) بلا استيراد، فالوحدة نقية تبقى (test-pg/domain-ts.test.js)
// النص العربي نفسه مع رمزه في lib/i18n/srv-ar.ts وخاناته، بلا استيراد (يقارنهما test-pg/srv-i18n.test.js)
const keyed = (key: string, text: string, vars?: Readonly<Record<string, string | number>>): String =>
  Object.assign(new String(text), { key, ...(vars ? { vars } : {}) });
const carryKey = (err: Error, m: unknown): void => {
  const x = m as { key?: unknown; vars?: unknown } | null;
  if (x instanceof String && typeof x.key === 'string') Object.assign(err, { key: x.key, ...(x.vars ? { vars: x.vars } : {}) });
};
export class Reject extends Error {
  // declare: لا حقل صنف يُهيَّأ قبل المُنشئ؛ الخاصية code تُضبط في المُنشئ كما كانت.
  declare code: string;
  constructor(code: string, message: string | String) { super(message as string); this.code = code; carryKey(this, message); } // L.11: رمز الرسالة
}

export const MSG = {
  DEFERRED: 'لا يجوز شرعاً بيع الذهب إلا بالتقابض في المجلس. هذا الخيار معطّل.',
  NOT_RECEIVED: 'لا تُعتمد الفاتورة إلا بعد تأكيد قبض كامل المبلغ.',
  CARD_REF: 'الدفع بالبطاقة يتطلب رقم عملية الجهاز البنكي.',
  UNAVAILABLE: 'هذه القطعة غير متاحة للبيع',
  MIXED: 'لا يجوز مقايضة الذهب بالذهب مع فرق نقدي. أتمم عمليتين منفصلتين.',
  NETTING: 'لا يُسمح بحقل «الفرق» في الاستبدال: العقدان منفصلان مالياً ومحاسبياً.',
  EXCHANGE_REF: 'فاتورة شراء الكسر المرتبطة غير موجودة أو غير مكتملة القبض.',
  AML: 'تجاوزت العملية الحد القانوني: اسم الزبون ورقم هويته إلزاميان.',
  TOTAL: 'قيمة العملية غير صالحة: لا يمكن التحقق من الحد القانوني.',
  THRESHOLD: 'إعداد الحد القانوني غير صالح: لا يمكن التحقق من هوية الزبون. راجع حد الدولار وسعر الصرف في الإعدادات.',
  PRICE: 'سعر الغرام لهذا العيار غير مُدخل.',
};

/** طريقة الدفع وقبضها كما تصل في الحمولة (قيم غير نصية ممكنة: لا تحقق من النوع هنا). */
export interface PaymentInput { pay?: unknown; received?: unknown; card?: unknown }

export function checkPayment({ pay, received, card }: PaymentInput): void {
  if (!PAYMENTS.has(pay)) throw new Reject('RIBA_DEFERRED', keyed('engine.riba_deferred', MSG.DEFERRED));
  if (received !== true) throw new Reject('NOT_RECEIVED', keyed('engine.not_received', MSG.NOT_RECEIVED));
  if (pay === 'card' && !String(card || '').trim()) throw new Reject('CARD_REF', keyed('engine.card_ref', MSG.CARD_REF));
}

export function checkNoNetting(payload: object): void {
  for (const k of NETTING_KEYS) if (k in payload) throw new Reject('NETTING', keyed('engine.netting', MSG.NETTING));
}

/** قطعة كما تُقرأ للبيع: الحالة والمنشأ وملاحظة اختيارية. */
export interface SaleItem { status?: unknown; origin?: unknown; note?: unknown }

// المبيع: لا أمانة/محجوز/ورشة، ولا كسر داخل فاتورة بيع (يمنع ذهب بذهب).
export function checkSaleItems(items: Iterable<SaleItem>): void {
  for (const it of items) {
    if ((UNAVAILABLE as readonly unknown[]).includes(it.status))
      throw new Reject('ITEM_UNAVAILABLE', it.note ? keyed('engine.item_unavailable_note', `${MSG.UNAVAILABLE}: ${it.status} — ${it.note}`, { status: String(it.status), note: String(it.note) })
        : keyed('engine.item_unavailable', `${MSG.UNAVAILABLE}: ${it.status}`, { status: String(it.status) }));
    if (it.status === SCRAP || it.origin === SCRAP) throw new Reject('SCRAP_IN_SALE', keyed('engine.gold_for_gold', MSG.MIXED));
  }
}

/** إعداد الحد: حد الدولار وسعر الصرف كما يُخزَّنان، و`enforce` إعداد المتجر aml_enforce يمرّره المستدعي صراحةً. */
export interface AmlSettings { amlUsd?: unknown; usdRate?: unknown; enforce?: unknown }
export interface AmlCustomer { name?: unknown; id_no?: unknown }
export interface AmlResult { flagged: boolean; reason: string | null }

// enforce = إعداد المتجر aml_enforce، يمرّره المستدعي صراحةً (الدالة لا تقرأ قاعدة البيانات).
// إلا «false» الصريحة تبقى القاعدة مفعّلة (فشل مغلق).
// مفعّلة: كما كانت تماماً، وتُرمى Reject عند أي مخالفة.
// معطّلة: لا ترفض أبداً؛ تُعيد { flagged, reason } ليُوسَم الإيصال ويُسجَّل في التدقيق
//         عندما تبلغ العملية الحد (أو يتعذّر التحقق منه) دون اسم الزبون ورقم هويته.
export function checkAml(total: unknown, { amlUsd, usdRate, enforce }: AmlSettings, customer?: AmlCustomer | null): AmlResult {
  const hasId = !!(customer && customer.name && customer.id_no);
  // NaN/Infinity تجعل المقارنة أدناه كاذبة فيتخطى شرط الهوية بصمت: نرفضها قبلها.
  const totalOk = Number.isFinite(Number(total));
  // الإعداد يجب أن يكون عدداً منتهياً موجباً (كلٌّ من العاملين على حدة: سالبان يعطيان موجباً). وإلا نفشل مغلقين.
  const usd = Number(amlUsd), rate = Number(usdRate), threshold = usd * rate;
  const thrOk = Number.isFinite(usd) && usd > 0 && Number.isFinite(rate) && rate > 0 && Number.isFinite(threshold);
  if (enforce !== false) {
    if (!totalOk) throw new Reject('TOTAL_INVALID', keyed('engine.total_invalid', MSG.TOTAL));
    if (!thrOk) throw new Reject('THRESHOLD_INVALID', keyed('engine.threshold_invalid', MSG.THRESHOLD));
    // المقارنة على القيمة كما وصلت (لا على Number(total))، وفي موضعها كما كانت: `>=` يحوّلها ضمنياً.
    if ((total as number) >= threshold && !hasId) throw new Reject('AML_ID_REQUIRED', keyed('engine.aml_id_required', MSG.AML));
    return { flagged: false, reason: null };
  }
  const reason = !totalOk ? 'TOTAL_INVALID' : !thrOk ? 'THRESHOLD_INVALID' : (total as number) >= threshold ? 'AML_ID_MISSING' : null;
  const flagged = reason !== null && !hasId;
  return { flagged, reason: flagged ? reason : null };
}

// L9 (eng review 2027-01-01, owner's decision «3أ» 2027-01-01): weight × price rounded to the nearest dinar, halves up, computed
// exactly. Math.round(w * p) works on the binary float of the product, which lands just under .5 in some ties and rounds down one
// dinar (892 of 120,000 weight and price pairs). Each input is taken at its shortest decimal form (the number as written: 12.345 g,
// 97500.5 IQD) and multiplied as integers in BigInt, so the half is exact. Not the separate rounding to 250 of upgrade proration, which the owner kept as is (2027-01-01, 1a).
const decimal = (x: number): { n: bigint; s: number } => {
  const [m, e = '0'] = String(x).toLowerCase().split('e');
  const [i = '0', f = ''] = (m as string).split('.');
  const s = f.length - Number(e);
  const n = BigInt((i as string) + f);
  return s >= 0 ? { n, s } : { n: n * 10n ** BigInt(-s), s: 0 };
};
export function mulRound(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Math.round(a * b); // NaN and Infinity as before; callers reject them
  const x = decimal(a), y = decimal(b), p = x.n * y.n, d = 10n ** BigInt(x.s + y.s);
  const r = p >= 0n ? (2n * p + d) / (2n * d) : -((-2n * p + d - 1n) / (2n * d)); // halves up, as Math.round does
  return r === 0n && p < 0n ? -0 : Number(r); // -0 for a small negative product, as Math.round gives it
}

/** القطعة للتسعير: الوزن والمنشأ. */
export interface PricedItem { w: number; origin?: unknown }
export interface ItemPrice { metal: number; wage: number; stamp: number; total: number }

// سعر القطعة = (الوزن × سعر الغرام) + (أجرة المثقال × الوزن ÷ 5) + الوسم. الكسر خام بلا مصنعية ولا وسم. وقطعة منشؤها «غير محدد» بلا وسم
// (قرار المالك 2027-01-01 «أ»: منشؤها غير معروف فلا أجرة وسم معروفة لها)، كما كان الجهاز يحسبها ويطبعها على الإيصال؛ وكان الخادم يضيفها
export function priceItem(item: PricedItem, gramPrice: number, wagePerMithqal: number | null | undefined, stampFee: number, mithqal: number = 5): ItemPrice {
  if (!(gramPrice > 0)) throw new Reject('PRICE_NOT_SET', keyed('engine.price_not_set', MSG.PRICE));
  const scrap = item.origin === SCRAP;
  const metal = mulRound(item.w, gramPrice); // L9: exact, halves up
  const wage = scrap ? 0 : Math.round((wagePerMithqal || 0) * item.w / (mithqal || 5));
  const stamp = scrap || item.origin === UNKNOWN_ORIGIN ? 0 : stampFee;
  return { metal, wage, stamp, total: metal + wage + stamp };
}
