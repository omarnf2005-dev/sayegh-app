// M1.6.5 (docs/migration-plan.md «M1.6: PR plan»): مسارات اللقطة والمزامنة (/state و/sync/push و/subscription/entitlement و/sync/pull)
// من createApp في server.js بلا تغيير منطق ولا حذف سطر؛ الأنواع وحدها مضافة وتُمحى عند التجريد. createApp يستدعي هذا الملف في موضع
// المسارات نفسه، فترتيب التسجيل كما كان.
import * as billing from '../../domain/billing.ts';
import { applyOp, itemOut, itemFull } from '../../domain/ops.ts';
import { CARATS } from '../../domain/engine.ts';
import { latestPrices } from '../../domain/latest-price.ts';
import { optInt } from '../../../validate.js';
import { clientOf } from '../../db/client-of.ts';
import { branchScope } from '../http.ts';
import { srv, srvFields } from '../../i18n/srv.ts';

const isPlain = (v: any): boolean => v !== null && typeof v === 'object' && !Array.isArray(v);

function register(R?: any, { db, need }: any = {}) {
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/state', async (q?: any, b?: any, a?: any) => {
    const s = a.store_id, priv = a.role === 'owner' || a.role === 'accountant', br = branchScope(a); // BM.3: المدير كالبائع (بلا تكلفة)؛ BM.4: غير المالك فرعه وحده، والمحاسب بتكلفته
    // H6 المرحلة 1 (المراجعة الهندسية 2027-01-01): الجهاز يرسل since (مؤشّر آخر لقطة لديه) وkey (الدور والفرع كما أعادتهما). إن لم يُكتب
    // منذها سطر قطعة أو زبون في changes، والدور والفرع كما هما، لا تُقرأ القطع ولا الزبائن، والجواب items_same بدلهما. وبلا since لقطة كاملة كما كانت
    const sinceIn: number = optInt(q.since) ?? 0, light = Number.isSafeInteger(sinceIn) && sinceIn > 0 && q.key === a.role + ':' + (a.branch_id || 'main');
    // قراءات اللقطة كلها في معاملة واحدة: كانت متزامنة بلا await بينها، فلا تتخلّلها كتابة (القطع والمؤشّر cursor من الحالة نفسها)
    const { same, items, wages, prices, prices_t, pt, cursor, st, origins, amanat, customers, branches, wa } = await clientOf(db).tx(async (tx?: any) => {
      const cursor = (await tx.one('SELECT COALESCE(MAX(cursor),0) c FROM changes WHERE store_id=?', [s])).c;
      const same = light && sinceIn <= cursor && !(await tx.one("SELECT 1 x FROM changes WHERE store_id=? AND cursor>? AND entity IN ('item','customer') ORDER BY cursor LIMIT 1", [s, sinceIn]));
      const rowsI = same ? [] : await tx.all(`SELECT * FROM items WHERE store_id=? AND status NOT IN('مباع','مُسلَّمة')${br ? ' AND branch_id=?' : ''} ORDER BY added_at NULLS FIRST, id`, br ? [s, br] : [s]);
      const items = rowsI.map(priv ? itemFull : itemOut);
      const wages: any = Object.create(null); (await tx.all('SELECT origin,k,fee FROM wages WHERE store_id=? ORDER BY origin, k', [s])).forEach((r?: any) => ((wages[r.origin] ||= {})[r.k] = r.fee));
      const prices: any = {}, prices_t: any = {}; let pt = 0;
      const latest = await latestPrices(tx, s); // PERF-3 (M1.4.10): عبارة واحدة لكل العيارات بدل عبارة لكل عيار، والاختيار عند التساوي نفسه
      for (const k of CARATS) { const r = latest[k]; if (r) { prices[k] = r.price; prices_t[k] = r.t; pt = Math.max(pt, r.t); } }
      const row = await tx.one('SELECT name,stamp_fee,aml_usd,usd_rate,scrap_pct,mithqal_g,currency,dial_code,manager_wa,waste_max_pct,po_tol_pct,lead_days,conc_pct,pos_verify,tpl,price_source,iqw_key,iqw_license,iqw_interval,iqw_status,iqw_pause_until,iqw_override_h,aml_enforce,iqw_review FROM stores WHERE id=?', [s]);
      const { iqw_key, iqw_status, iqw_review, ...rest } = row, st = { ...rest, iqw_has_key: !!iqw_key, iqw_status: { ...JSON.parse(iqw_status || '{}'), review: !!Number(iqw_review) } }; // review (0028) داخل iqw_status: شكل المتجر كما كان // المفتاح لا يغادر الخادم أبداً
      const origins = (await tx.all('SELECT name,active FROM origins WHERE store_id=? ORDER BY rowid', [s])).map((o?: any) => ({ name: o.name, active: !!o.active }));
      const amanat = (await tx.all('SELECT item_id,customer,phone,reason,due,cust_id,(signature IS NOT NULL) AS has_sig,t FROM amanat WHERE store_id=? AND returned_at IS NULL ORDER BY due', [s])).map((r?: any) => ({ ...r, has_sig: !!r.has_sig }));
      const customers = same ? [] : (await tx.all('SELECT id,name,phone,id_no,notes,active,created_at,(id_image IS NOT NULL) AS has_img' + (a.role === 'owner' ? ',token' : '') + ' FROM customers WHERE store_id=? ORDER BY name', [s])).map((r?: any) => ({ ...r, has_img: !!r.has_img }));
      const branches = (await tx.all('SELECT id,name,active FROM branches WHERE store_id=? ORDER BY rowid', [s])).map((r?: any) => ({ ...r, active: !!r.active }));
      const wa = a.role === 'owner' ? await tx.all("SELECT id,t,cust_id,supplier_id,workshop_id,phone,text,kind,ref,status,by FROM wa_queue WHERE store_id=? AND (status IN('pending','opened') OR updated_t>?) ORDER BY t DESC LIMIT 200", [s, Date.now() - 30 * 864e5]) : [];
      return { same, items, wages, prices, prices_t, pt, cursor, st, origins, amanat, customers, branches, wa };
    });
    const ent = await billing.entitlement(db, s);
    return { entitlement: { ...ent, token: billing.signEntitlement(ent) }, store: st, me: { name: a.name, email: a.email || '', google: !!a.google_sub, has_pw: !!a.has_pw }, totp: !!a.totp_on, branch: a.branch_id, role: a.role, branches, origins, amanat, ...(same ? { items_same: true } : { customers }), wa, ...(same ? {} : { items }), wages, prices, prices_at: pt, prices_t, cursor, server_time: Date.now() };
  });

  // الكتابة الوحيدة: دفعة عمليات من طابور Outbox على الجهاز
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/sync/push', async (q?: any, body?: any, a?: any) => {
    need(Array.isArray(body.ops) && body.ops.length <= 200, 'ops مطلوبة (حتى 200)');
    const results = []; // بالتسلسل وبالترتيب نفسه (لا Promise.all): كل عملية تكتمل قبل التالية
    const device = typeof body.device === 'string' ? body.device : undefined; // M6: جهاز ليس نصاً لا يصل إلى عمود device
    for (const op of body.ops) {
      // H4 (المراجعة الهندسية 2027-01-01): عملية كتبها مستخدم آخر على الجهاز (uid غير مستخدم الجلسة) لا تُنفَّذ بصلاحية هذه الجلسة، ولا تُحفظ
      // نتيجتها، فتُرسل سليمة حين يدخل صاحبها. والعملية بلا uid (قبل H4) كما كانت
      if (isPlain(op) && op.uid !== undefined && op.uid !== a.id) { const m = srv('ops.forbidden'); results.push({ op_id: typeof op.op_id === 'string' ? op.op_id : null, status: 'rejected', code: 'OTHER_USER', message: String(m), ...srvFields(m) }); continue; }
      results.push(await applyOp(db, { store: a.store_id, user: a }, { ...(isPlain(op) ? op : {}), device })); // M6: عنصر ليس كائناً يُرفض بمعرّف غير صالح لا 500
    }
    return { results, cursor: (await clientOf(db).one('SELECT COALESCE(MAX(cursor),0) c FROM changes WHERE store_id=?', [a.store_id]) as any).c };
  });
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/subscription/entitlement', async (q?: any, b?: any, a?: any) => { const ent = await billing.entitlement(db, a.store_id); return { ...ent, token: billing.signEntitlement(ent) }; });
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/sync/pull', async (q?: any, b?: any, a?: any) => {
    const sinceIn = optInt(q.since); need(!Number.isNaN(sinceIn), 'since يجب أن يكون عدداً صحيحاً'); // القاعدة R (H1): الغائب 0، والكسر/النص مرفوض
    const since = sinceIn || 0;
    const rows: any[] = await clientOf(db).all('SELECT cursor,entity,data FROM changes WHERE store_id=? AND cursor>? ORDER BY cursor LIMIT 500', [a.store_id, since]);
    // M10 (المراجعة الهندسية 2027-01-01؛ قرار المالك «فرعه وحده» 2026-12-29): غير المالك لا يرى قطع الفروع الأخرى ولا فواتيرها، كما في /state.
    // القطعة بفرعها في بياناتها، والفاتورة بفرعها في جدول الفواتير (سطور changes القديمة بلا فرع)، وما سواهما للمتجر كله. والمؤشّر آخر سطر
    // قُرئ لا آخر سطر أُعيد، فلا يعود الجهاز إلى ما حُجب
    const br = branchScope(a), all = rows.map((r?: any) => ({ cursor: r.cursor, entity: r.entity, data: JSON.parse(r.data) }));
    let out = all;
    if (br) {
      const nos = [...new Set(all.filter((c) => c.entity === 'invoice' && c.data && c.data.no != null).map((c) => String(c.data.no)))];
      const of = new Map<string, string>();
      for (const no of nos) { const r: any = await clientOf(db).one('SELECT branch_id FROM invoices WHERE store_id=? AND no=?', [a.store_id, no]); if (r) of.set(no, r.branch_id || 'main'); } // المفتاح (store_id, no)
      out = all.filter((c) => (c.entity === 'item' ? (c.data?.branch || 'main') === br : c.entity === 'invoice' ? of.get(String(c.data?.no)) === br : true));
    }
    return { changes: out, cursor: rows.length ? rows[rows.length - 1].cursor : since };
  });
}

export { register };
