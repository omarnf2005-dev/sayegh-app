// M1.6.1 (docs/migration-plan.md «M1.6: PR plan»): من server.js بلا تغيير منطق ولا حذف سطر؛ الأنواع وحدها مضافة وتُمحى عند التجريد.
// يستوردها server.js، ويمرّر HttpErr وneed إلى register في routes.js كما كان.
// M1.6.7: ومعها sha وjp وesc من routes.js، يستعملها routes.js وlib/api/public.ts.
import crypto from 'node:crypto';

// عنوان IP للطلب، يُحفظ مع كل موافقة على الشروط دليلاً عليها (موافقة المالك الصريحة 2026-12-23). الافتراضي عنوان الاتصال نفسه،
// فلا يستطيع العميل تزويره. خلف وكيل موثوق (Caddy أو Cloudflare) يُضبط TRUST_PROXY=1 فيُؤخذ آخر عنوان في X-Forwarded-For، وهو
// العنوان الذي رآه الوكيل الأقرب (ما قبله يكتبه العميل ولا يُوثق به). بلا عنوان صالح: null كما كان قبل هذا التغيير.
function clientIp(req?: any) {
  const xff = process.env.TRUST_PROXY === '1' ? String(req.headers['x-forwarded-for'] || '').split(',').map((s?: any) => s.trim()).filter(Boolean).pop() : '';
  const ip = xff || (req.socket && req.socket.remoteAddress) || '';
  return ip ? ip.slice(0, 64) : null;
}

class HttpErr extends Error { declare s: any; declare code: any; constructor(s?: any, m?: any, code?: any) { super(m); this.s = s; this.code = code; } }
const need = (c?: any, m?: any) => { if (!c) throw new HttpErr(400, m, 'INVALID'); };
// الحالة HTTP لكل رمز Reject من users.js (هذا الجدول هو الوحيد الذي يعرف الحالات لتلك الرموز)
const REJECT_STATUS: any = { INVALID: 400, LEGAL_REQUIRED: 400, AUTH: 401, TOTP_REQUIRED: 401, FORBIDDEN: 403, NO_ACCOUNT: 404, NAME_TAKEN: 409, EXISTS: 409, LOCKED: 429 };
const dayRange = (d?: any) => { const a = new Date(d || Date.now()); a.setHours(0, 0, 0, 0); return [a.getTime(), a.getTime() + 864e5]; }; // تاريخ غير صالح → [NaN, NaN]، والمستدعي يرفضه

const sha = (s?: any) => crypto.createHash('sha256').update(s).digest('hex');
const jp = (s?: any, d?: any) => { try { return JSON.parse(s); } catch { return d; } };
// @ts-expect-error TS7053: فهرسة جدول الرموز بالحرف المطابَق كما في routes.js، بلا تغيير في النص المنفَّذ
const esc = (s?: any) => String(s ?? '').replace(/[&<>"']/g, (c?: any) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export { HttpErr, need, REJECT_STATUS, dayRange, clientIp, sha, jp, esc };
