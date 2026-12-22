// محوّل PostgreSQL لواجهة DbClient (M1.2b الدفعة 2، PR D، القرار 36 — docs/migration-plan.md القسم 4.8).
//
// غير موصول بشيء: لا يستورده الإنتاج بعد. يعكس سلوك محوّل SQLite (adapters/sqlite.ts) المرئي،
// إلا حيث تقول قاعدة صريحة غير ذلك (مذكورة عند موضعها أدناه وفي وصف الـ PR).
//
// تصميم المعاملات (مثل SQLite):
// - لا طابور جذري (M1.2b-3b PR 1، البند ت): العبارة الجذرية تُرسل إلى مجمّع Postgres.js مباشرةً، والمعاملة
//   الجذرية تحجز منه اتصالاً واحداً طول عمرها (sql.begin)، فتعمل معاملتان جذريتان على اتصالين في الوقت نفسه
//   وتتوازى القراءات الجذرية حتى `max`. ما يمنع تداخل الكتابات المعتمدة على بعضها هو العزل في PostgreSQL وقفل
//   المتجر (القرار 23، PRs 3b التالية)، لا هذا العميل. فوق `max` ينتظر الطلب في طابور المجمّع نفسه، فمع `max: 1`
//   (الجسر test-pg/bridge/worker.mjs) يبقى اتصال واحد. محوّل SQLite يُبقي طابوره (مقبض واحد).
// - النطاق: tx(fn) -> sql.begin، والمتداخلة -> savepoint. لكل نطاق طابور FIFO خاص به: العبارات
//   والمعاملات المتداخلة على نطاق واحد تُنفَّذ بترتيب الاستدعاء، ولو لم ينتظر المستدعي بينها.
//   قبل COMMIT أو ROLLBACK يُنتظَر أن يفرغ طابور النطاق، فلا تضيع عبارة أُطلقت ولم تُنتظر.
// - AsyncLocalStorage يحفظ النطاق الحالي: العميل الجذري داخل tx() يرمي الخطأ نفسه الذي يرميه
//   محوّل SQLite بدل انتظار الطابور إلى الأبد. وعميل نطاق أب يُستعمل داخل معاملة متداخلة مفتوحة
//   تُنفَّذ عباراته داخل تلك المتداخلة (كما في SQLite حيث الاتصال واحد) بدل انتظار طابور الأب.
// - الأخطاء: خطأ PostgreSQL يصل كما هو (الكائن نفسه، بـ code = SQLSTATE)، فيعمل dbErrorKind عليه.
// - المعاملة المُجهَضة: بعد عبارة فشلت بخطأ خادم يُجهض PostgreSQL المعاملة (أو نقطة الحفظ). إن ابتلع fn الخطأ
//   وانتهى بنجاح يرفض tx() بـ abortedTxError (code = SQLSTATE الفشل الأول، cause = ذلك الخطأ) ويتراجع، فلا ينجح
//   أبداً ما لم يُحفظ. العبارة التي يعالج fn فشلها تُنفَّذ داخل tx() متداخلة، فتتراجع نقطة حفظها وحدها.
//   وإن رمى fn يصل خطؤه هو كما هو.
//
// ترجمة نص العبارة (translateSql، دالة نقية): `?` -> `$1..$n`، و`rowid` -> `seq`، و`user` -> `actor`
// في العبارات التي تذكر الجدول audit فقط، وكلها خارج النصوص والمعرّفات المقتبسة والتعليقات.
// ترجمة `user` -> `actor` وإعادة تسمية المفتاح `actor` -> `user` في الصفوف مؤقتتان: تُحذفان آلياً
// (مع اختبار المسح في test-pg/pg-adapter-scan.test.js) يوم يُحذف SQLite ويصير الاسم `actor` في الشيفرة.

import { AsyncLocalStorage } from 'node:async_hooks';
import postgres from 'postgres';
import type { DbClient, Param, QueryResult, Row, RunResult, TxClient } from '../client.ts';

type Sql = postgres.Sql;
type TxSql = postgres.TransactionSql;

