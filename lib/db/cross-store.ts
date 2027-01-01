// المسارات العابرة للمتاجر (الدفعة 4، PR 4.8 — docs/migration-plan.md «الدفعة 4: PR plan»، (س4)).
//
// قراءة تجد المتجر أولاً (الدخول، ومفتاح API، ورمز البوابتين، والجلسة بلا st) أو تعبر المتاجر (قوائم المهام الخلفية): على PostgreSQL
// تحت RLS لا يراها دور التطبيق إلا بدالة SECURITY DEFINER ضيقة واحدة لكل مسار (lib/db/migrations/0003_definer.sql)، يملكها
// dhahab_definer ولا ينفّذها إلا dhahab_app. وعلى SQLite تبقى العبارة نفسها التي كانت.
//
// - `cross(c, how, fn, fnArgs, sql, params)`: على PostgreSQL `SELECT * FROM fn(?, …)`، وعلى SQLite `sql` بـ `params` داخل نطاق
//   «عابر» يعرفه مسجِّل حارس السياق (crossSite)، فلا يُعدّ موضعاً بلا سياق. `how` هو one أو all.
// - يرمي داخل سياق متجر: دالة DEFINER تتجاوز RLS، فاستدعاؤها في طلب متجر قد يكشف صفوف متجر آخر. المستدعي يقرأ في سياقه بالعبارة
//   العادية حين يكون له متجر (مثل getOrder في معاملة متجر).
// - `CROSS_FUNCTIONS` السجلّ المغلق للدوال؛ اسم خارجه يرمي. يطابقه اختبار test-pg/definer.test.js مع pg_proc.

import { AsyncLocalStorage } from 'node:async_hooks';
import { currentStore } from './store-context.ts';
import { lockedStore } from './store-lock.ts';
import type { DbClient, Param, Row, TxClient } from './client.ts';

