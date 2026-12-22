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
import type { DbClient, Param, Row, TxClient } from './client.ts';

/** دوال PR 4.8 (الجزء الأول، 4.8a) ومسار كلٍّ منها. */
export const CROSS_FUNCTIONS: Readonly<Record<string, string>> = Object.freeze({
  dhahab_store_name_taken: 'users.js nameTaken: تفرّد اسم المتجر عند التسجيل',
  dhahab_login_stores: 'users.js login: المتجر بمعرّفه أو اسمه',
  dhahab_google_users: 'users.js googleLogin: المستخدم بـ google_sub',
  dhahab_session_user: 'users.js resolveSession: رمز بلا st (عقد test12؛ مسار الخادم يرفضه)',
  dhahab_stores_all: 'routes.js archiveMonths: قائمة المتاجر للأرشفة الخلفية',
  dhahab_api_key: 'routes.js keyAuth: المفتاح ببصمته',
  dhahab_customer_by_token: 'routes.js بوابة الزبون: الزبون برمزه',
  dhahab_workshop_by_token: 'routes.js بوابة الورشة: الورشة برمزها',
  dhahab_stores_iqwealth: 'prices.js syncAll: المتاجر بمصدر IQWealth',
});

const crossAls = new AsyncLocalStorage<string>();

/** اسم الدالة العابرة التي يجري تحتها الاستدعاء الحالي على SQLite، أو undefined. للمسجِّل وحده. */
export function crossSite(): string | undefined {
  return crossAls.getStore();
}

type Scope = DbClient | TxClient;

export function cross(c: Scope, how: 'one', fn: string, fnArgs: Param[], sql: string, params: Param[]): Promise<Row | undefined>;
export function cross(c: Scope, how: 'all', fn: string, fnArgs: Param[], sql: string, params: Param[]): Promise<Row[]>;
export function cross(c: Scope, how: 'one' | 'all', fn: string, fnArgs: Param[], sql: string, params: Param[]): Promise<Row | Row[] | undefined> {
  // رفض كوعد مرفوض لا كرمي متزامن: المستدعي ينتظر النتيجة في كل الأحوال
  if (!Object.hasOwn(CROSS_FUNCTIONS, fn)) return Promise.reject(new Error(`مسار عابر للمتاجر غير مسجَّل: ${fn}`));
  const store = currentStore();
  if (store !== undefined) return Promise.reject(new Error(`مسار عابر للمتاجر داخل سياق المتجر ${store}: ${fn}`));
  if (c.dialect === 'postgres') {
    const call = `SELECT * FROM ${fn}(${fnArgs.map(() => '?').join(', ')})`;
    return how === 'one' ? c.one(call, fnArgs) : c.all(call, fnArgs);
  }
  return crossAls.run(fn, () => (how === 'one' ? c.one(sql, params) : c.all(sql, params)));
}
