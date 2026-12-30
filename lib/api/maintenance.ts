// BK.1 (docs/migration-plan.md «15. BK»): وضع الصيانة للاستعادة من نسخة احتياطية. يعدّ الطلبات الجارية والمهام الخلفية، وأثناء الصيانة
// يرفض الموجّه كل طلب يمسّ القاعدة بـ 503 MAINTENANCE وتتخطّى المهام الخلفية دورتها، فتنتظر الاستعادة حتى لا يبقى غيرها ثم تنسخ بلا كتابة
// موازية. حالة العملية وحدها (لكل عملية خادم واحدة، كقفل النسخ في boot.ts)، خاصة بـ SQLite التي تُستعاد داخل العملية.
let active = false, busy = 0;
let wake: (() => void) | null = null;

export const MAINTENANCE_MSG = 'الخادم في صيانة قصيرة. أعد المحاولة بعد دقيقة.';
/** هل الخادم في وضع الصيانة الآن. */
export const inMaintenance = (): boolean => active;
/** عدد الأعمال الجارية المعدودة (للاختبارات). */
export const busyCount = (): number => busy;

/** يعدّ fn عملاً جارياً حتى ينتهي، نجح أو فشل. */
export async function track<T>(fn: () => Promise<T> | T): Promise<T> {
  busy++;
  try { return await fn(); } finally { busy--; if (wake) wake(); }
}

/** مهمة خلفية: تتخطّى دورتها أثناء الصيانة، وإلا تُعدّ كالطلب. */
export async function background<T>(fn: () => Promise<T> | T): Promise<T | undefined> {
  if (active) return undefined;
  return track(fn);
}

/** يدخل وضع الصيانة وينتظر حتى لا يبقى إلا keep عمل جارٍ (الطلب الذي طلب الصيانة نفسه). يعيد دالة الخروج.
 *  إن لم تنته الأعمال في timeout يخرج من الصيانة ويرمي MAINTENANCE_TIMEOUT، ولا يدخل صيانة ثانية فوق الأولى (MAINTENANCE_BUSY). */
export async function quiesce({ keep = 0, timeout = 30e3 }: { keep?: number; timeout?: number } = {}): Promise<() => void> {
  if (active) throw Object.assign(new Error('صيانة جارية'), { code: 'MAINTENANCE_BUSY' });
  active = true;
  const done = new Promise<boolean>((resolve) => {
    const check = () => { if (busy <= keep) { wake = null; clearTimeout(timer); resolve(true); } };
    const timer = setTimeout(() => { wake = null; resolve(false); }, timeout);
    wake = check; check();
  });
  if (!(await done)) { active = false; throw Object.assign(new Error('لم تنتهِ الأعمال الجارية في المهلة'), { code: 'MAINTENANCE_TIMEOUT' }); }
  let out = false;
  return () => { if (!out) { out = true; active = false; } };
}
