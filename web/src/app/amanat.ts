// M3.5.0 (docs/migration-plan.md «M3.5: PR plan»، القرارات 1 إلى 5): أساس الأمانات بلا واجهة. المجموعات الثلاث على التصميم المعتمد
// (متأخرة ثم مستحقة اليوم ثم القادمة) بتاريخ الجهاز كما dueAmanat وamStage في home.ts، ومجموعها ووزنها. والاستلام كما amAdd في
// public/core.js: الحمولة والوصف والإضافة المحلية نفسها، والرفض قبل الطابور لما يرفضه الخادم (amanah.add في lib/domain/ops.ts)
// برسالته، والأسباب الأربعة كما الخادم. والتسليم كما amRet: amanah.return بالوصف نفسه، والأمانة وقطعتها تخرجان من العرض فوراً.
import { enqueue, uid, update, withQueued, withQueuedAm, type State, type Storage } from '../client/index.ts';
import { ymd } from './format.ts';
import { g } from './items.ts';
import { amStage, days } from './home.ts';
import { customerOf, fillT, tpl, waNum, waSend, type Customer, type Sent } from './customers.ts';
import { t } from '../i18n/t.ts';

export const REASONS = ['فحص', 'إصلاح', 'ضمان', 'أخرى'] as const;
export const SIG_MAX = 150000;
export const DEFAULT_DAYS = 7;

const day0 = (d: string) => new Date(d + 'T00:00:00').getTime();

export type Amanah = { item_id: string; customer: string; phone: string; reason: string; due: string; cust_id: string | null; has_sig: boolean; t: number; name: string; w: number; k: number; days: number };
export type Groups = { late: Amanah[]; today: Amanah[]; later: Amanah[]; n: number; w: number };

/** الأمانات لدى المتجر بقطعها، في المجموعات الثلاث بترتيب الاستحقاق، و days فرق الاستحقاق عن اليوم بالأيام (سالب: متأخرة). */
export function groups(s: State, now = Date.now()): Groups {
  const tv = ymd(now), items = Array.isArray(s.items) ? (s.items as Record<string, unknown>[]) : [];
  const am = (Array.isArray(s.am) ? s.am : []) as Record<string, unknown>[];
  const all: Amanah[] = am.map((a) => {
    const it = items.find((i) => i.id === a.item_id) || {}, due = String(a.due ?? '');
    return {
      item_id: String(a.item_id), customer: String(a.customer ?? ''), phone: String(a.phone ?? ''), reason: String(a.reason ?? ''), due,
      cust_id: a.cust_id ? String(a.cust_id) : null, has_sig: !!a.has_sig, t: Number(a.t) || 0,
      name: String(it.name ?? ''), w: Number(it.w) || 0, k: Number(it.k) || 0, days: Math.round((day0(due) - day0(tv)) / 864e5),
    };
  }).sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0));
  return {
    late: all.filter((a) => a.due < tv), today: all.filter((a) => a.due === tv), later: all.filter((a) => a.due > tv),
    n: all.length, w: all.reduce((x, a) => x + a.w, 0),
  };
}

export type Form = { cust_id?: string; customer: string; phone: string; name: string; w: string; k: number; reason: string; due: string; signature?: string | null };
export const emptyForm = (now = Date.now()): Form => ({ customer: '', phone: '', name: t('amanat_m.1'), w: '', k: 21, reason: 'فحص', due: ymd(now + DEFAULT_DAYS * 864e5), signature: null });

/** ما يرفضه الخادم في amanah.add، قبل الطابور وبرسالته؛ وأولها رسالة amAdd في القديمة. null: مقبول. */
export function formProblem(f: Form): string | null {
  const cu = f.customer.trim(), w = f.w.trim() === '' ? NaN : Number(f.w);
  if (!cu || !(w > 0) || !f.due) return t('amanat_m.2');
  if (cu.length > 80) return t('amanat_m.3');
  if (w > 100000) return t('amanat_m.4');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.due)) return t('amanat_m.5');
  if (!(REASONS as readonly string[]).includes(f.reason)) return t('amanat_m.6');
  if (f.signature && (!f.signature.startsWith('data:image/') || f.signature.length > SIG_MAX)) return t('amanat_m.7');
  return null;
}

