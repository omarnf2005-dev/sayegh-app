// M3.0: طابور العمليات (outbox) بشكل core.js نفسه: { op_id, type, payload, t, sid }، وsid متجر من كتبها، فلا تُرسل إلى متجر آخر.
import { type Op, type State, type Storage, uid, update } from './store.ts';
import { auLabel } from './labels.ts';

/** يضيف عملية إلى الطابور كما يفعل enq في core.js (ومعها سطر في سجل الجهاز auL)، ويعيدها. ومنذ M3.1.1 لا تُكتب عملية بلا متجر
 *  (مراجعة #199): بلا دخول ولا متجر على الجهاز يرمي ولا يكتب شيئاً، ولا يعطي متجراً لاحقاً كما يفعل finishLogin لعمليات القديمة. */
export function enqueue(storage: Storage, type: string, payload: unknown, label: string = auLabel(type, payload), detail = ''): Op {
  return update(storage, (s) => {
    const sid = (s.auth && s.auth.store_id) || s.sid || '';
    if (!sid) throw new Error('لا متجر لهذه العملية: سجّل الدخول أولاً');
    const op: Op = { op_id: uid(), type, payload, t: Date.now(), sid };
    s.outbox.push(op);
    s.auL.unshift({ t: op.t, type: label, user: s.auth ? s.auth.user.name : '', det: detail || String((payload as { detail?: unknown } | null)?.detail ?? '') });
    return op;
  });
}

/** عمليات المتجر الذي دخله المستخدم (وما لا متجر له)، كما mine() في core.js. وبلا دخول لا شيء. */
export const mine = (s: State): Op[] => (s.auth ? s.outbox.filter((o) => !o.sid || o.sid === s.auth!.store_id) : []);
/** عمليات متاجر أخرى تنتظر الدخول إليها، كما parked() في core.js. */
export const parked = (s: State): Op[] => (s.auth ? s.outbox.filter((o) => o.sid && o.sid !== s.auth!.store_id) : s.outbox);
