// M3.5.0 (docs/migration-plan.md «M3.5: PR plan»، القرارات 1 إلى 5): أساس الأمانات بلا واجهة. المجموعات الثلاث على التصميم المعتمد
// (متأخرة ثم مستحقة اليوم ثم القادمة) بتاريخ الجهاز كما dueAmanat وamStage في home.ts، ومجموعها ووزنها. والاستلام كما amAdd في
// public/core.js: الحمولة والوصف والإضافة المحلية نفسها، والرفض قبل الطابور لما يرفضه الخادم (amanah.add في lib/domain/ops.ts)
// برسالته، والأسباب الأربعة كما الخادم. والتسليم كما amRet: amanah.return بالوصف نفسه، والأمانة وقطعتها تخرجان من العرض فوراً.
import { enqueue, uid, update, withQueued, withQueuedAm, type State, type Storage } from '../client/index.ts';
import { ymd } from './format.ts';
import { g } from './items.ts';

export const REASONS = ['فحص', 'إصلاح', 'ضمان', 'أخرى'] as const;
export const SIG_MAX = 150000;
export const DEFAULT_DAYS = 7;

const day0 = (d: string) => new Date(d + 'T00:00:00').getTime();

export type Amanah = { item_id: string; customer: string; phone: string; reason: string; due: string; cust_id: string | null; has_sig: boolean; t: number; name: string; w: number; k: number; days: number };
export type Groups = { late: Amanah[]; today: Amanah[]; later: Amanah[]; n: number; w: number };

/** الأمانات لدى المتجر بقطعها، في المجموعات الثلاث بترتيب الاستحقاق، و days فرق الاستحقاق عن اليوم بالأيام (سالب: متأخرة). */
export function groups(s: State, now = Date.now()): Groups {
  const t = ymd(now), items = Array.isArray(s.items) ? (s.items as Record<string, unknown>[]) : [];
  const am = (Array.isArray(s.am) ? s.am : []) as Record<string, unknown>[];
  const all: Amanah[] = am.map((a) => {
    const it = items.find((i) => i.id === a.item_id) || {}, due = String(a.due ?? '');
    return {
      item_id: String(a.item_id), customer: String(a.customer ?? ''), phone: String(a.phone ?? ''), reason: String(a.reason ?? ''), due,
      cust_id: a.cust_id ? String(a.cust_id) : null, has_sig: !!a.has_sig, t: Number(a.t) || 0,
      name: String(it.name ?? ''), w: Number(it.w) || 0, k: Number(it.k) || 0, days: Math.round((day0(due) - day0(t)) / 864e5),
    };
  }).sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0));
  return {
    late: all.filter((a) => a.due < t), today: all.filter((a) => a.due === t), later: all.filter((a) => a.due > t),
    n: all.length, w: all.reduce((x, a) => x + a.w, 0),
  };
}

export type Form = { cust_id?: string; customer: string; phone: string; name: string; w: string; k: number; reason: string; due: string; signature?: string | null };
export const emptyForm = (now = Date.now()): Form => ({ customer: '', phone: '', name: 'خاتم', w: '', k: 21, reason: 'فحص', due: ymd(now + DEFAULT_DAYS * 864e5), signature: null });

/** ما يرفضه الخادم في amanah.add، قبل الطابور وبرسالته؛ وأولها رسالة amAdd في القديمة. null: مقبول. */
export function formProblem(f: Form): string | null {
  const cu = f.customer.trim(), w = f.w.trim() === '' ? NaN : Number(f.w);
  if (!cu || !(w > 0) || !f.due) return 'أكمل اسم الزبون والوزن وتاريخ الاستحقاق';
  if (cu.length > 80) return 'اسم الزبون مطلوب';
  if (w > 100000) return 'الوزن غير صالح';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.due)) return 'تاريخ الاستحقاق مطلوب';
  if (!(REASONS as readonly string[]).includes(f.reason)) return 'سبب الأمانة غير صالح';
  if (f.signature && (!f.signature.startsWith('data:image/') || f.signature.length > SIG_MAX)) return 'التوقيع غير صالح';
  return null;
}

export type Payload = { item_id: string; cust_id?: string; customer: string; phone: string; name: string; w: number; k: number; reason: string; due: string; signature?: string };
/** حمولة amanah.add كما amAdd: المعرّف الجديد، والزبون المحفوظ إن اختير، والاسم والهاتف بلا مسافات زائدة، و«أمانة» لوصف فارغ. */
export function payload(f: Form, id = uid()): Payload {
  const p: Payload = { item_id: id, ...(f.cust_id ? { cust_id: f.cust_id } : {}), customer: f.customer.trim(), phone: f.phone.trim(), name: f.name.trim() || 'أمانة', w: Number(f.w), k: f.k, reason: f.reason, due: f.due };
  if (f.signature) p.signature = f.signature;
  return p;
}
export const detail = (p: Payload): string => `${p.customer} · ${g(p.w)}غ عيار ${p.k} · ${p.reason} · استحقاق ${p.due}`;

/** يستلم الأمانة: amanah.add في الطابور، والعرض المحلي بـ withQueued وwithQueuedAm نفسيهما. يرمي برسالة formProblem. */
export function addAmanah(storage: Storage, f: Form): Payload {
  const bad = formProblem(f);
  if (bad) throw new Error(bad);
  const p = payload(f), op = enqueue(storage, 'amanah.add', p, undefined, detail(p));
  update(storage, (x) => { x.items = withQueued(x.items, [op]); x.am = withQueuedAm(x.am, [op]); });
  return p;
}

/** يسلّم الأمانة للزبون: amanah.return بوصف amRet (اسم الزبون)، وتخرج الأمانة وقطعتها من العرض. */
export function returnAmanah(storage: Storage, a: { item_id: string; customer: string }): void {
  const op = enqueue(storage, 'amanah.return', { item_id: a.item_id }, undefined, a.customer);
  update(storage, (x) => { x.items = withQueued(x.items, [op]); x.am = withQueuedAm(x.am, [op]); });
}
