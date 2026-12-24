// M3.4c.0 (docs/migration-plan.md «M3.4c: PR plan»، موافقة المالك الصريحة 2026-12-24): ملصقات الباركود، اختيارية لكل متجر.
// GET /labels لكل الأدوار: إعداد المتجر (معطّل افتراضياً) وصفحة مما طُبع له ملصق، 1000 في الصفحة بترتيب معرّف القطعة وبالمؤشّر
// (x-next-cursor و?after=، PERF-6). والإعداد خارج /state لأن شكل store فيها ثابت في test8.js. والكتابة بالعمليتين labels.set
// وlabel.printed في lib/domain/ops.ts، من الطابور ودون اتصال.
import { clientOf } from '../../db/client-of.ts';
import { decodeCursor, tuple, pageOf, withNext } from '../page.ts';

const PAGE = 1000;

function register(R?: any, { db }: any = {}) {
  // @ts-expect-error TS6133: b غير مستعمل في المعالج
  R('GET', '/labels', async (q?: any, b?: any, a?: any) => {
    const s: any = await clientOf(db).one('SELECT labels_on,label_size,label_code,label_dpi,label_dx FROM stores WHERE id=?', [a.store_id]);
    const c = decodeCursor(q.after, tuple('string'));
    const got = await clientOf(db).all(`SELECT item_id,t,by,n FROM item_labels WHERE store_id=?${c ? ' AND item_id>?' : ''} ORDER BY item_id LIMIT ${PAGE + 1}`, c ? [a.store_id, c[0]] : [a.store_id]);
    const pg = pageOf(got, PAGE, (r?: any) => [r.item_id]);
    return withNext({ settings: { on: !!s.labels_on, size: s.label_size, code: s.label_code, dpi: s.label_dpi, dx: s.label_dx }, printed: pg.rows }, pg.next);
  });
}

export { register };
