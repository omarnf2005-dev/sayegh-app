// M1.6.3 (docs/migration-plan.md «M1.6: PR plan»): مسارات المدفوعات والاسترداد من createApp في server.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. createApp يستدعي هذا الملف في الموضع نفسه، فترتيب التسجيل كما كان.
import * as payments from '../../domain/payments.ts';
import * as coupons from '../../domain/coupons.ts'; // C.1
import { clientOf } from '../../db/client-of.ts';
import { decodeCursor, tuple, pageOf, withNext } from '../page.ts'; // M1.6.12 (PERF-6): حدود القوائم بمؤشّر
import { srv } from '../../i18n/srv.ts';

function register(R?: any, { db, HttpErr, uploadDir }: any = {}) {
  // ----- المدفوعات (مالك المحل فقط؛ تعمل حتى في وضع القراءة فقط) -----
  // @ts-expect-error TS6133: b وa غير مستعمل في المعالج، كما كان في server.js
  R('GET', '/payments/methods', async (q?: any, b?: any, a?: any) => { // M1.6.12 (PERF-6): 50 في الصفحة بالترتيب نفسه (sort ثم created_at ثم المعرّف)
    const r = await payments.listMethodsPage(db, { reveal: true, onlyActive: true, after: decodeCursor(q.after, tuple('number', 'number', 'string')) });
    return withNext({ methods: r.methods }, r.next);
  }, ['owner']);
  // C.1: coupon اختياري؛ وبعد عشر محاولات فاشلة في الساعة يُرفض (D10)
  const hasCode = (v?: any) => v != null && String(v).trim() !== '';
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/payments/quote', async (q?: any, b?: any, a?: any) => coupons.guarded(db, a.store_id, Date.now(), hasCode(q.coupon), () => payments.quote(db, a.store_id, { kind: q.kind, plan_id: q.plan_id, period: q.period, ...(hasCode(q.coupon) ? { coupon: q.coupon } : {}) })), ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/payments/orders', async (q?: any, body?: any, a?: any) => ({ order: await payments.orderView(db, await coupons.guarded(db, a.store_id, Date.now(), hasCode(body && body.coupon), () => payments.createOrder(db, a.store_id, a.id, body))) }), ['owner']);
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/payments/orders', async (q?: any, b?: any, a?: any) => ({ orders: await payments.ordersFor(db, a.store_id) }), ['owner']);
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/payments/order', async (q?: any, b?: any, a?: any) => { const o = await payments.getOrder(db, String(q.id || '')); if (!o || o.store_id !== a.store_id) throw new HttpErr(404, srv('payments.order_missing'), 'NOT_FOUND'); return { order: await payments.orderView(db, o) }; }, ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/payments/orders/cancel', async (q?: any, body?: any, a?: any) => ({ order: await payments.orderView(db, await payments.cancelOrder(db, a.store_id, String(body.id || ''))) }), ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/payments/orders/submit', async (q?: any, body?: any, a?: any) => { const r = await payments.submitProof(db, a.store_id, a.id, body, { uploadDir, actor: a.name }); return { order: await payments.orderView(db, r.order) }; }, ['owner']);
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/payments/receipt', async (q?: any, b?: any, a?: any) => { const r = await payments.receiptFor(db, String(q.no || ''), a.store_id); if (!r) throw new HttpErr(404, srv('payments.receipt_missing'), 'NOT_FOUND'); return { receipt: r }; }, ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/refunds', async (q?: any, body?: any, a?: any) => { const r = await payments.createRefund(db, a.store_id, a.id, body); return { refund: { id: r.id, status: r.status, reason: r.reason, created_at: r.created_at } }; }, ['owner']);
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js
  R('GET', '/refunds', async (q?: any, b?: any, a?: any) => { // M1.6.12 (PERF-6): 100 في الصفحة، الأحدث أولاً والمعرّف يكسر التعادل (كـ /payments/orders)
    const c = decodeCursor(q.after, tuple('number', 'string'));
    const got = await clientOf(db).all(`SELECT id,order_id,reason,details,status,decision_reason,refund_amount,refunded_at,created_at FROM refund_requests WHERE store_id=?${c ? ' AND (created_at<? OR (created_at=? AND id<?))' : ''} ORDER BY created_at DESC, id DESC LIMIT 101`, c ? [a.store_id, c[0], c[0], c[1]] : [a.store_id]);
    const pg = pageOf(got, 100, (r?: any) => [r.created_at, r.id]);
    return withNext({ refunds: pg.rows }, pg.next);
  }, ['owner']);
}

export { register };
