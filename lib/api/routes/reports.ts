// M1.6.2 (docs/migration-plan.md «M1.6: PR plan»): مسارات التحليلات والمساعد، وسجل العمليات الكبيرة وGoAML، من register() في routes.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. register() في routes.js يستدعي هذا الملف بترتيب الأقسام نفسه، فترتيب التسجيل كما كان.
// M1.6.6: ومعها registerCore، مسارات التدقيق والتقارير والفواتير وسجل الأسعار والتعارضات من createApp في server.js، بلا تغيير منطق
// ولا حذف سطر؛ ويستدعيها createApp في موضع هذه المسارات نفسه، فترتيب التسجيل كما كان.
import * as A from '../../domain/analytics.ts';
import { audit, verifyAudit, itemOut } from '../../domain/ops.ts';
import { dayRange, branchScope } from '../http.ts';
import { withStoreTx } from '../../db/store-lock.ts';
import { optInt } from '../../../validate.js';
import { clientOf } from '../../db/client-of.ts';
import { decodeCursor, tuple, pageOf, withNext } from '../page.ts'; // M1.6.12 (PERF-6): حدود القوائم بمؤشّر

function register(R?: any, { db, need, jp, PRIV }: any = {}) {
  // ----- التحليلات والتنبؤ والمساعد -----
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/analytics', async (q?: any, b?: any, a?: any) => A.compute(db, a.store_id, { branch: branchScope(a) || q.branch || null, lang: q.lang }), PRIV); // BM.4: المحاسب فرعه وحده
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('POST', '/assistant', async (q?: any, body?: any, a?: any) => { need(typeof body.q === 'string' && body.q.trim() && body.q.length < 300, 'اكتب سؤالاً قصيراً'); return A.answer(db, a.store_id, body.q, undefined, branchScope(a), body.lang); }, PRIV); // BM.4؛ L.12.20 lang اختياري ('ckb' لسؤال بلا لغة ظاهرة)

  // ----- الامتثال: سجل العمليات الكبيرة وGoAML والأرشيف -----
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/reports/large', async (q?: any, b?: any, a?: any) => {
    const fromIn = optInt(q.from), toIn = optInt(q.to); need(!Number.isNaN(fromIn) && !Number.isNaN(toIn), 'from/to عدد صحيح'); // القاعدة R (M1.2b-H1b، N7): قبل حساب Math.max
    const to = toIn || Date.now() + 1, from = Math.max(fromIn || to - 90 * 864e5, to - 366 * 864e5);
    const st: any = await clientOf(db).one('SELECT aml_usd,usd_rate,currency FROM stores WHERE id=?', [a.store_id]), lim = st.aml_usd * st.usd_rate;
    const gm = Object.fromEntries((await clientOf(db).all('SELECT invoice_no,status,ref FROM goaml WHERE store_id=?', [a.store_id])).map((g?: any) => [g.invoice_no, g]));
    const br = branchScope(a); // BM.4: المحاسب فرعه وحده
    const rows = (await clientOf(db).all(`SELECT no,type,t,by,total,pay,customer,cust_id,aml_flag FROM invoices WHERE store_id=? AND t>=? AND t<? AND (total>=? OR customer IS NOT NULL OR aml_flag IS NOT NULL)${br ? ' AND branch_id=?' : ''} ORDER BY t DESC LIMIT 1000`, [a.store_id, from, to, lim, ...(br ? [br] : [])]))
      .map((r?: any) => ({ ...r, customer: jp(r.customer, null), over: r.total >= lim, goaml: gm[r.no] || null }));
    return { limit: lim, currency: st.currency, rows };
  }, [...PRIV, 'manager']); // BM.4b: المدير عمليات فرعه الكبيرة
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/goaml/export', async (q?: any, b?: any, a?: any) => {
    const br = branchScope(a); // BM.4: فاتورة فرع المحاسب وحده
    const r: any = await clientOf(db).one(`SELECT * FROM invoices WHERE store_id=? AND no=?${br ? ' AND branch_id=?' : ''}`, [a.store_id, String(q.no || ''), ...(br ? [br] : [])]); need(r, 'فاتورة غير موجودة');
    const st: any = await clientOf(db).one('SELECT name,currency,usd_rate FROM stores WHERE id=?', [a.store_id]), c = jp(r.customer, null) || {}, cust = r.cust_id ? await clientOf(db).one('SELECT name,phone,id_no FROM customers WHERE id=? AND store_id=?', [r.cust_id, a.store_id]) : null;
    return { format: 'dhahab-goaml-entry-v1', note: 'قالب مساعد لإدخال البيانات في منصة GoAML يدوياً؛ ليس ملف XML رسمياً.', reporting_entity: st.name, transaction: { reference: r.no, date: new Date(r.t).toISOString(), type: r.type === 'sale' ? 'بيع معادن ثمينة' : 'شراء ذهب/كسر', amount: r.total, currency: st.currency, amount_usd_est: Math.round(r.total / st.usd_rate), payment: r.pay === 'cash' ? 'نقد' : 'بطاقة/POS', staff: r.by }, party: { name: c.name || (cust && cust.name) || '', id_number: c.id_no || (cust && cust.id_no) || '', phone: cust ? cust.phone : '' }, items: jp(r.lines, []).map((l?: any) => ({ description: l.item.name, weight_g: l.item.w, karat: l.item.k, value: l.total })) };
  }, PRIV);
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/goaml', async (q?: any, b?: any, a?: any) => { const br = branchScope(a); return { rows: await clientOf(db).all(`SELECT * FROM goaml WHERE store_id=?${br ? ' AND invoice_no IN (SELECT no FROM invoices WHERE store_id=? AND branch_id=?)' : ''} ORDER BY t DESC LIMIT 500`, br ? [a.store_id, a.store_id, br] : [a.store_id]) }; }, PRIV); // BM.4
}

