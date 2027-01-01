// معالجات العمليات (outbox غير متصل): applyOp وسجل التدقيق والدوال المشتركة لـ ext.ts
// M1.4.5 (docs/migration-plan.md, M1.4): نُقل من ops.js بلا تغيير منطق ولا حذف سطر. ops.js غلاف من سطر للاختبارات، والإنتاج يستورد
// هذا الملف. الأنواع تصف ولا تغيّر: معاملات الدوال وصفوف القاعدة من النوع any. استيراد billing داخل applyOp يبقى كسولاً عبر createRequire.
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import * as E from './engine.ts';
import { clientOf } from '../db/client-of.ts';
import { withStoreTx } from '../db/store-lock.ts';
import { withStore } from '../db/store-context.ts';
import { dbErrorKind } from '../db/errors.ts';
import { optInt } from '../../validate.js';
import registerExt from './ext.ts';
import { pricesAt } from './latest-price.ts';
import { srv, srvFields } from '../i18n/srv.ts'; // L.11: رسائل هذا الملف في lib/i18n/srv-ar.ts
const { Reject } = E;
const require = createRequire(import.meta.url);

type Rec = Record<string, any>;

const ROLE_OPS: Rec = {
  owner: new Set(['item.add', 'item.stamp', 'price.set', 'wage.set', 'sale', 'scrap.buy', 'attempt.log', 'item.setstatus', 'amanah.add', 'amanah.return', 'settings.set', 'origin.set', 'review.mark', 'labels.set', 'label.printed', 'invoice_info.set', 'sale.return']),
  seller: new Set(['item.add', 'item.stamp', 'sale', 'scrap.buy', 'attempt.log', 'item.setstatus', 'amanah.add', 'amanah.return', 'label.printed']),
  accountant: new Set(),
  // BM.3 (قرار المالك 2026-12-29 «الخيار 1»): مدير الفرع يبيع ويعمل في فرعه كالبائع، ولا يغيّر سعراً ولا أجرة ولا إعداداً
  manager: new Set(['item.add', 'item.stamp', 'sale', 'scrap.buy', 'attempt.log', 'item.setstatus', 'amanah.add', 'amanah.return', 'label.printed', 'review.mark', 'sale.return']), // BM.4b: ومراجعة سجلات فرعه؛ INV.4: ومرتجعات فرعه (قرار المالك «الخيار 1»)
};
const COMPLIANCE = new Set(['RIBA_DEFERRED', 'NOT_RECEIVED', 'CARD_REF', 'ITEM_UNAVAILABLE', 'SCRAP_IN_SALE', 'NETTING', 'AML_ID_REQUIRED', 'EXCHANGE_REF']);
const ID_RE = /^[\w-]{6,80}$/;
// M6 (المراجعة الهندسية 2027-01-01): مدى Date في JavaScript؛ بعده يرمي Intl في docNo بـ RangeError (500)
const MAX_T = 8.64e15;
// M6: خانات نصية أو عددية في الحمولة وفي item، لا يُقبل فيها كائن ولا مصفوفة (كانت تصل إلى ربط المعاملات فيرمي TypeError). وitem_id ليس منها: getItem يرفضه NOT_FOUND منذ R3
const SCALAR_KEYS = ['id', 'cust_id', 'card_no', 'card_bank', 'card_last4', 'ex_ref', 'ex_op', 'name', 'origin', 'stamp_no', 'barcode', 'note', 'phone', 'reason', 'due', 'kind', 'status', 'detail', 'po_id', 'workshop_id', 'supplier_id', 'verify_token', 'print_mode', 'pay'];
const isObj = (v: any) => v !== null && typeof v === 'object';
function scalarFieldsOk(p: any): boolean {
  if (p === undefined || p === null) return true;
  if (!isObj(p) || Array.isArray(p)) return false;
  for (const o of [p, isObj(p.item) && !Array.isArray(p.item) ? p.item : null]) if (o) for (const k of SCALAR_KEYS) if (isObj(o[k])) return false;
  return true;
}
// M11 (المراجعة الهندسية 2027-01-01): غير المالك يعمل على قطع فرعه وحده، كما في sale وsale.return، بالرفض والرسالة نفسيهما
const otherBranch = (c: any, it: any): boolean => c.role !== 'owner' && (it.branch_id || 'main') !== c.branch;
const needOwnBranch = (c: any, it: any): void => { if (otherBranch(c, it)) throw new Reject('WRONG_BRANCH', srv('ops.item_other_branch')); };
// H1 (المراجعة الهندسية 2027-01-01؛ المدة قرار المالك 2027-01-01 «1أ»): أقدم عملية يقبلها الخادم 72 ساعة قبل وصولها. كان op.t بلا حد أدنى، فبيعٌ
// بتاريخ قديم يُسعَّر بسعر ذلك اليوم ويُرقَّم في سنته المغلقة، ويتجاوز وضع القراءة فقط. الحد في الإنتاج (NODE_ENV=production) كحارس السر،
// ويضبطه OFFLINE_MAX_HOURS في أي بيئة (0 يعطّله)؛ وخارج الإنتاج بلا متغير لا حد، لأن الاختبارات الـ 412 واللقطات الذهبية تبني تاريخاً بأوقات قديمة
function offlineMaxH(env: NodeJS.ProcessEnv = process.env): number {
  const v = env['OFFLINE_MAX_HOURS'];
  if (v !== undefined && v !== '') { const n = Number(v); return Number.isSafeInteger(n) && n >= 0 ? n : 72; }
  return env['NODE_ENV'] === 'production' ? 72 : 0;
}
// M3.4c.0: مقاسات الملصقات وأنواع الرمز، كما في web/src/labels/sizes.ts (يطابقها اختبار test-pg/labels.test.js)
const LABEL_SIZES = ['72x10', '40x25', '50x30'], LABEL_CODES = ['auto', 'code128', 'qr'];
// INV.1: «معلومات الفاتورة» (أجوبة المالك 1 إلى 4 و8 و22 و25، 2026-12-29): كل نص اختياري، ويُطبع حين يُكتب ويُظهر.
// [عمود، مفتاح الحمولة، التسمية، أقصى طول]. والختم صورة صغيرة data: بحدّ STAMP_MAX حرفاً (نحو 300 كيلوبايت).
const INV_TEXTS: [string, string, string, number][] = [['inv_address', 'address', 'العنوان', 200], ['inv_phone', 'phone', 'الهاتف', 30],
  ['inv_license', 'license', 'رقم الإجازة', 60], ['inv_tax_no', 'tax_no', 'الرقم الضريبي', 60], ['inv_policy', 'policy', 'سياسة الإرجاع والاستبدال', 200]];
const PRINT_MODES = ['detailed', 'combined']; // INV.3
const INV_SHOW = ['address', 'phone', 'license', 'tax_no', 'policy', 'stamp'], STAMP_MAX = 400000;
const STAMP_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/, MARKUP = /<\s*[a-zA-Z!/?]/, CONTROL = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex
const sha = (s?: any) => crypto.createHash('sha256').update(s).digest('hex');
const bad = (m?: any) => new Reject('INVALID', m);
// L.13.3 (0024_verify_token.sql): رمز التحقق من الإيصال، 128 بتاً عشوائياً بـ 32 حرفاً ست عشرياً، يصنعه الجهاز فتحمله الورقة المطبوعة دون
// اتصال، أو الخادم حين لا يرسله التطبيق (نسخة أقدم). ويُكتب مرة عند الإدراج، والمكرّر يأخذ رمزاً جديداً من الخادم (M13، insertVerified)
const VERIFY_RE = /^[0-9a-f]{32}$/;
function verifyToken(p?: any): string {
  if (p.verify_token === undefined || p.verify_token === null) return crypto.randomBytes(16).toString('hex');
  if (typeof p.verify_token !== 'string' || !VERIFY_RE.test(p.verify_token)) throw bad(srv('ops.verify_token_invalid'));
  return p.verify_token;
}
// M13 (المراجعة الهندسية 2027-01-01): الرمز فريد على مستوى المنصة، ويختاره الجهاز. فمتجر يسجّل رمز إيصال متجر آخر قبل مزامنته كان يجعل بيع
// ذلك المتجر مرفوضاً للأبد (والرفض محفوظ بمعرّف العملية). الآن يُجرَّب الإدراج في نطاق متداخل (SAVEPOINT)، وعند التكرار يُعاد مرة واحدة برمز
// جديد من الخادم فيُحفظ المستند ولا يضيع، ويعود الرمز الجديد في النتيجة (verify_token) فيأخذه الجهاز لإعادة الطباعة. وتكرار سببه غير الرمز
// (معرّف المستند نفسه) يفشل في الإعادة أيضاً فيُرفض كما كان. يعيد الرمز الذي حُفظ.
async function insertVerified(tx?: any, sql?: any, params?: any[], message?: any): Promise<string> {
  const at = params!.length - 1;
  try { await tx.tx((g?: any) => g.run(sql, params)); return params![at]; } catch (e) { if (dbErrorKind(e) !== 'unique') throw e; }
  const again = params!.slice(); again[at] = crypto.randomBytes(16).toString('hex');
  await insertScoped(tx, sql, again, message);
  return again[at];
}
const reissued = (vt: string, used: string) => (vt === used ? {} : { verify_token: used }); // M13: الرمز الجديد حين تغيّر
const SOLD_RACE = Symbol('3b: حارس البيع'); // علامة داخلية لنطاق حارس البيع المتداخل (sale)، لا تخرج منه
// M1.2b-H3: the existence checks of the handlers are scoped by store_id, and the SQLite schema still has a global PRIMARY KEY(id).
// An id that another store already uses therefore passes the check and reaches the INSERT; a UNIQUE violation there is a clean
// rejection (stored in ops, HTTP 200) instead of an error that makes /sync/push answer 500 and the outbox retry forever.
// SQLite-only behaviour: on PostgreSQL the key is (store_id, id), the INSERT succeeds, and this can go when SQLite is removed.
// The error is classified by dbErrorKind and rethrown at once (a failed statement aborts a PostgreSQL transaction); anything
// that is not a UNIQUE violation is rethrown unchanged.
async function insertScoped(tx?: any, sql?: any, params?: any, message: any = 'المعرّف مستخدم') {
  try { return await tx.run(sql, params); } catch (e) { throw dbErrorKind(e) === 'unique' ? bad(message) : e; }
}

