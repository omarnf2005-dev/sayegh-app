// M3.4.2 (خطة M3.4): الزبون في البيع وشكر واتساب، بلا React، كما custPick وpcuSet وquickSave وwaNum وtpl وfillT وwaSend وwaThanks في
// public/mods1.js. والفرق المقصود عن القديمة: ما يرفضه customer.set وwa.queue في الخادم يُرفض قبل الطابور برسالته (القرار 1).
import { ApiError, enqueue, load, type Api, type State, type Storage, uid, update } from '../client/index.ts';
import { dt, f } from './format.ts';
import { g } from './items.ts';
import { TPL_DEF } from './templates.ts';
import { cur } from './currency.ts';
import { t } from '../i18n/t.ts';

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
  try { const tv = JSON.parse(String(st(s).tpl || '{}')) as Record<string, string>; return tv[k] || TPL_DEF[k] || ''; } catch { return TPL_DEF[k] || ''; }
}
export const fillT = (tv: string, v: Record<string, string>): string => tv.replace(/\{([^}]+)\}/g, (m, k: string) => (v[k] !== undefined ? v[k]! : m));
const money = (s: State, n: number): string => f(n) + ' ' + cur(s);

/** ما يمنع إضافة زبون سريع، برسائل customer.set في الخادم، وإلا null. */
export function quickProblem(s: State, name: string, phone: string): string | null {
  const n = name.trim(), ph = waNum(s, phone);
  if (!n) return t('customers_m.1');
  if (n.length > 80) return t('customers_m.2');
  if (ph && (ph.length < 8 || ph.length > 15)) return t('customers_m.3');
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
  if (!phone) return { ok: false, message: t('customers_m.4') };
  if (phone.length < 8 || phone.length > 15) return { ok: false, message: t('customers_m.5') };
  const id = uid();
  enqueue(storage, 'wa.queue', { id, cust_id: c.id || undefined, phone, text, kind, ref: ref || '' }, undefined, t('customers_m.6') + ' ' + c.name);
  if (s.auth?.user.role === 'owner') {
    enqueue(storage, 'wa.mark', { id, status: 'opened' }, undefined, t('customers_m.7'));
    update(storage, (x) => { x.wa = [{ id, t: Date.now(), cust_id: c.id, phone, text, kind, ref: ref || '', status: 'opened', by: me(s) }, ...(Array.isArray(x.wa) ? x.wa : [])]; });
    return { ok: true, message: t('customers_m.8'), link: waLink(phone, text) };
  }
  return { ok: true, message: t('customers_m.9') + (st(s).manager_wa ? '' : ' ' + t('customers_m.10')) };
}
/** «شكر عبر واتساب» كما waThanks، برقم الفاتورة الذي يعرضه الإيصال وحده، وإلا «(قيد الترقيم)». */
export function waThanks(storage: Storage, s: State, inv: { cust_id?: string | null; total: number; op_id: string }, no: string | null): Sent {
  const c = inv.cust_id ? customerOf(s, inv.cust_id) : undefined;
  if (!c) return { ok: false, message: t('customers_m.11') };
  const text = fillT(tpl(s, 'thanks'), { 'الاسم': c.name, 'المتجر': String(st(s).name || ''), 'الرقم': no || t('customers_m.12'), 'المبلغ': money(s, inv.total) });
  return waSend(storage, s, c, 'thanks', text, 'inv:' + (no || inv.op_id));
}

// ---------- M3.9.0 (خطة M3.9، القرار 2): شاشة الزبائن كما V.cu وcul وcuForm وcuSave وcuWa وwaPrev وcuProfile في public/mods1.js ----------
export type CustRow = Customer & { has_img?: boolean; token?: string };
export type Stat = { n: number; spent: number; last_t: number; pref_origin: string | null; pref_k: number | null; avg_w: number };
export const CST_TTL = 60000, CST_RETRY = 8000;
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const sidOf = (s: State): string => s.auth?.store_id ?? '';
/** الشاشة للمالك والبائع كما NAV في القديمة (القرار 9)، والخادم يقبل القراءة من المحاسب أيضاً. */
export const canSee = (s: State): boolean => s.auth?.user.role === 'owner' || s.auth?.user.role === 'seller' || s.auth?.user.role === 'manager'; // BM.7: ومدير الفرع كالبائع

