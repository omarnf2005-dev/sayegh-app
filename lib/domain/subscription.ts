// P3-S.2 (docs/migration-plan.md «P3-S: PR plan»): ما تقرؤه صفحة الاشتراك لمالك المتجر، بلا HTTP. تستدعيه مسارات
// lib/api/routes/subscription.ts. لا قاعدة عمل جديدة هنا: الحالة من entitlement وcomputeStatus، وما يُسمح به من capabilities()،
// والمخالفات من checkLimits، والأسعار من listPlans، فلا يختلف ما تعرضه الصفحة عمّا يفرضه الخادم.
import * as billing from './billing.ts';
import { capabilities } from './capabilities.ts';
import { clientOf } from '../db/client-of.ts';
import { pageOf } from './cursor.ts';

type Rec = Record<string, any>;
const HISTORY_PAGE = 100;

// الباقات المعروضة للاشتراك: الظاهرة والمفعّلة وغير الداخلية (listPlans بـ visibleOnly وبلا internal)، بأسعار إصدارها الحالي لكل مدة
// (null لمدة بلا سعر). ولكل باقة مخالفات الاستخدام الحالي لحدودها، وselectable: false حين لا يتسع لها، فتُعرض ولا تُختار.
async function view(db?: any, store?: any, now: number = Date.now()) {
  const ent: Rec = await billing.entitlement(db, store, now);
  const sub: Rec = await billing.getSubscription(db, store), S = await billing.getSettings(db);
  const st = billing.computeStatus(sub, S, now);
  const plans = [];
  for (const p of await billing.listPlans(db, { visibleOnly: true, includeInternal: false })) {
    const violations = await billing.checkLimits(db, store, p);
    plans.push({
      id: p.id, code: p.code, name: p.name, description: p.description, max_branches: p.max_branches, max_users: p.max_users,
      features: Object.fromEntries(billing.FEATURES.map((f: string) => [f, !!p.features[f]])), prices: p.prices,
      current: p.id === sub.plan_id, violations, selectable: violations.length === 0,
    });
  }
  const { issued_at, valid_until, ...subscription } = ent; // بيانات الرمز الموقَّع تبقى في /subscription/entitlement
  void issued_at; void valid_until;
  return {
    subscription,
    cancel: sub.cancel_at_period_end ? { reason: sub.cancel_reason || '', note: sub.cancel_note || '', requested_at: sub.cancel_requested_at || null } : null,
    usage: await billing.usage(db, store),
    capabilities: capabilities(sub, st, now),
    plans,
  };
}

// من فعل الحدث، بلا اسم المدير ولا معرّفه. المتجر: الأحداث التي لا يبدؤها إلا المتجر (التسجيل يبدأ التجربة باسم مالكه، والإلغاء والجدولة
// وطلب الدفع وتأكيده وطلب الاسترداد بـ 'owner')، أو actor 'owner'. والنظام: actor 'system' (المهام والاعتماد الآلي). وما سواهما
// إدارة المنصة، لأن actor فيها اسم المدير.
const STORE_EVENTS = new Set(['trial.started', 'cancel.requested', 'cancel.undone', 'change.scheduled', 'change.unscheduled', 'payment.order_created', 'payment.submitted', 'refund.requested']);
const byOf = (type?: any, actor?: any) => STORE_EVENTS.has(type) || actor === 'owner' ? 'store' : actor === 'system' ? 'system' : 'platform';
const jp = (s?: any) => { if (s == null) return null; try { return JSON.parse(s); } catch { return null; } };

// الحدث كما يراه المتجر، في السجل وفي التصدير (P3-S.3): الفاعل بلا اسم، وسبب حدث المنصة null (ملاحظة المنسّق على #311)
const eventOut = (e: Rec) => { const by = byOf(e.type, e.actor); return { t: e.t, type: e.type, by, reason: by === 'platform' ? null : e.reason, before: jp(e.before), after: jp(e.after) }; };

// سجل أحداث الاشتراك للمتجر، الأحدث أولاً (t ثم id)، 100 في الصفحة بمؤشّر (PERF-6). after: [t, id] من المؤشّر السابق.
async function historyPage(db?: any, store?: any, after?: [number, number] | null) {
  const rows = await clientOf(db).all(
    `SELECT id,t,type,actor,reason,before,after FROM subscription_events WHERE store_id=?${after ? ' AND (t<? OR (t=? AND id<?))' : ''} ORDER BY t DESC, id DESC LIMIT ${HISTORY_PAGE + 1}`,
    after ? [store, after[0], after[0], after[1]] : [store]);
  const pg = pageOf(rows, HISTORY_PAGE, (r?: any) => [r.t, r.id]);
  // سبب حدث المنصة ملاحظة كتبها مدير المنصة لنفسه (إيقاف وتمديد وتعديل وقرار دفع أو استرداد)، فلا يصل إلى المتجر (ملاحظة المنسّق على
  // #311): null. وما كُتب ليراه المشترك من قرارات المنصة يصله من مساره (decision_reason في /payments/orders و/refunds).
  return { events: pg.rows.map(eventOut), next: pg.next };
}

export { HISTORY_PAGE, view, historyPage, eventOut };
