// BK.2 (docs/migration-plan.md «15. BK»): نسخ قاعدة البيانات في BACKUP_DIR للوحة مالك المنصة، بلا HTTP. القائمة (الاسم والنوع والوقت
// والحجم) والمسار الآمن لنسخة بالاسم. الاسم وحده لا يكفي: يجب أن يطابق أحد الأنماط الثلاثة، وأن يكون ملفاً عادياً (لا رابطاً رمزياً)
// مباشرة في المجلد، فلا يخرج مسار من المجلد ولا يُقرأ غير النسخ.
import fs from 'node:fs';
import path from 'node:path';

export type BackupKind = 'daily' | 'pre_restore' | 'upload';
export type Backup = { name: string; kind: BackupKind; t: number; size: number };

// اليومية كما يكتبها backup في lib/api/boot.ts (ويحذف ما زاد على 14 منها وحدها)، ونسخة ما قبل الاستعادة والمرفوعة لا يطابقها الحذف
const NAMES: [RegExp, BackupKind][] = [
  [/^dhahab-\d{4}-\d{2}-\d{2}\.db$/, 'daily'],
  [/^dhahab-pre-restore-\d{8}T\d{6}Z\.db$/, 'pre_restore'],
  [/^dhahab-upload-\d{8}T\d{6}Z\.db$/, 'upload'],
];

/** نوع النسخة من اسمها، أو null لاسم ليس اسم نسخة. */
export function kindOf(name: unknown): BackupKind | null {
  if (typeof name !== 'string') return null;
  for (const [re, k] of NAMES) if (re.test(name)) return k;
  return null;
}

/** مسار النسخة بالاسم داخل المجلد، أو null إن لم يكن اسم نسخة أو لم يوجد ملفاً عادياً فيه. */
export function backupPath(dir: string, name: unknown): string | null {
  if (!kindOf(name)) return null;
  const f = path.join(path.resolve(dir), name as string);
  if (path.dirname(f) !== path.resolve(dir)) return null; // لا يقع والنمط بلا فاصل مسار، ويبقى حارساً إن اتّسع نمط
  try { return fs.lstatSync(f).isFile() ? f : null; } catch { return null; }
}

/** النسخ في المجلد، الأحدث أولاً (ثم بالاسم)؛ ومجلد غير موجود قائمة فارغة. */
export function listBackups(dir: string): Backup[] {
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out: Backup[] = [];
  for (const name of names) {
    const kind = kindOf(name), f = kind && backupPath(dir, name);
    if (!kind || !f) continue;
    const st = fs.statSync(f);
    out.push({ name, kind, t: Math.trunc(st.mtimeMs), size: st.size });
  }
  return out.sort((a, b) => b.t - a.t || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
}

/** جواب القائمة: النسخ، وهل الاستعادة من التطبيق ممكنة (SQLite وحدها؛ على PostgreSQL قائمة وتنزيل بلا استعادة، «15. BK»). */
export function backupsView(dir: string, dialect: unknown): { backups: Backup[]; restore: boolean } {
  return { backups: listBackups(dir), restore: dialect === 'sqlite' };
}
