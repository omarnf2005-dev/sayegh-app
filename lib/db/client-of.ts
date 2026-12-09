// عميل واحد لكل مقبض خام (M1.2.11-0 — docs/migration-plan.md القسم 4.10).
//
// المحوّل يبني طابور معاملات خاصاً به؛ عميلان فوق مقبض واحد لا يرى أحدهما طابور الآخر،
// فتتداخل معاملتاهما (`cannot start a transaction within a transaction`). لذلك يجب أن
// يمرّ كل مستعمل للمقبض عبر هذه الدالة. لا تستعملها وحدة إنتاج بعد.

import { createSqliteClient } from './adapters/sqlite.ts';
import type { SqliteHandle } from './adapters/sqlite.ts';
import type { DbClient } from './client.ts';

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
