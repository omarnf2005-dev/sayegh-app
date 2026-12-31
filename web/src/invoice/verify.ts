// L.13.3b (docs/migration-plan.md «17. L»؛ خطة المنسّق 2026-12-31، 0024_verify_token.sql): رمز التحقق من الإيصال في الجهاز. يُصنع هنا مع
// البيع وشراء الكسر فتحمله الورقة المطبوعة دون اتصال، ويُرسل في الحمولة فيحفظه الخادم كما هو. 128 بتاً من crypto.getRandomValues بـ 32
// حرفاً ست عشرياً، كفحص الخادم. والمرتجع لا يُطبع قبل رقمه، فرمزه من الخادم (يصنعه حين لا يُرسل). بلا React فتختبره test-pg مباشرة.
export const VERIFY_RE = /^[0-9a-f]{32}$/;

/** رمز تحقق جديد. */
export function newVerifyToken(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** رابط صفحة التحقق العامة على أصل الخادم نفسه، أو null لرمز غير صالح. */
export const verifyUrl = (token: unknown, origin: string): string | null =>
  typeof token === 'string' && VERIFY_RE.test(token) ? origin.replace(/\/+$/, '') + '/r/' + token : null;
