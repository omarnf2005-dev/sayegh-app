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
export interface MigrateOptions { dir?: string; now?: () => number }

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

// One migration step in one transaction, under the advisory lock. Verifies every applied checksum first.
async function step(tx: Tx, all: MigrationFile[], target: MigrationFile, now: number): Promise<'applied' | 'skipped'> {
  await tx`SELECT pg_advisory_xact_lock(${LOCK_KEY})`;
  await tx.unsafe(`CREATE TABLE IF NOT EXISTS schema_migrations(
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at BIGINT NOT NULL)`);
  const applied = await tx<AppliedRow[]>`SELECT version, name, checksum FROM schema_migrations ORDER BY version`;
  for (const row of applied) {
    const f = all.find((x) => x.version === row.version);
    if (!f) throw new Error(`migration ${row.version} (${row.name}) is applied but its file is missing`);
    if (f.checksum !== row.checksum) throw new Error(`checksum mismatch for applied migration ${f.file}: the file changed after it was applied`);
  }
  if (applied.some((r) => r.version === target.version)) return 'skipped';
  await tx.unsafe(target.sql);
  await tx`INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (${target.version}, ${target.name}, ${target.checksum}, ${now})`;
  return 'applied';
}

export async function migrate(sql: Sql, opts: MigrateOptions = {}): Promise<MigrateResult> {
  const all = loadMigrations(opts.dir);
  const result: MigrateResult = { applied: [], skipped: [] };
  const clock = opts.now ?? Date.now;
  for (const m of all) {
    const r = await sql.begin((tx) => step(tx, all, m, clock()));
    result[r].push(m.file);
  }
  return result;
}