/** إحصاءات الزبائن من آخر قراءة (cst المشترك، كما D.cst في القديمة). */
export function statsOf(s: State): Record<string, Stat> {
  const c = s.cst as { stats?: unknown } | null | undefined;
  return c && typeof c === 'object' && c.stats && typeof c.stats === 'object' ? (c.stats as Record<string, Stat>) : {};
}
/** هل حان وقت القراءة كما ensure('cst', …, 60000): بلا قراءة، أو بعد 60 ثانية من آخرها. */
export const statsDue = (s: State, now = Date.now()): boolean => !s.cst || now - num(s._t_cst) >= CST_TTL;
/** يقرأ /customers/stats إلى cst كما ensure: مع _t_cst و_n_cst و_e_cst. يعيد null إن نجح أو لم يحن وقته، ورسالة الخادم إن رفض (وتُعاد
 *  المحاولة بعد 8 ثوانٍ)، ويرمي عند انقطاع الشبكة فتبقى آخر قراءة. ولا يكتب إن تغيّر المتجر أثناءها. */
export async function pullStats(storage: Storage, api: Api, force = false, now = Date.now): Promise<string | null> {
  const s0 = load(storage), sid = sidOf(s0);
  if (!sid || !canSee(s0) || (!force && !statsDue(s0, now()))) return null;
  try {
    const r = await api('GET', '/customers/stats');
    if (sidOf(load(storage)) !== sid) return null;
    update(storage, (x) => { x.cst = r.body; x._n_cst = r.next || null; x._t_cst = now(); x._e_cst = ''; });
    return null;
  } catch (e) {
    if (sidOf(load(storage)) === sid) update(storage, (x) => { x._t_cst = now() - CST_TTL + CST_RETRY; if (e instanceof ApiError && !e.net) x._e_cst = e.message; });
    if (e instanceof ApiError && !e.net) return e.message;
    throw e;
  }
}

