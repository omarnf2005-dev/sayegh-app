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
// L.11: نصوص الرفض، ويأخذها lib/i18n/srv-ar.ts منها برموز caps.*، فالوحدة بلا استيراد كما يثبت test-pg/subscription-caps.test.js
export const CAP_MSG = {
  cannot_undo: 'انتهت الفترة؛ جدّد الاشتراك بدل التراجع عن الإلغاء',
  grace_no_cancel: 'انتهت المدة المدفوعة، وينتهي الاشتراك وحده بعد مهلة السماح، فلا حاجة لإلغائه',
  no_pending: 'لا يوجد تغيير مجدول',
  not_cancellable: 'لا يمكن الإلغاء في الحالة الحالية',
  not_cancelled: 'لا يوجد إلغاء مجدول',
  not_paid: 'لا يوجد اشتراك مدفوع لإلغائه',
  not_schedulable: 'التغيير المجدول متاح للاشتراك المدفوع فقط',
  not_upgradable: 'الترقية متاحة للاشتراك المدفوع الفعّال فقط',
  partner: 'اشتراكك مجاني كشريك تجريبي ولا يحتاج دفعاً',
  suspended: 'الاشتراك موقوف — تواصل مع إدارة المنصة',
} as const;
const ok: Cap = { ok: true };
// L.11: message النص العربي كما كان، والرمز caps.* خاصية غير معدودة، فتبقى النتيجة كما كانت، ويحمله الخطأ حين يُرمى
const no = (code: string, k: keyof typeof CAP_MSG, status = 400): Cap =>
  Object.defineProperty({ ok: false as const, code, message: CAP_MSG[k] as string, status }, 'key', { value: 'caps.' + k, enumerable: false });

const ACTIONS = ['cancel', 'undo_cancel', 'schedule', 'cancel_schedule', 'upgrade', 'pay', 'export'] as const;
type Action = typeof ACTIONS[number];

function capabilities(sub: Rec | null, st: Rec, now: number): Record<Action, Cap> {
  const paid = !!sub && sub.kind === 'paid', status = st.status;
  return {
    cancel: !paid ? no('NOT_PAID', 'not_paid')
      : status === 'grace' ? no('NOT_CANCELLABLE', 'grace_no_cancel') // d2
      : status !== 'active' ? no('NOT_CANCELLABLE', 'not_cancellable') : ok,
    undo_cancel: !sub || !sub.cancel_at_period_end ? no('NOT_CANCELLED', 'not_cancelled')
      : !(now < sub.period_end) ? no('CANNOT_UNDO', 'cannot_undo') : ok,
    schedule: paid && (status === 'active' || status === 'grace') ? ok : no('NOT_SCHEDULABLE', 'not_schedulable'),
    cancel_schedule: sub && sub.pending_plan_id ? ok : no('NO_PENDING', 'no_pending'),
    upgrade: paid && status === 'active' ? ok : no('NOT_UPGRADABLE', 'not_upgradable'),
    pay: sub && sub.suspended ? no('SUSPENDED', 'suspended', 403) // d8
      : sub && sub.kind === 'partner' ? no('PARTNER', 'partner') : ok,
    export: ok, // decision 4 and d7: always, in every state
  };
}

/** Throws the refusal of one action with the error class of the caller (BillingError or PayError), or returns. */
function assertCan(caps: Record<Action, Cap>, action: Action, Err: new (code: string, message: string, status: number) => Error): void {
  const c = caps[action];
  if (!c.ok) { const k = (c as { key?: string }).key; throw Object.assign(new Err(c.code, c.message, c.status), k ? { key: k } : {}); }
}

export { ACTIONS, capabilities, assertCan };
export type { Cap, Action };
