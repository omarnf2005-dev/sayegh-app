// M1.6.3 (docs/migration-plan.md «M1.6: PR plan»): مسارات المدفوعات والاسترداد من createApp في server.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. createApp يستدعي هذا الملف في الموضع نفسه، فترتيب التسجيل كما كان.
import * as payments from '../../domain/payments.ts';
import { clientOf } from '../../db/client-of.ts';

function register(R?: any, { db, HttpErr, uploadDir }: any = {}) {
  // ----- المدفوعات (مالك المحل فقط؛ تعمل حتى في وضع القراءة فقط) -----
  // @ts-expect-error TS6133: q وb وa غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/payments/methods', async (q?: any, b?: any, a?: any) => ({ methods: await payments.listMethods(db, { reveal: true, onlyActive: true }) }), ['owner']);
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/payments/quote', async (q?: any, b?: any, a?: any) => payments.quote(db, a.store_id, { kind: q.kind, plan_id: q.plan_id, period: q.period }), ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/payments/orders', async (q?: any, body?: any, a?: any) => ({ order: await payments.orderView(db, await payments.createOrder(db, a.store_id, a.id, body)) }), ['owner']);
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/payments/orders', async (q?: any, b?: any, a?: any) => ({ orders: await payments.ordersFor(db, a.store_id) }), ['owner']);
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/payments/order', async (q?: any, b?: any, a?: any) => { const o = await payments.getOrder(db, String(q.id || '')); if (!o || o.store_id !== a.store_id) throw new HttpErr(404, 'الطلب غير موجود', 'NOT_FOUND'); return { order: await payments.orderView(db, o) }; }, ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/payments/orders/cancel', async (q?: any, body?: any, a?: any) => ({ order: await payments.orderView(db, await payments.cancelOrder(db, a.store_id, String(body.id || ''))) }), ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/payments/orders/submit', async (q?: any, body?: any, a?: any) => { const r = await payments.submitProof(db, a.store_id, a.id, body, { uploadDir, actor: a.name }); return { order: await payments.orderView(db, r.order) }; }, ['owner']);
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/payments/receipt', async (q?: any, b?: any, a?: any) => { const r = await payments.receiptFor(db, String(q.no || ''), a.store_id); if (!r) throw new HttpErr(404, 'الإيصال غير موجود', 'NOT_FOUND'); return { receipt: r }; }, ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/refunds', async (q?: any, body?: any, a?: any) => { const r = await payments.createRefund(db, a.store_id, a.id, body); return { refund: { id: r.id, status: r.status, reason: r.reason, created_at: r.created_at } }; }, ['owner']);
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/refunds', async (q?: any, b?: any, a?: any) => { const refunds = await clientOf(db).all('SELECT id,order_id,reason,details,status,decision_reason,refund_amount,refunded_at,created_at FROM refund_requests WHERE store_id=? ORDER BY created_at DESC', [a.store_id]); return { refunds }; }, ['owner']);
}

export { register };
