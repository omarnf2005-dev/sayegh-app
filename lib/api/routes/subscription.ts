// P3-S.2 (docs/migration-plan.md «P3-S: PR plan»): مسارات صفحة الاشتراك لمالك المتجر وحده (د4، موافقة المالك الصريحة 2026-12-25).
// البائع والمحاسب يقرآن شريط الحالة من /subscription/entitlement (sync.ts) كما كان. وتعمل في القراءة فقط، لأن '/subscription' في
// WRITE_ALLOW من قبل (billing.ts)، فيرفض الإجراءَ نفسُه بحارسه من capabilities() حين لا يُسمح به في الحالة. وكل إجراء يعيد صفحة
// الاشتراك كما بعده، فلا تحتاج الواجهة طلباً ثانياً.
import * as billing from '../../domain/billing.ts';
import * as subs from '../../domain/subscription.ts';
import { decodeCursor, tuple, withNext } from '../page.ts';

const absent = (v?: any) => v === undefined || v === null || v === '';
const text = (v?: any) => (typeof v === 'string' ? v : ''); // غير النص فارغ، فيرفضه الإجراء برسالته (REASON_REQUIRED)

function register(R?: any, { db }: any = {}) {
  // @ts-expect-error TS6133: q وb غير مستعملين
  R('GET', '/subscription', async (q?: any, b?: any, a?: any) => subs.view(db, a.store_id), ['owner']);
  // @ts-expect-error TS6133: b غير مستعمل
  R('GET', '/subscription/history', async (q?: any, b?: any, a?: any) => { // PERF-6: 100 في الصفحة، الأحدث أولاً
    const r = await subs.historyPage(db, a.store_id, decodeCursor(q.after, tuple('number', 'number')));
    return withNext({ events: r.events }, r.next);
  }, ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل
  R('POST', '/subscription/cancel', async (q?: any, body?: any, a?: any) => { // د1: لنهاية الفترة المدفوعة وحدها
    await billing.requestCancel(db, a.store_id, { reason: text(body.reason), note: text(body.note), actor: 'owner' });
    return subs.view(db, a.store_id);
  }, ['owner']);
  // @ts-expect-error TS6133: q وbody غير مستعملين
  R('POST', '/subscription/cancel/undo', async (q?: any, body?: any, a?: any) => { await billing.undoCancel(db, a.store_id, { actor: 'owner' }); return subs.view(db, a.store_id); }, ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل
  R('POST', '/subscription/schedule', async (q?: any, body?: any, a?: any) => { // د3: يُطبَّق عند الدفع التالي
    await billing.scheduleChange(db, a.store_id, { planId: String(body.plan_id ?? ''), period: absent(body.period) ? undefined : String(body.period), actor: 'owner' });
    return subs.view(db, a.store_id);
  }, ['owner']);
  // @ts-expect-error TS6133: q وbody غير مستعملين
  R('POST', '/subscription/schedule/cancel', async (q?: any, body?: any, a?: any) => { await billing.cancelScheduled(db, a.store_id, { actor: 'owner' }); return subs.view(db, a.store_id); }, ['owner']);
}

export { register };
