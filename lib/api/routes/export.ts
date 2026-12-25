// P3-S.3 (docs/migration-plan.md «P3-S: PR plan»): GET /export/data، تصدير بيانات المتجر كاملة ملفَّ JSON لمالك المتجر وحده.
// القرار 4 ود7 (موافقة المالك الصريحة 2026-12-25): متاح دائماً، في القراءة فقط وللمنتهي والموقوف، لأنه GET لا يمنعه guardRoute ولا
// تحرسه ميزة. وما يُصدَّر وما لا يُصدَّر في lib/domain/export.ts. ومرة كل 10 دقائق لكل متجر (429 بعدها)، ويُسجَّل في تدقيق المتجر.
import * as exp from '../../domain/export.ts';
import { audit } from '../../domain/ops.ts';
import { HttpErr, streamed } from '../http.ts';

function register(R?: any, { db }: any = {}) {
  const last = new Map<string, number>(); // آخر تصدير لكل متجر في هذه العملية
  // @ts-expect-error TS6133: q وb غير مستعملين
  R('GET', '/export/data', async (q?: any, b?: any, a?: any) => {
    const now = Date.now(), wait = exp.exportWaitMs(last.get(a.store_id), now);
    if (wait > 0) throw new HttpErr(429, `يُصدَّر المتجر مرة كل 10 دقائق — أعد المحاولة بعد ${Math.ceil(wait / 60e3)} دقيقة`, 'RATE_LIMITED');
    last.set(a.store_id, now);
    await audit(db, a.store_id, a.name, 'تصدير', 'تصدير بيانات المتجر كاملة (ملف حسّاس)', now);
    const day = new Date(now).toISOString().slice(0, 10);
    return streamed({ 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="dhahab-export-${day}.json"` },
      (write) => exp.exportStore(db, a.store_id, write, now));
  }, ['owner']);
}

export { register };
