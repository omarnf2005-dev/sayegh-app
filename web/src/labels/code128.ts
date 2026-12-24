// M3.4c.1 (docs/migration-plan.md «M3.4c: PR plan»، موافقة المالك الصريحة 2026-12-24): ترميز Code128 داخلياً بلا حزمة. المجموعة B
// لأحرف ASCII المطبوعة (32 إلى 126)، والمجموعة C لسلسلة أرقام زوجية طويلة (أربعة في البداية أو النهاية، وستة في الوسط)، وخانة التحقق
// (القيمة الأولى ثم مجموع كل قيمة في موضعها، باقي القسمة على 103). والنتيجة سلسلة وحدات: 1 شريط و0 فراغ، بلا المنطقة الهادئة.
// جدول العروض مطابق للمواصفة، ويطابقه اختبار test-pg/labels-code128.test.js بمرجع مستقل.

/** عروض الأشرطة والفراغات لكل قيمة من 0 إلى 105 (شريط ثم فراغ بالتناوب)، و106 علامة التوقف. */
export const WIDTHS: readonly string[] = (
  '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 ' +
  '223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 ' +
  '112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 ' +
  '311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 ' +
  '122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 ' +
  '214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'
).split(' ');

const START_B = 104, START_C = 105, TO_B = 100, TO_C = 99, STOP = 106;

const isDigit = (c: string) => c >= '0' && c <= '9';
/** عدد الأرقام المتتالية من الموضع i. */
const digitsAt = (s: string, i: number) => { let n = 0; while (i + n < s.length && isDigit(s[i + n] as string)) n++; return n; };

/** هل يُرمَّز النص بـ Code128 (B وC): نص غير فارغ من أحرف ASCII المطبوعة وحدها. */
export function encodable(text: string): boolean {
  return text.length > 0 && [...text].every((ch) => { const c = ch.charCodeAt(0); return ch.length === 1 && c >= 32 && c <= 126; });
}

/** قيم الرموز: البداية والبيانات وتبديل المجموعة وخانة التحقق والتوقف، أو null لنص لا يُرمَّز. */
export function code128Values(text: string): number[] | null {
  if (!encodable(text)) return null;
  const out: number[] = [];
  let i = 0, set: 'B' | 'C';
  const lead = digitsAt(text, 0);
  if (lead === text.length ? lead >= 2 && lead % 2 === 0 : lead >= 4) { set = 'C'; out.push(START_C); } else { set = 'B'; out.push(START_B); }
  while (i < text.length) {
    if (set === 'C') {
      if (digitsAt(text, i) >= 2) { out.push(Number(text.slice(i, i + 2))); i += 2; continue; }
      set = 'B'; out.push(TO_B); continue;
    }
    const run = digitsAt(text, i), toEnd = i + run === text.length;
    if (run >= (toEnd ? 4 : 6)) {
      if (run % 2) { out.push((text.charCodeAt(i) as number) - 32); i++; } // رقم فردي في B أولاً، ثم أزواج في C
      set = 'C'; out.push(TO_C); continue;
    }
    out.push((text.charCodeAt(i) as number) - 32); i++;
  }
  const sum = out.reduce((a, v, k) => a + v * (k || 1), 0);
  out.push(sum % 103, STOP);
  return out;
}

/** وحدات الرمز (1 شريط و0 فراغ) بلا المنطقة الهادئة، أو null لنص لا يُرمَّز. */
export function code128Modules(text: string): string | null {
  const v = code128Values(text);
  if (!v) return null;
  return v.map((x) => [...(WIDTHS[x] as string)].map((w, k) => (k % 2 ? '0' : '1').repeat(Number(w))).join('')).join('');
}
