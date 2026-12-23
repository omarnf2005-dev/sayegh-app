// M1.6.2 (docs/migration-plan.md «M1.6: PR plan»): مسارات التحليلات والمساعد، وسجل العمليات الكبيرة وGoAML، من register() في routes.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. register() في routes.js يستدعي هذا الملف بترتيب الأقسام نفسه، فترتيب التسجيل كما كان.
import * as A from '../../domain/analytics.ts';
import { optInt } from '../../../validate.js';
import { clientOf } from '../../db/client-of.ts';

function register(R?: any, { db, need, jp, PRIV }: any = {}) {
  // ----- التحليلات والتنبؤ والمساعد -----
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/analytics', async (q?: any, b?: any, a?: any) => A.compute(db, a.store_id, { branch: q.branch || null }), PRIV);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('POST', '/assistant', async (q?: any, body?: any, a?: any) => { need(typeof body.q === 'string' && body.q.trim() && body.q.length < 300, 'اكتب سؤالاً قصيراً'); return A.answer(db, a.store_id, body.q); }, PRIV);

  // ----- الامتثال: سجل العمليات الكبيرة وGoAML والأرشيف -----
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/reports/large', async (q?: any, b?: any, a?: any) => {
    const fromIn = optInt(q.from), toIn = optInt(q.to); need(!Number.isNaN(fromIn) && !Number.isNaN(toIn), 'from/to عدد صحيح'); // القاعدة R (M1.2b-H1b، N7): قبل حساب Math.max
    const to = toIn || Date.now() + 1, from = Math.max(fromIn || to - 90 * 864e5, to - 366 * 864e5);
    const st: any = await clientOf(db).one('SELECT aml_usd,usd_rate,currency FROM stores WHERE id=?', [a.store_id]), lim = st.aml_usd * st.usd_rate;
    const gm = Object.fromEntries((await clientOf(db).all('SELECT invoice_no,status,ref FROM goaml WHERE store_id=?', [a.store_id])).map((g?: any) => [g.invoice_no, g]));
    const rows = (await clientOf(db).all('SELECT no,type,t,by,total,pay,customer,cust_id,aml_flag FROM invoices WHERE store_id=? AND t>=? AND t<? AND (total>=? OR customer IS NOT NULL OR aml_flag IS NOT NULL) ORDER BY t DESC LIMIT 1000', [a.store_id, from, to, lim]))
      .map((r?: any) => ({ ...r, customer: jp(r.customer, null), over: r.total >= lim, goaml: gm[r.no] || null }));
    return { limit: lim, currency: st.currency, rows };
  }, PRIV);
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/goaml/export', async (q?: any, b?: any, a?: any) => {
    const r: any = await clientOf(db).one('SELECT * FROM invoices WHERE store_id=? AND no=?', [a.store_id, String(q.no || '')]); need(r, 'فاتورة غير موجودة');
    const st: any = await clientOf(db).one('SELECT name,currency,usd_rate FROM stores WHERE id=?', [a.store_id]), c = jp(r.customer, null) || {}, cust = r.cust_id ? await clientOf(db).one('SELECT name,phone,id_no FROM customers WHERE id=? AND store_id=?', [r.cust_id, a.store_id]) : null;
    return { format: 'dhahab-goaml-entry-v1', note: 'قالب مساعد لإدخال البيانات في منصة GoAML يدوياً؛ ليس ملف XML رسمياً.', reporting_entity: st.name, transaction: { reference: r.no, date: new Date(r.t).toISOString(), type: r.type === 'sale' ? 'بيع معادن ثمينة' : 'شراء ذهب/كسر', amount: r.total, currency: st.currency, amount_usd_est: Math.round(r.total / st.usd_rate), payment: r.pay === 'cash' ? 'نقد' : 'بطاقة/POS', staff: r.by }, party: { name: c.name || (cust && cust.name) || '', id_number: c.id_no || (cust && cust.id_no) || '', phone: cust ? cust.phone : '' }, items: jp(r.lines, []).map((l?: any) => ({ description: l.item.name, weight_g: l.item.w, karat: l.item.k, value: l.total })) };
  }, PRIV);
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/goaml', async (q?: any, b?: any, a?: any) => ({ rows: await clientOf(db).all('SELECT * FROM goaml WHERE store_id=? ORDER BY t DESC LIMIT 500', [a.store_id]) }), PRIV);
}

export { register };