/** عبارة كتابة متعددة الجمل (DDL) بالبروتوكول البسيط، بلا معاملات ولا ترجمة. خاص بهذا المحوّل. */
export interface PgTxClient extends TxClient {
  exec(sql: string): Promise<void>;
}

export interface PgDbClient extends DbClient {
  exec(sql: string): Promise<void>;
  /** يُغلق الاتصالات إن كان المحوّل هو من أنشأها من سلسلة اتصال؛ مع `sql` مُمرَّر لا يفعل شيئاً (صاحبه يغلقه). */
  end(options?: { timeout?: number }): Promise<void>;
}

// ------------------------------------------------------------------ الترجمة

const IDENT_START = /[A-Za-z_\u0080-\uffff]/;
const IDENT_PART = /[A-Za-z0-9_$\u0080-\uffff]/;
const DOLLAR_TAG = /^\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/;

/** مقطع من نص العبارة: `code` شيفرة SQL، وغيرها نص أو معرّف مقتبس أو تعليق يُنسخ كما هو. */
export interface SqlSegment {
  code: boolean;
  text: string;
}

/**
 * يقسم نص العبارة إلى مقاطع شيفرة ومقاطع لا تُلمس: '...' (مع '' و E'\..')، و"..." (مع "")،
 * و-- حتى نهاية السطر، و/* *\/ المتداخلة، و$tag$...$tag$. المقطع غير المغلق يمتد حتى النهاية.
 */
export function splitSql(sql: string): SqlSegment[] {
  const out: SqlSegment[] = [];
  let code = '';
  let i = 0;
  const n = sql.length;
  const flush = (): void => {
    if (code) out.push({ code: true, text: code });
    code = '';
  };
  const other = (end: number): void => {
    flush();
    out.push({ code: false, text: sql.slice(i, end) });
    i = end;
  };
  while (i < n) {
    const c = sql[i] as string;
    const next = sql[i + 1];
    if (c === "'") {
      const prev = sql[i - 1];
      const escapes = (prev === 'E' || prev === 'e') && !IDENT_PART.test(sql[i - 2] ?? ' ');
      let j = i + 1;
      while (j < n) {
        if (escapes && sql[j] === '\\') { j += 2; continue; }
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") { j += 2; continue; }
          break;
        }
        j++;
      }
      other(Math.min(j + 1, n));
    } else if (c === '"') {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === '"') {
          if (sql[j + 1] === '"') { j += 2; continue; }
          break;
        }
        j++;
      }
      other(Math.min(j + 1, n));
    } else if (c === '-' && next === '-') {
      const j = sql.indexOf('\n', i);
      other(j === -1 ? n : j);
    } else if (c === '/' && next === '*') {
      let depth = 0;
      let j = i;
      while (j < n) {
        if (sql[j] === '/' && sql[j + 1] === '*') { depth++; j += 2; continue; }
        if (sql[j] === '*' && sql[j + 1] === '/') { depth--; j += 2; if (depth === 0) break; continue; }
        j++;
      }
      other(Math.min(j, n));
    } else if (c === '$' && !IDENT_PART.test(sql[i - 1] ?? ' ')) {
      const m = DOLLAR_TAG.exec(sql.slice(i));
      if (m) {
        const close = sql.indexOf(m[0], i + m[0].length);
        other(close === -1 ? n : close + m[0].length);
      } else {
        code += c;
        i++;
      }
    } else {
      code += c;
      i++;
    }
  }
  flush();
  return out;
}

export interface Translated {
  /** النص المُرسَل إلى PostgreSQL. */
  text: string;
  /** عدد العلامات `?` خارج النصوص والتعليقات. */
  placeholders: number;
  /** هل تذكر العبارة الجدول audit (فتُعاد تسمية المفتاح actor إلى user في صفوفها). */
  audit: boolean;
}

