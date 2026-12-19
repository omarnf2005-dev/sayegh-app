// TEST-ONLY (M1.2b batch 2, PR E): the template database of the PostgreSQL run. Every database the bridge opens is
// cloned from it (CREATE DATABASE ... TEMPLATE), so the migrations run once per run, not once per database.
// Never imported by production code.
import postgres from 'postgres';
import { migrate } from '../../lib/db/migrate.ts';

/**
 * TEST-ONLY view, created in the template database only (never in a migration): the part of SQLite's sqlite_master
 * that the code and the tests read. Tables give their constraints as `sql`, so the `items` row carries the CHECK text
 * with 'مُسلَّمة' and db.js migrate() returns early; indexes give their definition.
 */
export const SQLITE_MASTER_VIEW = `CREATE VIEW sqlite_master AS
  SELECT 'table'::text AS type, c.relname::text AS name, c.relname::text AS tbl_name,
    ('CREATE TABLE ' || c.relname || '(' ||
      COALESCE((SELECT string_agg(pg_get_constraintdef(k.oid), ', ' ORDER BY k.conname) FROM pg_constraint k WHERE k.conrelid = c.oid), '') ||
      ')')::text AS sql
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind = 'r'
  UNION ALL
  SELECT 'index', indexname::text, tablename::text, indexdef::text FROM pg_indexes WHERE schemaname = 'public'`;

const noop = () => {};
const ident = (name) => {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`unsafe database name: ${name}`);
  return name;
};

export const adminConnection = (url, app = 'dhahab-test-on-pg') =>
  postgres(url, { max: 1, onnotice: noop, connection: { application_name: app } });

/**
 * Creates the template: the migrations and the test-only sqlite_master view.
 * No LC_COLLATE / LC_CTYPE here on purpose (PR F2): the database takes the cluster default, like a real Supabase database
 * (en_US.UTF-8). The tests must not rely on a C-locale database; the byte-wise order comes from the column-level
 * COLLATE "C" of 0001_baseline.sql (decision 36(5)), and that is what this run exercises.
 */
export async function createTemplate(url, name) {
  const admin = adminConnection(url);
  try {
    await admin.unsafe(`CREATE DATABASE ${ident(name)} TEMPLATE template0 ENCODING 'UTF8'`);
  } finally {
    await admin.end({ timeout: 5 });
  }
  const sql = postgres(url, { database: name, max: 1, onnotice: noop });
  try {
    await migrate(sql);
    await sql.unsafe(SQLITE_MASTER_VIEW);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Drops every database whose name starts with `prefix` (FORCE: connections left by a killed process are closed). */
export async function dropDatabases(url, prefix) {
  const admin = adminConnection(url);
  try {
    const like = `${ident(prefix).replace(/_/g, '\\_')}%`;
    const rows = await admin`SELECT datname FROM pg_database WHERE datname LIKE ${like}`;
    for (const r of rows) await admin.unsafe(`DROP DATABASE IF EXISTS "${r.datname}" WITH (FORCE)`);
    return rows.length;
  } finally {
    await admin.end({ timeout: 5 });
  }
}
