// قفل الكتابة لكل متجر (القرار 23؛ M1.2b-3b PR 2 — docs/migration-plan.md «3b: PR plan»، القواعد L1–L3).
//
// lockStore(tx, store): أول عبارة في كل معاملة جذرية تكتب صفاً مرتبطاً بمتجر.
// - PostgreSQL: `SELECT id FROM stores WHERE id=? FOR NO KEY UPDATE`. لا FOR UPDATE (يحجب فحوص المفتاح الأجنبي عند إدراج
//   صفوف فرعية)، ولا advisory، ولا SKIP LOCKED ولا NOWAIT: ننتظر حتى lock_timeout.
// - SQLite: العبارة نفسها بلا FOR (لا تدعمه SQLite)؛ طابور المقبض الواحد في محوّل SQLite يسلسل المعاملات كلها أصلاً.
// withStoreTx(db, store, parent, fn): بلا parent يفتح معاملة جذرية أولها lockStore؛ ومع parent يفتح نقطة حفظ فيه، ويرمي
// إن لم تكن معاملة parent قد قفلت المتجر نفسه (L3: لا قفل يُنتظر داخل معاملة إلا أول عبارة فيها).
//
// العميل الذي يتلقاه fn مغلَّف: كل نطاق متداخل يُفتح منه بـ tx() يرث تسجيل المتجر المقفول، فيصلح parent لـ withStoreTx
// على أي عمق. التغليف لا يغيّر شيئاً في العبارات ولا في ترتيبها.

import { clientOf } from './client-of.ts';
import type { SqliteHandle } from './adapters/sqlite.ts';
import type { Dialect, Param, TxClient } from './client.ts';

/** نص عبارة القفل لكل قاعدة. */
export const LOCK_SQL: Readonly<Record<Dialect, string>> = Object.freeze({
  postgres: 'SELECT id FROM stores WHERE id=? FOR NO KEY UPDATE',
  sqlite: 'SELECT id FROM stores WHERE id=?',
});

const lockedBy = new WeakMap<object, string>();

/** المتجر الذي قفلته المعاملة التي يتبعها هذا العميل (عبر lockStore أو withStoreTx)، أو undefined. */
export function lockedStore(tx: TxClient): string | undefined {
  return lockedBy.get(tx);
}

// يغلّف عميل نطاق فيسجَّل هو وكل نطاق متداخل يُفتح منه على المتجر نفسه. الخصائص الأخرى (exec في محوّل PostgreSQL) تمرّ كما هي.
function marked<T extends TxClient>(tx: T, store: string): T {
  const out = Object.create(tx) as T & { tx: TxClient['tx'] };
  out.tx = <R>(fn: (inner: TxClient) => Promise<R>): Promise<R> => tx.tx((inner) => fn(marked(inner, store)));
  lockedBy.set(out, store);
  return out;
}

/**
 * يقفل صف المتجر `store` في المعاملة `tx` ويعيد عميلاً مغلَّفاً مسجَّلاً عليه (استعمله بدل tx بعدها)، و`exists` = هل وُجد
 * صف المتجر. يجب أن يكون أول عبارة في المعاملة الجذرية (L2)؛ لا تستدعه في معاملة متداخلة.
 */
export async function lockStore<T extends TxClient>(tx: T, store: string): Promise<{ tx: T; exists: boolean }> {
  const row = await tx.one(LOCK_SQL[tx.dialect], [store]);
  return { tx: marked(tx, store), exists: row !== undefined };
}

/**
 * يشغّل fn في معاملة مقفلة على المتجر `store`. بلا parent: معاملة جذرية أول عبارة فيها lockStore. مع parent: نقطة حفظ فيه،
 * بشرط أن تكون معاملة parent قد قفلت المتجر نفسه، وإلا يرمي قبل أي عبارة.
 */
export function withStoreTx<T>(
  db: SqliteHandle,
  store: string,
  parent: TxClient | null | undefined,
  fn: (tx: TxClient) => Promise<T>,
): Promise<T> {
  if (parent) {
    const held = lockedBy.get(parent);
    if (held !== store) {
      return Promise.reject(new Error(held === undefined
        ? `قفل المتجر مفقود: المعاملة الأب لم تقفل المتجر ${store} (القاعدة L3)`
        : `قفل المتجر مفقود: المعاملة الأب قفلت المتجر ${held} لا ${store} (القاعدة L4)`));
    }
    return parent.tx(fn);
  }
  return clientOf(db).tx(async (t) => fn((await lockStore(t, store)).tx));
}

/**
 * قفل صفوف المنصة المشتركة (ليست ضمن القرار 23؛ M1.2b-3b PR 11): يقرأ `sql` في المعاملة `tx` ويقفل صفوفه للتحديث على
 * PostgreSQL بإلحاق ` FOR UPDATE`، وعلى SQLite يقرؤها فقط (طابور المقبض الواحد يسلسل المعاملات أصلاً). `sql` عبارة SELECT
 * ثابتة بلا FOR، فتجري هي نفسها على القاعدتين في اختبار التكافؤ. أول عبارة في المعاملة، أو بعد قفل المتجر فقط (L4).
 */
export async function lockRows<T extends TxClient>(tx: T, sql: string, params: readonly Param[]): Promise<unknown[]> {
  return tx.all(tx.dialect === 'postgres' ? sql + ' FOR UPDATE' : sql, params);
}
