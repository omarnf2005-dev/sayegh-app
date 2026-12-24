// M3.2.5: رمز قفل التطبيق المحلي، كما pinHash وpinSet وlockScreen في public/mods1.js: البصمة في pinh بالتخزين المشترك نفسه، فالرمز
// الذي يعيّنه المالك في إحدى الواجهتين يقفل الأخرى أيضاً. وهو لراحة صاحب الجهاز لا بديل عن كلمة المرور (البصمة djb2 لا تحمي من قارئ التخزين).
export const pinHash = (s: string): string => { let h = 5381; for (const c of 'dh|' + s) h = ((h << 5) + h + c.charCodeAt(0)) | 0; return String(h); };
export const PIN_RE = /^\d{4,8}$/;
/** خمس دقائق بلا لمس ولا كتابة كما القديمة؛ وتُقصَّر في الاختبار وحده بـ globalThis.DHAHAB_IDLE_MS. */
export const idleMs = (): number => { const v = (globalThis as { DHAHAB_IDLE_MS?: unknown }).DHAHAB_IDLE_MS; return typeof v === 'number' && v > 0 ? v : 300000; };
