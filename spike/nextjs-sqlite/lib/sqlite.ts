import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// مسار ملف SQLite التجريبي. لا يُستعمل dhahab.db أبداً.
export function spikeDbPath(): string {
  return resolve(/*turbopackIgnore: true*/ process.env.SPIKE_DB_PATH ?? '.spike-data/spike.db');
}

// يفتح الملف، ينشئ الجدول إن لزم، يُنفّذ الدالة، ثم يغلق الاتصال دائماً.
export function withSpikeDb<T>(fn: (db: DatabaseSync) => T): T {
  const path = spikeDbPath();
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec(`
      CREATE TABLE IF NOT EXISTS spike_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    return fn(db);
  } finally {
    db.close();
  }
}
