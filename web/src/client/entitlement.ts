// P3-U.1 (docs/migration-plan.md «P3-U: PR plan»): تصريح الاشتراك على الجهاز. يُحفظ الرمز الموقَّع الذي يعيده /state لكل متجر في مفتاح
// خاص (ENT_KEY)، لا في dhahab_client_v1، فلا يتغيّر شكل التخزين المشترك الذي يحرسه test-pg/client-compat.test.js.
// والوقت الفعّال لا يرجع: أكبر ساعة الجهاز، وأكبر وقت رآه الجهاز (يُحفظ)، ووقت الخادم في آخر تصريح مع ما مضى منذ وصوله. فإرجاع ساعة
// الجهاز لا يمدّد الوصول. ووصول تصريح جديد من الخادم يعيد «أكبر وقت رآه» إلى وقت الخادم، لأن الخادم المرجع الوحيد للوقت، فساعة قُدّمت
// خطأً ثم أُصلحت لا تُبقي الجهاز في المستقبل.
// والحالة دون اتصال من حقول التصريح بقاعدة computeStatus في lib/domain/billing.ts نفسها، ولا تستورده الواجهة (حارس web-imports)،
// ويثبت test-pg/subscription-web.test.js أنها تطابقه في كل حالة وعند كل حد. ومتصلاً يحكم الخادم وحده. والكتابة كما guardOp: مسموحة
// ما دام الاشتراك يسمح بها، أو حتى خمس دقائق بعد بدء القراءة فقط.
// والتصريح بعد valid_until لا يمنع الكتابة هنا (لا يُضعَف العمل دون اتصال)، ويُعرف بـ stale فيقول الشريط متى آخر تحقق.
import type { Storage } from './store.ts';
import { ApiError } from './api.ts';

export const ENT_KEY = 'dhahab_ent_v1';
const DAY = 864e5, MIN = 6e4;

/** حقول التصريح التي يحتاجها الجهاز، كما يعيدها billing.entitlement. */
export type Ent = {
  store_id: string; status: string; kind: string; can_write: boolean; readonly_since: number | null; access_ends_at: number | null;
  days_left: number | null; plan: { id: string; code: string; name: string } | null; features: Record<string, boolean>;
  limits: { max_branches: number; max_users: number }; period: string | null; trial_ends_at: number | null; period_start: number | null;
  period_end: number | null; grace_ends_at: number | null; cancel_at_period_end: unknown; suspended: unknown;
  pending: { plan_id: string; period: string } | null; server_time: number; valid_until: number; token?: string;
};
export type Saved = { stores: Record<string, { ent: Ent; got: number }>; seen: number };
export type Status = { status: string; can_write: boolean; readonly_since: number | null; access_ends_at: number | null; days_left: number | null };

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function readSaved(storage: Storage): Saved {
  let v: unknown = null;
  try { v = JSON.parse(storage.getItem(ENT_KEY) ?? 'null'); } catch { v = null; }
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Saved>;
  return { stores: o.stores && typeof o.stores === 'object' ? o.stores : {}, seen: num(o.seen) ? o.seen : 0 };
}
function write(storage: Storage, s: Saved): void {
  try { storage.setItem(ENT_KEY, JSON.stringify(s)); } catch { /* التخزين ممتلئ أو ممنوع: يبقى ما في الذاكرة */ }
}

/** يحفظ تصريحاً وصل من الخادم، ويعيد true. وما ليس تصريحاً (بلا متجر أو بلا وقت الخادم) لا يُكتب. */
export function saveEntitlement(storage: Storage, ent: unknown, localNow: number = Date.now()): boolean {
  const e = ent as Partial<Ent> | null;
  if (!e || typeof e !== 'object' || typeof e.store_id !== 'string' || !e.store_id || !num(e.server_time) || !num(e.valid_until)) return false;
  const s = readSaved(storage);
  s.stores[e.store_id] = { ent: e as Ent, got: localNow };
  s.seen = e.server_time; // الخادم المرجع: يُعاد أكبر وقت رآه الجهاز إلى وقته
  write(storage, s);
  return true;
}

export const entOf = (s: Saved, store: string): Ent | null => (store && s.stores[store] ? s.stores[store].ent : null);

/** الوقت الفعّال بلا كتابة: لا يقلّ عن أكبر وقت رآه الجهاز، ولا عن وقت الخادم في تصريح المتجر مع ما مضى منذ وصوله. */
export function effectiveNow(s: Saved, store: string, localNow: number): number {
  let t = Math.max(localNow, s.seen);
  const x = store ? s.stores[store] : undefined;
  if (x && num(x.ent.server_time) && num(x.got)) t = Math.max(t, x.ent.server_time + Math.max(0, localNow - x.got));
  return t;
}

/** الوقت الفعّال، ويحفظه أكبرَ وقت رآه الجهاز، فإرجاع الساعة بعد إعادة التحميل لا يمدّد الوصول أيضاً. */
export function clockNow(storage: Storage, store: string, localNow: number = Date.now()): number {
  const s = readSaved(storage), t = effectiveNow(s, store, localNow);
  if (t > s.seen) { s.seen = t; write(storage, s); }
  return t;
}

/** computeStatus في billing.ts من حقول التصريح. وبعد انتهاء الوصول «منتهٍ» إن قالها الخادم، وإلا «للقراءة فقط»، لأن مدة الاحتفاظ
 *  ليست في التصريح، والحالتان لا كتابة فيهما. */
