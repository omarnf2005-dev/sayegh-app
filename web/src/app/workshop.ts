// M3.5.2 (docs/migration-plan.md «M3.5: PR plan»، القرارات 6 و7 و10): أساس الورشة بلا واجهة، بسلوك V.wk وwsSave وwoForm وwoCreate
// وwoStatus وrvCalc وrvSubmit في public/mods2.js. ما قرأه الجهاز من /ops/overview في ops المشترك (pullOps في client/ops.ts)، ومعه
// عمليات الطابور التي لم تُرسل بعد (opsOf): الورشة الجديدة كما wsSave، والحالة كما woStatus، والأمر الجديد والاستلام بانتظار المزامنة
// (القديمة لا تعرضهما حتى تقرأ من جديد). والحمولات كما القديمة، والرفض قبل الطابور لما يرفضه الخادم (lib/domain/ext.ts) برسالته، وأولها
// رسائل القديمة. والفرق المقصود عن القديمة (القرار 7): أجرة الورشة عدد صحيح بلا تقريب، والقديمة تقرّبها (Math.round).
// والكتابة كلها للمالك وحده كما الخادم (OWNER_ONLY)، والقراءة للمالك والمحاسب (canReadOps).
import { emptyOps, enqueue, mine, uid, update, withQueued, type Op, type Ops, type State, type Storage } from '../client/index.ts';
import { waNum } from './customers.ts';
import { CAR, ymd } from './format.ts';
import { activeOrigins, items, SCRAP, type Item } from './items.ts';
import { t } from '../i18n/t.ts';

export const OST: Record<string, string> = { open: 'جديد', in_production: t('workshop_m.1'), ready: t('workshop_m.2'), received: t('workshop_m.3'), partial: t('workshop_m.4') };
export const DEFAULT_DAYS = 7;
export const MAX_IDS = 100;

type Obj = Record<string, unknown>;
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]) : []);
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const st = (s: State): Obj => obj(s.st);
const r3 = (x: number) => Math.round(x * 1000) / 1000;
/** نص حقل عددي: الفارغ NaN، وإلا Number. */
const num = (v: string): number => (v.trim() === '' ? NaN : Number(v));
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);

export type Workshop = { id: string; name: string; phone: string; active: boolean; token?: string; pending?: boolean };
export type Order = {
  id: string; no: string; workshop_id: string; t_sent: number; due: string; w_in: number; k: number; descr: string; w_expected: number;
  item_ids: string[]; gp_in: number; status: string; w_out?: number | null; loss_g?: number | null; loss_pct?: number | null; fee?: number | null;
  total_cost?: number | null; late_days?: number | null; pending?: 'create' | 'receive';
};
export type View = Omit<Ops, 'workshops' | 'orders'> & { workshops: Workshop[]; orders: Order[] };

