// M1.6.2 (docs/migration-plan.md «M1.6: PR plan»): مسارات الزبائن: الإحصاءات والملف والصورة والمطابقة، من register() في routes.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. register() في routes.js يستدعي هذا الملف بترتيب الأقسام نفسه، فترتيب التسجيل كما كان.
import * as A from '../../domain/analytics.ts';
import { clientOf } from '../../db/client-of.ts';

function register(R?: any, { db, need, jp }: any = {}) {
  // ----- الزبائن -----
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/customers/stats', async (q?: any, b?: any, a?: any) => ({ stats: await A.customerStats(db, a.store_id) }));
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/customers/profile', async (q?: any, b?: any, a?: any) => {
    const c: any = await clientOf(db).one('SELECT id,name,phone,id_no,notes,created_at,(id_image IS NOT NULL) AS has_img FROM customers WHERE id=? AND store_id=?', [String(q.id || ''), a.store_id]); need(c, 'زبون غير موجود');
    const inv = (await clientOf(db).all("SELECT no,type,t,total,pay,lines FROM invoices WHERE store_id=? AND cust_id=? ORDER BY t DESC LIMIT 30", [a.store_id, c.id])).map((r?: any) => ({ ...r, lines: jp(r.lines, []).map((l?: any) => ({ item: l.item, total: l.total })) }));
    const am = await clientOf(db).all('SELECT item_id,reason,due FROM amanat WHERE store_id=? AND cust_id=? AND returned_at IS NULL ORDER BY due, item_id', [a.store_id, c.id]);
    return { customer: { ...c, has_img: !!c.has_img }, stats: (await A.customerStats(db, a.store_id))[c.id] || null, invoices: inv, amanat: am };
  });
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/customers/image', async (q?: any, b?: any, a?: any) => { const r: any = await clientOf(db).one('SELECT id_image FROM customers WHERE id=? AND store_id=?', [String(q.id || ''), a.store_id]); need(r && r.id_image, 'لا توجد صورة'); return { image: r.id_image }; }, ['owner']);
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/customers/match', async (q?: any, b?: any, a?: any) => {
    const it: any = await clientOf(db).one('SELECT * FROM items WHERE id=? AND store_id=?', [String(q.item_id || ''), a.store_id]); need(it, 'قطعة غير موجودة');
    const stats = await A.customerStats(db, a.store_id), ids = Object.entries(stats).filter(([, s]) => s.pref_origin === it.origin && s.pref_k === it.k).map(([id]) => id);
    const rows = ids.length ? await clientOf(db).all(`SELECT id,name,phone FROM customers WHERE store_id=? AND active=1 AND id IN(${ids.map(() => '?').join(',')}) ORDER BY name, id`, [a.store_id, ...ids]) : [];
    return { count: rows.length, customers: rows };
  });
}

export { register };
