// عميل واحد لكل مقبض خام (M1.2.11-0 — docs/migration-plan.md القسم 4.10).
//
// المحوّل يبني طابور معاملات خاصاً به؛ عميلان فوق مقبض واحد لا يرى أحدهما طابور الآخر،
// فتتداخل معاملتاهما (`cannot start a transaction within a transaction`). لذلك يجب أن
// يمرّ كل مستعمل للمقبض عبر هذه الدالة. لا تستعملها وحدة إنتاج بعد.

import { createSqliteClient } from './adapters/sqlite.ts';
import type { SqliteHandle } from './adapters/sqlite.ts';
import type { DbClient, TxClient } from './client.ts';

const clients = new WeakMap<object, DbClient>();
let wrapNew: ((client: DbClient) => DbClient) | null = null;

/** العميل الوحيد المرتبط بالمقبض `db`؛ يُنشأ عند أول استدعاء ويُعاد نفسه بعد ذلك. */
export function clientOf(db: SqliteHandle): DbClient {
  let client = clients.get(db);
  if (!client) {
    client = createSqliteClient(db);
    if (wrapNew) client = wrapNew(client);
    clients.set(db, client);
  }
  return client;
}

/**
 * منفذ للاختبارات فقط (M1.2b-3b PR 2): يربط المقبض `handle` بعميل معطى (مثلاً عميل PostgreSQL في test-pg، أو عميل
 * مسجِّل فوق محوّل SQLite في حارس store-lock-ratchet)، فتعمل شيفرة الإنتاج نفسها عليه عبر `clientOf`. يرمي إن كان
 * للمقبض عميل آخر، فلا يتبدّل العميل في منتصف الطريق. لا يستدعيه الإنتاج أبداً (يحرس ذلك test-pg/store-lock.test.js).
 */
export function bindClient(handle: object, client: DbClient): DbClient {
  const cur = clients.get(handle);
  if (cur && cur !== client) throw new Error('bindClient: للمقبض عميل آخر بالفعل');
  clients.set(handle, client);
  return client;
}

/**
 * منفذ للاختبارات فقط (M1.2b-3b PR 2): كل عميل SQLite تُنشئه `clientOf` بعد هذا الاستدعاء يمرّ بـ `wrap` (حارس
 * store-lock-ratchet يلفّه بمسجِّل لا يغيّر شيئاً). لا يستدعيه الإنتاج أبداً (يحرس ذلك test-pg/store-lock.test.js).
 */
export function wrapNewClients(wrap: ((client: DbClient) => DbClient) | null): void {
  wrapNew = wrap;
}

/**
 * يشغّل `fn` داخل معاملة: BEGIN إن لم تكن هناك معاملة مفتوحة (`parent` غير مُمرَّر)، وSAVEPOINT
 * (`parent.tx`) إن مُرِّرت معاملة أب. من يستدعي دالة تستعمل `withTx` من داخل معاملة ولا يمرّر
 * `parent` يتلقى خطأ المحوّل الصريح (`rejectInsideTx`)، وهذا مقصود (M1.2.11d-1).
 */
export function withTx<T>(
  db: SqliteHandle,
  parent: TxClient | null | undefined,
  fn: (tx: TxClient) => Promise<T>,
): Promise<T> {
  return parent ? parent.tx(fn) : clientOf(db).tx(fn);
}
