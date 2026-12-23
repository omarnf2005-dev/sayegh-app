// M1.6.2 (docs/migration-plan.md «M1.6: PR plan»): مسارات نظرة التشغيل: الورش والموردون والمشتريات، من register() في routes.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. register() في routes.js يستدعي هذا الملف بترتيب الأقسام نفسه، فترتيب التسجيل كما كان.
import * as A from '../../domain/analytics.ts';
import { clientOf } from '../../db/client-of.ts';

function register(R?: any, { db, jp, PRIV }: any = {}) {
  // ----- نظرة التشغيل: الورش والموردون والمشتريات -----
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/ops/overview', async (q?: any, b?: any, a?: any) => {
    const s = a.store_id; let ev: any = { suppliers: [], workshops: [] }, evalError = null;
    try { ev = await A.evaluations(db, s); } catch (e: any) { evalError = e.message; console.error('[ops/overview] evaluation failed:', e.message); } // التقييم لا يمنع عرض القوائم
    const workshops = (await clientOf(db).all('SELECT id,name,phone,active' + (a.role === 'owner' ? ',token' : '') + ' FROM workshops WHERE store_id=? ORDER BY name, id', [s])).map((w?: any) => ({ ...w, active: !!w.active }));
    const orders = (await clientOf(db).all('SELECT * FROM work_orders WHERE store_id=? ORDER BY t_sent DESC LIMIT 300', [s])).map((o?: any) => ({ ...o, item_ids: jp(o.item_ids, []) }));
    const suppliers = (await clientOf(db).all('SELECT id,name,phone,notes,active FROM suppliers WHERE store_id=? ORDER BY name, id', [s])).map((x?: any) => ({ ...x, active: !!x.active }));
    const pos = (await clientOf(db).all('SELECT * FROM purchase_orders WHERE store_id=? ORDER BY created_t DESC LIMIT 300', [s])).map((p?: any) => ({ ...p, lines: jp(p.lines, []) }));
    const receipts = (await clientOf(db).all('SELECT id,po_id,t,by,w_total,value_iqd,extra_iqd,unstamped,pieces,closing,detail,note FROM po_receipts WHERE store_id=? ORDER BY t DESC LIMIT 500', [s])).map((r?: any) => ({ ...r, detail: jp(r.detail, {}) }));
    const payments = await clientOf(db).all('SELECT * FROM supplier_payments WHERE store_id=? ORDER BY t DESC LIMIT 300', [s]);
    return { workshops, orders, suppliers, pos, receipts, payments, eval: { suppliers: ev.suppliers, workshops: ev.workshops }, eval_error: evalError, server_time: Date.now() };
  }, PRIV);
}

export { register };
