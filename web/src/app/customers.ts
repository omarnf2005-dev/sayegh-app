// M3.4.2 (خطة M3.4): الزبون في البيع وشكر واتساب، بلا React، كما custPick وpcuSet وquickSave وwaNum وtpl وfillT وwaSend وwaThanks في
// public/mods1.js. والفرق المقصود عن القديمة: ما يرفضه customer.set وwa.queue في الخادم يُرفض قبل الطابور برسالته (القرار 1).
import { enqueue, type State, type Storage, uid, update } from '../client/index.ts';
import { f } from './format.ts';
import { TPL_DEF } from './templates.ts';

export type Customer = { id: string; name: string; phone?: string; id_no?: string; notes?: string; active?: boolean };
type Obj = Record<string, unknown>;
const st = (s: State): Obj => (s.st && typeof s.st === 'object' ? (s.st as Obj) : {});
const me = (s: State): string => (s.auth ? s.auth.user.name : '');

/** زبائن المتجر النشطون لخيارات custPick. والخادم يعيد active عدداً (0 أو 1)، فـ c.active!==false في القديمة يعرض المعطّل أيضاً؛ هنا
 *  لا يُعرض (0 أو false)، والزبون المحلي الجديد true. */
export const activeCustomers = (s: State): Customer[] => (Array.isArray(s.cu) ? (s.cu as Customer[]) : []).filter((c) => c.active !== false && (c.active as unknown) !== 0);
export const customerOf = (s: State, id: string): Customer | undefined => (Array.isArray(s.cu) ? (s.cu as Customer[]) : []).find((c) => c.id === id);

/** رقم واتساب بمفتاح الدولة كما waNum: الأرقام وحدها، وبلا 00، وصفر البداية مفتاح الدولة، والقصير بلا مفتاح يُسبق به. */
export function waNum(s: State, p: unknown): string {
  let d = String(p || '').replace(/\D/g, '');
  if (!d) return '';
  d = d.replace(/^00/, '');
  const dc = String(st(s).dial_code || '964');
  if (d.startsWith('0')) d = dc + d.slice(1); else if (!d.startsWith(dc) && d.length <= 10) d = dc + d;
  return d;
}
export const waLink = (phone: string, text: string): string => 'https://wa.me/' + phone + '?text=' + encodeURIComponent(text);
/** قالب الرسالة كما tpl: ما في إعداد المتجر (نص JSON) وإلا الافتراضي. */
export function tpl(s: State, k: string): string {
  try { const t = JSON.parse(String(st(s).tpl || '{}')) as Record<string, string>; return t[k] || TPL_DEF[k] || ''; } catch { return TPL_DEF[k] || ''; }
}
export const fillT = (t: string, v: Record<string, string>): string => t.replace(/\{([^}]+)\}/g, (m, k: string) => (v[k] !== undefined ? v[k]! : m));
const money = (s: State, n: number): string => f(n) + ' ' + String(st(s).currency || 'د.ع');

/** ما يمنع إضافة زبون سريع، برسائل customer.set في الخادم، وإلا null. */
export function quickProblem(s: State, name: string, phone: string): string | null {
  const n = name.trim(), ph = waNum(s, phone);
  if (!n) return 'الاسم مطلوب';
  if (n.length > 80) return 'اسم الزبون مطلوب';
  if (ph && (ph.length < 8 || ph.length > 15)) return 'رقم واتساب غير صالح (8 إلى 15 رقماً مع مفتاح الدولة)';
  return null;
}
/** زبون جديد كما quickSave: customer.set في الطابور بالاسم والرقم، وإضافته محلياً في أول القائمة. ويرمي إن منعه شيء. */
export function quickCustomer(storage: Storage, s: State, name: string, phone: string): Customer {
  const bad = quickProblem(s, name, phone);
  if (bad) throw new Error(bad);
  const n = name.trim(), ph = waNum(s, phone), id = uid();
  enqueue(storage, 'customer.set', { id, name: n, phone: ph }, undefined, n);
  const c: Customer = { id, name: n, phone: ph, id_no: '', notes: '', active: true };
  update(storage, (x) => { x.cu = [c, ...(Array.isArray(x.cu) ? x.cu : [])]; });
  return c;
}

export type Sent = { ok: boolean; message: string; link?: string };
/** waSend: wa.queue في الطابور، وللمالك wa.mark «فُتح» ورسالة محلية ورابط واتساب يُفتح، ولغيره الرسالة في قائمة المالك. */
export function waSend(storage: Storage, s: State, c: Customer, kind: string, text: string, ref: string): Sent {
  const phone = waNum(s, c.phone);
  if (!phone) return { ok: false, message: 'لا يوجد رقم واتساب لهذا الزبون — أضفه من تبويب الزبائن' };
  if (phone.length < 8 || phone.length > 15) return { ok: false, message: 'رقم واتساب غير صالح' };
  const id = uid();
  enqueue(storage, 'wa.queue', { id, cust_id: c.id || undefined, phone, text, kind, ref: ref || '' }, undefined, 'واتساب → ' + c.name);
  if (s.auth?.user.role === 'owner') {
    enqueue(storage, 'wa.mark', { id, status: 'opened' }, undefined, 'فُتح واتساب');
    update(storage, (x) => { x.wa = [{ id, t: Date.now(), cust_id: c.id, phone, text, kind, ref: ref || '', status: 'opened', by: me(s) }, ...(Array.isArray(x.wa) ? x.wa : [])]; });
    return { ok: true, message: 'فُتح واتساب والرسالة جاهزة — اضغط «إرسال» هناك، ثم «تم الإرسال» هنا', link: waLink(phone, text) };
  }
  return { ok: true, message: 'جُهّزت الرسالة في قائمة المدير ليفتحها على واتساب' + (st(s).manager_wa ? '' : ' (لم يُضبط رقم المدير بعد)') };
}
/** «شكر عبر واتساب» كما waThanks، برقم الفاتورة الذي يعرضه الإيصال وحده، وإلا «(قيد الترقيم)». */
export function waThanks(storage: Storage, s: State, inv: { cust_id?: string | null; total: number; op_id: string }, no: string | null): Sent {
  const c = inv.cust_id ? customerOf(s, inv.cust_id) : undefined;
  if (!c) return { ok: false, message: 'الزبون غير موجود' };
  const text = fillT(tpl(s, 'thanks'), { 'الاسم': c.name, 'المتجر': String(st(s).name || ''), 'الرقم': no || '(قيد الترقيم)', 'المبلغ': money(s, inv.total) });
  return waSend(storage, s, c, 'thanks', text, 'inv:' + (no || inv.op_id));
}
