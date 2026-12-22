// سياق المتجر (الدفعة 4، PR 4.3 — docs/migration-plan.md «الدفعة 4: PR plan»، (س1) و(س6)).
//
// - `withStore(store, fn)`: يشغّل fn في سياق متجر واحد (AsyncLocalStorage)؛ يرمي إن كان سياق متجر آخر مضبوطاً.
// - `currentStore()`: متجر السياق الحالي أو undefined.
// - محوّل PostgreSQL يضبط به `set_config('app.store_id', …, true)` قبل أول عبارة بسياق في كل معاملة، ويلفّ العبارة الجذرية بسياق
//   بمعاملة قصيرة لذلك، ويرمي «سياق المتجر مفقود» قبل إرسال أي عبارة تمسّ جدول متجر بلا سياق (`missingContext`)، إلا موضعاً في
//   القائمة المغلقة (store-context-allow.json) أو عبارة صادرة من ملف اختبار. محوّل SQLite لا يفعل شيئاً من ذلك.
// - `withStoreTx` و`lockStore` (store-lock.ts) يضبطان السياق بالمتجر الذي يقفلانه، ويرميان إن خالفه سياق مضبوط.

import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';

const als = new AsyncLocalStorage<string>();

/** جذر المستودع: مجلدان فوق هذا الملف. */
const ROOT = path.resolve(import.meta.dirname, '..', '..');

/** مدخل في القائمة المغلقة: ملف الإنتاج، وPR الذي يُتوقَّع أن يزيله، وجداول المتجر في العبارة، ونصها أو بادئتها المشتركة. */
export interface ContextFree {
  readonly file: string;
  readonly until: '4.8'; // PR 4.6: the 4.4, 4.5 and 4.6 entries are gone
  readonly tables: readonly string[];
  /** true لعبارة تُبنى بشروط اختيارية: `sql` بادئتها المشتركة. وإلا تطابق النص كاملاً. */
  readonly prefix?: boolean;
  readonly sql: string;
}

interface AllowFile {
  callerPaths: { test: string[]; transparent: string[] };
  entries: ContextFree[];
}

/** القائمة المغلقة (ملف بيانات لا شيفرة، فلا تعدّه فحوص SQL الإنتاج عبارات). */
const ALLOW = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'store-context-allow.json'), 'utf8')) as AllowFile;
export const CONTEXT_FREE: readonly ContextFree[] = ALLOW.entries;

/**
 * جداول بيانات المتجر (35): كل جدول فيه `store_id` في 0001_baseline.sql عدا `platform_audit` (سجل المنصة؛ `store_id` فيه هدف
 * الإجراء لا مالكه)، و`stores` نفسه، و`payment_submissions` (يتبع `payment_orders` بـ `order_id`). يطابقها اختبار
 * store-context.test.js مع خط الأساس.
 */
export const STORE_TABLES: ReadonlySet<string> = new Set([
  'amanat', 'api_keys', 'audit', 'branches', 'changes', 'conflicts', 'customers', 'goaml', 'invoice_lines', 'invoices', 'items',
  'legal_acceptances', 'ops', 'origins', 'payment_orders', 'payment_submissions', 'po_receipts', 'pos_tx', 'price_history',
  'purchase_orders', 'rec_feedback', 'receipts', 'refund_requests', 'reviews', 'store_meta', 'stores', 'subscription_events',
  'subscriptions', 'supplier_payments', 'suppliers', 'users', 'wa_queue', 'wages', 'work_orders', 'workshops',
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
 * من أين جاء الاستدعاء: أعمق إطار خارج lib/ وnode_modules وأغلفة العميل الشفافة في الاختبارات (callerPaths.transparent). ملف إنتاج
 * (*.js في الجذر أو bin/)، أو ملف اختبار (test*.js وcallerPaths.test)، أو مجهول.
 */
export type CallerSite = { kind: 'production'; file: string; line: number } | { kind: 'test' } | { kind: 'unknown' };

const under = (rel: string, dirs: readonly string[]): boolean => dirs.some((d) => rel === d || rel.startsWith(d + '/'));

export function callerSite(stack: string = new Error().stack ?? '', root: string = ROOT): CallerSite {
  for (const raw of stack.split('\n').slice(1)) {
    const m = raw.trim().match(/\(?((?:file:\/\/)?\/[^():]+):(\d+):\d+\)?$/);
    if (!m) continue;
    const rel = path.relative(root, (m[1] ?? '').replace(/^file:\/\//, '')).split(path.sep).join('/');
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (rel.startsWith('node_modules/') || rel.startsWith('lib/') || under(rel, ALLOW.callerPaths.transparent)) continue;
    if (/^test\d*\.js$/.test(rel) || under(rel, ALLOW.callerPaths.test)) return { kind: 'test' };
    if ((!rel.includes('/') || rel.startsWith('bin/')) && rel.endsWith('.js')) return { kind: 'production', file: rel, line: Number(m[2]) };
    return { kind: 'unknown' };
  }
  return { kind: 'unknown' };
}

const allowedByFile = new Map<string, ContextFree[]>();
for (const e of CONTEXT_FREE) {
  const list = allowedByFile.get(e.file) ?? [];
  list.push(e);
  allowedByFile.set(e.file, list);
}

/**
 * مدخل القائمة المغلقة الذي يطابق العبارة من الملف `file`: نصها هو `sql` (أو يبدأ به لمدخل `prefix`، والمطابقة التامة أولاً)،
 * وجداولها `tables` بالضبط؛ أو undefined.
 */
export function allowedEntry(file: string, sql: string, tables: readonly string[] = storeTablesOf(sql)): ContextFree | undefined {
  const key = tables.join(','), list = allowedByFile.get(file) ?? [];
  const fits = (e: ContextFree): boolean => e.tables.join(',') === key;
  return list.find((e) => !e.prefix && sql === e.sql && fits(e)) ?? list.find((e) => e.prefix && sql.startsWith(e.sql) && fits(e));
}

/**
 * خطأ «سياق المتجر مفقود» (code = STORE_CONTEXT_MISSING) لعبارة `sql` تُرسَل بلا سياق متجر، أو null إن جاز إرسالها: لا تمسّ جدول
 * متجر، أو صادرة من ملف اختبار، أو موضعها في القائمة المغلقة. الموضع المجهول (لا إطار إنتاج ولا اختبار) لا يُعفى.
 */
export function missingContext(sql: string, site: CallerSite = callerSite()): Error | null {
  const tables = storeTablesOf(sql);
  if (tables.length === 0 || site.kind === 'test') return null;
  if (site.kind === 'production' && allowedEntry(site.file, sql, tables)) return null;
  const where = site.kind === 'production' ? `${site.file}:${site.line}` : 'موضع مجهول';
  return Object.assign(new Error(`سياق المتجر مفقود: ${tables.join('، ')} · ${where} · ${sql.replace(/\s+/g, ' ').slice(0, 160)}`), {
    code: 'STORE_CONTEXT_MISSING',
  });
}
