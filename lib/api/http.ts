// M1.6.1 (docs/migration-plan.md «M1.6: PR plan»): من server.js بلا تغيير منطق ولا حذف سطر؛ الأنواع وحدها مضافة وتُمحى عند التجريد.
// يستوردها server.js، ويمرّر HttpErr وneed إلى register في routes.js كما كان.
// M1.6.7: ومعها sha وjp وesc من routes.js، يستعملها routes.js وlib/api/public.ts.
import crypto from 'node:crypto';
import { carry } from '../i18n/srv.ts';

// عنوان IP للطلب، يُحفظ مع كل موافقة على الشروط دليلاً عليها (موافقة المالك الصريحة 2026-12-23). الافتراضي عنوان الاتصال نفسه،
// فلا يستطيع العميل تزويره. خلف وكيل موثوق (Caddy أو Cloudflare) يُضبط TRUST_PROXY=1 فيُؤخذ آخر عنوان في X-Forwarded-For، وهو
// العنوان الذي رآه الوكيل الأقرب (ما قبله يكتبه العميل ولا يُوثق به). بلا عنوان صالح: null كما كان قبل هذا التغيير.
// M2.4 (docs/migration-plan.md «M2: PR plan»، قرار المدير الفني بتفويض المالك 2026-12-23): خلف أكثر من وكيل يُضبط TRUST_PROXY_HOPS
// (عدد صحيح من 1 إلى 3، والافتراضي 1 كما كان)، فيُؤخذ العنوان على بُعد HOPS من يمين X-Forwarded-For، وهو ما كتبه أبعد وكيل موثوق.
// وإن قصرت السلسلة عن ذلك، أو كانت HOPS غير صالحة، يُؤخذ عنوان الاتصال نفسه ولا يُوثق بالترويسة. وفي الإنتاج يرفض الإقلاع
// (proxyProblem أدناه) قيمةً غير صالحة، وغياب TRUST_PROXY الصريح، لأن الخطأ صامت في الاتجاهين.
function proxyHops(v: any = process.env.TRUST_PROXY_HOPS): number | null {
  if (v === undefined || v === '') return 1;
  return /^[1-3]$/.test(String(v)) ? Number(v) : null;
}
function clientIp(req?: any) {
  const hops = process.env.TRUST_PROXY === '1' ? proxyHops() : null;
  const chain = hops ? String(req.headers['x-forwarded-for'] || '').split(',').map((s?: any) => s.trim()).filter(Boolean) : [];
  const xff = hops && chain.length >= hops ? chain[chain.length - hops] : '';
  const ip = xff || (req.socket && req.socket.remoteAddress) || '';
  return ip ? ip.slice(0, 64) : null;
}
/** M2.4: سبب رفض الإقلاع لضبط الوكيل، أو null. TRUST_PROXY_HOPS غير الصالحة تُرفض في كل بيئة؛ وفي الإنتاج يلزم TRUST_PROXY صريح (0 أو 1). */
function proxyProblem(env: any = process.env) {
  if (proxyHops(env.TRUST_PROXY_HOPS) === null) return 'لا يُقلع الخادم: TRUST_PROXY_HOPS يجب أن يكون 1 أو 2 أو 3 (عدد الوكلاء الموثوقين أمام الخادم).';
  if (env.NODE_ENV === 'production' && env.TRUST_PROXY !== '0' && env.TRUST_PROXY !== '1')
    return `لا يُقلع الخادم في الإنتاج: TRUST_PROXY ${env.TRUST_PROXY === undefined || env.TRUST_PROXY === '' ? 'غير مضبوط' : 'غير صالح'}. اضبطه على 1 خلف وكيل موثوق (Caddy أو Cloudflare)، أو على 0 إن كان الخادم مكشوفاً مباشرة.`;
  return null;
}

