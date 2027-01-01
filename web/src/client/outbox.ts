// M3.0: طابور العمليات (outbox) بشكل core.js نفسه: { op_id, type, payload, t, sid }، وsid متجر من كتبها، فلا تُرسل إلى متجر آخر.
import { type Op, type State, type Storage, load, uid, update } from './store.ts';
import { auLabel } from './labels.ts';
import { ApiError } from './api.ts';
import { clockNow, entOf, readSaved, writeVerdict } from './entitlement.ts';
import { t } from '../i18n/t.ts';

/** يضيف عملية إلى الطابور كما يفعل enq في core.js (ومعها سطر في سجل الجهاز auL)، ويعيدها. ومنذ M3.1.1 لا تُكتب عملية بلا متجر
 *  (مراجعة #199): بلا دخول ولا متجر على الجهاز يرمي ولا يكتب شيئاً، ولا يعطي متجراً لاحقاً كما يفعل finishLogin لعمليات القديمة. */
/** P3-U.2: لا تُكتب عملية جديدة حين لا يسمح الاشتراك بالكتابة بالوقت الفعّال (بعد خمس دقائق من بدء القراءة فقط، كما guardOp)، فيرمي
 *  ApiError(402, SUBSCRIPTION_READONLY) برسالة الخادم ولا يكتب شيئاً. وبلا تصريح محفوظ لا يمنع. والطابور القائم يُرسل كما هو: هذا
 *  الفحص على العملية الجديدة وحدها، ولا يمسّ المزامنة ولا الإرسال. */
export function assertCanWrite(storage: Storage, type?: string): number {
  const s = load(storage), sid = (s.auth && s.auth.store_id) || s.sid || '';
  if (!sid) return Date.now(); // push يرمي «لا متجر» كما كان
  const now = clockNow(storage, sid), v = writeVerdict(entOf(readSaved(storage), sid), now, type);
  if (!v.ok) throw new ApiError(v.message, v.code === 'FEATURE_LOCKED' ? 403 : 402, v.code); // P3-U.5: وميزة العملية كما guardOp
  return now; // H1 (المراجعة الهندسية 2027-01-01): الوقت الفعّال نفسه يُختم به الطلب
}
export function enqueue(storage: Storage, type: string, payload: unknown, label: string = auLabel(type, payload), detail = ''): Op {
  const when = assertCanWrite(storage, type);
  return update(storage, (s) => push(s, type, payload, label, detail, when));
}
// H1 (المراجعة الهندسية 2027-01-01): وقت العملية بالساعة الفعّالة (لا تقلّ عن وقت الخادم في آخر تصريح مع ما مضى بعده) لا بساعة الجهاز وحدها،
// فهاتف تاريخه متأخر أياماً لا تُرفض مبيعاته بحد الـ 72 ساعة في الخادم. وساعة متقدمة يقصّها الخادم إلى وقته كما كان
function push(s: State, type: string, payload: unknown, label: string, detail: string, when: number = Date.now()): Op {
  const sid = (s.auth && s.auth.store_id) || s.sid || '';
  if (!sid) throw new Error(t('sync.no_store'));
  const me = s.auth ? tokenUid(s.auth.token) : '';
  const op: Op = { op_id: uid(), type, payload, t: when, sid, ...(me ? { uid: me } : {}) }; // H4: مستخدم من كتبها
  s.outbox.push(op);
  s.auL.unshift({ t: op.t, type: label, user: s.auth ? s.auth.user.name : '', det: detail || String((payload as { detail?: unknown } | null)?.detail ?? '') });
  return op;
}
/** M3.9.5: عمليات كثيرة في كتابة واحدة للتخزين (الاستيراد)، كلٌّ كما enqueue، ثم fn على الحالة نفسها قبل الحفظ. */
export function enqueueMany(storage: Storage, list: readonly { type: string; payload: unknown; detail?: string }[], fn?: (s: State, ops: Op[]) => void): Op[] {
  let when = Date.now(); for (const x of list) when = assertCanWrite(storage, x.type);
  return update(storage, (s) => { const ops = list.map((x) => push(s, x.type, x.payload, auLabel(x.type, x.payload), x.detail || '', when)); if (fn) fn(s, ops); return ops; });
}

/** H4 (المراجعة الهندسية 2027-01-01): معرّف المستخدم من رمز الجلسة (sub في جزئه الثاني، كما يكتبه makeToken). لا يُتحقَّق منه هنا: الخادم
 *  يتحقق من الرمز، ويرفض عملية uid فيها غير مستخدم الجلسة. ورمز لا يُقرأ يعني بلا uid، كما قبل H4. */
export function tokenUid(token: unknown): string {
  try {
    const part = String(token || '').split('.')[1] || '', b = part.replace(/-/g, '+').replace(/_/g, '/');
    const j = JSON.parse(decodeURIComponent(escape(atob(b + '='.repeat((4 - (b.length % 4)) % 4))))) as { sub?: unknown };
    return typeof j.sub === 'string' ? j.sub : '';
  } catch { return ''; }
}
const ownOp = (s: State, o: Op): boolean => !o.uid || o.uid === tokenUid(s.auth!.token);
/** عمليات المتجر الذي دخله المستخدم (وما لا متجر له)، كما mine() في core.js، ومنذ H4 ما كتبه هذا المستخدم (أو بلا uid). وبلا دخول لا شيء. */
export const mine = (s: State): Op[] => (s.auth ? s.outbox.filter((o) => (!o.sid || o.sid === s.auth!.store_id) && ownOp(s, o)) : []);
/** عمليات متاجر أخرى تنتظر الدخول إليها، كما parked() في core.js، ومنذ H4 وعمليات مستخدم آخر في هذا المتجر. */
export const parked = (s: State): Op[] => (s.auth ? s.outbox.filter((o) => (o.sid && o.sid !== s.auth!.store_id) || !ownOp(s, o)) : s.outbox);
/** H4: عمليات مستخدم آخر في هذا المتجر على الجهاز، تنتظر دخوله لتُرسل. */
export const othersHere = (s: State): number => (s.auth && Array.isArray(s.outbox) ? s.outbox.filter((o) => o.sid === s.auth!.store_id && !ownOp(s, o)).length : 0);
