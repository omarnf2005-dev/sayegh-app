// M3.9.3 (خطة M3.9، القرار 5): «المراجعة» بلا React، كما V.rv وresolveCf وmoreCf في public/core.js. المرفوضة والمتعارضة (rej) وسجل
// المزامنة (sl) في التخزين المشترك، فـ «تمت المراجعة» تحذفها من المشترك وتختفي في الواجهتين. وتعارضات الخادم المفتوحة (cf و_n_cf) للمالك.
import { ApiError, label, load, pullState, update, type Api, type State, type Storage } from '../client/index.ts';
import { t } from '../i18n/t.ts';
import type { RejInv } from '../client/index.ts';

export type Rej = { t: number; type: string; status: string; msg?: string; key?: string; vars?: Readonly<Record<string, string | number>>; inv?: RejInv };
export type Sl = { t: number; type: string; status: string; msg?: string; key?: string; vars?: Readonly<Record<string, string | number>> };
export type Cf = { id: number; op_id?: string; reason: string; op: { type?: string; no?: string; receipt?: number; server?: number }; t: number; status?: string };
export const SL_SHOWN = 25;
/** للمالك والبائع كما NAV في القديمة (القرار 9)، ومدير الفرع (BM.7). */
export const canSee = (s: State): boolean => ['owner', 'seller', 'manager'].includes(s.auth?.user.role || '');
/** تعارضات الخادم للمالك، ولمدير الفرع تعارضات فرعه (BM.4b). */
export const seesCf = (s: State): boolean => s.auth?.user.role === 'owner' || s.auth?.user.role === 'manager';
export const rejOf = (s: State): Rej[] => (Array.isArray(s.rej) ? (s.rej as Rej[]) : []);
export const slOf = (s: State): Sl[] => (Array.isArray(s.sl) ? (s.sl as Sl[]) : []).slice(0, SL_SHOWN);
export const cfOf = (s: State): Cf[] => (seesCf(s) && Array.isArray(s.cf) ? (s.cf as Cf[]) : []);
export const rejTag = (r: { status: string }): string => (r.status === 'conflict' ? t('review_m.1') : t('review_m.2'));
export const slTag = (r: { status: string }): string => (r.status === 'applied' ? t('review_m.3') : r.status === 'conflict' ? t('review_m.1') : t('review_m.4'));
/** نوع العملية في التعارض بالعربية (القديمة تعرض الرمز الإنجليزي كما هو). */
export const cfType = (c: Cf): string => label(String(c.op?.type || ''));
/** H2: بيع حُفظ بمبلغ الإيصال وأسعار الخادم في وقت البيع تعطي غيره: سطر بالفاتورة والمبلغين. وغيره كما كان: النوع والسبب. */
export const cfText = (c: Cf, fmt: (n: number) => string): string =>
  c.reason === 'PRICE_DIFF' ? t('review_m.7', { no: String(c.op?.no || ''), a: fmt(Number(c.op?.receipt) || 0), b: fmt(Number(c.op?.server) || 0) }) : cfType(c) + ' · ' + c.reason;

const same = (a: Rej, b: Rej) => a.t === b.t && a.type === b.type && a.status === b.status && (a.msg || '') === (b.msg || '');
/** «تمت المراجعة» كما D.rej.splice(i,1): يحذف هذا السطر وحده من المشترك. موضعه i إن بقي فيه السطر نفسه، وإلا أول سطر بقيمه، لأن
 *  تبويباً آخر قد يكون أضاف سطراً قبله أو حذف سطراً. */
export function reviewed(storage: Storage, r: Rej, at = -1): void {
  update(storage, (x) => { const a = rejOf(x), i = at >= 0 && a[at] && same(a[at], r) ? at : a.findIndex((y) => same(y, r)); if (i >= 0) { a.splice(i, 1); x.rej = a; } });
}
/** «تمت المعالجة» كما resolveCf: POST /conflicts/resolve ثم القراءة من جديد. يعيد رسالة الخطأ أو null. */
export async function resolve(storage: Storage, api: Api, id: number): Promise<string | null> {
  try { await api('POST', '/conflicts/resolve', { id, note: t('review_m.5') }); await pullState(storage, api); return null; }
  catch (e) { return e instanceof ApiError && !e.net ? e.message : t('review_m.6'); }
}
/** «عرض المزيد» كما moreCf: الصفحة التالية من /conflicts بعد _n_cf، ولا يكتب إن تغيّر المتجر أثناءها. */
export async function moreCf(storage: Storage, api: Api): Promise<string | null> {
  const s0 = load(storage), sid = s0.auth?.store_id, next = s0._n_cf;
  if (!next) return null;
  try {
    const r = await api('GET', '/conflicts?after=' + encodeURIComponent(String(next)));
    update(storage, (x) => { if (x.auth?.store_id !== sid) return; x.cf = [...(Array.isArray(x.cf) ? (x.cf as Cf[]) : []), ...((r.body.rows as Cf[]) || [])]; x._n_cf = r.next || null; });
    return null;
  } catch (e) { return e instanceof ApiError && !e.net ? e.message : t('review_m.6'); }
}
