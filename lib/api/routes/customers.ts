// M1.6.2 (docs/migration-plan.md «M1.6: PR plan»): مسارات الزبائن: الإحصاءات والملف والصورة والمطابقة، من register() في routes.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. register() في routes.js يستدعي هذا الملف بترتيب الأقسام نفسه، فترتيب التسجيل كما كان.
import * as A from '../../domain/analytics.ts';
import { clientOf } from '../../db/client-of.ts';
import { decodeCursor, tuple, pageOf, withNext } from '../page.ts'; // M1.6.12 (PERF-6): حدود القوائم بمؤشّر

function register(R?: any, { db, need, jp }: any = {}) {
  // ----- الزبائن -----
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/customers/stats', async (q?: any, b?: any, a?: any) => ({ stats: await A.customerStats(db, a.store_id) }));
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/customers/profile', async (q?: any, b?: any, a?: any) => {
    const c: any = await clientOf(db).one('SELECT id,name,phone,id_no,notes,created_at,(id_image IS NOT NULL) AS has_img FROM customers WHERE id=? AND store_id=?', [String(q.id || ''), a.store_id]); need(c, 'زبون غير موجود');
    const inv = (await clientOf(db).all("SELECT no,type,t,total,pay,lines FROM invoices WHERE store_id=? AND cust_id=? ORDER BY t DESC LIMIT 30", [a.store_id, c.id])).map((r?: any) => ({ ...r, lines: jp(r.lines, []).map((l?: any) => ({ item: l.item, total: l.total })) }));
    // M1.6.12 (PERF-6): الأمانات 200 في الصفحة بالترتيب نفسه (الموعد ثم المعرّف)، وafter يكمل الأمانات وحدها
    const ac = decodeCursor(q.after, tuple('string', 'string'));
    const amAll = await clientOf(db).all(`SELECT item_id,reason,due FROM amanat WHERE store_id=? AND cust_id=? AND returned_at IS NULL${ac ? ' AND (due>? OR (due=? AND item_id>?))' : ''} ORDER BY due, item_id LIMIT 201`, ac ? [a.store_id, c.id, ac[0], ac[0], ac[1]] : [a.store_id, c.id]);
    const am = pageOf(amAll, 200, (r?: any) => [r.due, r.item_id]);
    return withNext({ customer: { ...c, has_img: !!c.has_img }, stats: (await A.customerStats(db, a.store_id))[c.id] || null, invoices: inv, amanat: am.rows }, am.next);
  });
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/customers/image', async (q?: any, b?: any, a?: any) => { const r: any = await clientOf(db).one('SELECT id_image FROM customers WHERE id=? AND store_id=?', [String(q.id || ''), a.store_id]); need(r && r.id_image, 'لا توجد صورة'); return { image: r.id_image }; }, ['owner']);
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/customers/match', async (q?: any, b?: any, a?: any) => {
    const it: any = await clientOf(db).one('SELECT * FROM items WHERE id=? AND store_id=?', [String(q.item_id || ''), a.store_id]); need(it, 'قطعة غير موجودة');
    const stats = await A.customerStats(db, a.store_id), ids = Object.entries(stats).filter(([, s]) => s.pref_origin === it.origin && s.pref_k === it.k).map(([id]) => id);
    // M1.6.12 (PERF-6): 200 زبون في الصفحة بالترتيب نفسه (الاسم ثم المعرّف)، وcount يبقى عدد المطابقين كلهم
    const c = decodeCursor(q.after, tuple('string', 'string'));
    const count = ids.length ? Number(((await clientOf(db).one(`SELECT COUNT(*) n FROM customers WHERE store_id=? AND active=1 AND id IN(${ids.map(() => '?').join(',')})`, [a.store_id, ...ids])) as any).n) : 0;
    const got = ids.length ? await clientOf(db).all(`SELECT id,name,phone FROM customers WHERE store_id=? AND active=1 AND id IN(${ids.map(() => '?').join(',')})${c ? ' AND (name>? OR (name=? AND id>?))' : ''} ORDER BY name, id LIMIT 201`, [a.store_id, ...ids, ...(c ? [c[0], c[0], c[1]] : [])]) : [];
    const pg = pageOf(got, 200, (r?: any) => [r.name, r.id]);
    return withNext({ count, customers: pg.rows }, pg.next);
  });
}

export { register };
