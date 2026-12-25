// M3.9.6 (خطة M3.9، القرار 8): محاكاة انقطاع الإنترنت كـ sim في core.js: متغيّر في ذاكرة هذه الصفحة وحدها، لا يُحفظ في أي تخزين ولا
// يصل إلى الواجهة القديمة ولا إلى تبويب آخر، ويعود متوقفاً عند إعادة التحميل. وما دام مفعّلاً يرمي كل طلب خادم خطأ انقطاع (net)
// قبل أن يُرسَل، كـ api() في core.js، فيعمل التطبيق كما يعمل دون اتصال.
let on = false;
const subs = new Set<() => void>();
export const simulating = (): boolean => on;
export function setSim(v: boolean): void { if (on === v) return; on = v; for (const f of subs) f(); }
/** يُستدعى f عند كل تغيير، ويعيد ما يلغي الاشتراك. */
export function onSim(f: () => void): () => void { subs.add(f); return () => { subs.delete(f); }; }
