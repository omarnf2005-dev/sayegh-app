// M1 (المراجعة الهندسية 2027-01-01): حجم القاعدة مقابل حدّ الباقة (باقة Supabase المجانية 500 MB)، فيرى مالك المنصة الامتلاء قبل أن تتوقف الكتابة.
// القياس رخيص: pg_database_size على PostgreSQL (يكفيه حق CONNECT الذي للتطبيق)، وعدد الصفحات في حجمها على SQLite. والحدّ من DB_SIZE_LIMIT_MB
// (الافتراضي 500)، والمستويات: ok تحت 80%، وwarn من 80%، وfull من 95%.
import { clientOf } from './client-of.ts';

export const WARN_PCT = 80, FULL_PCT = 95;
export type SizeLevel = 'ok' | 'warn' | 'full';
export type DbSize = { bytes: number; limit: number; pct: number; level: SizeLevel };

/** الحدّ بالبايت: DB_SIZE_LIMIT_MB عدد موجب، وإلا 500 MB. */
export function sizeLimit(env: NodeJS.ProcessEnv = process.env): number {
  const mb = Number(env['DB_SIZE_LIMIT_MB']);
  return (Number.isFinite(mb) && mb > 0 ? mb : 500) * 1024 * 1024;
}

/** المستوى لحجم وحدّ معطيين؛ النسبة بمنزلة عشرية واحدة. */
export function sizeLevel(bytes: number, limit: number): DbSize {
  const pct = Math.round((bytes / limit) * 1000) / 10;
  return { bytes, limit, pct, level: pct >= FULL_PCT ? 'full' : pct >= WARN_PCT ? 'warn' : 'ok' };
}

/** حجم القاعدة الآن بالبايت. */
export async function dbBytes(db: any): Promise<number> {
  const c = clientOf(db);
  if (c.dialect === 'postgres') return Number((await c.one('SELECT pg_database_size(current_database()) AS b', []))!.b);
  const n = await c.one('PRAGMA page_count', []), s = await c.one('PRAGMA page_size', []);
  return Number(n!.page_count) * Number(s!.page_size);
}

export async function dbSize(db: any, env: NodeJS.ProcessEnv = process.env): Promise<DbSize> {
  return sizeLevel(await dbBytes(db), sizeLimit(env));
}

/** للمهمة الخلفية: سطر في السجل حين يبلغ الحجم warn أو full، بالأرقام وحدها. */
export async function sizeCheck(db: any, log: (...a: any[]) => void = console.warn): Promise<DbSize> {
  const r = await dbSize(db);
  if (r.level !== 'ok') log('[db-size]', JSON.stringify(r));
  return r;
}