/** ما قرأه الجهاز من /ops/overview، وفوقه عمليات الطابور بالترتيب. */
export function opsOf(s: State): View {
  const base = { ...emptyOps(), ...obj(s.ops) } as Ops;
  const v: View = { ...base, eval: { ...emptyOps().eval, ...obj(base.eval) }, workshops: arr(base.workshops).map((w) => ({ ...w }) as Workshop), orders: arr(base.orders).map((o) => ({ ...o }) as Order) };
  const all = Array.isArray(s.items) ? (s.items as Item[]) : [];
  for (const op of mine(s)) apply(v, op, all);
  return v;
}
function apply(v: View, op: Op, all: Item[]) {
  const p = obj(op.payload), id = String(p.id ?? '');
  if (op.type === 'workshop.set') {
    const w = v.workshops.find((x) => x.id === id);
    if (w) { w.name = String(p.name ?? ''); w.phone = String(p.phone ?? ''); w.active = p.active !== false; } // كما يحدّثها الخادم
    else v.workshops.push({ id, name: String(p.name ?? ''), phone: String(p.phone ?? ''), active: true, pending: true }); // كما wsSave
  } else if (op.type === 'workorder.create') {
    if (v.orders.some((o) => o.id === id)) return;
    const ids = Array.isArray(p.item_ids) ? (p.item_ids as string[]) : [], its = ids.map((x) => all.find((i) => i.id === x)).filter((i): i is Item => !!i);
    v.orders.unshift({
      id, no: '', workshop_id: String(p.workshop_id ?? ''), t_sent: op.t, due: String(p.due ?? ''), descr: String(p.descr ?? ''), w_expected: Number(p.w_expected),
      w_in: ids.length ? r3(its.reduce((a, i) => a + i.w, 0)) : Number(p.w_in), k: ids.length ? (its[0]?.k ?? 0) : Number(p.k),
      item_ids: ids, gp_in: 0, status: 'open', pending: 'create',
    });
  } else if (op.type === 'workorder.status') {
    const o = v.orders.find((x) => x.id === id);
    if (o && o.status !== 'received') o.status = String(p.status);
  } else if (op.type === 'workorder.receive') {
    const o = v.orders.find((x) => x.id === id);
    if (o && o.status !== 'received') o.pending = 'receive';
  }
}
export const wsName = (v: View, id: string): string => v.workshops.find((w) => w.id === id)?.name || '—';
/** متأخر كما lateD: غير مُستلَم ومضى يوم تسليمه كله بتوقيت الجهاز. */
export const late = (o: Pick<Order, 'due' | 'status'>, now = Date.now()): boolean => o.status !== 'received' && !!o.due && Date.parse(o.due + 'T23:59:59') < now;
export const wasteMax = (s: State): number => Number(st(s).waste_max_pct) || 3;

// ---------- ورشة جديدة ----------
/** ما يرفضه workshop.set، برسائل الخادم، وأولها رسالة wsSave. null: مقبول. */
export function workshopProblem(s: State, name: string, phone: string): string | null {
  const n = name.trim(), ph = waNum(s, phone);
  if (!n || n.length > 80) return t('workshop_m.5');
  if (ph && (ph.length < 8 || ph.length > 15)) return t('workshop_m.6');
  return null;
}
/** ورشة جديدة كما wsSave: workshop.set في الطابور بالاسم والرقم بمفتاح الدولة. */
export function saveWorkshop(storage: Storage, s: State, name: string, phone: string): { id: string; name: string; phone: string } {
  const bad = workshopProblem(s, name, phone);
  if (bad) throw new Error(bad);
  const p = { id: uid(), name: name.trim(), phone: waNum(s, phone) };
  enqueue(storage, 'workshop.set', p, undefined, p.name);
  return p;
}