/** يمرّ على كلمات مقطع شيفرة (سلاسل حروف وأرقام) ويستدعي fn لكل معرّف يبدأ بحرف. */
const eachWord = (text: string, fn: (word: string) => string): string => {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (IDENT_PART.test(c)) {
      let j = i + 1;
      while (j < text.length && IDENT_PART.test(text[j] as string)) j++;
      const word = text.slice(i, j);
      out += IDENT_START.test(c) ? fn(word) : word;
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
};

/** هل في مقطع الشيفرة المعرّف `word` كلمةً كاملة (أي حالة أحرف). */
const hasWord = (text: string, word: string): boolean => {
  let found = false;
  eachWord(text, (w) => {
    if (w.toLowerCase() === word) found = true;
    return w;
  });
  return found;
};

/** هل المقطع (غير الشيفرة) هو المعرّف "audit" بين علامتي اقتباس مزدوجتين (أي حالة أحرف، كما يطابقه SQLite). */
const isQuotedAudit = (text: string): boolean => text.length === 7 && text.toLowerCase() === '"audit"';

/**
 * ترجمة نص عبارة SQLite إلى PostgreSQL (دالة نقية):
 * - `?` -> `$1..$n` بالترتيب. العلامة `$n` المكتوبة في الاستدعاء مرفوضة (الواجهة تستعمل `?` وحدها).
 * - المعرّف `rowid` (كلمة كاملة، أي حالة أحرف) -> `seq`: جداول PostgreSQL فيها `seq` بدل rowid.
 * - المعرّف `user` -> `actor` في العبارات التي تذكر المعرّف `audit` فقط (القرار 36 البند 2؛ `user` كلمة
 *   محجوزة في PostgreSQL و`SELECT user` يُرجع اسم الدور بصمت). يُحذف هذا البند حين يُحذف SQLite.
 *   والجدول المذكور بين علامتي اقتباس `"audit"` يُعدّ ذكراً له (PR F)؛ أما `"user"` المقتبس فيبقى كما هو
 *   (معرّف صريح، فيفشل في PostgreSQL بخطأ عمود غير موجود بدل أن يُرجع اسم الدور).
 * كل ذلك خارج النصوص '...' و"..." و$$...$$ والتعليقات. ملاحظة: `?` عامل في jsonb؛ لا jsonb في المخطط.
 */
export function translateSql(sql: string): Translated {
  const segments = splitSql(sql);
  const audit = segments.some((s) => (s.code ? hasWord(s.text, 'audit') : isQuotedAudit(s.text)));
  let placeholders = 0;
  let text = '';
  for (const s of segments) {
    if (!s.code) { text += s.text; continue; }
    if (/(^|[^A-Za-z0-9_$\u0080-\uffff])\$\d/.test(s.text)) {
      throw new Error('PostgreSQL adapter: write ? placeholders, not $n (the adapter numbers them itself)');
    }
    const words = eachWord(s.text, (w) => {
      const lw = w.toLowerCase();
      if (lw === 'rowid') return 'seq';
      if (audit && lw === 'user') return 'actor';
      return w;
    });
    text += words.replace(/\?/g, () => '$' + ++placeholders);
  }
  return { text, placeholders, audit };
}

// ------------------------------------------------------------------ المعاملات (params)

const MAX_INT64 = 2n ** 63n - 1n;
const MIN_INT64 = -(2n ** 63n);

const cannotBind = (index: number): TypeError =>
  Object.assign(new TypeError(`Provided value cannot be bound to PostgreSQL parameter ${index}.`), { code: 'ERR_INVALID_ARG_TYPE' });

/**
 * يحوّل معاملاً واحداً كما يربطه node:sqlite (محوّل SQLite) في موضع معامل عادي، إلا حيث تقول القاعدة 6 غير ذلك:
 * - undefined و boolean و symbol وأي كائن ليس ArrayBufferView (Date، كائن عادي، مصفوفة، دالة، ArrayBuffer):
 *   TypeError (ERR_INVALID_ARG_TYPE) كما في node:sqlite. (node:sqlite وحده يعامل كائناً في الموضع الأول كحزمة
 *   معاملات مسمّاة فيربط null ويُزيح ما بعده؛ هذا لا يُعكس: الواجهة لا تعرف إلا `?` الموضعية.)
 * - bigint خارج int64: TypeError (ERR_INVALID_ARG_VALUE) كما في node:sqlite؛ وداخله يمرّ كما هو.
 * - number صحيح خارج النطاق الآمن (|n| > 2^53-1): RangeError (القاعدة 6؛ SQLite يخزّنه REAL).
 * - number كسري يمرّ كما هو: في عمود BIGINT يرفضه PostgreSQL بخطئه هو (لا تقريب ولا تحويل).
 * - NaN -> null كما في SQLite. Infinity يمرّ كما هو.
 * - Uint8Array (وكل ArrayBufferView) -> Buffer على البايتات نفسها (القاعدة 6؛ SQLite يخزّنه BLOB).
 */
export function bindParam(value: unknown, index: number): unknown {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
      return value;
    case 'number':
      if (Number.isNaN(value)) return null;
      if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
        throw new RangeError(`PostgreSQL parameter ${index}: integer ${value} is outside the safe range (|n| <= 2^53-1); pass a bigint`);
      }
      return value;
    case 'bigint':
      if (value > MAX_INT64 || value < MIN_INT64) {
        throw Object.assign(new TypeError('BigInt value is too large to bind.'), { code: 'ERR_INVALID_ARG_VALUE' });
      }
      return value;
    default:
      if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      throw cannotBind(index);
  }
}