// ---- سجل التدقيق: سلسلة هاش للإضافة فقط (كشف أي عبث حتى لو تجاوز مشغّلات القاعدة)
// M1.2.11-H1: الدوال المشتركة غير متزامنة وتقبل tx اختيارياً في آخرها (عميل المعاملة المفتوحة)؛ بدونه تُستعمل clientOf(db).
// داخل معاملة مفتوحة، من ينسى tx يتلقى خطأ المحوّل الصريح (rejectInsideTx)، وهذا مقصود.
// M1.2b-3b PR 3 (ح2-3): قراءة آخر hash ثم الإدراج يجب ألا يتخلّلهما تدقيق آخر للمتجر نفسه، وإلا يأخذ الاثنان prev نفسه فتنكسر
// السلسلة. بلا tx: معاملة يقفل أولها صف المتجر (withStoreTx، القرار 23). مع tx: يفترض قفل المعاملة الجذرية للمستدعي (L3).
async function audit(db?: any, store?: any, user?: any, type?: any, det?: any, t: any = Date.now(), tx?: any): Promise<any> {
  if (!tx) return withStoreTx(db, store, null, (x?: any) => audit(db, store, user, type, det, t, x));
  const last = await tx.one('SELECT hash FROM audit WHERE store_id=? ORDER BY seq DESC LIMIT 1', [store]);
  const prev = last ? last.hash : 'GENESIS';
  // BM.4: فرع من فعل (مستخدم المتجر بهذا الاسم، وإلا NULL فلا يقرأ السطر إلا المالك). خارج سلسلة البصمة، فالسجلات القديمة تتحقّق كما هي،
  // والحد المعروف أن وسم الفرع وحده لا يكشف التلاعب، والسطر نفسه يكشفه
  const who = await tx.one('SELECT branch_id FROM users WHERE store_id=? AND name=?', [store, user]);
  await tx.run('INSERT INTO audit(store_id,t,type,user,det,prev,hash,branch_id) VALUES(?,?,?,?,?,?,?,?)',
    [store, t, type, user, det, prev, sha([prev, t, type, user, det].join('|')), who ? who.branch_id || 'main' : null]);
}
async function verifyAudit(db?: any, store?: any) {
  let prev = 'GENESIS', n = 0;
  const rows = await withStore(store, () => clientOf(db).all('SELECT * FROM audit WHERE store_id=? ORDER BY seq', [store])); // 4.4: في سياق المتجر
  for (const r of rows) {
    n++;
    if (r.prev !== prev || r.hash !== sha([r.prev, r.t, r.type, r.user, r.det].join('|'))) return { ok: false, count: n, brokenAt: r.seq };
    prev = r.hash;
  }
  return { ok: true, count: n };
}
async function chg(db?: any, store?: any, entity?: any, data?: any, tx?: any) {
  const x = tx || clientOf(db);
  return x.run('INSERT INTO changes(store_id,entity,data) VALUES(?,?,?)', [store, entity, JSON.stringify(data)]);
}

const jparse = (x?: any, d: any = null) => { try { return JSON.parse(x); } catch { return d; } };
const itemOut = (r?: any) => ({ id: r.id, name: r.name, w: r.w, k: r.k, origin: r.origin, status: r.status,
  stamped: !!r.stamped, stamp_no: r.stamp_no, barcode: r.barcode, note: r.note, ver: r.ver,
  branch: r.branch_id || 'main', pub: !!r.pub, added_at: r.added_at || r.updated_at });
const itemFull = (r?: any) => ({ ...itemOut(r), cost: jparse(r.cost) }); // التكلفة للمالك/المحاسب فقط
async function pickBranch(c?: any, p?: any) { // c.tx: عميل المعالج (نقطة الحفظ المتداخلة)
  const want = p && p.branch;
  if (c.role === 'owner' && want && await c.tx.one('SELECT 1 FROM branches WHERE store_id=? AND id=? AND active=1', [c.store, want])) return want;
  return c.branch;
}
async function getItem(db?: any, store?: any, id?: any, tx?: any) {
  // R3 (docs/security-review.md): معرّف ليس نصاً غير فارغ لا يسمّي قطعة، فلا صف، ويرفض المستدعي بـ NOT_FOUND كما لقطعة غائبة.
  // وكان undefined يُمرَّر إلى SQLite فيرمي، فيجيب /sync/push 500 للدفعة كلها.
  if (typeof id !== 'string' || !id) return undefined;
  const x = tx || clientOf(db);
  return x.one('SELECT * FROM items WHERE id=? AND store_id=?', [id, store]);
}
async function nextNo(db?: any, store?: any, prefix?: any, tx?: any) {
  const x = tx || clientOf(db);
  await x.run('UPDATE stores SET seq=seq+1 WHERE id=?', [store]);
  return `${prefix}-${String((await x.one('SELECT seq FROM stores WHERE id=?', [store])).seq).padStart(5, '0')}`;
}
// INV.2 (موافقة المالك الصريحة 2026-12-30، ق1): رقم البيع والكسر لكل نوع وفرع وسنة بغداد، «S-1-2027-00001». يزيد doc_counters داخل معاملة
// العملية المقفلة نفسها، فالرفض يتراجع عنه ولا يترك فجوة. والسنة سنة وقت الفاتورة (c.t) بتوقيت بغداد، فيوافق الرقم تاريخها المطبوع ولو
// زومنت بعد رأس السنة. والفرع الرئيسي 1، وغيره رقمه في branches.no (يُعطى عند إنشائه، أو عند أول فاتورة لفرع أقدم من الترحيل).
// و W وP على stores.seq كما كانا.
const BAGHDAD_YEAR = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Baghdad', year: 'numeric' });
async function branchNo(tx?: any, store?: any, branch?: any) {
  if (branch === 'main') return 1;
  const b = await tx.one('SELECT no FROM branches WHERE store_id=? AND id=?', [store, branch]);
  if (b && b.no != null) return Number(b.no);
  const no = await nextBranchNo(tx, store);
  await tx.run('UPDATE branches SET no=? WHERE store_id=? AND id=? AND no IS NULL', [no, store, branch]);
  return no;
}
/** رقم الفرع التالي في المتجر: بعد أكبر رقم، والرئيسي 1 دائماً فلا يأخذه غيره. */
async function nextBranchNo(tx?: any, store?: any) {
  const m = await tx.one('SELECT MAX(no) m FROM branches WHERE store_id=?', [store]);
  return Math.max(Number(m && m.m) || 1, 1) + 1;
}
async function docNo(c?: any, kind?: any, branch?: any) {
  const year = Number(BAGHDAD_YEAR.format(c.t)), bn = await branchNo(c.tx, c.store, branch || 'main'), br = branch || 'main';
  await c.tx.run('INSERT INTO doc_counters(store_id,branch_id,kind,year,n) VALUES(?,?,?,?,1) ON CONFLICT(store_id,branch_id,kind,year) DO UPDATE SET n=doc_counters.n+1', [c.store, br, kind, year]);
  const n = (await c.tx.one('SELECT n FROM doc_counters WHERE store_id=? AND branch_id=? AND kind=? AND year=?', [c.store, br, kind, year])).n;
  return `${kind}-${bn}-${year}-${String(n).padStart(5, '0')}`;
}
async function priceRow(db?: any, store?: any, k?: any, t?: any, tx?: any) {
  const x = tx || clientOf(db);
  const q = (sql?: any, ...a: any[]) => x.one(sql, [store, k, ...a]);
  return (await q('SELECT price,t FROM price_history WHERE store_id=? AND k=? AND t<=? ORDER BY t DESC,id DESC LIMIT 1', t))
    || (await q('SELECT price,t FROM price_history WHERE store_id=? AND k=? ORDER BY t DESC,id DESC LIMIT 1')) || { price: 0, t: 0 };
}
const priceAt = async (db?: any, store?: any, k?: any, t?: any, tx?: any) => (await priceRow(db, store, k, t, tx)).price;
async function wageFee(db?: any, store?: any, origin?: any, k?: any, tx?: any) {
  const x = tx || clientOf(db);
  return ((await x.one('SELECT fee FROM wages WHERE store_id=? AND origin=? AND k=?', [store, origin, k])) || {}).fee || 0;
}