// ---------- أمر شغل جديد ----------
export type OrderForm = { workshop_id: string; due: string; w_expected: string; descr: string; item_ids: string[]; w_in: string; k: number };
/** القطع التي تُرسل كما woForm: الجديدة والكسر من فرع الجهاز، وأول 150. */
export const candidates = (s: State): Item[] => items(s).filter((i) => i.status === 'جديد' || i.status === SCRAP).slice(0, 150);
/** افتراضيات woForm: أول ورشة مفعّلة، والتسليم بعد سبعة أيام، وعيار 21. */
export const emptyOrder = (s: State, now = Date.now()): OrderForm => ({
  workshop_id: opsOf(s).workshops.find((w) => w.active)?.id || '', due: ymd(now + DEFAULT_DAYS * 864e5), w_expected: '', descr: '', item_ids: [], w_in: '', k: 21,
});
/** الوزن الداخل وعياره: من القطع المختارة (مجموعها بثلاث منازل كما الخادم وعيار أولها)، وإلا ما كُتب. */
export function inOf(s: State, f: OrderForm): { w_in: number; k: number; picked: Item[] } {
  const all = Array.isArray(s.items) ? (s.items as Item[]) : [], picked = f.item_ids.map((x) => all.find((i) => i.id === x)).filter((i): i is Item => !!i);
  return f.item_ids.length ? { w_in: r3(picked.reduce((a, i) => a + i.w, 0)), k: picked[0]?.k ?? 0, picked } : { w_in: num(f.w_in), k: f.k, picked };
}
/** ما يرفضه workorder.create، برسائل الخادم، وأولها رسائل woCreate. null: مقبول. */
export function orderProblem(s: State, f: OrderForm): string | null {
  const ex = num(f.w_expected), v = opsOf(s);
  if (!f.workshop_id) return t('workshop_m.7');
  if (!(ex > 0)) return t('workshop_m.8');
  if (!f.due) return t('workshop_m.9');
  if (!v.workshops.some((w) => w.id === f.workshop_id && w.active)) return t('workshop_m.10');
  if (!isDate(f.due)) return t('workshop_m.11');
  const { w_in, k, picked } = inOf(s, f);
  if (f.item_ids.length) {
    if (new Set(f.item_ids).size !== f.item_ids.length || f.item_ids.length > MAX_IDS) return t('workshop_m.12');
    if (picked.length !== f.item_ids.length) return t('workshop_m.13');
    if (new Set(picked.map((i) => i.k)).size > 1) return t('workshop_m.14');
    if (picked.some((i) => i.status !== 'جديد' && i.status !== SCRAP)) return t('workshop_m.15');
  } else if (!(w_in > 0)) return t('workshop_m.16');
  if (!CAR.includes(k)) return t('workshop_m.17');
  if (!(w_in <= 1e6)) return t('workshop_m.18');
  if (!(ex <= 1e6)) return t('workshop_m.19');
  if (ex > w_in * 1.001) return t('workshop_m.20');
  if (!(Number(obj(s.prices)[k]) > 0)) return t('workshop_m.21');
  return null;
}
export type OrderPayload = { id: string; workshop_id: string; due: string; w_expected: number; descr: string; item_ids?: string[]; w_in?: number; k?: number };
/** حمولة workorder.create كما woCreate: القطع المختارة، وإلا الوزن الداخل وعياره. */
export function orderPayload(f: OrderForm, id = uid()): OrderPayload {
  const p: OrderPayload = { id, workshop_id: f.workshop_id, due: f.due, w_expected: num(f.w_expected), descr: f.descr.trim() };
  if (f.item_ids.length) p.item_ids = [...f.item_ids]; else { p.w_in = num(f.w_in); p.k = f.k; }
  return p;
}
/** يصدر الأمر: workorder.create في الطابور، والقطع المرسلة «عند الورشة» في العرض كما woCreate. يرمي برسالة orderProblem. */
export function createOrder(storage: Storage, s: State, f: OrderForm): OrderPayload {
  const bad = orderProblem(s, f);
  if (bad) throw new Error(bad);
  const p = orderPayload(f), op = enqueue(storage, 'workorder.create', p, undefined, t('workshop_m.22'));
  update(storage, (x) => { x.items = withQueued(x.items, [op]); });
  return p;
}
/** «قيد التصنيع» أو «جاهز» كما woStatus، لأمر لم يُستلَم. */
export function setOrderStatus(storage: Storage, o: Pick<Order, 'id' | 'status'>, status: 'in_production' | 'ready'): void {
  if (status !== 'in_production' && status !== 'ready') throw new Error(t('workshop_m.23'));
  if (o.status === 'received') throw new Error(t('workshop_m.24'));
  enqueue(storage, 'workorder.status', { id: o.id, status }, undefined, status);
}

