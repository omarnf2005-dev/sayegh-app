// P3-S.1 (docs/migration-plan.md «P3-S: PR plan»): what a store's subscription allows now, per action, in one pure function. The guards of
// billing's actions (requestCancel, undoCancel, scheduleChange, cancelScheduled, quoteUpgrade) and of payments' quote and submitProof call it,
// and GET /subscription (P3-S.2) returns it, so the screen and the server cannot disagree. No database, no clock: the caller passes the
// subscription row, its status from billing.computeStatus, and the server's now. Each entry is { ok: true } or { ok: false, code, message, status }
// with the code and Arabic message the action has always thrown, but where the owner's decisions of 2026-12-25 changed the rule:
//  - d2: no cancel in the grace period (the paid period is over; the subscription ends by itself after grace). Before, a cancel there made the
//    store read-only at once, with no undo.
//  - d8: no payment while the store is suspended, with a message to contact the platform. quote and createOrder refused it already; now a proof
//    for an order opened before the suspension is refused too.
//  - d7: an expired or suspended store can export and (expired only) pay; it cannot cancel or schedule (as before).
// What depends on the plan asked for (which plan, its price, the limits, «same plan», «not an upgrade») stays in each action: this function
// answers for the state alone. Renewal by activate (the platform's approval of a payment, or its manual activation) is not gated here.
type Rec = Record<string, any>;
type Cap = { ok: true } | { ok: false; code: string; message: string; status: number };
const ok: Cap = { ok: true };
const no = (code: string, message: string, status = 400): Cap => ({ ok: false, code, message, status });

const ACTIONS = ['cancel', 'undo_cancel', 'schedule', 'cancel_schedule', 'upgrade', 'pay', 'export'] as const;
type Action = typeof ACTIONS[number];

function capabilities(sub: Rec | null, st: Rec, now: number): Record<Action, Cap> {
  const paid = !!sub && sub.kind === 'paid', status = st.status;
  return {
    cancel: !paid ? no('NOT_PAID', 'لا يوجد اشتراك مدفوع لإلغائه')
      : status === 'grace' ? no('NOT_CANCELLABLE', 'انتهت المدة المدفوعة، وينتهي الاشتراك وحده بعد مهلة السماح، فلا حاجة لإلغائه') // d2
      : status !== 'active' ? no('NOT_CANCELLABLE', 'لا يمكن الإلغاء في الحالة الحالية') : ok,
    undo_cancel: !sub || !sub.cancel_at_period_end ? no('NOT_CANCELLED', 'لا يوجد إلغاء مجدول')
      : !(now < sub.period_end) ? no('CANNOT_UNDO', 'انتهت الفترة؛ جدّد الاشتراك بدل التراجع عن الإلغاء') : ok,
    schedule: paid && (status === 'active' || status === 'grace') ? ok : no('NOT_SCHEDULABLE', 'التغيير المجدول متاح للاشتراك المدفوع فقط'),
    cancel_schedule: sub && sub.pending_plan_id ? ok : no('NO_PENDING', 'لا يوجد تغيير مجدول'),
    upgrade: paid && status === 'active' ? ok : no('NOT_UPGRADABLE', 'الترقية متاحة للاشتراك المدفوع الفعّال فقط'),
    pay: sub && sub.suspended ? no('SUSPENDED', 'الاشتراك موقوف — تواصل مع إدارة المنصة', 403) // d8
      : sub && sub.kind === 'partner' ? no('PARTNER', 'اشتراكك مجاني كشريك تجريبي ولا يحتاج دفعاً') : ok,
    export: ok, // decision 4 and d7: always, in every state
  };
}

/** Throws the refusal of one action with the error class of the caller (BillingError or PayError), or returns. */
function assertCan(caps: Record<Action, Cap>, action: Action, Err: new (code: string, message: string, status: number) => Error): void {
  const c = caps[action];
  if (!c.ok) throw new Err(c.code, c.message, c.status);
}

export { ACTIONS, capabilities, assertCan };
export type { Cap, Action };