// الدفعة 4 PR 4.1 (القرار 19، س5): صف لكل بند في invoice_lines داخل معاملة الفاتورة نفسها، بعد إدراج الفاتورة (المفتاح الأجنبي)، و`invoices.lines`
// يبقى المصدر للقراءة. الأعمدة الاختيارية (gp وgp_t وfee وcost) تأخذ القيمة إن كانت عدداً صحيحاً آمناً، وإلا NULL وتُحفظ القيمة الدقيقة في detail
// بالمفتاح نفسه، فلا تقريب (القرار 36) ولا رفض جديد: سعر الغرام الكسري في scrap.buy مقبول اليوم (N22 قرار مالك معلّق) ولا يقبله BIGINT على PostgreSQL.
// detail يحمل لقطة القطعة وقت البيع (الوزن والعيار والمنشأ)، كما في `invoices.lines`.
const LINE_SQL = 'INSERT INTO invoice_lines(invoice_id,line_no,store_id,item_id,gp,gp_t,wage_override,fee,cost,metal,wage,stamp,total,detail) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)';
async function writeLines(tx?: any, store?: any, invoiceId?: any, lines?: any) {
  for (const [i, l] of lines.entries()) {
    const detail: Rec = { item: l.item };
    const opt = (k?: any) => { const v = l[k]; if (v === undefined || v === null) return null; if (Number.isSafeInteger(v)) return v; detail[k] = v; return null; };
    const row = [invoiceId, i + 1, store, l.item.id, opt('gp'), opt('gp_t'), l.wage_override === undefined ? null : (l.wage_override ? 1 : 0), opt('fee'), opt('cost'), l.metal, l.wage, l.stamp, l.total];
    await tx.run(LINE_SQL, [...row, JSON.stringify(detail)]);
  }
}
function needPos(v?: any, name?: any, max: any = 1e9) { if (!(typeof v === 'number' && v > 0 && v <= max)) throw bad(srv('ops.field_invalid', { name })); return v; }
// M1.2b-H1b: عدد منتهٍ لكنه ليس عدداً صحيحاً آمناً. غير المنتهي (NaN/Infinity/نص من إعداد تالف) يبقى لـ checkAml (فشل مغلق، test11) فلا يُرفض هنا.
const unsafeNum = (v?: any) => Number.isFinite(v) && !Number.isSafeInteger(v);
function needCarat(k?: any) { if (!E.CARATS.includes(k)) throw bad(srv('ops.carat_invalid')); return k; }