/** دوال PR 4.8 ومسار كلٍّ منها (4.8a ثم 4.8b). */
export const CROSS_FUNCTIONS: Readonly<Record<string, string>> = Object.freeze({
  dhahab_store_name_taken: 'users.js nameTaken: تفرّد اسم المتجر عند التسجيل',
  dhahab_login_stores: 'users.js login: المتجر بمعرّفه أو اسمه',
  dhahab_google_users: 'users.js googleLogin: المستخدم بـ google_sub',
  dhahab_stores_all: 'routes.js archiveMonths: قائمة المتاجر للأرشفة الخلفية',
  dhahab_api_key: 'routes.js keyAuth: المفتاح ببصمته',
  dhahab_customer_by_token: 'routes.js بوابة الزبون: الزبون برمزه',
  dhahab_workshop_by_token: 'routes.js بوابة الورشة: الورشة برمزها',
  dhahab_receipt_by_token: 'public.ts receipt verification page (L.13.3): the document by its code',
  dhahab_stores_iqwealth: 'prices.js syncAll: المتاجر بمصدر IQWealth',
  // 4.8b
  dhahab_admin_branch_counts: 'admin.js subscriberRows: الفروع النشطة لكل متجر',
  dhahab_admin_user_counts: 'admin.js subscriberRows: المستخدمون النشطون لكل متجر',
  dhahab_admin_invoice_counts: 'admin.js subscriberRows: فواتير آخر 30 يوماً لكل متجر',
  dhahab_admin_last_activity: 'admin.js subscriberRows: آخر نشاط في التدقيق لكل متجر',
  dhahab_admin_store_meta: 'admin.js subscriberRows: بيانات المتاجر الوصفية (الوسوم والمحافظة)',
  dhahab_admin_subscribers: 'admin.js subscriberRows: المتاجر واشتراكاتها وباقاتها',
  dhahab_admin_plan_subscribers: 'admin.js planView: عدد مشتركي الباقة',
  dhahab_admin_submitted_orders: 'admin.js /overview: الطلبات المرسلة',
  dhahab_admin_new_refunds: 'admin.js /overview: طلبات الاسترداد الجديدة',
  dhahab_admin_payments: 'admin.js /payments: قائمة الطلبات (بحالة أو كلها)',
  dhahab_admin_payment_counts: 'admin.js /payments: عدد الطلبات بكل حالة',
  dhahab_admin_payment: 'admin.js /payments/:id: الطلب بمعرّفه',
  dhahab_admin_refunds: 'admin.js /refunds: قائمة طلبات الاسترداد (بحالة أو كلها)',
  dhahab_subscriptions_all: 'billing.js tick: كل الاشتراكات لتسجيل انتقالات الحالة',
  dhahab_schema_state: 'lib/db/open.ts openDb: الترحيلات المطبّقة وبصماتها لفحص الإقلاع على PostgreSQL (PG.1؛ لا مقابل على SQLite)',
  dhahab_bootstrap_partners: 'billing.js bootstrap: باقة الشريك للمتاجر القديمة بلا اشتراك (تكتب؛ خطوة إقلاع فقط باتصال الترحيلات: EXECUTE لـ dhahab_migrator وحده، وللمتاجر الأقدم من لحظة الترحيل)',
  dhahab_order: 'payments.js getOrder بلا سياق: الطلب بمعرّفه',
  dhahab_expired_order_stores: 'payments.js expireOrders: المتاجر التي لها طلبات منتهية',
  dhahab_order_store: 'payments.js STORE_OF: متجر الطلب',
  dhahab_refund_store: 'payments.js STORE_OF: متجر طلب الاسترداد',
  dhahab_proof_hash_seen: 'payments.js submitProof: هل رُفع الإيصال نفسه من قبل (أي متجر؛ نعم أو لا فقط)',
  dhahab_receipt: 'payments.js receiptFor بلا متجر: الإيصال برقمه',
  dhahab_refund_view: 'payments.js refundView بلا سياق: طلب الاسترداد بمعرّفه',
  dhahab_snap_extra: 'snapshots.ts: سعر الاشتراك وطلبات الدفع المفتوحة لكل متجر (P5-S1)',
  dhahab_snap_insert: 'snapshots.ts: صف لقطة واحد، أو لا شيء إن كان لليوم والمراجعة صف (تكتب، P5-S1)',
  dhahab_snap_taken: 'snapshots.ts: المتاجر التي لها لقطة في اليوم (P5-S1)',
  dhahab_snap_day: 'snapshots.ts: اليوم كما هو، آخر مراجعة لكل متجر (P5-S1)',
  dhahab_snap_revs: 'snapshots.ts: كل مراجعات متجر في يوم، الأقدم أولاً (P5-S1)',
  dhahab_msg_stats: 'messages.ts: عدد التسليم والقراءة والإغلاق لكل رسالة منصة (P4)',
  dhahab_health_logins: 'health.ts: آخر دخول لكل متجر (P5-S2.3)',
  dhahab_health_items: 'health.ts: القطع المضافة أو المعدّلة منذ وقت لكل متجر (P5-S2.3)',
  dhahab_health_conflicts: 'health.ts: تعارضات المزامنة المفتوحة لكل متجر (P5-S2.3)',
  dhahab_metric_events: 'metrics.ts: أحداث الاشتراك في فترة عبر المتاجر (P5-S2.2)',
  dhahab_metric_paid: 'metrics.ts: طلبات الدفع المقبولة في فترة (P5-S2.2)',
  dhahab_metric_refunds: 'metrics.ts: الاستردادات المدفوعة في فترة (P5-S2.2)',
  dhahab_life_orders: 'messages.ts lifecycleTick: طلبات الدفع المقبولة والمرفوضة منذ وقت (P4-S.3)',
  dhahab_admin_coupon_uses: 'admin.ts /coupons/:id: coupon history across the stores (C.1, 0026_coupons.sql)',
  dhahab_admin_coupon_save: 'coupons.ts save: the console creates or edits a coupon, refused in a store context (writes; C.1 review)',
  dhahab_coupon_reserve: 'coupons.ts reserve: a pending order of the context store takes one use (writes; C.1 review)',
  dhahab_coupon_release: 'coupons.ts release: the context store frees the uses of its ended orders (writes; C.1 review)',
  dhahab_coupon_use: 'coupons.ts markUsed: an approved order of the context store makes its use final (writes; C.1 review)',
  dhahab_life_refunds: 'messages.ts lifecycleTick: طلبات الاسترداد المقرَّرة منذ وقت (P4-S.3)',
});

/** الدوال التي يجوز استدعاؤها داخل سياق متجر: لا تعيد شيئاً من متجر آخر إلا نعم أو لا. */
export const IN_STORE_OK: ReadonlySet<string> = new Set(['dhahab_proof_hash_seen']);

const crossAls = new AsyncLocalStorage<string>();

/** اسم الدالة العابرة التي يجري تحتها الاستدعاء الحالي على SQLite، أو undefined. للمسجِّل وحده. */
export function crossSite(): string | undefined {
  return crossAls.getStore();
}

type Scope = DbClient | TxClient;

/** متجر السياق الحالي، أو المتجر الذي قفلته معاملة `c` (withStoreTx/lockStore)، أو undefined. */
function storeOf(c: Scope): string | undefined {
  return currentStore() ?? lockedStore(c as TxClient);
}

