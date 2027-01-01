// سياق المتجر (الدفعة 4، PR 4.3 — docs/migration-plan.md «الدفعة 4: PR plan»، (س1) و(س6)).
//
// - `withStore(store, fn)`: يشغّل fn في سياق متجر واحد (AsyncLocalStorage)؛ يرمي إن كان سياق متجر آخر مضبوطاً.
// - `currentStore()`: متجر السياق الحالي أو undefined.
// - محوّل PostgreSQL يضبط به `set_config('app.store_id', …, true)` قبل أول عبارة بسياق في كل معاملة، ويلفّ العبارة الجذرية بسياق
//   بمعاملة قصيرة لذلك، ويرمي «سياق المتجر مفقود» قبل إرسال أي عبارة تمسّ جدول متجر بلا سياق (`missingContext`)، بلا استثناء
//   (PR 4.10: حُذفت القائمة المغلقة والتقاط المكدّس؛ المسارات العابرة دوال DEFINER لا تمسّ جدول متجر). محوّل SQLite لا يفعل شيئاً من ذلك.
// - `withStoreTx` و`lockStore` (store-lock.ts) يضبطان السياق بالمتجر الذي يقفلانه، ويرميان إن خالفه سياق مضبوط.

import { AsyncLocalStorage } from 'node:async_hooks';

const als = new AsyncLocalStorage<string>();

/**
 * جداول بيانات المتجر (44، و`coupon_redemptions` في 0026_coupons.sql منذ C.1، و`store_logos` في 0027_store_logo.sql منذ L.1، و`sale_returns` و`sale_return_lines` في 0017_sale_returns.sql منذ INV.4، و`user_names` في 0014_branch_manager.sql منذ BM.2، و`doc_counters` في 0016_doc_counters.sql منذ INV.2): كل جدول فيه `store_id` في الترحيلات (0001_baseline.sql، و`item_labels` في 0005_labels.sql منذ M3.4c.0، و`message_deliveries` و`message_reads` في 0007_messages.sql منذ P4-S.1) عدا `platform_audit` و`store_daily_snapshots` (للمنصة؛ `store_id` فيهما هدف
 * الإجراء لا مالكه)، و`stores` نفسه، و`payment_submissions` (يتبع `payment_orders` بـ `order_id`). يطابقها اختبار
 * store-context.test.js مع خط الأساس.
 */
export const STORE_TABLES: ReadonlySet<string> = new Set([
  'amanat', 'api_keys', 'audit', 'branches', 'changes', 'conflicts', 'coupon_redemptions', 'customers', 'doc_counters', 'goaml', 'invoice_lines', 'invoices', 'item_labels', 'items',
  'legal_acceptances', 'message_deliveries', 'message_reads', 'ops', 'origins', 'payment_orders', 'payment_submissions', 'po_receipts', 'pos_tx', 'price_history',
  'purchase_orders', 'rec_feedback', 'receipts', 'refund_requests', 'reviews', 'sale_return_lines', 'sale_returns', 'store_logos', 'store_meta', 'stores', 'subscription_events',
  'subscriptions', 'supplier_payments', 'suppliers', 'user_names', 'users', 'wa_queue', 'wages', 'work_orders', 'workshops',
]);

/** متجر السياق الحالي، أو undefined. */
export function currentStore(): string | undefined {
  return als.getStore();
}

/** يشغّل fn بلا سياق متجر (لنطاق يبدأ بلا متجر: لا يرث سياقاً عرضياً من رد نداء داخلي في مكتبة الاتصال). */
export function withoutStore<T>(fn: () => T): T {
  return als.getStore() === undefined ? fn() : als.exit(fn);
}

/** يشغّل fn في سياق المتجر `store`. السياق نفسه مضبوطاً يمرّ؛ وسياق متجر آخر يرمي قبل fn. */
export function withStore<T>(store: string, fn: () => T): T {
  if (typeof store !== 'string' || store === '') throw new Error('سياق المتجر: معرّف المتجر فارغ');
  const cur = als.getStore();
  if (cur !== undefined && cur !== store) throw new Error(`سياق المتجر يخالف: السياق المضبوط ${cur} والمطلوب ${store}`);
  return cur === store ? fn() : als.run(store, fn);
}

/** نص العبارة بحروف صغيرة بلا سلاسل نصية ولا تعليقات ولا علامات تنصيص الأسماء. */
function codeOf(sql: string): string {
  let out = '';
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      i++;
      while (i < sql.length && !(sql[i] === "'" && sql[i + 1] !== "'")) i += sql[i] === "'" ? 2 : 1;
      out += ' ';
    } else if (ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      out += ' ';
    } else if (ch === '/' && sql[i + 1] === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i++;
      out += ' ';
    } else if (ch === '"') {
      out += ' ';
    } else {
      out += ch;
    }
  }
  return out.toLowerCase();
}

const NOT_ALIAS = '(?!where\\b|join\\b|left\\b|inner\\b|cross\\b|on\\b|group\\b|order\\b|limit\\b|union\\b|set\\b)';
const NAME = '[a-z_][a-z0-9_]*';
const FROM_LIST = new RegExp(`^(?:\\s+(?:as\\s+)?${NOT_ALIAS}${NAME})?((?:\\s*,\\s*${NAME}(?:\\s+(?:as\\s+)?${NOT_ALIAS}${NAME})?)*)`);

/**
 * جداول المتجر التي تمسّها العبارة، مرتبة: الاسم بعد FROM وJOIN وINTO وUPDATE، والأسماء المفصولة بفواصل بعد FROM. الاسم يليه «(»
 * بعد FROM أو JOIN دالة لا جدول (دوال SECURITY DEFINER في PR 4.8).
 */
export function storeTablesOf(sql: string): string[] {
  const code = codeOf(sql);
  const found = new Set<string>();
  for (const m of code.matchAll(/\b(from|join|into|update)\s+([a-z_][a-z0-9_]*)(\s*\()?/g)) {
    const kw = m[1] ?? '', name = m[2] ?? '', paren = m[3];
    if (paren && kw !== 'into') continue; // FROM fn(...) / JOIN fn(...): دالة
    if (STORE_TABLES.has(name)) found.add(name);
    if (kw === 'from' && !paren) {
      const rest = code.slice((m.index ?? 0) + m[0].length).match(FROM_LIST);
      for (const n of (rest?.[1] ?? '').matchAll(/,\s*([a-z_][a-z0-9_]*)/g)) {
        const t = n[1] ?? '';
        if (STORE_TABLES.has(t)) found.add(t);
      }
    }
  }
  return [...found].sort();
}

/**
 * خطأ «سياق المتجر مفقود» (code = STORE_CONTEXT_MISSING) لعبارة `sql` تُرسَل بلا سياق متجر، أو null إن لم تمسّ جدول متجر.
 * بلا استثناء (PR 4.10): لا قائمة مغلقة ولا إعفاء بالمستدعي؛ الاختبار الذي يحتاج عبارة بلا سياق يفتح عميله بخيار المحوّل الخاص بالاختبارات (AdapterOptions في محوّل PostgreSQL).
 */
export function missingContext(sql: string): Error | null {
  const tables = storeTablesOf(sql);
  if (tables.length === 0) return null;
  return Object.assign(new Error(`سياق المتجر مفقود: ${tables.join('، ')} · ${sql.replace(/\s+/g, ' ').slice(0, 160)}`), {
    code: 'STORE_CONTEXT_MISSING',
  });
}
