'use strict';
// M1.2b الدفعة 3a، PR H1 — التحقق من المدخلات (القرار 36: لا تقريب أبداً؛ يُرفض غير الصحيح عند المدخل).
// القاعدة R: المدخل الغائب (undefined أو null أو '') يُبقي الافتراضي الحالي؛ الحاضر وغير الصحيح يُرفض.
// الصحيح = Number.isSafeInteger بعد التحويل بـ Number(). سقف تقني فقط، لا حد عمل.

/** غائب؟ (القاعدة R) */
const isAbsent = (v) => v === undefined || v === null || v === '';

/** يعيد undefined عند الغياب، والعدد الصحيح الآمن إن صحّ، وNaN إن وجب الرفض. (يقبل رقماً أو نصاً فقط؛ المنطقي والمصفوفة والكائن يُرفض) */
function optInt(v) {
  if (isAbsent(v)) return undefined;
  if (typeof v !== 'number' && typeof v !== 'string') return NaN;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : NaN;
}

/** تحويل صارم بلا تقريب: رقم أو نص غير فارغ فقط، وإلا NaN (فلا يمر المنطقي ولا المصفوفة ولا النص الفارغ). النتيجة قد تكون كسراً، والمستدعي يفحص Number.isInteger. */
const strictNum = (v) => ((typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) ? Number(v) : NaN);

module.exports = { isAbsent, optInt, strictNum };