/** القائمة كما cul: الزبائن النشطون بترتيب التخزين، والبحث في الاسم والرقم بلا حالة أحرف. */
export function customerRows(s: State, q: string): CustRow[] {
  const tv = q.trim().toLowerCase();
  return (activeCustomers(s) as CustRow[]).filter((c) => !tv || (c.name + ' ' + (c.phone || '')).toLowerCase().includes(tv));
}
/** العدد بصيغة العدد العربية: زبون واحد، زبونان، 3 إلى 10 زبائن، وما فوقها زبوناً. */
export function countText(n: number): string {
  if (n === 0) return t('customers_m.13');
  if (n === 1) return t('customers_m.14');
  if (n === 2) return t('customers_m.15');
  return n + (n % 100 >= 3 && n % 100 <= 10 ? ' ' + t('customers_m.16') : ' ' + t('customers_m.17'));
}
export function invCount(n: number): string {
  if (n === 1) return t('customers_m.18');
  if (n === 2) return t('customers_m.19');
  return n + (n % 100 >= 3 && n % 100 <= 10 ? ' ' + t('customers_m.20') : ' ' + t('customers_m.21'));
}
const day0 = (tv: number): number => { const d = new Date(tv); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** آخر زيارة نسبيةً بتاريخ الجهاز (القرار 2): اليوم، أمس، قبل يومين، قبل N أيام، قبل أسبوع، قبل أسبوعين، قبل شهر، ثم التاريخ. */
export function ago(tv: number, now = Date.now()): string {
  const d = Math.round((day0(now) - day0(tv)) / 864e5);
  if (d <= 0) return t('customers_m.22');
  if (d === 1) return t('customers_m.23');
  if (d === 2) return t('customers_m.24');
  if (d <= 6) return t('customers_m.25') + ' ' + d + ' ' + t('customers_m.26');
  if (d <= 13) return t('customers_m.27');
  if (d <= 20) return t('customers_m.28');
  if (d <= 29) return t('customers_m.29');
  if (d <= 59) return t('customers_m.30');
  return dt(tv);
}
/** سطر الزبون في القائمة: آخر زيارة وعدد الفواتير، أو «لا مشتريات مسجَّلة» كما cul. */
export const subLine = (st: Stat | undefined, now = Date.now()): string => (st ? t('customers_m.31') + ' ' + ago(st.last_t, now) + ' · ' + invCount(st.n) : t('customers_m.32'));
/** «تفضّل»: العيار والمنشأ المفضّلان كما يعيدهما الخادم (لا صنف للقطعة، القرار 2). */
export const prefText = (st: Stat | null | undefined): string => (st && (st.pref_k || st.pref_origin) ? [st.pref_k ? t('customers_m.33') + ' ' + st.pref_k : '', st.pref_origin || ''].filter(Boolean).join(' · ') : '—');
export const spentText = (s: State, st: Stat | null | undefined): string => (st ? money(s, st.spent) : '—');

export type CuForm = { name: string; phone: string; id_no: string; notes: string };
export const NAME_MAX = 80, ID_MAX = 40, NOTES_MAX = 300, IMG_MAX = 250000, IMG_SIDE = 900, IMG_Q = 0.6;
export const cuForm = (c?: CustRow): CuForm => ({ name: c?.name ?? '', phone: c?.phone ?? '', id_no: c?.id_no ?? '', notes: c?.notes ?? '' });
/** ما يرفضه cuSave والخادم (customer.set) قبل الطابور وبرسالة الخادم، وإلا null. */
export function cuProblem(s: State, fm: CuForm, img: string | null): string | null {
  const n = fm.name.trim(), ph = waNum(s, fm.phone);
  if (!n || n.length > NAME_MAX) return t('customers_m.2');
  if (fm.phone.trim() && (ph.length < 8 || ph.length > 15)) return t('customers_m.3');
  if (img && (!img.startsWith('data:image/') || img.length > IMG_MAX)) return t('customers_m.34');
  return null;
}
/** يحفظ الزبون كما cuSave: customer.set بالاسم والرقم بمفتاح الدولة ورقم الهوية والملاحظات (وصورة الهوية إن اختيرت)، والسطر المحلي
 *  مكان القديم (فيبقى رمز البوابة) أو في أول القائمة. ويرمي برسالة الخادم إن منعه شيء. */
export function saveCustomer(storage: Storage, s: State, fm: CuForm, editId: string | null, img: string | null): CustRow {
  const bad = cuProblem(s, fm, img);
  if (bad) throw new Error(bad);
  const ex = editId ? (customerOf(s, editId) as CustRow | undefined) : undefined;
  const name = fm.name.trim(), phone = waNum(s, fm.phone), id = ex ? ex.id : uid();
  const p: Record<string, unknown> = { id, name, phone, id_no: fm.id_no.trim(), notes: fm.notes.trim() };
  if (img) p.id_image = img;
  enqueue(storage, 'customer.set', p, undefined, name + (phone ? ' ' + t('customers_m.35') + ' ' + phone : ''));
  const row: CustRow = { id, name, phone, id_no: String(p.id_no), notes: String(p.notes), active: true, has_img: !!img || !!ex?.has_img };
  update(storage, (x) => {
    const cu = (Array.isArray(x.cu) ? x.cu : []) as CustRow[], i = cu.findIndex((c) => c.id === id);
    if (i >= 0) cu[i] = { ...cu[i]!, ...row }; else cu.unshift(row);
    x.cu = cu;
  });
  return row;
}

export type ProfileInv = { no: string; type: string; t: number; total: number; lines: { item?: { name?: string; w?: number }; total?: number }[] };
export type Profile = { customer: CustRow; stats: Stat | null; invoices: ProfileInv[]; amanat: unknown[] };
export const profileUrl = (id: string): string => '/customers/profile?id=' + encodeURIComponent(id);
/** الخادم يعيد آخر 30 فاتورة للزبون (PERF-6، حدّ ثابت). */
export const INV_LIMIT = 30;
/** القطع ووزنها في سطر الفاتورة: الأسماء كما cuProfile، ومجموع الوزن. */
export function invItems(inv: ProfileInv): string {
  const ls = Array.isArray(inv.lines) ? inv.lines : [], names = ls.map((l) => String(l.item?.name ?? '')).filter(Boolean).join('، ');
  const w = ls.reduce((x, l) => x + num(l.item?.w), 0);
  return [names, w ? g(w) + ' ' + t('customers_m.36') : ''].filter(Boolean).join(' · ') || '—';
}
export const portalLink = (origin: string, token: string): string => origin + '/c/' + token;

/** أنواع الرسالة كما cuWa: الشكر والعرض والحرّة، وتذكيرات الأمانة لزبون له أمانة. */
export function waKinds(s: State, id: string): string[] {
  const am = (Array.isArray(s.am) ? s.am : []) as { cust_id?: string }[];
  return ['thanks', 'offer', 'custom', ...(am.some((a) => a.cust_id === id) ? ['amanat_before', 'amanat_due', 'amanat_late'] : [])];
}
/** النص المقترح كما waPrev: القالب بالاسم والمتجر، وقطعة أول أمانة للزبون وموعدها، والباقي فارغ. */
export function waText(s: State, c: Customer, kind: string): string {
  const am = ((Array.isArray(s.am) ? s.am : []) as { cust_id?: string; item_id?: string; due?: string }[]).filter((a) => a.cust_id === c.id), a = am[0];
  const it = a ? ((Array.isArray(s.items) ? s.items : []) as { id?: string; name?: string }[]).find((i) => i.id === a.item_id) : undefined;
  return fillT(tpl(s, kind), { 'الاسم': c.name, 'المتجر': String(st(s).name || ''), 'القطعة': it?.name || '', 'التاريخ': a?.due || '', 'الرقم': '', 'المبلغ': '', 'النص': '' });
}