const H: Rec = {
  async 'item.add'(c?: any, p?: any) {
    const it = p.item || p;
    if (!ID_RE.test(it.id || '')) throw bad(srv('ops.item_id_invalid'));
    const name = String(it.name || '').trim(); if (!name || name.length > 80) throw bad(srv('common.item_name_required'));
    needPos(it.w, 'الوزن', 100000); needCarat(it.k);
    if (it.origin === E.SCRAP || !(await c.tx.one('SELECT 1 FROM origins WHERE store_id=? AND name=? AND active=1', [c.store, it.origin]))) throw bad(srv('common.origin_unknown'));
    const status = it.status || 'جديد';
    if (!E.HOLD_STATUSES.includes(status)) throw bad(srv('ops.add_status_invalid'));
    const ex = await c.tx.one('SELECT store_id FROM items WHERE id=? AND store_id=?', [it.id, c.store]);
    if (ex) { if (ex.store_id !== c.store) throw bad(srv('ops.id_used')); return { status: 'applied', note: 'exists' }; }
    await insertScoped(c.tx, 'INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,stamp_no,barcode,note,updated_at,added_at,branch_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [it.id, c.store, name, it.w, it.k, it.origin, status, it.stamped ? 1 : 0, it.stamp_no || null, it.barcode || 'GD' + it.id.slice(0, 8), String(it.note || '').slice(0, 120), c.t, c.t, await pickBranch(c, p)]);
    await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, it.id, c.tx)), c.tx);
    await audit(c.db, c.store, c.user, 'إضافة مخزون', `${name} ${it.w}غ عيار ${it.k} ${it.origin}${it.stamped ? '' : ' (غير موسوم)'}${status === 'جديد' ? '' : ' · ' + status}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'item.stamp'(c?: any, p?: any) {
    const it = await getItem(c.db, c.store, p.item_id, c.tx); if (!it) throw new Reject('NOT_FOUND', srv('common.item_not_found'));
    needOwnBranch(c, it); // M11
    if (!String(p.stamp_no || '').trim()) throw bad(srv('ops.tag_required'));
    await c.tx.run('UPDATE items SET stamped=1,stamp_no=?,ver=ver+1,updated_at=? WHERE id=? AND store_id=?', [String(p.stamp_no).trim(), c.t, it.id, c.store]);
    await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, it.id, c.tx)), c.tx);
    await audit(c.db, c.store, c.user, 'وسم قطعة', `${it.name} · وسمة ${p.stamp_no}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'price.set'(c?: any, p?: any) {
    const pr = p.prices || {}, ok = (v?: any) => Number.isSafeInteger(v) && v > 0; // سقف تقني (H1): عدد صحيح آمن لعمود BIGINT
    for (const k of E.REQUIRED_CARATS) if (!ok(pr[k])) throw bad(srv('ops.carat_price_required', { k }));
    const given = E.CARATS.filter((k?: any) => pr[k] !== undefined && pr[k] !== null);
    for (const k of given) if (!ok(pr[k])) throw bad(srv('ops.carat_price_invalid', { k }));
    for (const k of given) await c.tx.run('INSERT INTO price_history(store_id,t,k,price,by,source) VALUES(?,?,?,?,?,?)', [c.store, c.t, k, pr[k], c.user, p.source === 'api' ? 'api' : 'manual']);
    await chg(c.db, c.store, 'prices', { t: c.t, prices: Object.fromEntries(given.map((k?: any) => [k, pr[k]])), by: c.user }, c.tx);
    if (p.source !== 'api') { // تعديل يدوي يوقف الجلب التلقائي مؤقتاً (Override) حتى لا يستبدله المصدر
      const st = await c.tx.one('SELECT price_source,iqw_override_h FROM stores WHERE id=?', [c.store]);
      if (st.price_source !== 'manual') {
        await c.tx.run('UPDATE stores SET iqw_pause_until=? WHERE id=?', [c.t + st.iqw_override_h * 3600e3, c.store]);
        await audit(c.db, c.store, c.user, 'مصدر الأسعار', `إيقاف الجلب التلقائي ${st.iqw_override_h} ساعات بعد تعديل يدوي`, c.t, c.tx);
      }
    }
    await audit(c.db, c.store, c.user, 'تحديث سعر', given.slice().sort((a?: any, b?: any) => b - a).map((k?: any) => `${k}: ${pr[k]}`).join(' · '), c.t, c.tx);
    return { status: 'applied' };
  },
  async 'wage.set'(c?: any, p?: any) {
    needCarat(p.k);
    const origin = String(p.origin || '').trim();
    if (!origin || origin === E.SCRAP) throw bad(srv('ops.origin_invalid'));
    if (!(Number.isSafeInteger(p.fee) && p.fee >= 0)) throw bad(srv('ops.wage_invalid'));
    const old = await c.tx.one('SELECT fee FROM wages WHERE store_id=? AND origin=? AND k=?', [c.store, origin, p.k]);
    await c.tx.run('INSERT INTO origins(store_id,name,active) VALUES(?,?,1) ON CONFLICT DO NOTHING', [c.store, origin]);
    await c.tx.run('INSERT INTO wages(store_id,origin,k,fee) VALUES(?,?,?,?) ON CONFLICT(store_id,origin,k) DO UPDATE SET fee=excluded.fee', [c.store, origin, p.k, p.fee]);
    await chg(c.db, c.store, 'wage', { origin, k: p.k, fee: p.fee }, c.tx);
    await audit(c.db, c.store, c.user, 'تعديل أجور', `${origin} عيار ${p.k}: ${old ? old.fee : '—'} ← ${p.fee}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'attempt.log'(c?: any, p?: any) {
    // unstamped (موافقة المالك الصريحة 2026-12-24): بيع قطعة غير موسومة أكّده البائع بعد التنبيه. ليس محاولة منع، فنوعه في التدقيق «تنبيه وسم»،
    // ولا يغيّر شيئاً في البيع نفسه (الخادم لا يرفض بيع غير الموسومة).
    const L: Rec = { later: 'بيع آجل/تقسيط', blocked_item: 'قطعة غير متاحة', mixed: 'كسر مع جديد', abandoned: 'قبض غير مؤكد', unstamped: 'بيع قطعة غير موسومة' };
    if (typeof p.kind !== 'string' || !Object.hasOwn(L, p.kind)) throw bad(srv('ops.attempt_kind_unknown')); // M6: مفاتيح L وحدها (لا toString)
    await audit(c.db, c.store, c.user, p.kind === 'abandoned' ? 'قبض غير مؤكد' : p.kind === 'unstamped' ? 'تنبيه وسم' : 'محاولة منع', `${L[p.kind]} · ${String(p.detail || '').slice(0, 200)}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'item.setstatus'(c?: any, p?: any) {
    const it = await getItem(c.db, c.store, p.item_id, c.tx); if (!it) throw new Reject('NOT_FOUND', srv('common.item_not_found'));
    needOwnBranch(c, it); // M11
    if (!E.HOLD_STATUSES.includes(p.status)) throw bad(srv('common.status_invalid'));
    if (!E.HOLD_STATUSES.includes(it.status)) throw new Reject('ITEM_UNAVAILABLE', srv('ops.status_locked'));
    // M14: قطعة في أمر ورشة مفتوح لا تُعاد بتغيير الحالة (كانت تُباع ثم «تُستهلك» عند الاستلام)؛ تخرج بالاستلام وحده
    if ((await c.tx.all("SELECT item_ids FROM work_orders WHERE store_id=? AND status!='received' ORDER BY id", [c.store])).some((o: any) => jparse(o.item_ids, []).includes(it.id))) throw new Reject('ITEM_UNAVAILABLE', srv('ops.status_locked'));
    const note = p.status === 'جديد' ? '' : String(p.note || '').slice(0, 120);
    // 3b PR 3 (القرار 31-ب، L6): الحارس يكرّر الفحص السابق (الحالة الحالية من حالات الحجز)، والصفر يعطي الرفض نفسه
    const up = await c.tx.run('UPDATE items SET status=?,note=?,ver=ver+1,updated_at=? WHERE id=? AND store_id=? AND status IN (?,?,?)', [p.status, note, c.t, it.id, c.store, ...E.HOLD_STATUSES]);
    if (Number(up.changes) !== 1) throw new Reject('ITEM_UNAVAILABLE', srv('ops.status_locked'));
    await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, it.id, c.tx)), c.tx);
    await audit(c.db, c.store, c.user, 'تغيير حالة', `${it.name}: ${it.status} ← ${p.status}${note ? ' · ' + note : ''}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'amanah.add'(c?: any, p?: any) {
    const customer = String(p.customer || '').trim(); if (!customer || customer.length > 80) throw bad(srv('common.customer_name_required'));
    needPos(p.w, 'الوزن', 100000); needCarat(p.k);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.due || '')) throw bad(srv('ops.due_required'));
    if (!['فحص', 'إصلاح', 'ضمان', 'أخرى'].includes(p.reason)) throw bad(srv('ops.amanah_reason_invalid'));
    const sig = p.signature ? String(p.signature) : null;
    if (sig && (!sig.startsWith('data:image/') || sig.length > 150000)) throw bad(srv('ops.signature_invalid'));
    const id = ID_RE.test(p.item_id || '') ? p.item_id : 'am-' + c.op.op_id;
    if (await c.tx.one('SELECT 1 FROM items WHERE id=? AND store_id=?', [id, c.store])) return { status: 'applied', note: 'exists' };
    await insertScoped(c.tx, "INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,barcode,note,updated_at,added_at,branch_id) VALUES(?,?,?,?,?,?,'أمانة',1,?,?,?,?,?)",
      [id, c.store, String(p.name || 'أمانة').trim().slice(0, 80), p.w, p.k, 'غير محدد', 'AM' + id.slice(-6), 'أمانة لدى الزبون ' + customer, c.t, c.t, await pickBranch(c, p)]);
    const cid = p.cust_id && (await c.tx.one('SELECT 1 FROM customers WHERE id=? AND store_id=?', [p.cust_id, c.store])) ? p.cust_id : null;
    await c.tx.run('INSERT INTO amanat(item_id,store_id,customer,phone,reason,due,signature,t,cust_id) VALUES(?,?,?,?,?,?,?,?,?)',
      [id, c.store, customer, String(p.phone || '').slice(0, 30) || null, p.reason, p.due, sig, c.t, cid]);
    await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, id, c.tx)), c.tx);
    await audit(c.db, c.store, c.user, 'استلام أمانة', `${customer} · ${p.w}غ عيار ${p.k} · ${p.reason} · استحقاق ${p.due}`, c.t, c.tx);
    return { status: 'applied', item_id: id };
  },
  async 'amanah.return'(c?: any, p?: any) {
    const a = await c.tx.one('SELECT * FROM amanat WHERE store_id=? AND item_id=? AND returned_at IS NULL', [c.store, p.item_id]);
    if (!a) throw new Reject('NOT_FOUND', srv('ops.amanah_missing'));
    const ai = await getItem(c.db, c.store, a.item_id, c.tx); if (ai) needOwnBranch(c, ai); // M11
    const up = await c.tx.run('UPDATE amanat SET returned_at=?,returned_by=? WHERE item_id=? AND store_id=? AND returned_at IS NULL', [c.t, c.user, a.item_id, c.store]);
    if (Number(up.changes) !== 1) throw new Reject('NOT_FOUND', srv('ops.amanah_missing')); // 3b PR 3 (L6): الرفض نفسه للفحص السابق
    await c.tx.run("UPDATE items SET status='مُسلَّمة',note=?,ver=ver+1,updated_at=? WHERE id=? AND store_id=?", ['سُلِّمت للزبون ' + a.customer, c.t, a.item_id, c.store]);
    await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, a.item_id, c.tx)), c.tx);
    await audit(c.db, c.store, c.user, 'تسليم أمانة', `${a.customer} · ${p.item_id}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'settings.set'(c?: any, p?: any) {
    const cur = await c.tx.one('SELECT stamp_fee,aml_usd,usd_rate,scrap_pct FROM stores WHERE id=?', [c.store]);
    const lim: Rec = { stamp_fee: [0, 1e7], aml_usd: [1, 1e7], usd_rate: [100, 1e5], scrap_pct: [50, 100] }, next = { ...cur }, diff = [];
    for (const k of Object.keys(lim)) if (p[k] !== undefined) {
      if (!Number.isInteger(p[k]) || p[k] < lim[k][0] || p[k] > lim[k][1]) throw bad(srv('common.field_value_invalid', { k }));
      if (p[k] !== cur[k]) diff.push(`${k}: ${cur[k]} ← ${p[k]}`); next[k] = p[k];
    }
    await c.tx.run('UPDATE stores SET stamp_fee=?,aml_usd=?,usd_rate=?,scrap_pct=? WHERE id=?', [next.stamp_fee, next.aml_usd, next.usd_rate, next.scrap_pct, c.store]);
    await chg(c.db, c.store, 'settings', next, c.tx);
    if (diff.length) await audit(c.db, c.store, c.user, 'تعديل إعدادات', diff.join(' · '), c.t, c.tx);
    return { status: 'applied' };
  },
  async 'origin.set'(c?: any, p?: any) {
    const row = await c.tx.one('SELECT active FROM origins WHERE store_id=? AND name=?', [c.store, String(p.name || '')]);
    if (!row) throw new Reject('NOT_FOUND', srv('ops.origin_missing'));
    if (typeof p.active !== 'boolean') throw bad(srv('common.value_invalid'));
    await c.tx.run('UPDATE origins SET active=? WHERE store_id=? AND name=?', [p.active ? 1 : 0, c.store, p.name]);
    await chg(c.db, c.store, 'origin', { name: p.name, active: p.active }, c.tx);
    await audit(c.db, c.store, c.user, 'تعديل منشأ', `${p.name}: ${p.active ? 'تفعيل' : 'تعطيل'}`, c.t, c.tx);
    return { status: 'applied' };
  },
  // M3.4c.0 (docs/migration-plan.md «M3.4c: PR plan»، موافقة المالك الصريحة 2026-12-24): ملصقات الباركود اختيارية لكل متجر. الإعداد
  // في أعمدة stores خارج /state (شكل store فيها ثابت في test8.js) ويقرؤه GET /labels، وللمالك وحده، ويُكتب في التدقيق.
  async 'labels.set'(c?: any, p?: any) {
    const cur = await c.tx.one('SELECT labels_on,label_size,label_code,label_dpi,label_dx FROM stores WHERE id=?', [c.store]);
    const next = { ...cur }, diff: string[] = [];
    const one = (k: string, v: any, ok: boolean, msg: string) => { if (v === undefined) return; if (!ok) throw bad(msg); if (v !== cur[k]) diff.push(`${k}: ${cur[k]} ← ${v}`); next[k] = v; };
    const on = typeof p.on === 'boolean' ? +p.on : p.on;
    one('labels_on', on, on === 0 || on === 1, 'قيمة التفعيل غير صالحة');
    one('label_size', p.size, LABEL_SIZES.includes(p.size), 'مقاس الملصق غير معروف');
    one('label_code', p.code, LABEL_CODES.includes(p.code), 'نوع الرمز غير معروف');
    one('label_dpi', p.dpi, p.dpi === 203 || p.dpi === 300, 'دقة الطابعة 203 أو 300 نقطة في البوصة');
    one('label_dx', p.dx, Number.isInteger(p.dx) && p.dx >= -30 && p.dx <= 30, 'الإزاحة عدد صحيح من −30 إلى 30 (بالعُشر من الملم)');
    await c.tx.run('UPDATE stores SET labels_on=?,label_size=?,label_code=?,label_dpi=?,label_dx=? WHERE id=?', [next.labels_on, next.label_size, next.label_code, next.label_dpi, next.label_dx, c.store]);
    if (diff.length) await audit(c.db, c.store, c.user, 'إعدادات الملصقات', diff.join(' · '), c.t, c.tx);
    return { status: 'applied' };
  },
  // INV.1: «معلومات الفاتورة» للمالك وحده. ما لا يُرسل يبقى، والفارغ يمحو الحقل. والقيمة غير الصالحة ترفض العملية كلها.
  async 'invoice_info.set'(c?: any, p?: any) {
    const cur = await c.tx.one('SELECT inv_address,inv_phone,inv_license,inv_tax_no,inv_policy,inv_stamp,inv_show,inv_kurdistan,inv_qr,logo_docs,logo_header,logo_grey FROM stores WHERE id=?', [c.store]);
    const next = { ...cur }, diff: string[] = [];
    for (const [col, key, label, max] of INV_TEXTS) {
      const v = p[key];
      if (v === undefined) continue;
      if (typeof v !== 'string') throw bad(label + ': نص');
      const t = v.trim();
      if (t.length > max) throw bad(srv('ops.field_too_long', { label, max }));
      if (MARKUP.test(t)) throw bad(label + ': لا يُقبل HTML، اكتب نصاً عادياً');
      if (CONTROL.test(t)) throw bad(label + ': سطر واحد بلا محارف خاصة');
      if (key === 'phone' && t && !/^\+?[0-9][0-9 -]{4,29}$/.test(t)) throw bad(srv('ops.phone_invalid'));
      if (t !== cur[col]) diff.push(label);
      next[col] = t;
    }
    if (p.stamp !== undefined) {
      if (typeof p.stamp !== 'string' || (p.stamp && (p.stamp.length > STAMP_MAX || !STAMP_RE.test(p.stamp)))) throw bad(srv('ops.stamp_invalid'));
      if (p.stamp !== cur.inv_stamp) diff.push(p.stamp ? 'ختم المحل' : 'حذف ختم المحل');
      next.inv_stamp = p.stamp;
    }
    if (p.show !== undefined) {
      if (!p.show || typeof p.show !== 'object' || Array.isArray(p.show) || Object.entries(p.show).some(([k, v]) => !INV_SHOW.includes(k) || typeof v !== 'boolean')) throw bad(srv('ops.display_invalid'));
      const was = jparse(cur.inv_show) || {}, show: Record<string, boolean> = {};
      for (const k of INV_SHOW) show[k] = p.show[k] === undefined ? !!was[k] : p.show[k];
      const s = JSON.stringify(show);
      if (s !== JSON.stringify(Object.fromEntries(INV_SHOW.map((k) => [k, !!was[k]])))) diff.push('الإظهار');
      next.inv_show = s;
    }
    if (p.kurdistan !== undefined) {
      if (typeof p.kurdistan !== 'boolean') throw bad(srv('ops.kurdistan_yes_no'));
      if (+p.kurdistan !== cur.inv_kurdistan) diff.push('إقليم كوردستان: ' + (p.kurdistan ? 'نعم' : 'لا'));
      next.inv_kurdistan = +p.kurdistan;
    }
    // 0025 (طلب المالك 2026-12-31): إظهار رمز QR للتحقق على الإيصالات المطبوعة، والإخفاء لا يمسّ verify_token ولا صفحة /r/
    if (p.qr !== undefined) {
      if (typeof p.qr !== 'boolean') throw bad(srv('ops.qr_yes_no'));
      if (+p.qr !== cur.inv_qr) diff.push(String(p.qr ? srv('ops.qr_shown') : srv('ops.qr_hidden')));
      next.inv_qr = +p.qr;
    }
    // L.1 (0027): مفاتيح الشعار الثلاثة، والصورة نفسها بمسار /store-logo لا بهذه العملية (لا تبقى 100 كيلوبايت في الطابور)
    for (const k of ['logo_docs', 'logo_header', 'logo_grey'] as const) {
      if (p[k] === undefined) continue;
      if (typeof p[k] !== 'boolean') throw bad(srv('ops.logo_yes_no'));
      const L = String(srv('ops.logo_display'));
      if (+p[k] !== cur[k] && !diff.includes(L)) diff.push(L);
      next[k] = +p[k];
    }
    await c.tx.run('UPDATE stores SET inv_address=?,inv_phone=?,inv_license=?,inv_tax_no=?,inv_policy=?,inv_stamp=?,inv_show=?,inv_kurdistan=?,inv_qr=?,logo_docs=?,logo_header=?,logo_grey=? WHERE id=?',
      [next.inv_address, next.inv_phone, next.inv_license, next.inv_tax_no, next.inv_policy, next.inv_stamp, next.inv_show, next.inv_kurdistan, next.inv_qr, next.logo_docs, next.logo_header, next.logo_grey, c.store]);
    if (diff.length) await audit(c.db, c.store, c.user, 'معلومات الفاتورة', diff.join(' · '), c.t, c.tx);
    return { status: 'applied' };
  },
  // ما طُبع له ملصق: لكل قطعة آخر وقت ومن طبعه وعدد المرات، ليعرفه كل جهاز في المتجر. للمالك والبائع، والإعداد معطّلاً لا يرفضه
  // (طباعة أُرسلت دون اتصال قبل التعطيل حقيقة تُسجَّل، لا خطأ).
  async 'label.printed'(c?: any, p?: any) {
    const ids = Array.isArray(p.item_ids) ? [...new Set(p.item_ids)] : [];
    if (!ids.length || ids.length > 500 || !ids.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 80)) throw bad(srv('ops.items_1_500'));
    const names = [];
    for (const id of ids) {
      const it = await getItem(c.db, c.store, id, c.tx); if (!it) throw new Reject('NOT_FOUND', srv('common.item_not_found'));
      needOwnBranch(c, it); // M11
      await c.tx.run('INSERT INTO item_labels(store_id,item_id,t,by,n) VALUES(?,?,?,?,1) ON CONFLICT(store_id,item_id) DO UPDATE SET t=excluded.t,by=excluded.by,n=item_labels.n+1', [c.store, id, c.t, c.user]);
      names.push(it.name);
    }
    await audit(c.db, c.store, c.user, 'طباعة ملصق', `${ids.length} · ${names.slice(0, 5).join('، ')}${names.length > 5 ? '…' : ''}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'review.mark'(c?: any, p?: any) {
    // BM.4b: غير المالك (مدير الفرع) يراجع سجلات فرعه وحدها، وغيرها «غير موجود» كما يراه في القائمة
    const own = c.role !== 'owner';
    if (!Number.isSafeInteger(p.seq) || !(await c.tx.one(`SELECT 1 FROM audit WHERE store_id=? AND seq=?${own ? ' AND branch_id=?' : ''}`, [c.store, p.seq, ...(own ? [c.branch] : [])]))) throw new Reject('NOT_FOUND', srv('ops.record_missing')); // H1: كسر seq يصل إلى BIGINT فيعطي 22P02
    await c.tx.run('INSERT INTO reviews(store_id,seq,by,t) VALUES(?,?,?,?) ON CONFLICT DO NOTHING', [c.store, p.seq, c.user, c.t]);
    await audit(c.db, c.store, c.user, 'مراجعة', `تمت مراجعة السجل #${p.seq}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async sale(c?: any, p?: any) {
    E.checkNoNetting(p);
    const ids = p.item_ids || [p.item_id];
    if (!Array.isArray(ids) || !ids.length || ids.length > 20 || new Set(ids).size !== ids.length) throw bad(srv('common.items_invalid'));
    const rows: any[] = [];
    for (const id of ids) rows.push(await getItem(c.db, c.store, id, c.tx));
    if (rows.some((r?: any) => !r)) throw new Reject('NOT_FOUND', srv('common.item_missing'));
    E.checkSaleItems(rows);
    E.checkPayment({ pay: p.pay, received: p.received, card: p.card_no });
    // INV.3 (أجوبة المالك 7 و16): طريقة العرض تُحفظ مع الفاتورة، والمصرف أو الجهاز وآخر 4 أرقام للدفع بالبطاقة وحده، بلا رقم بطاقة
    const mode = p.print_mode === undefined ? 'detailed' : p.print_mode;
    if (!PRINT_MODES.includes(mode)) throw bad(srv('ops.print_mode_unknown'));
    const cardBank = p.card_bank === undefined || p.card_bank === '' ? null : p.card_bank, last4 = p.card_last4 === undefined || p.card_last4 === '' ? null : p.card_last4;
    if ((cardBank !== null || last4 !== null) && p.pay !== 'card') throw bad(srv('ops.card_only'));
    if (cardBank !== null && (typeof cardBank !== 'string' || !cardBank.trim() || cardBank.trim().length > 40 || MARKUP.test(cardBank) || CONTROL.test(cardBank))) throw bad(srv('ops.card_bank_invalid'));
    if (last4 !== null && !(typeof last4 === 'string' && /^[0-9]{4}$/.test(last4))) throw bad(srv('ops.card_last4'));
    if (new Set(rows.map((r?: any) => r.branch_id)).size > 1) throw new Reject('MIXED_BRANCH', srv('ops.mixed_branches'));
    const vt = verifyToken(p);
    const branch = rows[0].branch_id;
    if (c.role !== 'owner' && branch !== c.branch) throw new Reject('WRONG_BRANCH', srv('ops.item_other_branch'));
    let exNo = null;
    if (p.ex_ref || p.ex_op) { // ex_op: معرّف عملية شراء الكسر (للعمل أوفلاين قبل ترقيم الفاتورة)
      exNo = p.ex_op
        ? await c.tx.one("SELECT no FROM invoices WHERE store_id=? AND id=? AND type='scrap'", [c.store, 'inv-' + p.ex_op])
        : await c.tx.one("SELECT no FROM invoices WHERE store_id=? AND no=? AND type='scrap'", [c.store, p.ex_ref]);
      if (!exNo) throw new Reject('EXCHANGE_REF', srv('engine.exchange_ref'));
    }
    const sold = rows.filter((r?: any) => r.status === 'مباع');
    if (sold.length) { const m = srv('ops.sold_already', { names: sold.map((r) => r.name).join('، ') }); return { status: 'conflict', reason: 'ITEM_ALREADY_SOLD', message: String(m), ...srvFields(m) }; }
    const st = await c.tx.one('SELECT * FROM stores WHERE id=?', [c.store]), ov = p.wage_overrides || {};
    const lines = [];
    // PERF-3 (M1.4.10): جلب مسبق في المعاملة المقفلة نفسها بدل عبارتين لكل بند: السعر لكل عيار في وقت البيع أو قبله، وإلا آخر سعر (رجوع priceRow
    // نفسه داخل العبارة)، والأجور كلها. لا سعر للعيار ⇒ { price: 0, t: 0 } ولا أجرة ⇒ 0، كما في priceRow وwageFee.
    const at = await pricesAt(c.tx, c.store, c.t), fees = new Map();
    for (const w of await c.tx.all('SELECT origin,k,fee FROM wages WHERE store_id=? ORDER BY origin, k', [c.store])) fees.set(w.origin + '|' + w.k, w.fee);
    for (const r of rows) {
      const pr = at[r.k] || { price: 0, t: 0 }, gp = pr.price;
      const o = ov[r.id] !== undefined;
      if (o && !(Number.isSafeInteger(ov[r.id]) && ov[r.id] >= 0)) throw bad(srv('ops.wage_adjusted_invalid'));
      const fee = o ? ov[r.id] : fees.get(r.origin + '|' + r.k) || 0, cost = jparse(r.cost);
      lines.push({ item: itemOut(r), gp, gp_t: pr.t, wage_override: o, fee, cost: cost ? cost.total : null, ...E.priceItem(r, gp, fee, st.stamp_fee, st.mithqal_g) });
    }
    let total = lines.reduce((a?: any, l?: any) => a + l.total, 0);
    // H2 (المراجعة الهندسية 2027-01-01؛ قرار المالك 2027-01-01 «1»): البيع دون اتصال ثم تغيّر السعر قبل المزامنة كان يُعاد حسابه بصمت بأسعار الخادم،
    // فيختلف المحفوظ عن إيصال الزبون وعن الخزينة. الجهاز يرسل ما حسب به (quote): لكل قطعة سعر الغرام والأجرة وأجرة الوسم، والمجموع.
    // سعر الغرام يجب أن يكون سعراً مسجّلاً للمحل لعيار القطعة في وقت البيع أو قبله، وإلا تُرفض (PRICE_UNKNOWN). وتُبنى البنود من أرقام الجهاز
    // بالمحرك نفسه، ومجموعها يجب أن يساوي مجموع الإيصال (QUOTE_MISMATCH). ويُحفظ مبلغ الإيصال، وإن اختلف عمّا تعطيه أسعار الخادم في وقت البيع (جهاز لم يأخذ سعراً أحدث) سُجّل
    // في تعارضات المراجعة (PRICE_DIFF) بالمبلغين. وبلا quote كما كان
    let diff: any = null;
    if (p.quote !== undefined) {
      const q = p.quote, ql = isObj(q) && isObj(q.lines) ? q.lines : null;
      const nn = (v?: any) => Number.isSafeInteger(v) && v >= 0;
      if (!ql || !nn(q.total) || Object.keys(ql).length !== rows.length) throw new Reject('QUOTE_MISMATCH', srv('ops.quote_mismatch'));
      const dev: typeof lines = [];
      for (const [i, r] of rows.entries()) {
        const x = ql[r.id];
        if (!isObj(x) || !(Number.isSafeInteger(x.gp) && x.gp > 0) || !nn(x.fee) || !nn(x.stamp) || (ov[r.id] !== undefined && x.fee !== ov[r.id])) throw new Reject('QUOTE_MISMATCH', srv('ops.quote_mismatch'));
        const real = await c.tx.one('SELECT t FROM price_history WHERE store_id=? AND k=? AND price=? AND t<=? ORDER BY t DESC LIMIT 1', [c.store, r.k, x.gp, c.t]);
        if (!real) throw new Reject('PRICE_UNKNOWN', srv('ops.price_unknown', { k: r.k }));
        const l = lines[i]!;
        dev.push({ ...l, gp: x.gp, gp_t: real.t, fee: x.fee, ...E.priceItem(r, x.gp, x.fee, x.stamp, st.mithqal_g) });
      }
      const devTotal = dev.reduce((a?: any, l?: any) => a + l.total, 0);
      if (devTotal !== q.total) throw new Reject('QUOTE_MISMATCH', srv('ops.quote_mismatch'));
      if (devTotal !== total) diff = { receipt: devTotal, server: total };
      lines.splice(0, lines.length, ...dev);
      total = devTotal;
    }
    if (unsafeNum(total)) throw bad(srv('common.total_over_limit')); // M1.2b-H1b: سقف تقني على BIGINT. البنود غير سالبة فالمجموع ≥ أي بند، وهو يغطي البند الواحد غير الآمن (وزن×سعر) كما يغطي مجموع بنود آمنة منفردة؛ يتراجع كل شيء مع النطاق المتداخل
    const aml = E.checkAml(total, { amlUsd: st.aml_usd, usdRate: st.usd_rate, enforce: !!st.aml_enforce }, p.customer);
    const cid = p.cust_id && (await c.tx.one('SELECT 1 FROM customers WHERE id=? AND store_id=?', [p.cust_id, c.store])) ? p.cust_id : null;
    // 3b PR 3 (القرار 31-ب، L6): تعليم القطع مباعةً بحارس يكرّر فحص «بيعت مسبقاً» أعلاه، قبل الترقيم وإدراج الفاتورة. التحديثات في نطاق
    // متداخل: الصفر يرمي علامة خاصة فيتراجع النطاق (ومعه ما عُلّم قبلها)، ثم تُعاد نتيجة التعارض نفسها قبل أي كتابة. العلامة ليست خطأ
    // قاعدة بيانات، والتقاطها بعد تراجع نطاقها لا يخالف (ش).
    let lost: any = null;
    try {
      await c.tx.tx(async (g?: any) => {
        for (const r of rows) {
          const up = await g.run("UPDATE items SET status='مباع',ver=ver+1,updated_at=? WHERE id=? AND store_id=? AND status!='مباع'", [c.t, r.id, c.store]);
          if (Number(up.changes) !== 1) { lost = r; throw SOLD_RACE; }
        }
      });
    } catch (e) { if (e !== SOLD_RACE) throw e; }
    if (lost) { const m = srv('ops.sold_already', { names: lost.name }); return { status: 'conflict', reason: 'ITEM_ALREADY_SOLD', message: String(m), ...srvFields(m) }; }
    const no = await docNo(c, 'S', branch);
    const vtUsed = await insertVerified(c.tx, 'INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,card_no,received,customer,ex_ref,device,cust_id,branch_id,aml_flag,print_mode,card_bank,card_last4,recorded_at,verify_token) VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?)',
      ['inv-' + c.op.op_id, c.store, no, 'sale', c.t, c.user, JSON.stringify(lines), total, p.pay, p.card_no || null, p.customer ? JSON.stringify(p.customer) : null, exNo ? exNo.no : null, c.op.device || null, cid, branch, aml.reason, mode, cardBank && cardBank.trim(), last4, c.now, vt], srv('ops.verify_token_invalid')); // L.13.3: رمز مكرّر رفض نظيف لا خطأ داخلي
    await writeLines(c.tx, c.store, 'inv-' + c.op.op_id, lines);
    if (aml.flagged) await audit(c.db, c.store, c.user, 'تنبيه امتثال', `${no} · ${aml.reason} · ${total} ${st.currency} · بلا هوية الزبون (قاعدة الهوية معطّلة)`, c.t, c.tx);
    for (const r of rows) await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, r.id, c.tx)), c.tx);
    for (const l of lines.filter((l?: any) => l.wage_override)) await audit(c.db, c.store, c.user, 'تعديل مصنعية', `${no} · ${l.item.name}: ← ${l.fee}`, c.t, c.tx);
    await chg(c.db, c.store, 'invoice', { no, type: 'sale', t: c.t, total, pay: p.pay, by: c.user }, c.tx);
    // H2: فرق عن أسعار الخادم في وقت البيع يظهر للمالك ومدير الفرع في «المراجعة» بالمبلغين، ويُغلق بـ «تمت المعالجة» كأي تعارض
    if (diff) await c.tx.run('INSERT INTO conflicts(store_id,op_id,reason,op,t,branch_id) VALUES(?,?,?,?,?,?)', [c.store, c.op.op_id, 'PRICE_DIFF', JSON.stringify({ type: 'sale', no, receipt: diff.receipt, server: diff.server }), c.now, branch]);
    await audit(c.db, c.store, c.user, p.pay === 'cash' ? 'بيع نقدي' : 'بيع POS', `${no} · ${total} ${st.currency} · قبض مؤكد${exNo ? ' · استبدال ' + exNo.no : ''}`, c.t, c.tx);
    let posVerified = null; // التحقق من POS لا يمنع البيع (قد يصل إشعار المزوّد متأخراً) لكنه يُسجَّل للمراجعة
    if (p.pay === 'card' && st.pos_verify) {
      const tx = await c.tx.one('SELECT * FROM pos_tx WHERE store_id=? AND tx_id=?', [c.store, String(p.card_no)]); // tx هنا صف pos_tx، لا عميل المعاملة c.tx
      posVerified = !!(tx && !tx.used_by && tx.amount === total);
      // 3b PR 3 (L6): الحارس يكرّر شرط «غير مستعملة»؛ الصفر يعطي ما يعطيه الفحص السابق: غير مؤكد ويُسجَّل للمراجعة
      if (posVerified) posVerified = Number((await c.tx.run('UPDATE pos_tx SET used_by=? WHERE store_id=? AND tx_id=? AND used_by IS NULL', [no, c.store, String(p.card_no)])).changes) === 1;
      if (!posVerified) await audit(c.db, c.store, c.user, 'قبض غير مؤكد', `POS غير مؤكد من المزوّد · ${no} · عملية ${p.card_no} · ${total}`, c.t, c.tx);
    }
    return { status: 'applied', invoice_no: no, total, lines, pos_verified: posVerified, ...reissued(vt, vtUsed) };
  },
  async 'scrap.buy'(c?: any, p?: any) {
    E.checkNoNetting(p);
    needPos(p.w, 'الوزن', 100000); needCarat(p.k); needPos(p.price, 'سعر الغرام');
    if (p.pay && p.pay !== 'cash') throw new Reject('RIBA_DEFERRED', srv('engine.riba_deferred'));
    E.checkPayment({ pay: 'cash', received: p.received });
    // M1.2b-H1b: total محدود دائماً بـ needPos (الوزن ≤ 1e5 والسعر ≤ 1e9 ⇒ ≤ 1e14 < 2^53) فلا حاجة لفحص سلامة إضافي؛ سعر الغرام الكسري (N22) قرار مالك معلّق
    const vt = verifyToken(p);
    const id = 'ks-' + c.op.op_id, total = Math.round(p.w * p.price), br = await pickBranch(c, p), no = await docNo(c, 'KS', br);
    const sst = await c.tx.one('SELECT aml_usd,usd_rate,aml_enforce,scrap_pct FROM stores WHERE id=?', [c.store]);
    const aml = E.checkAml(total, { amlUsd: sst.aml_usd, usdRate: sst.usd_rate, enforce: !!sst.aml_enforce }, p.customer);
    const cid = p.cust_id && (await c.tx.one('SELECT 1 FROM customers WHERE id=? AND store_id=?', [p.cust_id, c.store])) ? p.cust_id : null;
    // L12 (المراجعة الهندسية 2027-01-01): على SQLite معرّف القطعة مفتاح عام، فمعرّف عملية استعمله متجر آخر رفضٌ نظيف لا 500
    await insertScoped(c.tx, "INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,barcode,updated_at,added_at,branch_id) VALUES(?,?,?,?,?,?,?,1,?,?,?,?)",
      [id, c.store, 'كسر', p.w, p.k, E.SCRAP, E.SCRAP, 'KS' + no.slice(3), c.t, c.t, br], srv('ops.id_used'));
    const line = { item: itemOut(await getItem(c.db, c.store, id, c.tx)), gp: p.price, metal: total, wage: 0, stamp: 0, total };
    const vtUsed = await insertVerified(c.tx, 'INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received,customer,device,cust_id,branch_id,aml_flag,recorded_at,verify_token) VALUES(?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?)',
      ['inv-' + c.op.op_id, c.store, no, 'scrap', c.t, c.user, JSON.stringify([line]), total, 'cash', p.customer ? JSON.stringify(p.customer) : null, c.op.device || null, cid, br, aml.reason, c.now, vt], srv('ops.verify_token_invalid')); // L.13.3: رمز مكرّر رفض نظيف لا خطأ داخلي
    await writeLines(c.tx, c.store, 'inv-' + c.op.op_id, [line]);
    if (aml.flagged) await audit(c.db, c.store, c.user, 'تنبيه امتثال', `${no} · ${aml.reason} · ${total} د.ع · بلا هوية الزبون (قاعدة الهوية معطّلة)`, c.t, c.tx);
    await chg(c.db, c.store, 'item', line.item, c.tx);
    await chg(c.db, c.store, 'invoice', { no, type: 'scrap', t: c.t, total, pay: 'cash', by: c.user }, c.tx);
    await audit(c.db, c.store, c.user, 'شراء كسر', `${no} · ${p.w}غ عيار ${p.k} · ${total} د.ع`, c.t, c.tx);
    // L8 (قرار المالك «2أ» ونصوصه «أوافق» 2027-01-01): سعر غرام فوق سعر المحل للكسر (سعر العيار عند الشراء × scrap_pct، مقرّباً كما يقترحه الجهاز)
    // يُسجَّل ولا يُرفض؛ والجهاز ينبّه قبله ويطلب التأكيد. بلا سعر للعيار لا مقارنة
    const storeGp = Math.round((await priceAt(c.db, c.store, p.k, c.t, c.tx)) * (Number(sst.scrap_pct) || 93) / 100);
    if (storeGp > 0 && p.price > storeGp) await audit(c.db, c.store, c.user, 'تنبيه سعر الكسر', `شراء كسر فوق سعر المحل · ${no} · ${p.w}غ عيار ${p.k} · ${p.price} للغرام وسعر المحل ${storeGp}`, c.t, c.tx);
    return { status: 'applied', invoice_no: no, total, item_id: id, ...reissued(vt, vtUsed) };
  },
  // INV.4 (جواب المالك ق2، 2026-12-30): مرتجع البيع مستند جديد برقم R من عدّاد فرع الفاتورة وسنة بغداد، ولا يمسّ الفاتورة ولا بنودها.
  // يردّ المحل مبالغ القطع المرتجعة كما بيعت نقداً الآن، ويجوز بعض قطع الفاتورة دون بعض، كل قطعة كاملة ولمرتجع واحد. والقطع تعود «جديد».
  // للمالك، ولمدير الفرع في فرع الفاتورة وحده.
  async 'sale.return'(c?: any, p?: any) {
    const inv = await c.tx.one('SELECT id,no,type,branch_id,lines FROM invoices WHERE store_id=? AND id=?', [c.store, String(p.invoice_id || '')]);
    if (!inv || inv.type !== 'sale') throw bad(srv('ops.sale_missing'));
    const br = inv.branch_id || 'main';
    if (c.role !== 'owner' && br !== c.branch) throw new Reject('WRONG_BRANCH', srv('ops.invoice_other_branch'));
    const ids = Array.isArray(p.item_ids) ? p.item_ids.map((x?: any) => String(x)) : [];
    if (!ids.length) throw bad(srv('ops.return_pick_items'));
    if (new Set(ids).size !== ids.length) throw bad(srv('ops.return_item_twice'));
    const sold = new Map((jparse(inv.lines, []) as any[]).map((l?: any) => [String(l.item && l.item.id), l]));
    for (const id of ids) if (!sold.has(id)) throw bad(srv('ops.item_not_in_invoice'));
    for (const id of ids) {
      if (await c.tx.one('SELECT 1 FROM sale_return_lines WHERE store_id=? AND invoice_id=? AND item_id=?', [c.store, inv.id, id])) throw new Reject('RETURNED', srv('ops.item_returned'));
    }
    const total = ids.reduce((s: number, id: string) => s + Number(sold.get(id).total), 0);
    if (!Number.isSafeInteger(total) || total < 0) throw bad(srv('ops.return_amount_invalid'));
    const vt = verifyToken(p);
    const id = 'ret-' + c.op.op_id, no = await docNo(c, 'R', br), cur = (await c.tx.one('SELECT currency FROM stores WHERE id=?', [c.store])).currency;
    const vtUsed = await insertVerified(c.tx, 'INSERT INTO sale_returns(id,store_id,no,invoice_id,t,by,total,branch_id,device,recorded_at,verify_token) VALUES(?,?,?,?,?,?,?,?,?,?,?)', [id, c.store, no, inv.id, c.t, c.user, total, br, c.op.device || null, c.now, vt], srv('ops.verify_token_invalid')); // L.13.3: رمز مكرّر رفض نظيف لا خطأ داخلي
    for (const [i, it] of ids.entries()) {
      await c.tx.run('INSERT INTO sale_return_lines(return_id,line_no,store_id,invoice_id,item_id,total) VALUES(?,?,?,?,?,?)', [id, i + 1, c.store, inv.id, it, Number(sold.get(it).total)]);
      const up = await c.tx.run("UPDATE items SET ver=ver+1,status='جديد',updated_at=? WHERE id=? AND store_id=? AND status='مباع'", [c.t, it, c.store]);
      if (Number(up.changes) !== 1) throw new Reject('ITEM_STATE', srv('ops.item_not_sold'));
      await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, it, c.tx)), c.tx);
    }
    await audit(c.db, c.store, c.user, 'مرتجع بيع', `${no} · عن ${inv.no} · ${total} ${cur} · ${ids.length} قطعة نقداً`, c.t, c.tx);
    return { status: 'applied', return_no: no, total, ...reissued(vt, vtUsed) };
  },
};

