// M3.4c.4 (docs/migration-plan.md «M3.4c: PR plan»، القرار 9، موافقة المالك الصريحة 2026-12-24): المسح أوثق. قارئ الباركود يكتب كلوحة
// مفاتيح، فإن كانت لغة لوحة المفاتيح العربية كتب حرف المفتاح العربي بدل اللاتيني (تخطيط Arabic 101: «لأ» عن G بالـ Shift و«د» عن ]
// وغيرهما)، وقد يكتب النظام الأرقام عربية هندية. فحين لا يطابق المسوح باركوداً حرفياً، يُطابق بعد التطبيع: الأرقام العربية الهندية
// والفارسية إلى لاتينية، وبلا حالة الأحرف، أو بباركود القطعة مكتوباً على لوحة Arabic 101 (بحالته وبالصغيرة وبالكبيرة). والمطابقة الحرفية
// أولاً دائماً، فلا تتغيّر نتيجة اليوم، والتطبيع لا يختار إن طابق أكثر من قطعة. وقراءة QR تعطي نص الباركود نفسه، فلا تحتاج شيئاً.
// ونقارن بكتابة الباركود على اللوحة العربية لا بعكسها، لأن «لا» تأتي من B وحده ومن G ثم H، فعكسها لا يُحسم.

// ما يكتبه كل مفتاح في Arabic 101 بلا Shift وبه، بترتيب المفاتيح اللاتينية
const PLAIN: Record<string, string> = {
  '`': 'ذ', q: 'ض', w: 'ص', e: 'ث', r: 'ق', t: 'ف', y: 'غ', u: 'ع', i: 'ه', o: 'خ', p: 'ح', '[': 'ج', ']': 'د',
  a: 'ش', s: 'س', d: 'ي', f: 'ب', g: 'ل', h: 'ا', j: 'ت', k: 'ن', l: 'م', ';': 'ك', "'": 'ط',
  z: 'ئ', x: 'ء', c: 'ؤ', v: 'ر', b: 'لا', n: 'ى', m: 'ة', ',': 'و', '.': 'ز', '/': 'ظ',
};
const SHIFT: Record<string, string> = {
  '~': '\u0651', '(': ')', ')': '(',
  Q: '\u064E', W: '\u064B', E: '\u064F', R: '\u064C', T: 'لإ', Y: 'إ', U: '\u2018', I: '÷', O: '×', P: '؛', '{': '<', '}': '>',
  A: '\u0650', S: '\u064D', D: ']', F: '[', G: 'لأ', H: 'أ', J: 'ـ', K: '،', L: '/',
  Z: '~', X: '\u0652', C: '}', V: '{', B: 'لآ', N: 'آ', M: '\u2019', '<': ',', '>': '.', '?': '؟',
};

/** النص كما يكتبه القارئ ولوحة المفاتيح عربية (Arabic 101). وما لا يغيّره التخطيط (الأرقام و- و= وغيرها) يبقى. */
export const onArabic101 = (text: string): string => [...text].map((ch) => PLAIN[ch] ?? SHIFT[ch] ?? ch).join('');

/** الأرقام العربية الهندية (٠ إلى ٩) والفارسية (۰ إلى ۹) إلى لاتينية. */
export const latinDigits = (text: string): string =>
  text.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (d) => String((d.charCodeAt(0) & 0xf) % 10));

/** القطعة بباركودها: حرفياً أولاً، وإلا بعد التطبيع إن طابقت قطعة واحدة فقط، وإلا لا شيء. */
export function findByBarcode<T extends { barcode: string }>(list: readonly T[], code: string): T | undefined {
  if (!code) return undefined;
  const exact = list.find((x) => x.barcode === code);
  if (exact) return exact;
  const c = latinDigits(code), low = c.toLowerCase();
  const hits = list.filter((x) => {
    const b = String(x.barcode ?? '');
    return b.toLowerCase() === low || c === onArabic101(b) || c === onArabic101(b.toLowerCase()) || c === onArabic101(b.toUpperCase());
  });
  return hits.length === 1 ? hits[0] : undefined;
}