// ---------- الاستلام ----------
export type Row = { id: string; name: string; w: string; origin: string; stamped: boolean };
/** سطر قطعة جديد كما woRecv: بلا اسم ولا وزن، وأول منشأ مفعّل، وموسومة. */
export const newRow = (s: State): Row => ({ id: uid(), name: '', w: '', origin: activeOrigins(s.orgs, s.wages)[0] || '', stamped: true });
const filled = (rows: readonly Row[]) => rows.filter((r) => Number(r.w) > 0);
/** الأجرة: فارغة صفر، وإلا عدد صحيح غير سالب، وNaN لغير ذلك (القرار 7: بلا تقريب). */
export const feeOf = (fee: string): number => { const n = fee.trim() === '' ? 0 : Number(fee); return Number.isSafeInteger(n) && n >= 0 ? n : NaN; };
export type Calc = { out: number; loss: number; pct: number; gold: number; n: number; total: number; max: number; over: boolean; exceeds: boolean };
/** حساب الاستلام كما rvCalc: الخارج والهدر ونسبته وقيمة الذهب الداخل بسعر الإرسال والتكلفة الكلية (الذهب والأجرة ووسم كل قطعة). */
export function calc(s: State, o: Pick<Order, 'w_in' | 'gp_in'>, rows: readonly Row[], fee: string): Calc {
  const out = rows.reduce((a, r) => a + (Number(r.w) || 0), 0), loss = Math.max(0, o.w_in - out), pct = o.w_in ? loss / o.w_in * 100 : 0;
  const fe = feeOf(fee), gold = Math.round(o.w_in * o.gp_in), n = filled(rows).length, max = wasteMax(s);
  const total = gold + (Number.isNaN(fe) ? 0 : fe) + (Number(st(s).stamp_fee) || 0) * n;
  return { out, loss, pct, gold, n, total, max, over: pct > max, exceeds: out > o.w_in * 1.001 };
}
/** ما يرفضه workorder.receive، برسائل الخادم، وأولها رسائل rvSubmit. null: مقبول. */
export function receiveProblem(s: State, o: Pick<Order, 'w_in' | 'gp_in' | 'status'>, rows: readonly Row[], fee: string): string | null {
  const rs = filled(rows), orgs = activeOrigins(s.orgs, s.wages);
  if (o.status === 'received') return t('workshop_m.25');
  if (!rs.length) return t('workshop_m.26');
  if (rs.some((r) => !r.name.trim())) return t('workshop_m.27');
  if (rs.reduce((a, r) => a + Number(r.w), 0) > o.w_in * 1.001) return t('workshop_m.28');
  if (rs.length > 200) return t('workshop_m.29');
  if (rs.some((r) => Number(r.w) > 1e5)) return t('workshop_m.30');
  if (rs.some((r) => r.origin === SCRAP || !orgs.includes(r.origin))) return t('workshop_m.31');
  if (Number.isNaN(feeOf(fee))) return t('workshop_m.32');
  if (!Number.isSafeInteger(calc(s, o, rows, fee).total)) return t('workshop_m.33');
  return null;
}
export type ReceivePayload = { id: string; items: { id: string; name: string; w: number; k: number; origin: string; stamped: boolean }[]; fee: number };
/** حمولة workorder.receive كما rvSubmit: القطع ذات الوزن وحدها، بعيار الأمر، والأجرة كما كُتبت (عدداً صحيحاً). */
export const receivePayload = (o: Pick<Order, 'id' | 'k'>, rows: readonly Row[], fee: string): ReceivePayload =>
  ({ id: o.id, items: filled(rows).map((r) => ({ id: r.id, name: r.name.trim(), w: Number(r.w), k: o.k, origin: r.origin, stamped: r.stamped })), fee: feeOf(fee) });
/** يستلم الأمر: workorder.receive في الطابور بوصف «استلام» ورقم الأمر، والقطع تظهر في المخزون بعد المزامنة. يرمي برسالة receiveProblem. */
export function receiveOrder(storage: Storage, s: State, o: Order, rows: readonly Row[], fee: string): ReceivePayload {
  const bad = receiveProblem(s, o, rows, fee);
  if (bad) throw new Error(bad);
  const p = receivePayload(o, rows, fee);
  enqueue(storage, 'workorder.receive', p, undefined, t('workshop_m.34') + ' ' + o.no);
  return p;
}
