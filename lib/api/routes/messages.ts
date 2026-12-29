// P4-S.2 (docs/migration-plan.md «P4: PR plan»): رسائل المنصة في المتجر، لكل الأدوار. تعمل في القراءة فقط والسماح، لأن '/messages'
// في WRITE_ALLOW (billing.ts)، وحين ينتظر المتجر موافقة على شروط جديدة (REACCEPT_ALLOW في router.ts). والقراءة لكل مستخدم.
import * as msgs from '../../domain/messages.ts';

function register(R?: any, { db }: any = {}) {
  const ALL = ['owner', 'seller', 'accountant', 'manager']; // BM.3: مدير الفرع
  // @ts-expect-error TS6133: q وb غير مستعملين
  R('GET', '/messages', async (q?: any, b?: any, a?: any) => msgs.storeMessages(db, a.store_id, a.id, Date.now()), ALL); // PERF-6: حتى 200 رسالة نشطة
  // @ts-expect-error TS6133: q غير مستعمل
  R('POST', '/messages/read', async (q?: any, body?: any, a?: any) => msgs.markRead(db, a.store_id, a.id, body.ids, Date.now()), ALL);
  // @ts-expect-error TS6133: q غير مستعمل
  R('POST', '/messages/dismiss', async (q?: any, body?: any, a?: any) => msgs.dismiss(db, a.store_id, a.id, body.id, Date.now()), ALL);
}

export { register };
