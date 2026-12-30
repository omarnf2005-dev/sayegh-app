// M1.2b batch 1: numbered-SQL migration runner for PostgreSQL (plan 4.7). Forward-only, no rollback.
// Locking: each step takes a transaction-scoped advisory lock (pg_advisory_xact_lock) so two runners
// started at once serialize. That is migration-time only; decision 23 (no advisory locks on the per-store write path) is unaffected.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type postgres from 'postgres';

type Sql = postgres.Sql;
type Tx = postgres.TransactionSql;

export interface MigrationFile { version: number; name: string; file: string; checksum: string; sql: string }
export interface MigrateResult { applied: string[]; skipped: string[] }
export interface MigrateOptions {
  dir?: string;
  now?: () => number;
  /** How long to wait for the runner's advisory lock, in ms (default 60000). Enforced with lock_timeout, which PostgreSQL applies to advisory lock waits too. */
  lockWaitMs?: number;
  /** lock_timeout for the statements of one migration (SET LOCAL), in ms (default 10000): DDL waiting on a table lock fails fast and rolls back. */
  lockTimeoutMs?: number;
}
export interface MigrationRef { version: number; name: string }
export interface MigrationStatus { applied: MigrationRef[]; pending: MigrationRef[]; problems: string[] }

export const DEFAULT_LOCK_WAIT_MS = 60_000;
export const DEFAULT_LOCK_TIMEOUT_MS = 10_000;

export const MIGRATIONS_DIR = join(import.meta.dirname, 'migrations');
// Arbitrary constant key for the runner's advisory lock (used for migrations only).
const LOCK_KEY = 7_124_000_001;
const FILE_RE = /^(\d{4})_([a-z0-9_]+)\.sql$/;

// Checksum is SHA-256 over the file text with CRLF normalised, so a Windows checkout does not look like tampering.
export const checksumOf = (text: string): string => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

export function loadMigrations(dir: string = MIGRATIONS_DIR): MigrationFile[] {
  const out: MigrationFile[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.sql')) continue;
    const m = FILE_RE.exec(file);
    if (!m) throw new Error(`migration file name must look like 0001_name.sql: ${file}`);
    const version = Number(m[1]);
    if (out.some((x) => x.version === version)) throw new Error(`duplicate migration number ${m[1]}`);
    const sql = readFileSync(join(dir, file), 'utf8');
    out.push({ version, name: m[2] as string, file, checksum: checksumOf(sql), sql });
  }
  return out;
}

interface AppliedRow { version: number; name: string; checksum: string }

const LOCK_NOT_AVAILABLE = '55P03';
const isLockTimeout = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === LOCK_NOT_AVAILABLE;

function positiveMs(value: number | undefined, fallback: number, label: string): number {
  const v = value ?? fallback;
  // 0 would mean "no timeout" in PostgreSQL, which is exactly what this option exists to prevent.
  if (!Number.isInteger(v) || v < 1 || v > 2_147_483_647) throw new Error(`${label} must be an integer number of milliseconds between 1 and 2147483647`);
  return v;
}

// Integrity problems of the applied rows against the files on disk. Pure, shared by migrate (which refuses) and status (which reports).
export function integrityProblems(all: MigrationFile[], applied: AppliedRow[]): { problems: string[]; outOfOrder: MigrationFile[] } {
  const problems: string[] = [];
  for (const row of applied) {
    const f = all.find((x) => x.version === row.version);
    if (!f) problems.push(`migration ${row.version} (${row.name}) is applied but its file is missing`);
    else if (f.checksum !== row.checksum) problems.push(`checksum mismatch for applied migration ${f.file}: the file changed after it was applied`);
  }
  const done = new Set(applied.map((r) => r.version));
  const highest = applied.reduce((m, r) => Math.max(m, r.version), 0);
  const outOfOrder = all.filter((f) => f.version < highest && !done.has(f.version));
  if (outOfOrder.length) {
    problems.push(`out-of-order migration${outOfOrder.length > 1 ? 's' : ''}: ${outOfOrder.map((f) => f.file).join(', ')} ${outOfOrder.length > 1 ? 'have' : 'has'} a version lower than the highest applied version ${highest} and ${outOfOrder.length > 1 ? 'are' : 'is'} not applied`);
  }
  return { problems, outOfOrder };
}

