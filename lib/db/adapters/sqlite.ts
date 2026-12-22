// محوّل SQLite لواجهة DbClient (M1.2.1 — docs/migration-plan.md القسم 4.8).
//
// يلفّ مقبض node:sqlite الذي يُرجعه db.js (`open()`) دون أن يغيّر شيئاً فيه: لا SQL جديد،
// ولا ترحيل. المحوّل يُصدر BEGIN/SAVEPOINT بنفسه عبر exec.
//
// تصميم المعاملات:
// - الطابور: كل عبارة جذرية و كل tx() جذرية تنتظر دورها في طابور FIFO واحد للاتصال.
//   معاملة لا تبدأ قبل انتهاء سابقتها، فلا تتداخل عبارات معاملتين.
// - النطاق: tx(fn) تُمرّر إلى fn عميلاً مربوطاً بنطاق المعاملة. النطاق يُحفظ في
//   AsyncLocalStorage، فيُكشَف الاستدعاء الجذري من داخل المعاملة ويُرمى خطأ بدل انتظار
//   الطابور إلى ما لا نهاية (deadlock).
// - المتداخلة: tx داخل معاملة تُنفَّذ بـ SAVEPOINT باسم فريد، وتتسلسل على طابور الأب.
// - الأخطاء: الخطأ الذي يرمي من fn (أو من COMMIT) يُعاد كما هو. فشل ROLLBACK يُبتلع
//   حتى يصل الخطأ الأصلي.

import { AsyncLocalStorage } from 'node:async_hooks';
import type { DbClient, Param, QueryResult, Row, RunResult, TxClient } from '../client.ts';

/** الجزء من عبارة node:sqlite الذي يستعمله المحوّل. */
export interface SqliteStatement {
  all(...params: Param[]): unknown[];
  get(...params: Param[]): unknown;
  run(...params: Param[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}

/** الجزء من DatabaseSync الذي يستعمله المحوّل (وهو ما يُرجعه db.js في الكائن db). */
export interface SqliteHandle {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
}

const noop = (): void => {};

/** طابور FIFO: كل مهمة تبدأ بعد انتهاء سابقتها، بنجاح أو فشل. */
class Queue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(job: () => T | Promise<T>): Promise<T> {
    const result = this.tail.then(job);
    this.tail = result.then(noop, noop);
    return result;
  }
}

interface Scope {
  /** false بعد انتهاء المعاملة: أي عبارة بعدها ترفض. */
  open: boolean;
  /** طابور المعاملات المتداخلة داخل هذا النطاق. */
  queue: Queue;
  /** عدّاد أسماء نقاط الحفظ، مشترك بين النطاق الجذري وفروعه. */
  ids: { n: number };
}

/** يُنشئ عميلاً غير متزامن فوق مقبض SQLite مفتوح. لا يُغلق المقبض: صاحبه هو من يغلقه. */
export function createSqliteClient(handle: SqliteHandle): DbClient {
  const als = new AsyncLocalStorage<Scope>();
  const rootQueue = new Queue();

  const queryOn = (sql: string, params: readonly Param[]): QueryResult => {
    const rows = handle.prepare(sql).all(...params) as Row[];
    // changes() و last_insert_rowid() على مستوى الاتصال: لعبارات SELECT لا معنى لهما.
    const meta = handle
      .prepare('SELECT changes() AS changes, last_insert_rowid() AS lastInsertRowid')
      .get() as RunResult;
    return { rows, changes: meta.changes, lastInsertRowid: meta.lastInsertRowid };
  };
  const oneOn = (sql: string, params: readonly Param[]): Row | undefined =>
    handle.prepare(sql).get(...params) as Row | undefined;
  const allOn = (sql: string, params: readonly Param[]): Row[] =>
    handle.prepare(sql).all(...params) as Row[];
  const runOn = (sql: string, params: readonly Param[]): RunResult => {
    const r = handle.prepare(sql).run(...params);
    return { changes: r.changes, lastInsertRowid: r.lastInsertRowid };
  };

  const live = (scope: Scope): void => {
    if (!scope.open) throw new Error('المعاملة انتهت؛ لا تستعمل العميل المُمرَّر خارج fn');
  };

  const rejectInsideTx = (): void => {
    const s = als.getStore();
    if (s && s.open) throw new Error('لا تستعمل العميل الجذري داخل tx()؛ استعمل العميل المُمرَّر إلى fn');
  };

  const tryExec = (sql: string): void => {
    try {
      handle.exec(sql);
    } catch {
      // الخطأ الأصلي هو ما يُعاد إلى المستدعي، لا فشل التراجع.
    }
  };

  const scopedClient = (scope: Scope): TxClient => ({
    dialect: 'sqlite',
    query: async (sql, params = []) => {
      live(scope);
      return queryOn(sql, params);
    },
    one: async (sql, params = []) => {
      live(scope);
      return oneOn(sql, params);
    },
    all: async (sql, params = []) => {
      live(scope);
      return allOn(sql, params);
    },
    run: async (sql, params = []) => {
      live(scope);
      return runOn(sql, params);
    },
    tx: (fn) => nestedTx(scope, fn),
  });

  const nestedTx = <T>(parent: Scope, fn: (tx: TxClient) => Promise<T>): Promise<T> =>
    parent.queue.run(async () => {
      live(parent);
      const name = 'sp' + parent.ids.n++;
      handle.exec('SAVEPOINT ' + name);
      const child: Scope = { open: true, queue: new Queue(), ids: parent.ids };
      try {
        const result = await als.run(child, () => fn(scopedClient(child)));
        handle.exec('RELEASE ' + name);
        return result;
      } catch (err) {
        tryExec(`ROLLBACK TO ${name}; RELEASE ${name}`);
        throw err;
      } finally {
        child.open = false;
      }
    });

  const rootTx = async <T>(fn: (tx: TxClient) => Promise<T>): Promise<T> => {
    rejectInsideTx();
    return rootQueue.run(async () => {
      const scope: Scope = { open: true, queue: new Queue(), ids: { n: 0 } };
      handle.exec('BEGIN');
      try {
        const result = await als.run(scope, () => fn(scopedClient(scope)));
        handle.exec('COMMIT');
        return result;
      } catch (err) {
        tryExec('ROLLBACK');
        throw err;
      } finally {
        scope.open = false;
      }
    });
  };

  // الدوال الجذرية async: الرفض يصير Promise مرفوضاً لا رمياً متزامناً.
  const onRoot = async <T>(job: () => T): Promise<T> => {
    rejectInsideTx();
    return rootQueue.run(job);
  };

  return {
    dialect: 'sqlite',
    query: (sql, params = []) => onRoot(() => queryOn(sql, params)),
    one: (sql, params = []) => onRoot(() => oneOn(sql, params)),
    all: (sql, params = []) => onRoot(() => allOn(sql, params)),
    run: (sql, params = []) => onRoot(() => runOn(sql, params)),
    tx: rootTx,
  };
}
