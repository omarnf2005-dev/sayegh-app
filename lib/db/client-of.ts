// عميل واحد لكل مقبض خام (M1.2.11-0 — docs/migration-plan.md القسم 4.10).
//
// المحوّل يبني طابور معاملات خاصاً به؛ عميلان فوق مقبض واحد لا يرى أحدهما طابور الآخر،
// فتتداخل معاملتاهما (`cannot start a transaction within a transaction`). لذلك يجب أن
// يمرّ كل مستعمل للمقبض عبر هذه الدالة. لا تستعملها وحدة إنتاج بعد.

import { createSqliteClient } from './adapters/sqlite.ts';
import type { SqliteHandle } from './adapters/sqlite.ts';
import type { DbClient, TxClient } from './client.ts';

const clients = new WeakMap<object, DbClient>();

/** العميل الوحيد المرتبط بالمقبض `db`؛ يُنشأ عند أول استدعاء ويُعاد نفسه بعد ذلك. */
export function clientOf(db: SqliteHandle): DbClient {
  let client = clients.get(db);
  if (!client) {
    client = createSqliteClient(db);
    clients.set(db, client);
  }
  return client;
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
