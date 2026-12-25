// M3.6.0 (docs/migration-plan.md «M3.6: PR plan»، القرارات 2 و3 و4 و5 و6 و7 و9): أساس الموردين والمشتريات بلا واجهة، بسلوك V.sp
// وspSave وpoForm وpoCalc وpoSubmit وpoRecv وrcVar وrcCalc وrcSubmit وspStmt وspPay في public/mods2.js. ما قرأه الجهاز من /ops/overview
// في ops المشترك (pullOps في client/ops.ts)، وفوقه عمليات الطابور التي لم تُرسل بعد (suppliersOf): المورد الجديد كما spSave، والأمر الجديد
// بانتظار رقمه، والاستلام بانتظار المزامنة، والدفعة بانتظار المزامنة (القديمة لا تعرض الثلاثة حتى تقرأ من جديد). والحمولات كما القديمة،
// والرفض قبل الطابور لما يرفضه الخادم (lib/domain/ext.ts) برسالته، وأولها رسائل القديمة.
// والفروق المقصودة عن القديمة: (1) الشحن والرسوم ومبلغ الدفعة أعداد صحيحة بلا تقريب (القرار 3)، والقديمة تقرّبها (Math.round).
// (2) فرق الوزن عند الإغلاق بتقريب الخادم نفسه (r3 للمستلَم والفرق وr2 للنسبة)، فلا يُطلب تأكيد لا يطلبه الخادم ولا يُترك ما يطلبه.
// (3) السطر الفارغ كلياً يُتجاهل، وسطر فيه اسم أو وزن ووزنه صفر أو سالب أو ليس رقماً يُرفض بموضعه، والقديمة تُسقطه بصمت.
// وكشف الحساب من الأوامر والإيصالات والدفعات المقروءة، ولها حدّ في الخادم (LIMITS)، والمستحق والمدفوع والرصيد من تقييم الخادم الكامل
// وحده، بلا رصيد جارٍ من الحركات (القرار 7 وشرط المنسّق). والكتابة كلها للمالك وحده كما الخادم (OWNER_ONLY).
import { enqueue, mine, uid, type Op, type State, type Storage } from '../client/index.ts';
import { waNum } from './customers.ts';
import { CAR, f, ymd } from './format.ts';
import { activeOrigins } from './items.ts';
import { opsOf, type View } from './workshop.ts';
import { cur as curOf } from './currency.ts';

export const PO_ST: Record<string, string> = { open: 'جديد', partial: 'مستلم جزئياً', received: 'مُستلَم' };
export const CURRENCIES = ['IQD', 'USD', 'AED', 'SAR', 'EUR'];
export const DEFAULT_FX = '1310';
export const PO_DAYS = 14;
/** حدود القراءة في /ops/overview (lib/api/routes/ops.ts): أحدث 300 أمر و500 إيصال و300 دفعة، بلا صفحة تالية. */
export const LIMITS = { pos: 300, receipts: 500, payments: 300 };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const r2 = (x: number) => Math.round(x * 100) / 100;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
/** نص حقل عددي: الفارغ NaN، وإلا Number. */
const num = (v: string): number => (v.trim() === '' ? NaN : Number(v));
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);
/** عدد صحيح غير سالب بلا تقريب: الفارغ صفر، وغير ذلك NaN (القرار 3). */
export const intOf = (v: string): number => { const n = v.trim() === '' ? 0 : Number(v); return Number.isSafeInteger(n) && n >= 0 ? n : NaN; };
const cur = (s: State) => curOf(s);
/** المبلغ بالدينار كما money في القديمة. */
export const money = (s: State, n: number): string => f(n) + ' ' + cur(s);

export type Supplier = { id: string; name: string; phone: string; notes: string; active: boolean; pending?: boolean };
export type PoLine = { w: number; k: number; origin: string; price: number };
export type Po = {
  id: string; no: string; supplier_id: string; currency: string; fx_rate: number; lines: PoLine[]; shipping: number; fees: number; due: string;
  created_t: number; status: string; received_t?: number | null; pending?: 'create' | 'receive';
};
export type Receipt = { id: string; po_id: string; t: number; w_total: number; value_iqd: number; extra_iqd: number; detail: { lines?: Record<string, number> } };
export type Payment = { id: string; supplier_id: string; t: number; amount: number; note: string; pending?: boolean };
export type SupEval = { id: string; name: string; payable: number; paid: number; balance: number; [k: string]: unknown };
export type SView = Omit<View, 'suppliers' | 'pos' | 'receipts' | 'payments'> & { suppliers: Supplier[]; pos: Po[]; receipts: Receipt[]; payments: Payment[] };

