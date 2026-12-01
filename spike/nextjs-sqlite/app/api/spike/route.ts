import { withSpikeDb } from '@/lib/sqlite';

// Route Handler يعمل على Node.js (لا Edge)، ويكتب ويقرأ من SQLite عبر node:sqlite.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Row = { id: number; label: string; created_at: string };

export async function GET(): Promise<Response> {
  const rows = withSpikeDb(
    (db) => db.prepare('SELECT id, label, created_at FROM spike_items ORDER BY id DESC LIMIT 20').all() as Row[],
  );
  return Response.json({ ok: true, count: rows.length, rows });
}

export async function POST(request: Request): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { label?: unknown } | null;
  const label = typeof body?.label === 'string' && body.label.trim() ? body.label.trim() : 'مثال';
  const createdAt = new Date().toISOString();
  const inserted = withSpikeDb((db) => {
    const info = db.prepare('INSERT INTO spike_items (label, created_at) VALUES (?, ?)').run(label, createdAt);
    const row = db
      .prepare('SELECT id, label, created_at FROM spike_items WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as Row | undefined;
    return row;
  });
  return Response.json({ ok: true, row: inserted }, { status: 201 });
}
