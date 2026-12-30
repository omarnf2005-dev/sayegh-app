// P8a.3 (SEC-5، docs/migration-plan.md «14. FX ثم P8a»): ترويسات الأمان على كل جواب من الخادم، من أي معالج (الموجّه و/admin/api
// والمعالج العام والبوابتان والملفات). ما يضعه المعالج نفسه يبقى كما هو (لوحة المنصة no-referrer مثلاً)، وما غاب يُضاف من BASE.
// وصفحة HTML بلا CSP (البوابتان والمستند القانوني العام وصفحة «لم تُبنَ الواجهة») تأخذ frame-ancestors 'none'، فلا تُضمَّن في إطار.
// وCORS: التطبيق ولوحة المنصة يُخدمان من الأصل نفسه، فلا ترويسة CORS إلا على /api/v1/* (الواجهة العامة لمفاتيح API) بـ *.

/** ميزات المتصفح التي لا يستعملها التطبيق: لا كاميرا ولا ميكروفون ولا موقع ولا دفع من المتصفح ولا أجهزة. الملصقات والقارئ لوحة مفاتيح،
 * وصورة الهوية ملف يختاره المستخدم. ودخول Google (FedCM) غير مقيّد هنا. */
export const PERMISSIONS = 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), midi=(), display-capture=()';
export const BASE: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': PERMISSIONS,
};
export const HTML_FRAME = "frame-ancestors 'none'";

/** يغلّف res.writeHead مرة واحدة لكل جواب، فتُضاف ترويسات BASE الغائبة إلى كل ما يكتبه أي معالج بعده. */
export function secure(res: any): any {
  if (!res || typeof res.writeHead !== 'function' || res.__secured) return res;
  const wh = res.writeHead;
  res.__secured = true;
  res.writeHead = function (status: any, a?: any, b?: any) {
    const reason = typeof a === 'string' ? a : undefined;
    const h: Record<string, any> = { ...((reason !== undefined ? b : a) || {}) };
    for (const k of Object.keys(BASE)) if (h[k] === undefined) h[k] = BASE[k];
    if (String(h['content-type'] || '').startsWith('text/html') && h['content-security-policy'] === undefined) h['content-security-policy'] = HTML_FRAME;
    return reason !== undefined ? wh.call(this, status, reason, h) : wh.call(this, status, h);
  };
  return res;
}

/** CORS لـ /api/v1/* وحدها (القديم كما هو): أي أصل، بلا اعتماد على ملفات تعريف الارتباط، والمفتاح في x-api-key. */
export const PUBLIC_CORS = { 'access-control-allow-origin': '*' };
export const isPublicApi = (p: string): boolean => p.startsWith('/api/v1/');