/** ما قرأه الجهاز من /ops/overview (opsOf: الورش والأوامر)، وفوقه عمليات الموردين في الطابور بالترتيب. */
export function suppliersOf(s: State): SView {
  const b = opsOf(s);
  const v: SView = {
    ...b, suppliers: (b.suppliers as Supplier[]).map((x) => ({ ...x })), pos: (b.pos as Po[]).map((p) => ({ ...p, lines: Array.isArray(p.lines) ? p.lines : [] })),
    receipts: (b.receipts as Receipt[]).map((r) => ({ ...r, detail: obj(r.detail) })), payments: (b.payments as Payment[]).map((p) => ({ ...p })),
  };
  for (const op of mine(s)) apply(v, op);
  return v;
}
function apply(v: SView, op: Op) {
  const p = obj(op.payload), id = String(p.id ?? '');
  if (op.type === 'supplier.set') {
    const x = v.suppliers.find((y) => y.id === id);
    if (x) { x.name = String(p.name ?? ''); x.phone = String(p.phone ?? ''); x.notes = String(p.notes ?? ''); x.active = p.active !== false; } // كما يحدّثه الخادم
    else v.suppliers.push({ id, name: String(p.name ?? ''), phone: String(p.phone ?? ''), notes: String(p.notes ?? ''), active: true, pending: true }); // كما spSave
  } else if (op.type === 'po.create') {
    if (v.pos.some((x) => x.id === id)) return;
    const c = String(p.currency ?? '');
    v.pos.unshift({
      id, no: '', supplier_id: String(p.supplier_id ?? ''), currency: c, fx_rate: c === 'IQD' ? 1 : Number(p.fx_rate), lines: Array.isArray(p.lines) ? (p.lines as PoLine[]) : [],
      shipping: Number(p.shipping) || 0, fees: Number(p.fees) || 0, due: String(p.due ?? ''), created_t: op.t, status: 'open', pending: 'create',
    });
  } else if (op.type === 'po.receive') {
    const x = v.pos.find((y) => y.id === String(p.po_id ?? ''));
    if (x && x.status !== 'received') x.pending = 'receive';
  } else if (op.type === 'supplier.pay') {
    if (v.payments.some((x) => x.id === id)) return;
    v.payments.unshift({ id, supplier_id: String(p.supplier_id ?? ''), t: op.t, amount: Number(p.amount), note: String(p.note ?? ''), pending: true });
  }
}
export const spName = (v: SView, id: string): string => v.suppliers.find((x) => x.id === id)?.name || '—';
/** المستلَم من كل بند في الإيصالات المقروءة (كما poRecv)، والمطلوب والمستلَم كله كما سطر الأمر في V.sp. */
export function receivedOf(v: SView, po: Pick<Po, 'id'>): Record<number, number> {
  const out: Record<number, number> = {};
  for (const r of v.receipts) if (r.po_id === po.id) for (const [i, w] of Object.entries(obj(r.detail).lines || {})) out[Number(i)] = (out[Number(i)] || 0) + Number(w);
  return out;
}
export const ordered = (po: Pick<Po, 'lines'>): number => po.lines.reduce((a, l) => a + l.w, 0);
export const got = (v: SView, po: Pick<Po, 'id'>): number => v.receipts.filter((r) => r.po_id === po.id).reduce((a, r) => a + r.w_total, 0);

// ---------- مورد جديد ----------
/** ما يرفضه supplier.set، برسائل الخادم، وأولها رسالة spSave. null: مقبول. */
export function supplierProblem(s: State, name: string, phone: string): string | null {
  const n = name.trim(), ph = waNum(s, phone);
  if (!n || n.length > 80) return 'اسم المورد مطلوب';
  if (ph && (ph.length < 8 || ph.length > 15)) return 'رقم الهاتف غير صالح';
  return null;
}
export type SupplierPayload = { id: string; name: string; phone: string; notes: string };
/** مورد جديد كما spSave: supplier.set في الطابور بالاسم والرقم بمفتاح الدولة والملاحظات. */
export function saveSupplier(storage: Storage, s: State, name: string, phone: string, notes: string): SupplierPayload {
  const bad = supplierProblem(s, name, phone);
  if (bad) throw new Error(bad);
  const p = { id: uid(), name: name.trim(), phone: waNum(s, phone), notes: notes.trim() };
  enqueue(storage, 'supplier.set', p, undefined, p.name);
  return p;
}