const bindAll = (params: readonly Param[], placeholders: number): unknown[] => {
  if (params.length !== placeholders) {
    // SQLite يربط null بصمت للعلامة الناقصة؛ القاعدة 7 تطلب خطأً صريحاً هنا. والزائد خطأ في المحوّلين.
    throw new RangeError(`PostgreSQL adapter: the statement has ${placeholders} ? placeholder(s) but ${params.length} parameter(s) were given`);
  }
  return params.map((v, i) => bindParam(v, i + 1));
};

// ------------------------------------------------------------------ النتائج

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/** int8 (BIGINT و COUNT و SUM لأعمدة integer) -> number؛ خارج النطاق الآمن يرمي ولا يفقد الدقة بصمت. */
export function parseInt8(text: string): number {
  const n = Number(text);
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`PostgreSQL int8 value ${text} is outside the safe integer range (|n| <= 2^53-1) and cannot be read as a JavaScript number`);
  }
  return n;
}

/** numeric (SUM لأعمدة bigint، AVG) -> number. الكسري يصير float؛ ما تجاوز 2^53-1 أو غير المنتهي يرمي. */
export function parseNumeric(text: string): number {
  const n = Number(text);
  if (!Number.isFinite(n) || Math.abs(n) > MAX_SAFE) {
    throw new RangeError(`PostgreSQL numeric value ${text} is outside the safe range (|n| <= 2^53-1) and cannot be read as a JavaScript number`);
  }
  return n;
}

const parseBytea = (text: string): Uint8Array =>
  // كما يُرجع node:sqlite الـ BLOB: Uint8Array عادية، لا Buffer.
  new Uint8Array(Buffer.from(text.startsWith('\\x') ? text.slice(2) : '', 'hex'));

const INT8 = 20;
const NUMERIC = 1700;
// محلّلات خاصة بكل عبارة (تعمل أيضاً فوق `sql` مُمرَّر بمحلّلاته). int8 و numeric يبقيان نصاً هنا
// ويُحوَّلان بعد اكتمال العبارة، فيصل خطأ النطاق رفضاً عادياً للـ Promise لا عطلاً في الاتصال.
// boolean -> 1/0 كما تُرجع SQLite نتائج المقارنة (مثل `(x IS NOT NULL) AS reviewed`).
const PARSERS = { [INT8]: null, [NUMERIC]: null, 16: (t: string) => (t === 't' ? 1 : 0), 17: parseBytea };

interface PgResult extends Array<Record<string, unknown>> {
  count: number | null;
  command: string;
  columns?: { name: string; type: number }[];
}

const WRITE_COMMANDS = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE']);

const notSupported = (): never => {
  throw new Error('lastInsertRowid is not supported on PostgreSQL: no production code reads it; use INSERT ... RETURNING');
};