// BM.4b: عملية التعارض كما يراها المدير: بلا تكلفة القطعة (التكلفة للمالك والمحاسب وحدهما)
const noCost = (op?: any) => {
  const p = op && op.payload; if (!p || typeof p !== 'object') return op;
  const { cost, ...rest } = p, out: any = { ...rest };
  if (rest.item && typeof rest.item === 'object') { const { cost: c2, ...it } = rest.item; out.item = it; }
  return { ...op, payload: out };
};
function registerCore(R?: any, { db, need }: any = {}) {
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/audit', async (q?: any, b?: any, a?: any) => {
    const w = ['a.store_id=?'], p = [a.store_id], br = branchScope(a);
    if (br) { w.push('a.branch_id=?'); p.push(br); } // BM.4: غير المالك سجلات فرعه وحدها، وما لا فرع له للمالك وحده
    if (q.type) { w.push('a.type=?'); p.push(q.type); }
    if (q.user) { w.push('a.user=?'); p.push(q.user); }
    const from = optInt(q.from), to = optInt(q.to); need(!Number.isNaN(from) && !Number.isNaN(to), 'from/to عدد صحيح'); // القاعدة R (H1)
    if (from !== undefined) { w.push('a.t>=?'); p.push(from); }
    if (to !== undefined) { w.push('a.t<?'); p.push(to); }
    const lim = optInt(q.limit); need(lim === undefined || lim >= 1, 'limit عدد صحيح من 1 إلى 500'); // NaN >= 1 خطأ فيُرفض؛ وLIMIT السالب كان يتجاوز السقف في SQLite
    const rows = await clientOf(db).all(`SELECT a.seq,a.t,a.type,a.user,a.det,(r.seq IS NOT NULL) AS reviewed FROM audit a LEFT JOIN reviews r ON r.store_id=a.store_id AND r.seq=a.seq WHERE ${w.join(' AND ')} ORDER BY a.seq DESC LIMIT ?`, [...p, Math.min(lim ?? 100, 500)]);
    return { rows: rows.map((r?: any) => ({ ...r, reviewed: !!r.reviewed })) };
  }, ['owner', 'accountant', 'manager']); // BM.4b: المدير سجلات فرعه
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/audit/verify', async (q?: any, b?: any, a?: any) => verifyAudit(db, a.store_id), ['owner', 'accountant']);

  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/reports/daily', async (q?: any, b?: any, a?: any) => {
    const [from, to, day] = dayRange(q.date); need(Number.isFinite(from), 'تاريخ غير صالح'); // FX.3: يوم بغداد
    const br = branchScope(a); // BM.4
    const inv: any[] = await clientOf(db).all(`SELECT * FROM invoices WHERE store_id=? AND t>=? AND t<?${br ? ' AND branch_id=?' : ''} ORDER BY t`, [a.store_id, from, to, ...(br ? [br] : [])]);
    const sales = inv.filter((i?: any) => i.type === 'sale'), by: any = { k: Object.create(null), origin: Object.create(null), pay: { cash: 0, card: 0 } };
    for (const i of sales) { by.pay[i.pay] += i.total; for (const l of JSON.parse(i.lines)) for (const [key, v] of [['k', l.item.k], ['origin', l.item.origin]]) { const x = (by[key][v] ||= { grams: 0, total: 0 }); x.grams += l.item.w; x.total += l.total; } }
    const sc = inv.filter((i?: any) => i.type === 'scrap');
    // المردود نقداً لمرتجعات البيع في اليوم نفسه بوقت المرتجع لا وقت الفاتورة، وبنطاق الفرع نفسه، كما يطرحه «مطابقة الصندوق» في الشاشة
    // من GET /returns. حقل مستقل فيبقى by_payment للمبيعات ومجموعه مطابقاً لـ total (قرار المالك 2026-12-31: «1أ»)
    const rf: any = await clientOf(db).one(`SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS s FROM sale_returns WHERE store_id=? AND t>=? AND t<?${br ? ' AND branch_id=?' : ''}`, [a.store_id, from, to, ...(br ? [br] : [])]);
    return { date: day, invoices: sales.length, total: sales.reduce((s?: any, i?: any) => s + i.total, 0), grams: Object.values(by.k).reduce((s?: any, x?: any) => s + x.grams, 0), by_carat: by.k, by_origin: by.origin, by_payment: by.pay, scrap: { count: sc.length, paid: sc.reduce((s?: any, i?: any) => s + i.total, 0) }, refunds: { count: Number(rf.n), total: Number(rf.s) } };
  }, ['owner', 'accountant', 'manager']); // BM.4b: المدير تقرير فرعه
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js
  R('GET', '/reports/unstamped', async (q?: any, b?: any, a?: any) => { // M1.6.12 (PERF-6): 2000 في الصفحة بالترتيب نفسه (added_at وNULL أولاً، ثم المعرّف). العرض وحده: القطع وختمها كما هي
    const c = decodeCursor(q.after, tuple('number|null', 'string'));
    const br = branchScope(a), bp = br ? [br] : []; // BM.4
    const args = !c ? [a.store_id, ...bp] : c[0] === null ? [a.store_id, ...bp, c[1]] : [a.store_id, ...bp, c[0], c[0], c[1]];
    const got = await clientOf(db).all(`SELECT * FROM items WHERE store_id=? AND stamped=0 AND status NOT IN('مباع','مُسلَّمة')${br ? ' AND branch_id=?' : ''}${!c ? '' : c[0] === null ? ' AND ((added_at IS NULL AND id>?) OR added_at IS NOT NULL)' : ' AND (added_at>? OR (added_at=? AND id>?))'} ORDER BY added_at NULLS FIRST, id LIMIT 2001`, args);
    const pg = pageOf(got, 2000, (r?: any) => [r.added_at ?? null, r.id]);
    return withNext({ items: pg.rows.map(itemOut) }, pg.next);
  }, ['owner', 'accountant', 'manager']); // BM.4b
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/reports/attempts', async (q?: any, b?: any, a?: any) => { const br = branchScope(a); const rows = await clientOf(db).all(`SELECT t,user,det FROM audit WHERE store_id=? AND type='محاولة منع'${br ? ' AND branch_id=?' : ''} ORDER BY seq DESC LIMIT 200`, [a.store_id, ...(br ? [br] : [])]); return { rows }; }, ['owner', 'accountant', 'manager']); // BM.4b

  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/invoices', async (q?: any, b?: any, a?: any) => {
    const fromIn = optInt(q.from), toIn = optInt(q.to); need(!Number.isNaN(fromIn) && !Number.isNaN(toIn), 'from/to عدد صحيح'); // القاعدة R (M1.2b-H1b، N4): قبل حساب Math.max
    // M3.4.4: ?op=1 يضيف معرّف عملية الفاتورة (op_id، من id = 'inv-' + op_id في ops.ts) حقلاً أخيراً، فيعرف العميل فاتورته بالمعرّف لا
    // بمحتواها. وبلا op تبقى الحقول كما هي (عقد test8.js)، وأي قيمة غير 1 تُرفض. ومنذ INV.3 يضيف ?op=1 أيضاً طريقة العرض والمصرف أو الجهاز
    // وآخر 4 أرقام من البطاقة، فلا يتغيّر العقد بلاه.
    need(q.op === undefined || q.op === '' || q.op === '1', 'op يجب أن يكون 1'); const withOp = q.op === '1';
    // BM.3: مدير الفرع يرى فواتير فرعه وحده بلا تكلفة، ولمدة السنة كالمالك؛ BM.4: والمحاسب فواتير فرعه وحده بتكلفتها (جواب المالك ب1)
    // مرتجع لفاتورة أقدم (قرار المالك 2026-12-31: «2أ»): ?no= يجد فاتورة برقمها في المدة القصوى للدور (سنة، وشهران للبائع) بلا from،
    // مطابقةً تامة، بقيود الدور والفرع نفسها. وفارغاً كالغائب، ورقم لا يطابق شيئاً يعيد قائمة فارغة، فلا نص رفض جديد
    const byNo = typeof q.no === 'string' && q.no.trim() ? q.no.trim() : null;
    const own = a.role === 'seller', mgr = a.role === 'manager' || a.role === 'accountant', noCost = own || a.role === 'manager', to = toIn || Date.now() + 1, cap = to - (own ? 62 : 366) * 864e5, from = Math.max(fromIn || (byNo ? cap : to - 7 * 864e5), cap);
    const rows = await clientOf(db).all(`SELECT id,no,type,t,by,lines,total,pay,card_no,customer,cust_id,branch_id,ex_ref,print_mode,card_bank,card_last4,verify_token FROM invoices WHERE store_id=? AND t>=? AND t<? ${own ? 'AND (by=? OR by IN (SELECT name FROM user_names WHERE store_id=? AND user_id=?))' : ''}${mgr ? 'AND branch_id=?' : ''}${byNo ? ' AND no=?' : ''} ORDER BY t DESC LIMIT 1000`, [a.store_id, from, to, ...(own ? [a.name, a.store_id, a.id] : []), ...(mgr ? [a.branch_id || 'main'] : []), ...(byNo ? [byNo] : [])]); // BM.5: «فواتيري» بكل أسماء البائع
    // INV.4: ومع ?op=1 مرتجعات كل فاتورة بيع (رقمها ووقتها ومبلغها وقطعها)، فتعرف الشاشة ما أُرجع منها
    const rets = new Map<string, any[]>();
    if (withOp && rows.length) {
      for (const x of await clientOf(db).all('SELECT r.invoice_id,r.no,r.t,r.total,r.verify_token,l.item_id FROM sale_returns r JOIN sale_return_lines l ON l.store_id=r.store_id AND l.return_id=r.id JOIN invoices i ON i.store_id=r.store_id AND i.id=r.invoice_id WHERE r.store_id=? AND i.t>=? AND i.t<? ORDER BY r.t,r.id,l.line_no', [a.store_id, from, to]) as any[]) {
        const list = rets.get(x.invoice_id) || [], last = list[list.length - 1];
        if (last && last.no === x.no) last.items.push(x.item_id); else list.push({ no: x.no, t: x.t, total: x.total, items: [x.item_id], ...(x.verify_token ? { verify_token: x.verify_token } : {}) }); // L.13.3: رمز التحقق لإعادة طباعة المرتجع
        rets.set(x.invoice_id, list);
      }
    }
    return { rows: rows.map(({ id, print_mode, card_bank, card_last4, verify_token, ...r }: any) => ({ ...r, lines: JSON.parse(r.lines).map((l?: any) => (noCost ? (({ cost, ...x }) => x)(l) : l)), customer: r.customer ? JSON.parse(r.customer) : null, ...(withOp ? { op_id: String(id).slice(4), print_mode, card_bank, card_last4, ...(verify_token ? { verify_token } : {}), ...(r.type === 'sale' ? { returns: rets.get(id) || [] } : {}) } : {}) })) };
  });
  // INV.4b: مرتجعات البيع في فترة بوقت المرتجع (لا وقت الفاتورة)، للمالك والمحاسب ومدير الفرع، والمحاسب والمدير فرعهما وحده كالفواتير.
  // الفترة كـ /invoices: سبعة أيام افتراضاً وحتى سنة، والأحدث أولاً حتى 1000
  // @ts-expect-error TS6133: b غير مستعمل في المعالج
  R('GET', '/returns', async (q?: any, b?: any, a?: any) => {
    const fromIn = optInt(q.from), toIn = optInt(q.to); need(!Number.isNaN(fromIn) && !Number.isNaN(toIn), 'from/to عدد صحيح');
    const br = branchScope(a), to = toIn || Date.now() + 1, from = Math.max(fromIn || to - 7 * 864e5, to - 366 * 864e5);
    const got = await clientOf(db).all(`SELECT r.id,r.no,r.t,r.by,r.total,r.branch_id,i.no AS invoice_no FROM sale_returns r JOIN invoices i ON i.store_id=r.store_id AND i.id=r.invoice_id WHERE r.store_id=? AND r.t>=? AND r.t<?${br ? ' AND r.branch_id=?' : ''} ORDER BY r.t DESC,r.id DESC LIMIT 1000`, [a.store_id, from, to, ...(br ? [br] : [])]);
    const items = new Map<string, string[]>();
    if (got.length) {
      for (const l of await clientOf(db).all(`SELECT l.return_id,l.item_id FROM sale_return_lines l JOIN sale_returns r ON r.store_id=l.store_id AND r.id=l.return_id WHERE l.store_id=? AND r.t>=? AND r.t<?${br ? ' AND r.branch_id=?' : ''} ORDER BY l.return_id,l.line_no`, [a.store_id, from, to, ...(br ? [br] : [])]) as any[]) {
        items.set(l.return_id, [...(items.get(l.return_id) || []), l.item_id]);
      }
    }
    return { rows: got.map(({ id, ...r }: any) => ({ ...r, items: items.get(id) || [] })) };
  }, ['owner', 'accountant', 'manager']);
  // INV.8 (جواب المالك 21 وق4، 2026-12-30): السجل الشهري أو السنوي للمحاسب: فواتير البيع وأوراق شراء الكسر ومرتجعات البيع في شهر أو سنة
  // بتوقيت بغداد، مرتبة بوقت البيع ثم الرقم، ومع كلٍّ وقت تسجيله في الخادم (recorded_at، وNULL لما قبل INV.8)، وقطعه بلا تكلفة ولا زبون،
  // والمجاميع. للمالك والمحاسب ومدير الفرع، والمحاسب والمدير فرعهما وحده. وحتى 10000 مستند من كل نوع، و`capped` حين يُبلغ الحد.
  // @ts-expect-error TS6133: b غير مستعمل في المعالج
  R('GET', '/reports/register', async (q?: any, b?: any, a?: any) => {
    const m = typeof q.month === 'string' && q.month !== '' ? q.month : null, y = typeof q.year === 'string' && q.year !== '' ? q.year : null;
    need(!!m !== !!y, 'اختر شهراً أو سنة');
    if (m) need(/^(20\d\d)-(0[1-9]|1[0-2])$/.test(m), 'شهر غير صالح'); else need(/^20\d\d$/.test(y), 'سنة غير صالحة');
    const yr = Number((m || y).slice(0, 4)), mo = m ? Number(m.slice(5, 7)) : 1, BG = 3 * 3600e3; // بغداد UTC+3 بلا توقيت صيفي
    const from = Date.UTC(yr, mo - 1, 1) - BG, to = (m ? Date.UTC(yr, mo, 1) : Date.UTC(yr + 1, 0, 1)) - BG, CAP = 10000;
    const br = branchScope(a), bp = br ? [br] : [];
    const inv: any[] = await clientOf(db).all(`SELECT no,type,t,recorded_at,by,branch_id,total,pay,lines FROM invoices WHERE store_id=? AND t>=? AND t<?${br ? ' AND branch_id=?' : ''} ORDER BY t,no LIMIT ?`, [a.store_id, from, to, ...bp, CAP + 1]);
    const ret: any[] = await clientOf(db).all(`SELECT r.id,r.no,r.t,r.recorded_at,r.by,r.branch_id,r.total,i.no AS invoice_no,i.lines FROM sale_returns r JOIN invoices i ON i.store_id=r.store_id AND i.id=r.invoice_id WHERE r.store_id=? AND r.t>=? AND r.t<?${br ? ' AND r.branch_id=?' : ''} ORDER BY r.t,r.no LIMIT ?`, [a.store_id, from, to, ...bp, CAP + 1]);
    const capped = inv.length > CAP || ret.length > CAP;
    const back = new Map<string, string[]>();
    if (ret.length) {
      for (const l of await clientOf(db).all(`SELECT l.return_id,l.item_id FROM sale_return_lines l JOIN sale_returns r ON r.store_id=l.store_id AND r.id=l.return_id WHERE l.store_id=? AND r.t>=? AND r.t<?${br ? ' AND r.branch_id=?' : ''} ORDER BY l.return_id,l.line_no`, [a.store_id, from, to, ...bp]) as any[]) {
        back.set(l.return_id, [...(back.get(l.return_id) || []), l.item_id]);
      }
    }
    const piece = (l?: any) => ({ name: l.item.name, w: l.item.w, k: l.item.k, origin: l.item.origin, total: l.total });
    const rows = [
      ...inv.slice(0, CAP).map((x?: any) => ({ kind: x.type, no: x.no, t: x.t, recorded_at: x.recorded_at ?? null, by: x.by, branch_id: x.branch_id, total: x.total, pay: x.pay, invoice_no: null, lines: JSON.parse(x.lines).map(piece) })),
      ...ret.slice(0, CAP).map((x?: any) => {
        const sold = new Map((JSON.parse(x.lines) as any[]).map((l?: any) => [String(l.item.id), l]));
        return { kind: 'return', no: x.no, t: x.t, recorded_at: x.recorded_at ?? null, by: x.by, branch_id: x.branch_id, total: x.total, pay: 'cash', invoice_no: x.invoice_no, lines: (back.get(x.id) || []).map((id) => piece(sold.get(id))) };
      }),
    ].sort((p?: any, n?: any) => p.t - n.t || (p.no < n.no ? -1 : p.no > n.no ? 1 : 0));
    const sum = (k: string) => { const r = rows.filter((x) => x.kind === k); return { n: r.length, total: r.reduce((s, x) => s + x.total, 0) }; };
    const sales = sum('sale'), scrap = sum('scrap'), returns = sum('return');
    return { period: m || y, from, to, capped, rows, totals: { sales, scrap, returns, net: sales.total - returns.total } };
  }, ['owner', 'accountant', 'manager']);
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/prices/history', async (q?: any, b?: any, a?: any) => {
    const days = Number(q.days ?? ''); need(Number.isFinite(days), 'days يجب أن يكون رقماً'); // القاعدة R (H1): الكسر مسموح (0.5 قانوني)، لكن غير الرقم مرفوض
    const since = Math.floor(Date.now() - Math.min(Math.max(days, 0) || 30, 365) * 864e5), m: any = new Map(); // الحد صحيح دائماً (BIGINT)
    for (const r of await clientOf(db).all('SELECT t,k,price,by,source FROM price_history WHERE store_id=? AND t>=? ORDER BY t DESC,id DESC LIMIT 3000', [a.store_id, since]) as any[]) {
      const key = r.t + '|' + r.by; if (!m.has(key)) m.set(key, { t: r.t, by: r.by, source: r.source, prices: {} }); m.get(key).prices[r.k] = r.price;
    }
    return { rows: [...m.values()] };
  });
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js
  R('GET', '/conflicts', async (q?: any, b?: any, a?: any) => { // M1.6.12 (PERF-6): 500 في الصفحة، الأقدم أولاً بالمعرّف
    const c = decodeCursor(q.after, tuple('number')), br = branchScope(a); // BM.4b: المدير تعارضات فرعه، وما لا فرع له للمالك وحده
    const got = await clientOf(db).all(`SELECT id,op_id,reason,op,t,status FROM conflicts WHERE store_id=? AND status='open'${br ? ' AND branch_id=?' : ''}${c ? ' AND id>?' : ''} ORDER BY id LIMIT 501`, [a.store_id, ...(br ? [br] : []), ...(c ? [c[0]] : [])]);
    const pg = pageOf(got, 500, (r?: any) => [r.id]);
    return withNext({ rows: pg.rows.map((r?: any) => ({ ...r, op: br ? noCost(JSON.parse(r.op)) : JSON.parse(r.op) })) }, pg.next);
  }, ['owner', 'manager']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/conflicts/resolve', async (q?: any, body?: any, a?: any) => {
    need(typeof body.id === 'number' && Number.isSafeInteger(body.id), 'معرّف التعارض غير صالح'); // H1: الكسر يصل إلى عمود BIGINT فيعطي 22P02
    await withStoreTx(db, a.store_id, null, async (t?: any) => { // 3b PR 10: التحديث المحروس وتدقيقه معاملة مقفلة واحدة
      const br = branchScope(a); // BM.4b: المدير يعالج تعارضات فرعه وحدها
      const r = await t.run(`UPDATE conflicts SET status='resolved',resolved_by=?,note=? WHERE id=? AND store_id=? AND status='open'${br ? ' AND branch_id=?' : ''}`, [a.name, String(body.note || ''), body.id, a.store_id, ...(br ? [br] : [])]);
      need(r.changes, 'تعارض غير موجود'); await audit(db, a.store_id, a.name, 'حل تعارض', `#${body.id} ${body.note || ''}`, Date.now(), t);
    });
    return { ok: true };
  }, ['owner', 'manager']);
}

export { register, registerCore };