// ---------- أمر شراء جديد ----------
export type LineForm = { origin: string; k: number; w: string; price: string };
export type PoForm = { supplier_id: string; currency: string; fx: string; shipping: string; fees: string; due: string; lines: LineForm[] };
export const newLine = (s: State): LineForm => ({ origin: activeOrigins(s.orgs, s.wages)[0] || '', k: 21, w: '', price: '' });
/** افتراضيات poForm: أول مورد مفعّل، والدينار، وسعر صرف 1310، وشحن ورسوم صفر، والتسليم بعد 14 يوماً، وبند واحد عيار 21. */
export const emptyPo = (s: State, now = Date.now()): PoForm => ({
  supplier_id: suppliersOf(s).suppliers.find((x) => x.active)?.id || '', currency: 'IQD', fx: DEFAULT_FX, shipping: '0', fees: '0', due: ymd(now + PO_DAYS * 864e5), lines: [newLine(s)],
});
const fxOf = (fm: PoForm): number => (fm.currency === 'IQD' ? 1 : num(fm.fx));
export type PoCalc = { w: number; value: number; extra: number; perG: number | null };
/** الملخّص كما poCalc: إجمالي الوزن، وقيمة البضاعة بالدينار، والشحن والرسوم، وتكلفة الغرام الواصلة. تقدير قبل الإرسال، والخادم يحسب القيمة عند الاستلام. */
export function poCalc(fm: PoForm): PoCalc {
  const fx = fxOf(fm) || 0, w = fm.lines.reduce((a, l) => a + (Number(l.w) || 0), 0), value = fm.lines.reduce((a, l) => a + (Number(l.w) || 0) * (Number(l.price) || 0) * fx, 0);
  const extra = (Number(fm.shipping) || 0) + (Number(fm.fees) || 0);
  return { w, value, extra, perG: w ? (value + extra) / w : null };
}
/** ما يرفضه po.create، برسائل الخادم، وأولها رسائل poSubmit. null: مقبول. */
export function poProblem(s: State, fm: PoForm): string | null {
  const v = suppliersOf(s), fx = fxOf(fm), orgs = activeOrigins(s.orgs, s.wages);
  if (!fm.supplier_id) return 'أضف مورداً أولاً';
  if (fm.lines.some((l) => !(num(l.w) > 0 && num(l.price) > 0))) return 'أكمل وزن وسعر كل بند';
  if (!(fx > 0)) return 'سعر الصرف مطلوب';
  if (!fm.due) return 'تاريخ التسليم مطلوب';
  if (!v.suppliers.some((x) => x.id === fm.supplier_id && x.active)) return 'المورد غير موجود أو معطَّل';
  if (!CURRENCIES.includes(fm.currency)) return 'عملة غير مدعومة';
  if (!(fx <= 1e6)) return 'سعر الصرف غير صالح';
  if (!fm.lines.length || fm.lines.length > 30) return 'أدخل بنود الأمر (1–30)';
  for (const l of fm.lines) {
    if (!(num(l.w) <= 1e6)) return 'وزن البند غير صالح';
    if (!CAR.includes(l.k)) return 'عيار غير صالح';
    if (!(num(l.price) <= 1e9)) return 'سعر الغرام غير صالح';
    if (!orgs.includes(l.origin)) return 'منشأ غير معرَّف أو معطَّل';
  }
  if (Number.isNaN(intOf(fm.shipping)) || Number.isNaN(intOf(fm.fees))) return 'الشحن/الرسوم غير صالحة';
  if (!isDate(fm.due)) return 'تاريخ التسليم مطلوب';
  return null;
}
export type PoPayload = { id: string; supplier_id: string; currency: string; fx_rate?: number; lines: PoLine[]; shipping: number; fees: number; due: string };
/** حمولة po.create كما poSubmit: سعر الصرف لغير الدينار وحده، والشحن والرسوم كما كُتبت (عددين صحيحين). */
export function poPayload(fm: PoForm, id = uid()): PoPayload {
  const p: PoPayload = { id, supplier_id: fm.supplier_id, currency: fm.currency, lines: fm.lines.map((l) => ({ w: num(l.w), k: l.k, origin: l.origin, price: num(l.price) })), shipping: intOf(fm.shipping), fees: intOf(fm.fees), due: fm.due };
  if (fm.currency !== 'IQD') p.fx_rate = num(fm.fx);
  return p;
}
/** يصدر الأمر: po.create في الطابور بوصف «أمر شراء جديد». يرمي برسالة poProblem. */
export function createPo(storage: Storage, s: State, fm: PoForm): PoPayload {
  const bad = poProblem(s, fm);
  if (bad) throw new Error(bad);
  const p = poPayload(fm);
  enqueue(storage, 'po.create', p, undefined, 'أمر شراء جديد');
  return p;
}

