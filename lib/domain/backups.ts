// BK.2 (docs/migration-plan.md «15. BK»): نسخ قاعدة البيانات في BACKUP_DIR للوحة مالك المنصة، بلا HTTP. القائمة (الاسم والنوع والوقت
// والحجم) والمسار الآمن لنسخة بالاسم. الاسم وحده لا يكفي: يجب أن يطابق أحد الأنماط الثلاثة، وأن يكون ملفاً عادياً (لا رابطاً رمزياً)
// مباشرة في المجلد، فلا يخرج مسار من المجلد ولا يُقرأ غير النسخ.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { clientOf } from '../db/client-of.ts';
import { unseal } from './payments.ts';
import { dec } from './prices.ts';
import { carry, type SrvText } from '../i18n/srv.ts';

const dbjs = createRequire(import.meta.url)('../../db.js'); // openReadOnly وcopyInto (node:sqlite في db.js وحده)

export type BackupKind = 'daily' | 'pre_restore' | 'upload';
export type Backup = { name: string; kind: BackupKind; t: number; size: number };

// اليومية كما يكتبها backup في lib/api/boot.ts (ويحذف ما زاد على 14 منها وحدها)، ونسخة ما قبل الاستعادة والمرفوعة لا يطابقها الحذف.
// واليومية على PostgreSQL ملف pg_dump -Fc تكتبه خدمة pgbackup في المجلد نفسه وتُبقي أحدث 14 منه (P8a.5)
const NAMES: [RegExp, BackupKind][] = [
  [/^dhahab-\d{4}-\d{2}-\d{2}\.db$/, 'daily'],
  [/^dhahab-pg-\d{4}-\d{2}-\d{2}\.dump$/, 'daily'], // P8a.5: نسخة PostgreSQL اليومية من خدمة pgbackup (deploy/pg-backup.sh)، تُعرض وتُنزَّل ولا تُستعاد من التطبيق
  [/^dhahab-pre-restore-\d{8}T\d{9}Z\.db$/, 'pre_restore'],
  [/^dhahab-upload-\d{8}T\d{9}Z\.db$/, 'upload'],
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

// ---------- الاستعادة (BK.3، «15. BK»): على SQLite وحدها، والمستدعي يضع الخادم في وضع الصيانة قبلها ----------
export class BackupError extends Error {
  code: string; status: number;
  constructor(status: number, code: string, message: string | SrvText) { super(message as string); this.status = status; this.code = code; carry(this, message); } // L.11
}
export const BK_MSG = {
  BAD_FILE: 'الملف ليس نسخة قاعدة بيانات صالحة.',
  CORRUPT: 'النسخة تالفة: فشل فحص السلامة.',
  SCHEMA: 'النسخة من إصدار آخر للتطبيق، فلا تُستعاد من اللوحة. أوقف الخادم واستعدها يدوياً كما في دليل التشغيل.',
  SECRET: 'النسخة بسرّ مختلف عن سرّ هذا الخادم، فلا تُقرأ بياناتها المشفّرة.',
  NOT_FILE: 'قاعدة البيانات ليست ملفاً على القرص، فلا تُستعاد إليها نسخة.',
  FAILED: 'فشلت الاستعادة، وأُعيدت القاعدة إلى حالتها قبلها.',
};
const MAGIC = Buffer.from('SQLite format 3\0', 'latin1');

// المخطط: كل جدول وفهرس ومشغّل ومنظر بنصه، بلا جداول SQLite الداخلية (SQLite وحدها)
const SCHEMA_SQL = "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name";
const schemaOf = async (c: any) => JSON.stringify((await c.all(SCHEMA_SQL)).map((r: any) => [r.type, r.name, r.tbl_name, r.sql]));

/** يفحص ملف نسخة قبل استعادته: ترويسة SQLite، وسلامته، ومخطط مطابق تماماً لمخطط القاعدة الحية، وأن نصوصه المشفّرة تُفكّ بسر هذا الخادم. يرمي BackupError. */
export async function checkBackup(file: string, db: any): Promise<void> {
  const head = Buffer.alloc(16); let fd: number | null = null;
  try { fd = fs.openSync(file, 'r'); fs.readSync(fd, head, 0, 16, 0); } catch { throw new BackupError(400, 'BAD_FILE', BK_MSG.BAD_FILE); } finally { if (fd !== null) fs.closeSync(fd); }
  if (!head.equals(MAGIC)) throw new BackupError(400, 'BAD_FILE', BK_MSG.BAD_FILE);
  let src: any;
  try { src = dbjs.openReadOnly(file); } catch { throw new BackupError(400, 'BAD_FILE', BK_MSG.BAD_FILE); }
  try {
    const s = clientOf(src);
    let ok: any[];
    try { ok = await s.all('PRAGMA integrity_check'); } catch { throw new BackupError(400, 'CORRUPT', BK_MSG.CORRUPT); }
    if (ok.length !== 1 || (ok[0] as any).integrity_check !== 'ok') throw new BackupError(400, 'CORRUPT', BK_MSG.CORRUPT);
    if (await schemaOf(s) !== await schemaOf(clientOf(db))) throw new BackupError(400, 'SCHEMA', BK_MSG.SCHEMA);
    const ref = await s.one("SELECT account_ref v FROM payment_methods WHERE account_ref IS NOT NULL AND account_ref!='' ORDER BY id LIMIT 1");
    const key = await s.one("SELECT iqw_key v FROM stores WHERE iqw_key IS NOT NULL AND iqw_key!='' ORDER BY id LIMIT 1");
    if ((ref && !unseal(ref.v)) || (key && !dec(key.v))) throw new BackupError(400, 'SECRET', BK_MSG.SECRET);
  } finally { src.close(); }
}

const stamp = (now: number) => new Date(now).toISOString().replace(/[-:.]/g, ''); // 20261230T053000123Z

/** يستعيد الملف إلى القاعدة الحية في مكانها: نسخة من الحالة الحالية أولاً (dhahab-pre-restore-…، لا يحذفها حدّ الأربع عشرة)، ثم النسخ
 *  بواجهة النسخ في SQLite، ثم فحص السلامة؛ وإن فشل شيء بعد النسخة الأولى تُعاد القاعدة منها. يعيد اسم نسخة ما قبل الاستعادة. */
export async function restoreFrom(db: any, file: string, dir: string, now: number, hooks: { afterCopy?: () => void } = {}): Promise<{ safety: string }> { // hooks للاختبارات وحدها
  const c = clientOf(db), main = (await c.all('PRAGMA database_list')).find((r: any) => r.name === 'main');
  const livePath = String((main && (main as any).file) || '');
  if (!livePath) throw new BackupError(409, 'NOT_FILE', BK_MSG.NOT_FILE);
  fs.mkdirSync(dir, { recursive: true });
  const safety = 'dhahab-pre-restore-' + stamp(now) + '.db', safetyPath = path.join(path.resolve(dir), safety);
  await c.run('VACUUM INTO ?', [safetyPath]);
  const copy = (from: string) => dbjs.copyInto(from, livePath);
  try {
    await copy(file);
    if (hooks.afterCopy) hooks.afterCopy();
    const ok = await c.all('PRAGMA integrity_check');
    if (ok.length !== 1 || (ok[0] as any).integrity_check !== 'ok') throw new Error('integrity');
  } catch {
    await copy(safetyPath);
    throw new BackupError(500, 'FAILED', BK_MSG.FAILED);
  }
  return { safety };
}

// ---------- رفع نسخة من خارج الخادم (BK.5، «15. BK»): على SQLite وحدها، والفحص نفسه قبل الاستعادة ----------
export const UPLOAD_MAX = 1024 * 1024 * 1024; // 1 GiB، والمستدعي يمرّر غيره من الإعداد
export const UPLOAD_MSG = {
  TOO_LARGE: (max: number) => 'الملف أكبر من حد الرفع (' + Math.floor(max / 1024 / 1024) + ' ميغابايت).',
  NOT_SQLITE: 'رفع نسخة من اللوحة على SQLite وحدها.',
};

/** يكتب المجرى إلى ملف مؤقت في المجلد بحد حجم، ثم يفحصه كما قبل الاستعادة (checkBackup)، ثم يسمّيه dhahab-upload-<الوقت>.db فيظهر في
 *  القائمة (يقرؤه مستخدم الخادم وحده على القرص، 0600). والملف الفارغ يرفضه الفحص (BAD_FILE). والملف المؤقت لا يطابق أي نمط فلا يُعرض ولا يُنزَّل، ويُحذف عند أي فشل. يعيد اسم النسخة وحجمها. يرمي BackupError. */
export async function saveUpload(db: any, input: AsyncIterable<Buffer | Uint8Array>, dir: string, now: number, max: number = UPLOAD_MAX): Promise<{ name: string; size: number }> {
  fs.mkdirSync(dir, { recursive: true });
  const root = path.resolve(dir), tmp = path.join(root, '.upload-' + now + '-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.part');
  const fd = fs.openSync(tmp, 'wx', 0o600);
  let n = 0, closed = false;
  try {
    for await (const ch of input) {
      n += ch.length;
      if (n > max) throw new BackupError(413, 'TOO_LARGE', UPLOAD_MSG.TOO_LARGE(max));
      fs.writeSync(fd, ch);
    }
    fs.closeSync(fd); closed = true;
    await checkBackup(tmp, db);
    let t = now, name = '';
    while (fs.existsSync(path.join(root, (name = 'dhahab-upload-' + stamp(t) + '.db')))) t++; // رفعان في الجزء نفسه من الثانية لا يتصادمان (مقطع متزامن)
    fs.renameSync(tmp, path.join(root, name));
    return { name, size: n };
  } finally {
    if (!closed) { try { fs.closeSync(fd); } catch { /* مغلق */ } }
    try { fs.unlinkSync(tmp); } catch { /* سُمّي أو لم يوجد */ }
  }
}