export type Payload = { item_id: string; cust_id?: string; customer: string; phone: string; name: string; w: number; k: number; reason: string; due: string; signature?: string };
/** حمولة amanah.add كما amAdd: المعرّف الجديد، والزبون المحفوظ إن اختير، والاسم والهاتف بلا مسافات زائدة، و«أمانة» لوصف فارغ. */
export function payload(f: Form, id = uid()): Payload {
  const p: Payload = { item_id: id, ...(f.cust_id ? { cust_id: f.cust_id } : {}), customer: f.customer.trim(), phone: f.phone.trim(), name: f.name.trim() || 'أمانة', w: Number(f.w), k: f.k, reason: f.reason, due: f.due };
  if (f.signature) p.signature = f.signature;
  return p;
}
export const detail = (p: Payload): string => t('amanat_m.8', { customer: p.customer, v1: g(p.w), k: p.k, reason: p.reason, due: p.due });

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

// M3.5.1: ما تعرضه شاشة الأمانات وتذكيرها، بلا React.
const MONTHS = [t('amanat_m.9'), t('amanat_m.10'), t('amanat_m.11'), t('amanat_m.12'), t('amanat_m.13'), t('amanat_m.14'), t('amanat_m.15'), t('amanat_m.16'), t('amanat_m.17'), t('amanat_m.18'), t('amanat_m.19'), t('amanat_m.20')];
/** تاريخ الاستحقاق كما في التصميم المعتمد («21 كانون الأول»)، وبالسنة حين لا يكون في سنة اليوم. والتاريخ بغير شكله يُعرض كما هو. */
export function arDate(due: string, now = Date.now()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due);
  if (!m || +m[2]! < 1 || +m[2]! > 12) return due;
  return +m[3]! + ' ' + MONTHS[+m[2]! - 1] + (+m[1]! === new Date(now).getFullYear() ? '' : ' ' + m[1]);
}
/** سطر الاستحقاق: المتأخرة «كان مستحقاً …»، ومستحقة اليوم بلا تاريخ (وسمها «اليوم»)، والقادمة بتاريخها. */
export const dueLine = (a: Amanah, now = Date.now()): string => (a.days < 0 ? t('amanat_m.21') + ' ' + arDate(a.due, now) : a.days === 0 ? '' : arDate(a.due, now));
/** وسم المتأخرة («متأخرة يومين») ومستحقة اليوم («اليوم»)، والقادمة بلا وسم. */
export const lateTag = (a: Amanah): string => (a.days < 0 ? t('amanat_m.22') + ' ' + days(-a.days) : a.days === 0 ? t('amanat_m.23') : '');

/** «تذكير واتساب» كما amWa في mods1.js: الزبون المحفوظ إن رُبط وإلا الاسم والهاتف في الأمانة، ومرحلة amStage (وإلا «قبل الاستحقاق»)
 *  وقالبها، والمرجع am:<القطعة>:<المرحلة>، ثم waSend نفسه الذي يرسل «شكر عبر واتساب». */
export function remind(storage: Storage, s: State, a: Amanah, now = Date.now()): Sent {
  const c: Customer = (a.cust_id && customerOf(s, a.cust_id)) || { id: '', name: a.customer, phone: a.phone };
  if (!waNum(s, c.phone)) return { ok: false, message: t('amanat_m.24') };
  const kind = amStage(a.due, now) || 'amanat_before', st = (s.st && typeof s.st === 'object' ? s.st : {}) as Record<string, unknown>;
  const text = fillT(tpl(s, kind), { 'الاسم': c.name, 'المتجر': String(st.name || ''), 'القطعة': a.name || t('amanat_m.25'), 'التاريخ': a.due });
  return waSend(storage, s, c, kind, text, 'am:' + a.item_id + ':' + kind);
}
