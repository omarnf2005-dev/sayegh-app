'use strict';
// محرك التسعير والامتثال — دوال نقية بلا قاعدة بيانات، وهي المرجع الوحيد للقواعد.
const CARATS = [9, 14, 18, 21, 22, 24];
const REQUIRED_CARATS = [18, 21, 24]; // أسعارها إلزامية؛ عيارات 22 و14 و9 اختيارية
const BLOCKED = ['أمانة', 'محجوزة', 'عند الورشة'];
const SCRAP = 'كسر';
const UNAVAILABLE = [...BLOCKED, 'مُسلَّمة'];
const HOLD_STATUSES = ['جديد', 'محجوزة', 'عند الورشة'];
const PAYMENTS = new Set(['cash', 'card']);
const NETTING_KEYS = ['diff', 'difference', 'net', 'balance', 'الفرق'];

class Reject extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const MSG = {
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

function checkPayment({ pay, received, card }) {
  if (!PAYMENTS.has(pay)) throw new Reject('RIBA_DEFERRED', MSG.DEFERRED);
  if (received !== true) throw new Reject('NOT_RECEIVED', MSG.NOT_RECEIVED);
  if (pay === 'card' && !String(card || '').trim()) throw new Reject('CARD_REF', MSG.CARD_REF);
}

function checkNoNetting(payload) {
  for (const k of NETTING_KEYS) if (k in payload) throw new Reject('NETTING', MSG.NETTING);
}

// المبيع: لا أمانة/محجوز/ورشة، ولا كسر داخل فاتورة بيع (يمنع ذهب بذهب).
function checkSaleItems(items) {
  for (const it of items) {
    if (UNAVAILABLE.includes(it.status))
      throw new Reject('ITEM_UNAVAILABLE', `${MSG.UNAVAILABLE}: ${it.status}${it.note ? ' — ' + it.note : ''}`);
    if (it.status === SCRAP || it.origin === SCRAP) throw new Reject('SCRAP_IN_SALE', MSG.MIXED);
  }
}

// enforce = إعداد المتجر aml_enforce، يمرّره المستدعي صراحةً (الدالة لا تقرأ قاعدة البيانات).
// إلا «false» الصريحة تبقى القاعدة مفعّلة (فشل مغلق).
// مفعّلة: كما كانت تماماً، وتُرمى Reject عند أي مخالفة.
// معطّلة: لا ترفض أبداً؛ تُعيد { flagged, reason } ليُوسَم الإيصال ويُسجَّل في التدقيق
//         عندما تبلغ العملية الحد (أو يتعذّر التحقق منه) دون اسم الزبون ورقم هويته.
function checkAml(total, { amlUsd, usdRate, enforce }, customer) {
  const hasId = !!(customer && customer.name && customer.id_no);
  // NaN/Infinity تجعل المقارنة أدناه كاذبة فيتخطى شرط الهوية بصمت: نرفضها قبلها.
  const totalOk = Number.isFinite(Number(total));
  // الإعداد يجب أن يكون عدداً منتهياً موجباً (كلٌّ من العاملين على حدة: سالبان يعطيان موجباً). وإلا نفشل مغلقين.
  const usd = Number(amlUsd), rate = Number(usdRate), threshold = usd * rate;
  const thrOk = Number.isFinite(usd) && usd > 0 && Number.isFinite(rate) && rate > 0 && Number.isFinite(threshold);
  if (enforce !== false) {
    if (!totalOk) throw new Reject('TOTAL_INVALID', MSG.TOTAL);
    if (!thrOk) throw new Reject('THRESHOLD_INVALID', MSG.THRESHOLD);
    if (total >= threshold && !hasId) throw new Reject('AML_ID_REQUIRED', MSG.AML);
    return { flagged: false, reason: null };
  }
  const reason = !totalOk ? 'TOTAL_INVALID' : !thrOk ? 'THRESHOLD_INVALID' : total >= threshold ? 'AML_ID_MISSING' : null;
  const flagged = reason !== null && !hasId;
  return { flagged, reason: flagged ? reason : null };
}

// سعر القطعة = (الوزن × سعر الغرام) + (أجرة المثقال × الوزن ÷ 5) + الوسم. الكسر خام بلا مصنعية ولا وسم.
function priceItem(item, gramPrice, wagePerMithqal, stampFee, mithqal = 5) {
  if (!(gramPrice > 0)) throw new Reject('PRICE_NOT_SET', MSG.PRICE);
  const scrap = item.origin === SCRAP;
  const metal = Math.round(item.w * gramPrice);
  const wage = scrap ? 0 : Math.round((wagePerMithqal || 0) * item.w / (mithqal || 5));
  const stamp = scrap ? 0 : stampFee;
  return { metal, wage, stamp, total: metal + wage + stamp };
}

module.exports = { UNAVAILABLE, HOLD_STATUSES, CARATS, REQUIRED_CARATS, BLOCKED, SCRAP, Reject, MSG, checkPayment, checkNoNetting, checkSaleItems, checkAml, priceItem };