export function offlineStatus(e: Ent, now: number): Status {
  const left = (end: number) => Math.max(0, Math.ceil((end - now) / DAY));
  const lapsed = (since: number): Status => ({ status: e.status === 'expired' ? 'expired' : 'readonly', can_write: false, readonly_since: since, access_ends_at: since, days_left: 0 });
  // الموقوف: computeStatus يضع readonly_since = suspended_at || now، وsetSuspended يكتب suspended_at دائماً، فالتصريح الحقيقي للموقوف
  // حالته 'suspended' ومعه وقت الإيقاف. وتصريح موقوف بلا وقت (لا يصدر من الخادم) يُحسب من وقت إصداره لا من الآن، فلا تبقى مهلة
  // الدقائق الخمس مفتوحة كلما تقدّم الوقت (مراجعة المنسّق على #342: فشل مغلق).
  if (e.suspended) return { status: 'suspended', can_write: false, readonly_since: e.readonly_since != null ? e.readonly_since : e.server_time, access_ends_at: null, days_left: 0 };
  if (e.kind === 'partner') return { status: 'active', can_write: true, readonly_since: null, access_ends_at: null, days_left: null };
  if (e.kind === 'trial') return now < Number(e.trial_ends_at) ? { status: 'trial', can_write: true, readonly_since: null, access_ends_at: Number(e.trial_ends_at), days_left: left(Number(e.trial_ends_at)) } : lapsed(Number(e.trial_ends_at));
  const pe = Number(e.period_end), ge = Number(e.grace_ends_at);
  if (now < pe) return { status: e.cancel_at_period_end ? 'cancelled_pending' : 'active', can_write: true, readonly_since: null, access_ends_at: pe, days_left: left(pe) };
  if (!e.cancel_at_period_end && now < ge) return { status: 'grace', can_write: true, readonly_since: null, access_ends_at: ge, days_left: left(ge) };
  return lapsed(e.cancel_at_period_end ? pe : ge);
}

export const RO_MSG = 'الاشتراك في وضع القراءة فقط — جدّد اشتراكك لمتابعة العمل (بياناتك محفوظة ويمكن تصديرها)';
export const FEATURE_MSG = 'هذه الميزة غير متاحة في باقتك الحالية — رقِّ اشتراكك لاستخدامها';
export const REACCEPT_MSG = 'نُشرت شروط جديدة تنتظر موافقتك — راجعها ووافق عليها لمتابعة التعديل. البيع والمزامنة مستمرّان';

export type Verdict = { ok: true } | { ok: false; code: 'SUBSCRIPTION_READONLY' | 'FEATURE_LOCKED'; message: string };
/** P3-U.5: ميزات العمليات كما OP_FEATURES في billing.ts حرفياً، ورسالة guardOp للعملية (بلا «رقِّ اشتراكك» التي في رسالة المسار). */
export const OP_FEATURES: [RegExp, string][] = [[/^workshop\.|^workorder\./, 'workshop'], [/^supplier\.|^po\./, 'suppliers'], [/^amanah\./, 'amanat'], [/^customer\./, 'customers']];
export const OP_FEATURE_MSG = 'هذه الميزة غير متاحة في باقتك الحالية';
/** ميزة العملية أو null. */
export const opFeature = (type: string): string | null => { const f = OP_FEATURES.find(([re]) => re.test(type)); return f ? f[1] : null; };
/** هل الميزة في باقة المتجر بحسب التصريح؟ وبلا تصريح نعم: الخادم يحكم. */
export const hasFeature = (e: Ent | null, f: string): boolean => !e || !e.features || !!e.features[f];
/** هل تُكتب عملية جديدة الآن؟ كما guardOp لعملية وقتها now: يسمح الاشتراك بالكتابة، أو لم تمضِ خمس دقائق على بدء القراءة فقط.
 *  وبلا تصريح محفوظ لا يمنع شيئاً، والخادم يحكم عند المزامنة. */
export function writeVerdict(e: Ent | null, now: number, type?: string): Verdict {
  if (!e) return { ok: true };
  const st = offlineStatus(e, now);
  if (!(st.can_write || (st.readonly_since != null && now <= st.readonly_since + 5 * MIN))) return { ok: false, code: 'SUBSCRIPTION_READONLY', message: RO_MSG };
  // P3-U.5: بعد القراءة فقط كما guardOp: ميزة العملية في الباقة
  const f = type ? opFeature(type) : null;
  if (f && !hasFeature(e, f)) return { ok: false, code: 'FEATURE_LOCKED', message: OP_FEATURE_MSG };
  return { ok: true };
}

/** حالة متجر الجهاز الآن بالوقت الفعّال، ومعها هل مضى valid_until (stale). وبلا تصريح null. */
export function storeStatus(storage: Storage, store: string, localNow: number = Date.now()): (Status & { ent: Ent; now: number; stale: boolean }) | null {
  const e = entOf(readSaved(storage), store);
  if (!e) return null;
  const now = clockNow(storage, store, localNow);
  return { ...offlineStatus(e, now), ent: e, now, stale: now > e.valid_until };
}

const SUB_CODES: Record<string, string> = { SUBSCRIPTION_READONLY: RO_MSG, FEATURE_LOCKED: FEATURE_MSG, LEGAL_REACCEPT_REQUIRED: REACCEPT_MSG };
/** رسالة رفض الاشتراك والميزة وإعادة القبول بالعربية كما قالها الخادم، وبالنص نفسه إن جاء الرد بلا رسالة. وغيرها null. */
export function subscriptionMessage(e: unknown): string | null {
  if (!(e instanceof ApiError) || !(e.code in SUB_CODES)) return null;
  return e.message && e.message !== 'خطأ' ? e.message : (SUB_CODES[e.code] as string);
}