// L.11: رسالة من srv() تحمل رمزها إلى الخطأ (lib/i18n/srv.ts)، والنص العربي في message كما كان
class HttpErr extends Error { declare s: any; declare code: any; constructor(s?: any, m?: any, code?: any) { super(m); this.s = s; this.code = code; carry(this, m); } }
const need = (c?: any, m?: any) => { if (!c) throw new HttpErr(400, m, 'INVALID'); };
// الحالة HTTP لكل رمز Reject من users.js (هذا الجدول هو الوحيد الذي يعرف الحالات لتلك الرموز)
const REJECT_STATUS: any = { INVALID: 400, LEGAL_REQUIRED: 400, AUTH: 401, TOTP_REQUIRED: 401, FORBIDDEN: 403, NO_ACCOUNT: 404, NAME_TAKEN: 409, EXISTS: 409, LOCKED: 429, CAPTCHA_REQUIRED: 401, CAPTCHA_INVALID: 401 }; // ENG-M9: Turnstile
// FX.3 (docs/migration-plan.md «14. FX ثم P8a»، البند ج): اليوم يوم بغداد (Asia/Baghdad، UTC+3 بلا توقيت صيفي) لا يوم منطقة الخادم، كاللقطة
// والترقيم والسجل، فالتقرير اليومي واحد أينما كان الخادم. «2026-11-10» يوم بغداد ذاك، وبلا تاريخ يوم بغداد الآن. ويعيد الحدّين ونص اليوم
// (بداية يوم بغداد بتوقيت UTC تقع في اليوم السابق). وتاريخ غير صالح → [NaN, NaN, '']، والمستدعي يرفضه.
const BAGHDAD = 3 * 3600e3, DAY_MS = 864e5;
const dayRange = (d?: any): [number, number, string] => {
  const t = new Date(d || Date.now()).getTime();
  if (!Number.isFinite(t)) return [NaN, NaN, ''];
  const from = Math.floor((t + BAGHDAD) / DAY_MS) * DAY_MS - BAGHDAD;
  return [from, from + DAY_MS, new Date(from + BAGHDAD).toISOString().slice(0, 10)];
};

const sha = (s?: any) => crypto.createHash('sha256').update(s).digest('hex');
const jp = (s?: any, d?: any) => { try { return JSON.parse(s); } catch { return d; } };
// @ts-expect-error TS7053: فهرسة جدول الرموز بالحرف المطابَق كما في routes.js، بلا تغيير في النص المنفَّذ
const esc = (s?: any) => String(s ?? '').replace(/[&<>"']/g, (c?: any) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// P3-S.3: جواب مجرىً (تصدير المتجر). المعالج يعيد streamed(ترويسات، fn)، والموجّه يكتب الترويسات ثم يستدعي fn(write)، وwrite وعدٌ
// يُنتظر حين يمتلئ المخزن (الضغط الخلفي)، ويرمي إن أُغلق الاتصال. وخطأ بعد الترويسات يقطع الاتصال، فلا يصل ملف ناقص كأنه كامل.
const STREAM = Symbol('stream');
// L.1: جواب ملف (صورة الشعار) بحالته وترويساته وجسمه Buffer، أو بلا جسم لـ 304.
const FILE = Symbol('file');
const streamed = (headers?: any, fn?: (write: (s: string) => Promise<void>) => Promise<any>) => ({ [STREAM]: { headers, fn } });
// BM.4: فرع القراءة لمستخدم المتجر: المالك كل الفروع (null)، وغيره فرعه (جواب المالك ب1: «1 فرعه» للمحاسب، وBM.3 للمدير)
const branchScope = (a?: any): string | null => (a.role === 'owner' ? null : a.branch_id || 'main');

// M8 (المراجعة الهندسية 2027-01-01): الجسم بايتات تُجمع ثم يُفكّ ترميزها مرة واحدة. كان كل جزء يُفكّ وحده (raw += c)، فحرف عربي يقع على حد
// جزأين يُحفظ «��». والحد بعدد الحروف كما كان: لا يتجاوز الحرف 3 بايتات في UTF-8، فالبايتات فوق 3×الحد تعني حروفاً فوق الحد حتماً
async function readText(req: any, max: number, tooBig: () => Error): Promise<string> {
  const parts: Buffer[] = []; let n = 0;
  for await (const c of req) { const b = Buffer.isBuffer(c) ? c : Buffer.from(c); n += b.length; if (n > 3 * max) throw tooBig(); parts.push(b); }
  const raw = Buffer.concat(parts, n).toString('utf8');
  if (raw.length > max) throw tooBig();
  return raw;
}

export { HttpErr, need, REJECT_STATUS, dayRange, clientIp, branchScope, proxyHops, proxyProblem, sha, jp, esc, STREAM, streamed, readText, FILE };
