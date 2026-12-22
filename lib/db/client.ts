// واجهة قاعدة البيانات غير المتزامنة (M1.2.1 — docs/migration-plan.md القسم 4.8).
//
// هذا الملف نوع فقط: لا يُنفَّذ فيه شيء ولا يستدعيه الإنتاج بعد. الوحدات تنتقل إليه لاحقاً
// في دفعات (M1.2.2+)، وليس في هذا الملف أي تحويل لوحدة موجودة.
//
// قواعد الاستعمال:
// - العلامة المستعملة في SQL هي `?` كما اليوم. عند الانتقال إلى PostgreSQL (M1.2b) يُترجَم
//   `?` إلى `$1..$n` داخل المحوّل (adapters/postgres.ts) وحده، فلا تُكتب `$n` في الاستدعاءات.
// - `tx(fn)` يُمرِّر إلى `fn` عميلاً مرتبطاً بالمعاملة نفسها. داخل `fn` استعمل هذا العميل
//   حصراً؛ العميل الجذري (DbClient) داخل المعاملة يرمي خطأً بدل الانتظار إلى الأبد.
// - كل الاستدعاءات تُرجع Promise، وتُرفض بالخطأ الأصلي نفسه (بلا تغليف ولا إعادة كتابة).

/** قيمة مُمرَّرة كمعامل لعبارة SQL. */
export type Param = string | number | bigint | Uint8Array | null;

/** صف نتيجة: مفاتيحه أسماء الأعمدة كما تُرجعها SQLite. */
export type Row = Record<string, unknown>;

/** نتيجة عبارة كتابة. */
export interface RunResult {
  /** عدد الصفوف التي تغيّرت بآخر عبارة كتابة. */
  changes: number | bigint;
  /** آخر معرّف صف أُدرج على الاتصال. */
  lastInsertRowid: number | bigint;
}

/**
 * نتيجة `query`: الصفوف مع عدّادي الكتابة.
 * ملاحظة: `changes` و`lastInsertRowid` تُقرآن بعد تنفيذ العبارة مباشرةً من الاتصال؛
 * لعبارات SELECT لا تحمل قيمتهما معنى (استعمل `rows` لها).
 */
export interface QueryResult extends RunResult {
  rows: Row[];
}

/** نوع القاعدة تحت المحوّل (M1.2b-3b PR 2): يختار به `lockStore` نص عبارة قفل المتجر. */
export type Dialect = 'sqlite' | 'postgres';

/** العميل المرتبط بمعاملة واحدة. يصلح للاستعمال فقط أثناء تنفيذ `fn` الذي استلمه. */
export interface TxClient {
  readonly dialect: Dialect;
  query(sql: string, params?: readonly Param[]): Promise<QueryResult>;
  /** أول صف أو undefined إن لم يوجد. */
  one(sql: string, params?: readonly Param[]): Promise<Row | undefined>;
  all(sql: string, params?: readonly Param[]): Promise<Row[]>;
  run(sql: string, params?: readonly Param[]): Promise<RunResult>;
  /** معاملة متداخلة عبر SAVEPOINT على الاتصال نفسه. */
  tx<T>(fn: (tx: TxClient) => Promise<T>): Promise<T>;
}

/** العميل الجذري. في محوّل SQLite تنتظر كل عبارة منه دورها في طابور الاتصال الواحد؛ وفي محوّل PostgreSQL تذهب إلى المجمّع مباشرةً (M1.2b-3b PR 1). */
export interface DbClient {
  readonly dialect: Dialect;
  query(sql: string, params?: readonly Param[]): Promise<QueryResult>;
  one(sql: string, params?: readonly Param[]): Promise<Row | undefined>;
  all(sql: string, params?: readonly Param[]): Promise<Row[]>;
  run(sql: string, params?: readonly Param[]): Promise<RunResult>;
  /**
   * معاملة على الاتصال. في محوّل SQLite تُنفَّذ بعد انتهاء أي معاملة أو عبارة سابقة في الطابور؛ وفي محوّل
   * PostgreSQL تحجز اتصالاً من المجمّع فتعمل بالتوازي مع غيرها، وعبارات المعاملة الواحدة لا تتداخل مع عبارات
   * معاملة أخرى في الحالتين. تُرجع قيمة `fn` عند النجاح، وتتراجع وتعيد
   * الخطأ الأصلي نفسه عند الرمي.
   */
  tx<T>(fn: (tx: TxClient) => Promise<T>): Promise<T>;
}
