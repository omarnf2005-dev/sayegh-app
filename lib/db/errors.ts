// تصنيف أخطاء قاعدة البيانات (M1.2b الدفعة 2، PR A — docs/migration-plan.md القسم 4.8).
//
// يفهم خطأ PostgreSQL (e.code = SQLSTATE) وخطأ node:sqlite (e.errcode رقمي، وe.code فيه 'ERR_SQLITE_ERROR')،
// فلا تحتاج الشيفرة إلى مطابقة نص الرسالة. لا يعتمد على المحوّل ولا يستورد شيئاً.

export type DbErrorKind = 'unique' | 'foreign_key' | 'not_null' | 'check' | 'trigger' | 'other';

const PG: Record<string, DbErrorKind> = {
  '23505': 'unique',
  '23503': 'foreign_key',
  '23502': 'not_null',
  '23514': 'check',
  P0001: 'trigger',
};

// 2067 = UNIQUE، 1555 = PRIMARY KEY، 787 = FOREIGN KEY، 1299 = NOT NULL، 275 = CHECK، 1811 = TRIGGER
const SQLITE: Record<number, DbErrorKind> = {
  2067: 'unique',
  1555: 'unique',
  787: 'foreign_key',
  1299: 'not_null',
  275: 'check',
  1811: 'trigger',
};

const UNIQUE_TEXT = [/UNIQUE constraint failed/i, /duplicate key value violates unique constraint/i];

/** يصنّف الخطأ؛ أي مدخل ليس Error يعطي 'other'. الرمز يُقدَّم على النص، والنص احتياط فقط للتفرّد. */
export function dbErrorKind(e: unknown): DbErrorKind {
  if (!(e instanceof Error)) return 'other';
  const { code, errcode } = e as { code?: unknown; errcode?: unknown };
  if (typeof code === 'string' && Object.hasOwn(PG, code)) return PG[code] as DbErrorKind;
  if (typeof errcode === 'number' && Object.hasOwn(SQLITE, errcode)) return SQLITE[errcode] as DbErrorKind;
  if (UNIQUE_TEXT.some((re) => re.test(e.message))) return 'unique';
  return 'other';
}