// ---------- الاستلام ----------
export type RcRow = { id: string; name: string; w: string; stamped: boolean };
export type RcForm = { lines: RcRow[][]; close: boolean; confirm: boolean; note: string };
export const newRcRow = (): RcRow => ({ id: uid(), name: '', w: '', stamped: true });
/** افتراضيات poRecv: سطر قطعة لكل بند، وليس آخر استلام. */
export const emptyRc = (po: Pick<Po, 'lines'>): RcForm => ({ lines: po.lines.map(() => [newRcRow()]), close: false, confirm: false, note: '' });
export const tolOf = (s: State): number => { const t = obj(s.st).po_tol_pct; return typeof t === 'number' ? t : 0.5; };
export type Variance = { i: number; ordered: number; got: number; diff: number; pct: number; over: boolean };
/** الفرق لكل بند كما rcVar، بتقريب الخادم (r3 للمستلَم والفرق، وr2 للنسبة) والسماح po_tol_pct (0.5% افتراضياً). */
export function variance(s: State, v: SView, po: Po, fm: RcForm): Variance[] {
  const prev = receivedOf(v, po), tol = tolOf(s);
  return po.lines.map((l, i) => {
    const g = r3((prev[i] || 0) + (fm.lines[i] || []).reduce((a, r) => a + (Number(r.w) > 0 ? Number(r.w) : 0), 0)), diff = r3(g - l.w), pct = r2(Math.abs(diff) / l.w * 100);
    return { i, ordered: l.w, got: g, diff, pct, over: pct > tol };
  });
}
type RcItem = { id: string; name: string; w: number; k: number; origin: string; stamped: boolean; line: number };
const rcItems = (po: Po, fm: RcForm): RcItem[] => po.lines.flatMap((l, i) => (fm.lines[i] || []).filter((r) => Number(r.w) > 0).map((r) => ({ id: r.id, name: r.name.trim(), w: Number(r.w), k: l.k, origin: l.origin, stamped: r.stamped, line: i })));
export const needsConfirm = (s: State, v: SView, po: Po, fm: RcForm): boolean => fm.close && variance(s, v, po, fm).some((x) => x.over);
/** ما يرفضه po.receive، برسائل الخادم، وأولها رسائل rcSubmit. null: مقبول. */
export function receiveProblem(s: State, v: SView, po: Po, fm: RcForm): string | null {
  const its = rcItems(po, fm);
  if (po.status === 'received') return 'أمر الشراء غير موجود أو مُغلَق';
  if (po.lines.some((_, i) => (fm.lines[i] || []).some((r) => Number(r.w) > 0 && !r.name.trim()))) return 'اسم كل قطعة مطلوب';
  // مراجعة المنسّق على #256: السطر الفارغ كلياً يُتجاهل، أما سطر فيه اسم أو وزن ووزنه ليس موجباً فيُرفض بموضعه، فلا تسقط قطعة بصمت
  for (const [i, rs] of po.lines.map((_, i) => [i, fm.lines[i] || []] as const)) {
    const j = rs.findIndex((r) => (r.name.trim() !== '' || r.w.trim() !== '') && !(num(r.w) > 0));
    if (j >= 0) return `وزن القطعة ${j + 1} في البند ${i + 1} غير صالح`;
  }
  if (!its.length) return 'أدخل قطعة واحدة على الأقل';
  if (needsConfirm(s, v, po, fm) && !(fm.confirm && fm.note.trim())) return 'أكّد فرق الوزن وأضف ملاحظة';
  if (its.length > 300) return 'أدخل القطع المستلمة (1–300)';
  if (its.some((x) => x.w > 1e5)) return 'وزن القطعة غير صالح';
  let value = 0;
  for (const x of its) { const metal = Math.round(x.w * po.lines[x.line]!.price * po.fx_rate); value += metal; if (!Number.isSafeInteger(metal) || !Number.isSafeInteger(value)) return 'قيمة الاستلام تتجاوز الحد المسموح'; }
  return null;
}
export type RcPayload = { po_id: string; items: RcItem[]; close: boolean; confirm?: boolean; note?: string };
/** حمولة po.receive كما rcSubmit: القطع ذات الوزن وحدها بعيار بندها ومنشئه، والتأكيد والملاحظة حين يتجاوز الإغلاق السماح. */
export function receivePayload(s: State, v: SView, po: Po, fm: RcForm): RcPayload {
  const p: RcPayload = { po_id: po.id, items: rcItems(po, fm), close: fm.close };
  if (needsConfirm(s, v, po, fm)) { p.confirm = true; p.note = fm.note.trim(); }
  return p;
}
/** يستلم: po.receive في الطابور بوصف «استلام» ورقم الأمر، والقطع تظهر في المخزون بعد المزامنة (القرار 4). يرمي برسالة receiveProblem. */
export function receivePo(storage: Storage, s: State, po: Po, fm: RcForm): RcPayload {
  const v = suppliersOf(s), bad = receiveProblem(s, v, po, fm);
  if (bad) throw new Error(bad);
  const p = receivePayload(s, v, po, fm);
  enqueue(storage, 'po.receive', p, undefined, 'استلام ' + po.no);
  return p;
}

