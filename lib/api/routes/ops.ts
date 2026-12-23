// M1.6.2 (docs/migration-plan.md «M1.6: PR plan»): مسارات نظرة التشغيل: الورش والموردون والمشتريات، من register() في routes.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. register() في routes.js يستدعي هذا الملف بترتيب الأقسام نفسه، فترتيب التسجيل كما كان.
import * as A from '../../domain/analytics.ts';
import { clientOf } from '../../db/client-of.ts';
import { decodeCursor, tuple, pageOf, encode, withNext } from '../page.ts'; // M1.6.12 (PERF-6): حدود القوائم بمؤشّر

function register(R?: any, { db, jp, PRIV }: any = {}) {
  // ----- نظرة التشغيل: الورش والموردون والمشتريات -----
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js
  R('GET', '/ops/overview', async (q?: any, b?: any, a?: any) => {
    // M1.6.12 (PERF-6): الورش والموردون 500 لكلٍّ بالترتيب نفسه (الاسم ثم المعرّف). المؤشّر يحمل مكان كلٍّ منهما (w وs)، وقائمة انتهت
    // صفحاتها (null) تعود فارغة في الصفحة التالية. وبقية الجواب كما هي في كل صفحة
    const pair = tuple('string', 'string'), cur = decodeCursor(q.after, (x?: any) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).every((kk) => kk === 'w' || kk === 's') && ['w', 's'].every((kk) => x[kk] === null || pair(x[kk])));
    const s = a.store_id; let ev: any = { suppliers: [], workshops: [] }, evalError = null;
    try { ev = await A.evaluations(db, s); } catch (e: any) { evalError = e.message; console.error('[ops/overview] evaluation failed:', e.message); } // التقييم لا يمنع عرض القوائم
    const wc = cur && cur.w, sc = cur && cur.s; // مكان كلٍّ منهما، وnull لقائمة انتهت صفحاتها
    const wsp = pageOf(cur && !wc ? [] : await clientOf(db).all(`SELECT id,name,phone,active${a.role === 'owner' ? ',token' : ''} FROM workshops WHERE store_id=?${wc ? ' AND (name>? OR (name=? AND id>?))' : ''} ORDER BY name, id LIMIT 501`, wc ? [s, wc[0], wc[0], wc[1]] : [s]), 500, (r?: any) => [r.name, r.id]);
    const workshops = wsp.rows.map((w?: any) => ({ ...w, active: !!w.active }));
    const orders = (await clientOf(db).all('SELECT * FROM work_orders WHERE store_id=? ORDER BY t_sent DESC LIMIT 300', [s])).map((o?: any) => ({ ...o, item_ids: jp(o.item_ids, []) }));
    const spp = pageOf(cur && !sc ? [] : await clientOf(db).all(`SELECT id,name,phone,notes,active FROM suppliers WHERE store_id=?${sc ? ' AND (name>? OR (name=? AND id>?))' : ''} ORDER BY name, id LIMIT 501`, sc ? [s, sc[0], sc[0], sc[1]] : [s]), 500, (r?: any) => [r.name, r.id]);
    const suppliers = spp.rows.map((x?: any) => ({ ...x, active: !!x.active }));
    const pos = (await clientOf(db).all('SELECT * FROM purchase_orders WHERE store_id=? ORDER BY created_t DESC LIMIT 300', [s])).map((p?: any) => ({ ...p, lines: jp(p.lines, []) }));
    const receipts = (await clientOf(db).all('SELECT id,po_id,t,by,w_total,value_iqd,extra_iqd,unstamped,pieces,closing,detail,note FROM po_receipts WHERE store_id=? ORDER BY t DESC LIMIT 500', [s])).map((r?: any) => ({ ...r, detail: jp(r.detail, {}) }));
    const payments = await clientOf(db).all('SELECT * FROM supplier_payments WHERE store_id=? ORDER BY t DESC LIMIT 300', [s]);
    return withNext({ workshops, orders, suppliers, pos, receipts, payments, eval: { suppliers: ev.suppliers, workshops: ev.workshops }, eval_error: evalError, server_time: Date.now() }, wsp.key || spp.key ? encode({ w: wsp.key, s: spp.key }) : null);
  }, PRIV);
}

export { register };