// M1.2b batch 4, PR 4.9 (condition (1) of the review of 4.7): the role that runs the migrations must own the tables, or be a member of
// dhahab_migrator (the owner role of 0002 in production); any other role is refused before anything is changed. dhahab_app is neither,
// so the application can never run them. A database with no table yet (the first migration) has no owner to compare with.
export async function assertRunner(tx: Tx | Sql): Promise<void> {
  const [r] = await tx<{ who: string; tables: number; foreign: number; migrator: boolean }[]>`
    SELECT current_user::text AS who,
      (SELECT count(*)::int FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')) AS tables,
      (SELECT count(*)::int FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
        AND NOT pg_has_role(current_user, c.relowner, 'MEMBER')) AS foreign,
      COALESCE((SELECT pg_has_role(current_user, r.oid, 'MEMBER') FROM pg_roles r WHERE r.rolname = 'dhahab_migrator'), false) AS migrator`;
  if (!r || r.tables === 0 || r.foreign === 0 || r.migrator) return;
  throw Object.assign(new Error(`migration runner role ${r.who} neither owns the tables nor is a member of dhahab_migrator: refusing to migrate`), { code: 'MIGRATION_ROLE' });
}

// One migration step in one transaction, under the advisory lock. Verifies the runner's role and every applied checksum first.
async function step(tx: Tx, all: MigrationFile[], target: MigrationFile, now: number, lockWaitMs: number, lockTimeoutMs: number): Promise<'applied' | 'skipped'> {
  // lock_timeout also bounds the advisory lock wait (verified against PostgreSQL 16), so the wait gets its own budget.
  await tx.unsafe(`SET LOCAL lock_timeout = ${lockWaitMs}`);
  try {
    await tx`SELECT pg_advisory_xact_lock(${LOCK_KEY})`;
  } catch (e) {
    if (isLockTimeout(e)) {
      throw Object.assign(new Error(`timed out after ${lockWaitMs} ms waiting for the migration advisory lock: another migration run may be in progress`), { code: LOCK_NOT_AVAILABLE, cause: e });
    }
    throw e;
  }
  // From here on every statement of this migration, DDL included, fails fast instead of queueing behind a table lock.
  await tx.unsafe(`SET LOCAL lock_timeout = ${lockTimeoutMs}`);
  await assertRunner(tx);
  try {
    await tx.unsafe(`CREATE TABLE IF NOT EXISTS schema_migrations(
      version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at BIGINT NOT NULL)`);
    const applied = await tx<AppliedRow[]>`SELECT version, name, checksum FROM schema_migrations ORDER BY version`;
    const { problems } = integrityProblems(all, applied);
    if (problems.length) throw new Error(problems[0]);
    if (applied.some((r) => r.version === target.version)) return 'skipped';
    await tx.unsafe(target.sql);
    await tx`INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (${target.version}, ${target.name}, ${target.checksum}, ${now})`;
    return 'applied';
  } catch (e) {
    if (isLockTimeout(e)) {
      throw Object.assign(new Error(`migration ${target.file} rolled back: lock_timeout of ${lockTimeoutMs} ms expired waiting for a table lock`), { code: LOCK_NOT_AVAILABLE, cause: e });
    }
    throw e;
  }
}

export async function migrate(sql: Sql, opts: MigrateOptions = {}): Promise<MigrateResult> {
  const lockWaitMs = positiveMs(opts.lockWaitMs, DEFAULT_LOCK_WAIT_MS, 'lockWaitMs');
  const lockTimeoutMs = positiveMs(opts.lockTimeoutMs, DEFAULT_LOCK_TIMEOUT_MS, 'lockTimeoutMs');
  const all = loadMigrations(opts.dir);
  const result: MigrateResult = { applied: [], skipped: [] };
  const clock = opts.now ?? Date.now;
  for (const m of all) {
    const r = await sql.begin((tx) => step(tx, all, m, clock(), lockWaitMs, lockTimeoutMs));
    result[r].push(m.file);
  }
  return result;
}

// Read-only report. No advisory lock, no DDL, and schema_migrations is not created: a READ ONLY transaction enforces that.
export async function status(sql: Sql, opts: { dir?: string } = {}): Promise<MigrationStatus> {
  const all = loadMigrations(opts.dir);
  const applied = await sql.begin('read only', async (tx) => {
    const found = await tx<{ t: string | null }[]>`SELECT to_regclass('schema_migrations')::text AS t`;
    if (found[0]?.t == null) return [] as AppliedRow[];
    return await tx<AppliedRow[]>`SELECT version, name, checksum FROM schema_migrations ORDER BY version`;
  });
  const done = new Set(applied.map((r) => r.version));
  return {
    applied: applied.map((r) => ({ version: r.version, name: r.name })),
    pending: all.filter((f) => !done.has(f.version)).map((f) => ({ version: f.version, name: f.name })),
    problems: integrityProblems(all, applied).problems,
  };
}