// نقطة الدخول الوحيدة لأي كتابة. idempotent بمعرّف العملية، وكل رفض يُسجَّل في التدقيق.
// M1.2.11c: معاملة خارجية عبر clientOf(db).tx، والمعالج داخل نقطة حفظ متداخلة tx.tx (الرفض يتراجع عن كتابات المعالج
// فقط، ويبقى سجل التدقيق وصف ops في المعاملة الخارجية).
// M1.2.11-H1: المعالج يتلقى c.tx = عميل نقطة الحفظ المتداخلة (h)، وكل عبارة داخله تمرّ عليه. العميل الخارجي tx لا يُستعمل
// إلا بعد انتهاء النطاق المتداخل (سجل الرفض، والتعارض، وصف ops)، فلا تتداخل عبارات نطاقين. guardOp (منذ H3) غير متزامن ويأخذ tx الخارجية، فتمرّ عبارته على المعاملة نفسها قبل فتح النطاق المتداخل.
// M1.2b-3b PR 3 (القرار 23، L2): أول عبارة قفل صف المتجر، قبل قراءة ops، فتتسلسل عمليات المتجر الواحد على PostgreSQL (op_id
// المكرّر متوازياً، والقطعة نفسها، وسلسلة التدقيق، وترتيب changes.cursor: ح2-5). parent (R3): معاملة المستدعي وقد قفلت المتجر نفسه،
// فتعمل العملية نقطة حفظ داخلها (لـ prices.js في PR 8)؛ وإلا يرمي withStoreTx قبل أي عبارة. خطأ القفل (55P03، 40P01) تقني يصل
// كما هو ولا يُخزَّن في ops (القرار 18، L7).
async function applyOp(db?: any, ctx?: any, op?: any, parent?: any) {
  return withStoreTx(db, ctx.store, parent || null, async (tx?: any) => {
    const okId = typeof op.op_id === 'string' && ID_RE.test(op.op_id); // M6: معرّف ليس نصاً (غائب أو مصفوفة) لا يصل إلى الربط
    const done = okId ? await tx.one('SELECT result FROM ops WHERE store_id=? AND op_id=?', [ctx.store, op.op_id]) : null;
    if (done) return { ...JSON.parse(done.result), duplicate: true };
    // H1 (القاعدة R): op.t الغائب يبقى `|| now`؛ الحاضر وغير الصحيح (كسر/NaN/نص/ضخم) يُرفض كنتيجة عملية عادية بدل أن يصل إلى BIGINT
    // فيفشل الطلب بـ 500 وتعيد الـ outbox العملية نفسها إلى الأبد. سجل الرفض يستعمل وقت الخادم لا op.t غير الصالح.
    const now = Date.now(), tIn = optInt(op.t), badT = Number.isNaN(tIn) || (tIn !== undefined && Math.abs(tIn) > MAX_T), t = badT ? now : Math.min(tIn || now, now); // M6: وقت خارج مدى Date يُرفض برسالة الوقت القائمة
    const c = { db, store: ctx.store, user: ctx.user.name, role: ctx.user.role, branch: ctx.user.branch_id || 'main', t, now, op }; // INV.8: now وقت الخادم لـ recorded_at
    let res;
    try {
      if (!okId) throw bad(srv('ops.op_id_invalid'));
      if (!ROLE_OPS[ctx.user.role] || !ROLE_OPS[ctx.user.role].has(op.type)) throw new Reject('FORBIDDEN', srv('ops.forbidden'));
      if (!H[op.type]) throw bad(srv('ops.op_type_unknown'));
      if (badT) throw bad(srv('ops.op_time_invalid'));
      if (!scalarFieldsOk(op.payload)) throw bad(srv('common.value_invalid')); // M6: كائن أو مصفوفة في خانة نص كان يصل إلى الربط فيرد 500 ويعلق الطابور // M1.2b-H1b: بعد فحص الصلاحية ونوع العملية (غير المخوَّل يتلقى FORBIDDEN لا رسالة الوقت) وقبل guardOp
      const maxH = offlineMaxH(); if (maxH && tIn && now - tIn > maxH * 3600e3) throw new Reject('OP_TOO_OLD', srv('ops.op_too_old', { h: maxH })); // H1
      const gd = await require('./billing.ts').guardOp(db, ctx.store, op, t, now, tx); // الاشتراك: قراءة فقط/ميزة/حد الفروع
      if (gd) throw Object.assign(new Reject(gd.code, gd.message), srvFields(gd)); // L.11: رمز رسالة الحارس
      res = await tx.tx(async (h?: any) => H[op.type]({ ...c, tx: h }, op.payload || {}));
    } catch (e) {
      if (!(e instanceof Reject)) throw e;
      res = { status: 'rejected', code: e.code, message: e.message, ...srvFields(e) }; // L.11: رمز الرسالة وخاناتها إن كانت لها
      await audit(db, ctx.store, c.user, COMPLIANCE.has(e.code) ? 'محاولة منع' : 'عملية مرفوضة', `${op.type} · ${e.code}: ${e.message}`, t, tx);
    }
    if (res.status === 'conflict') {
      // BM.4: فرع قطعة العملية إن وُجدت، وإلا فرع من أرسلها
      const p = op.payload || {}, iid = Array.isArray(p.item_ids) ? p.item_ids[0] : p.item_id;
      const it = typeof iid === 'string' ? await tx.one('SELECT branch_id FROM items WHERE store_id=? AND id=?', [ctx.store, iid]) : null;
      await tx.run('INSERT INTO conflicts(store_id,op_id,reason,op,t,branch_id) VALUES(?,?,?,?,?,?)', [ctx.store, op.op_id, res.reason, JSON.stringify(op), now, it ? it.branch_id || 'main' : c.branch]);
      await audit(db, ctx.store, c.user, 'تعارض مزامنة', `${op.type} · ${res.message}`, t, tx);
    }
    res = { op_id: op.op_id, ...res };
    if (res.lines) res.lines = res.lines.map(({ cost, ...l }: any) => l); // لا تُعاد التكلفة في نتيجة العملية
    if (okId) await tx.run('INSERT INTO ops(store_id,op_id,result) VALUES(?,?,?)', [ctx.store, op.op_id, JSON.stringify(res)]);
    return res;
  });
}

const api = { applyOp, insertScoped, audit, verifyAudit, chg, itemOut, itemFull, priceAt, priceRow, wageFee, ROLE_OPS, H, getItem, nextNo, bad, needPos, needCarat, ID_RE, jparse, pickBranch, COMPLIANCE, nextBranchNo };
export { applyOp, insertScoped, audit, verifyAudit, chg, itemOut, itemFull, priceAt, priceRow, wageFee, ROLE_OPS, H, getItem, nextNo, bad, needPos, needCarat, ID_RE, jparse, pickBranch, COMPLIANCE };
registerExt(api); // M1.4.4: ext.ts (ESM): its registration function is the default export