// ---------- كشف الحساب والدفعة ----------
export type Statement = { ev: SupEval | null; receipts: (Receipt & { no: string })[]; payments: Payment[]; capped: boolean };
/** كشف حساب المورد كما spStmt: المستحق والمدفوع والرصيد من تقييم الخادم (ev)، والمستلمات من إيصالات أوامره، ودفعاته (والمعلّقة أولاً).
 *  capped: بلغت قائمة مقروءة حدّها (LIMITS)، فالكشف أحدث الحركات وحدها، ولا رصيد جارٍ منها (شرط المنسّق في القرار 7). */
export function statement(v: SView, id: string): Statement {
  const ev = ((v.eval.suppliers as SupEval[]) || []).find((x) => x.id === id) || null, pos = v.pos.filter((p) => p.supplier_id === id), no = (pid: string) => pos.find((p) => p.id === pid)?.no || '';
  const base = { pos: v.pos.filter((p) => !p.pending).length, receipts: v.receipts.length, payments: v.payments.filter((p) => !p.pending).length };
  return {
    ev, receipts: v.receipts.filter((r) => pos.some((p) => p.id === r.po_id)).map((r) => ({ ...r, no: no(r.po_id) })), payments: v.payments.filter((p) => p.supplier_id === id),
    capped: base.pos >= LIMITS.pos || base.receipts >= LIMITS.receipts || base.payments >= LIMITS.payments,
  };
}
/** ما يرفضه supplier.pay، برسائل الخادم، وأولها رسالة spPay. null: مقبول. والمبلغ عدد صحيح بلا تقريب (القرار 3). */
export function payProblem(v: SView, id: string, amount: string): string | null {
  const a = num(amount);
  if (!(a > 0)) return 'أدخل المبلغ';
  if (!Number.isSafeInteger(a)) return 'المبلغ غير صالح';
  if (!v.suppliers.some((x) => x.id === id)) return 'المورد غير موجود';
  return null;
}
export type PayPayload = { id: string; supplier_id: string; amount: number; note: string };
/** دفعة كما spPay: supplier.pay في الطابور بوصف المبلغ بالعملة. يرمي برسالة payProblem. */
export function paySupplier(storage: Storage, s: State, id: string, amount: string, note: string): PayPayload {
  const bad = payProblem(suppliersOf(s), id, amount);
  if (bad) throw new Error(bad);
  const p = { id: uid(), supplier_id: id, amount: num(amount), note: note.trim() };
  enqueue(storage, 'supplier.pay', p, undefined, money(s, p.amount));
  return p;
}