/** نتيجة كتابة: `lastInsertRowid` خاصية غير معدودة ترمي عند قراءتها (فلا يكسر النسخ بـ ... الشكلَ). */
const runResult = <T extends { changes: number }>(base: T): T & RunResult => {
  Object.defineProperty(base, 'lastInsertRowid', { get: notSupported, enumerable: false });
  return base as T & RunResult;
};

function toRows(result: PgResult, audit: boolean): Row[] {
  const columns = result.columns ?? [];
  const convert = columns
    .filter((c) => c.type === INT8 || c.type === NUMERIC)
    .map((c) => [c.name, c.type === INT8 ? parseInt8 : parseNumeric] as const);
  const rows: Row[] = [];
  for (const r of result) {
    // صفوف بلا prototype كما يُرجعها node:sqlite.
    const row: Row = Object.create(null);
    for (const key of Object.keys(r)) row[audit && key === 'actor' ? 'user' : key] = r[key];
    for (const [name, parse] of convert) {
      const key = audit && name === 'actor' ? 'user' : name;
      const v = row[key];
      if (typeof v === 'string') row[key] = parse(v);
      else if (typeof v === 'bigint') row[key] = parse(String(v));
    }
    rows.push(row);
  }
  return rows;
}

// ------------------------------------------------------------------ الطوابير والنطاقات

const noop = (): void => {};

/** طابور FIFO: كل مهمة تبدأ بعد انتهاء سابقتها، بنجاح أو فشل. */
class Queue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(job: () => T | Promise<T>): Promise<T> {
    const result = this.tail.then(job);
    this.tail = result.then(noop, noop);
    return result;
  }

  /** ينتظر حتى يفرغ الطابور، بما فيه ما يُضاف أثناء الانتظار. */
  async idle(): Promise<void> {
    let seen: Promise<unknown>;
    do {
      seen = this.tail;
      await seen;
    } while (seen !== this.tail);
  }
}

interface Scope {
  /** false بعد انتهاء المعاملة: أي عبارة بعدها ترفض. */
  open: boolean;
  /** طابور عبارات هذا النطاق ومعاملاته المتداخلة، بترتيب الاستدعاء. */
  queue: Queue;
  /** مقبض Postgres.js لهذا النطاق (المعاملة أو نقطة الحفظ). */
  sql: TxSql;
  parent: Scope | null;
  /**
   * أول خطأ خادم (PostgresError بـ SQLSTATE) لعبارة نُفّذت على هذا النطاق نفسه. بعده يكون PostgreSQL قد أجهض
   * المعاملة (أو نقطة الحفظ)، فلا يجوز أن ينجح tx() ولو ابتلع fn الخطأ. لا تضبطه أخطاء العميل (عدد المعاملات،
   * الربط، تحليل الأعداد) لأنها لا تُجهض شيئاً، ولا فشل معاملة متداخلة (نقطة حفظها وحدها تتراجع).
   */
  failed: Error | null;
}

/** يحمل خطأ fn عبر sql.begin/savepoint كما هو: Postgres.js تستبدل خطأ 25P02 بأول فشل، وهذا يمنعها. */
class FnThrew {
  readonly error: unknown;
  constructor(error: unknown) {
    this.error = error;
  }
}

/** الخطأ الذي يرفض به tx() نطاقاً فشلت فيه عبارة بخطأ خادم وابتلع fn الخطأ ثم انتهى بنجاح. */
export function abortedTxError(first: Error): Error {
  const sqlstate = (first as { code?: unknown }).code;
  const code = typeof sqlstate === 'string' ? sqlstate : '25P02';
  return Object.assign(
    new Error(
      `PostgreSQL aborted the transaction after a failed statement (${code}: ${first.message}); its writes were rolled back ` +
        'although fn caught the error. Run a statement whose failure fn handles inside a nested tx(), so that only its savepoint is rolled back.',
      { cause: first },
    ),
    { code },
  );
}

export interface PostgresClientOptions extends postgres.Options<{}> {}