export function cross(c: Scope, how: 'one', fn: string, fnArgs: Param[], sql: string, params: Param[]): Promise<Row | undefined>;
export function cross(c: Scope, how: 'all', fn: string, fnArgs: Param[], sql: string, params: Param[]): Promise<Row[]>;
export function cross(c: Scope, how: 'one' | 'all', fn: string, fnArgs: Param[], sql: string, params: Param[]): Promise<Row | Row[] | undefined> {
  // رفض كوعد مرفوض لا كرمي متزامن: المستدعي ينتظر النتيجة في كل الأحوال
  if (!Object.hasOwn(CROSS_FUNCTIONS, fn)) return Promise.reject(new Error(`مسار عابر للمتاجر غير مسجَّل: ${fn}`));
  const store = storeOf(c);
  if (store !== undefined && !IN_STORE_OK.has(fn)) return Promise.reject(new Error(`مسار عابر للمتاجر داخل سياق المتجر ${store}: ${fn}`));
  if (c.dialect === 'postgres') {
    const call = `SELECT * FROM ${fn}(${fnArgs.map(() => '?').join(', ')})`;
    return how === 'one' ? c.one(call, fnArgs) : c.all(call, fnArgs);
  }
  return crossAls.run(fn, () => (how === 'one' ? c.one(sql, params) : c.all(sql, params)));
}

/**
 * مسار عابر بعدة عبارات على SQLite (bootstrap): على PostgreSQL الدالة `fn` وحدها، وعلى SQLite `onSqlite()` كلها في النطاق العابر.
 */
export function crossDo<T>(c: Scope, fn: string, fnArgs: Param[], onSqlite: () => Promise<T>): Promise<Row[] | T> {
  if (!Object.hasOwn(CROSS_FUNCTIONS, fn)) return Promise.reject(new Error(`مسار عابر للمتاجر غير مسجَّل: ${fn}`));
  const store = storeOf(c);
  if (store !== undefined) return Promise.reject(new Error(`مسار عابر للمتاجر داخل سياق المتجر ${store}: ${fn}`));
  if (c.dialect === 'postgres') return c.all(`SELECT * FROM ${fn}(${fnArgs.map(() => '?').join(', ')})`, fnArgs);
  return crossAls.run(fn, onSqlite);
}

/**
 * C.1 review (0026): one call of a registered write function on PostgreSQL, its single value back. The coupon moves run inside the
 * store's context on purpose (the function takes the store from app.store_id) and the console's save outside it (the function refuses
 * a context), so unlike cross() this never checks the context: the function itself does. SQLite has no such function; the caller runs
 * its own statements there.
 */
export async function pgCall(c: Scope, fn: string, args: Param[]): Promise<unknown> {
  if (!Object.hasOwn(CROSS_FUNCTIONS, fn)) throw new Error(`unregistered function: ${fn}`);
  if (c.dialect !== 'postgres') throw new Error(`${fn}: PostgreSQL only`);
  return ((await c.one(`SELECT ${fn}(${args.map(() => '?').join(', ')}) AS r`, args)) as Row).r;
}

/**
 * قراءة يُستدعى صاحبها من طلب متجر ومن لوحة المنصة: في سياق متجر العبارة العادية (تحت RLS على PostgreSQL)، وبلا سياق cross().
 */
export function scopedOrCross(c: Scope, how: 'one' | 'all', fn: string, fnArgs: Param[], sql: string, params: Param[]): Promise<Row | Row[] | undefined> {
  if (storeOf(c) !== undefined) return how === 'one' ? c.one(sql, params) : c.all(sql, params);
  return how === 'one' ? cross(c, 'one', fn, fnArgs, sql, params) : cross(c, 'all', fn, fnArgs, sql, params);
}

/**
 * قراءة عابرة على SQLite وحدها بلا دالة على PostgreSQL (ملاحظة مراجعة 4.8a): `resolveSession` برمز بلا st، عقد test12 الذي لا يصله
 * مسار الخادم. على PostgreSQL يرفض، فلا تبقى في قاعدة الإنتاج دالة تقرأ أي مستخدم بمعرّفه.
 */
export const SQLITE_ONLY: ReadonlySet<string> = new Set(['users.js resolveSession بلا st']);
export function sqliteOnlyCross<T>(c: Scope, label: string, run: () => Promise<T>): Promise<T> {
  if (!SQLITE_ONLY.has(label)) return Promise.reject(new Error(`مسار عابر على SQLite غير مسجَّل: ${label}`));
  if (c.dialect === 'postgres') return Promise.reject(new Error(`مسار عابر على SQLite وحدها: ${label}`));
  if (currentStore() !== undefined) return Promise.reject(new Error(`مسار عابر للمتاجر داخل سياق المتجر ${currentStore()}: ${label}`));
  return crossAls.run(label, run);
}