/**
 * يُنشئ عميلاً فوق PostgreSQL. `connection` سلسلة اتصال (تُمرَّر معها `options` إلى postgres() كما هي:
 * `max` و`prepare` و`onnotice`...) أو مقبض Postgres.js موجود (وحينها لا تُقبل `options`).
 * `prepare` يبقى افتراضيه كما في Postgres.js (true)؛ مع `prepare: false` (مُجمِّع Supabase للمعاملات)
 * تُرسَل العبارات غير مسمّاة. المحوّل يقرأ الإعداد من `sql.options.prepare` لكل عبارة.
 */
export function createPostgresClient(connection: string | Sql, options?: PostgresClientOptions): PgDbClient {
  let sql: Sql;
  let owned: boolean;
  if (typeof connection === 'string') {
    sql = postgres(connection, options ?? {});
    owned = true;
  } else {
    if (options !== undefined) throw new Error('PostgreSQL adapter: options apply only when the adapter opens the connection from a connection string');
    sql = connection;
    owned = false;
  }
  const prepare = sql.options.prepare !== false;

  const als = new AsyncLocalStorage<Scope>();

  const send = async (handle: Sql | TxSql, text: string, params: readonly Param[]): Promise<{ rows: Row[]; changes: number }> => {
    const t = translateSql(text);
    const values = bindAll(params, t.placeholders);
    const result = (await handle
      .unsafe(t.text, values as postgres.ParameterOrJSON<never>[], { prepare, simple: false })
      .parsers(PARSERS)) as unknown as PgResult;
    const changes = WRITE_COMMANDS.has(result.command) ? (result.count ?? 0) : 0;
    return { rows: toRows(result, t.audit), changes };
  };
  const queryOn = async (h: Sql | TxSql, text: string, params: readonly Param[]): Promise<QueryResult> => {
    const r = await send(h, text, params);
    return runResult({ rows: r.rows, changes: r.changes });
  };
  const oneOn = async (h: Sql | TxSql, text: string, params: readonly Param[]): Promise<Row | undefined> =>
    (await send(h, text, params)).rows[0];
  const allOn = async (h: Sql | TxSql, text: string, params: readonly Param[]): Promise<Row[]> =>
    (await send(h, text, params)).rows;
  const runOn = async (h: Sql | TxSql, text: string, params: readonly Param[]): Promise<RunResult> =>
    runResult({ changes: (await send(h, text, params)).changes });
  const execOn = async (h: Sql | TxSql, text: string): Promise<void> => {
    await h.unsafe(text).simple();
  };

  const live = (scope: Scope): void => {
    if (!scope.open) throw new Error('المعاملة انتهت؛ لا تستعمل العميل المُمرَّر خارج fn');
  };

  // الرسالة نفسها التي يرميها محوّل SQLite.
  const rejectInsideTx = (): void => {
    const s = als.getStore();
    if (s && s.open) throw new Error('لا تستعمل العميل الجذري داخل tx()؛ استعمل العميل المُمرَّر إلى fn');
  };

  // عميل نطاق أب داخل معاملة متداخلة مفتوحة منه: يعمل داخل المتداخلة الأعمق (كما في SQLite، اتصال واحد)
  // بدل انتظار طابور الأب الذي تشغله المتداخلة نفسها (وهذا كان سيعني انتظاراً أبدياً).
  const target = (scope: Scope): Scope => {
    const cur = als.getStore();
    if (!cur || cur === scope || !cur.open) return scope;
    for (let s = cur.parent; s; s = s.parent) if (s === scope) return cur;
    return scope;
  };

  const onScope = <T>(scope: Scope, job: (t: Scope) => Promise<T>): Promise<T> => {
    try {
      live(scope);
    } catch (e) {
      return Promise.reject(e);
    }
    const t = target(scope);
    return t.queue.run(() => {
      live(t);
      return job(t);
    });
  };

  // يشغّل fn داخل النطاق، ثم ينتظر طابوره حتى يفرغ قبل أن يُغلق (فتصل إلى COMMIT عبارةٌ أُطلقت ولم تُنتظر).
  // async دائماً: Postgres.js تطبّق Promise.all على مصفوفة تُرجعها الدالة مباشرةً، أما Promise فتمرّ قيمته كما هي.
  // إن رمى fn يُحمل خطؤه في FnThrew (يُفكّ خارج begin/savepoint). وإن انتهى بنجاح بعد عبارة فشلت بخطأ خادم
  // على هذا النطاق يُرمى abortedTxError، فيمرّ Postgres.js في مسار التراجع ولا يُثبَّت شيء.
  const runScope = async <T>(scope: Scope, fn: (tx: TxClient) => Promise<T>): Promise<T> => {
    let value: T;
    try {
      value = await als.run(scope, () => fn(scopedClient(scope)));
    } catch (err) {
      await scope.queue.idle();
      scope.open = false;
      throw new FnThrew(err);
    }
    try {
      await scope.queue.idle();
    } finally {
      scope.open = false;
    }
    if (scope.failed) throw abortedTxError(scope.failed);
    return value;
  };

  const unwrap = (err: unknown): never => {
    throw err instanceof FnThrew ? err.error : err;
  };

  // خطأ خادم من عبارة على النطاق t يعلّم t وحده.
  const isServerError = (e: unknown): e is Error =>
    e instanceof sql.PostgresError && typeof (e as { code?: unknown }).code === 'string';
  const statement = <T>(scope: Scope, job: (t: Scope) => Promise<T>): Promise<T> =>
    onScope(scope, async (t) => {
      try {
        return await job(t);
      } catch (e) {
        if (isServerError(e) && !t.failed) t.failed = e;
        throw e;
      }
    });

  const nestedTx = <T>(parent: Scope, fn: (tx: TxClient) => Promise<T>): Promise<T> =>
    onScope(parent, async (p) => {
      return (await p.sql
        .savepoint((sp) => {
          const child: Scope = { open: true, queue: new Queue(), sql: sp, parent: p, failed: null };
          return runScope(child, fn);
        })
        .catch(unwrap)) as T;
    });

  const scopedClient = (scope: Scope): PgTxClient => ({
    dialect: 'postgres',
    query: (text, params = []) => statement(scope, (t) => queryOn(t.sql, text, params)),
    one: (text, params = []) => statement(scope, (t) => oneOn(t.sql, text, params)),
    all: (text, params = []) => statement(scope, (t) => allOn(t.sql, text, params)),
    run: (text, params = []) => statement(scope, (t) => runOn(t.sql, text, params)),
    exec: (text) => statement(scope, (t) => execOn(t.sql, text)),
    tx: (fn) => nestedTx(scope, fn),
  });

  // المعاملة الجذرية تحجز اتصالاً من المجمّع (sql.begin) ولا تنتظر غيرها من معاملات هذا العميل (البند ت).
  const rootTx = async <T>(fn: (tx: TxClient) => Promise<T>): Promise<T> => {
    rejectInsideTx();
    return (await sql
      .begin((h) => {
        const scope: Scope = { open: true, queue: new Queue(), sql: h, parent: null, failed: null };
        return runScope(scope, fn);
      })
      .catch(unwrap)) as T;
  };

  // الدوال الجذرية async: الرفض يصير Promise مرفوضاً لا رمياً متزامناً. العبارة تذهب إلى المجمّع مباشرةً (البند ت).
  const onRoot = async <T>(job: () => Promise<T>): Promise<T> => {
    rejectInsideTx();
    return job();
  };

  return {
    dialect: 'postgres',
    query: (text, params = []) => onRoot(() => queryOn(sql, text, params)),
    one: (text, params = []) => onRoot(() => oneOn(sql, text, params)),
    all: (text, params = []) => onRoot(() => allOn(sql, text, params)),
    run: (text, params = []) => onRoot(() => runOn(sql, text, params)),
    exec: (text) => onRoot(() => execOn(sql, text)),
    tx: rootTx,
    end: async (opts) => {
      if (owned) await sql.end(opts ?? {});
    },
  };
}
