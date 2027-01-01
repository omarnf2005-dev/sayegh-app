// PG.1 (docs/migration-plan.md «16. PG»، R1 من docs/security-review.md): فتح قاعدة الخادم عند الإقلاع.
// - بلا APP_DATABASE_URL: SQLite على DB_FILE كما كان، بـ db.js open() نفسها.
// - بـ APP_DATABASE_URL: PostgreSQL بمحوّل lib/db/adapters/postgres.ts بدور التطبيق dhahab_app (role في خيارات الاتصال، فالمستخدم الذي
//   يدخل عضو في الدور)، ومقبض فارغ مربوط بالعميل فتعمل شيفرة الإنتاج كلها عليه عبر clientOf(db). وهذا الملف وحده في الإنتاج
//   يستدعي bindClient (يحرسه test-pg/store-lock.test.js). والخادم لا يرحّل ولا ينشئ شيئاً على PostgreSQL: الترحيلات وخطوة
//   bootstrap قبل الإقلاع بدور الترحيلات (DATABASE_URL)، والإقلاع يرفض إن بقي ترحيل معلّق أو اختلفت بصمة.
// - السلسلتان منفصلتان (قرار المنسّق بتفويض المالك العام 2026-12-30): DATABASE_URL مضبوط في بيئة test:pg وCI، فلو قرأه الخادم لتحوّل
//   كل خادم يُشغَّل منها إلى PostgreSQL بلا قصد، ودور التطبيق لا يملك سلسلة الترحيلات أصلاً.
// والرسائل تسمّي المتغير ولا تطبع السلسلة ولا المضيف ولا كلمة المرور.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { bindClient } from './client-of.ts';
import { createPostgresClient } from './adapters/postgres.ts';
import { crossDo } from './cross-store.ts';
import { loadMigrations, integrityProblems } from './migrate.ts';

const require = createRequire(import.meta.url);

export const APP_ROLE = 'dhahab_app';
// نصوص سجل الخادم (لا شاشة)، بانتظار موافقة المالك مع قائمة النصوص (/mnt/project-files/plans/pg-boot-texts.md)
export const DB_MSG = {
  badUrl: 'لا يُقلع الخادم: APP_DATABASE_URL ليس سلسلة اتصال PostgreSQL صالحة.',
  both: 'لا يُقلع الخادم في الإنتاج: APP_DATABASE_URL مضبوط وفي DB_FILE قاعدة SQLite موجودة. انقل ملفها أو احذف APP_DATABASE_URL.',
  connect: 'لا يُقلع الخادم: تعذّر الاتصال بقاعدة PostgreSQL.',
  role: 'لا يُقلع الخادم: اتصال التطبيق ليس بدور dhahab_app.',
  pending: (n: number) => `لا يُقلع الخادم: ترحيلات PostgreSQL غير مطبّقة (${n}). شغّل npm run db:migrate:apply ثم npm run db:bootstrap.`,
  checksum: 'لا يُقلع الخادم: بصمة ترحيل مختلفة عن الشيفرة.',
  pgBackups: '[نسخ احتياطي] على PostgreSQL تأخذ النسخة خدمة pgbackup.',
};

/** خطأ رفض الإقلاع: رسالته تُطبع كما هي ويخرج الخادم بـ 1، بلا مكدّس ولا سبب داخلي. */
export class BootDbError extends Error {
  code = 'DHAHAB_BOOT_DB';
}

export const usesPostgres = (env: NodeJS.ProcessEnv = process.env): boolean => typeof env['APP_DATABASE_URL'] === 'string' && env['APP_DATABASE_URL'] !== '';

/** فحص متزامن قبل أي اتصال، كـ bootProblem وproxyProblem: الرسالة أو null. */
export function dbProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  if (!usesPostgres(env)) return null;
  let ok = false;
  try {
    const u = new URL(String(env['APP_DATABASE_URL']));
    ok = (u.protocol === 'postgres:' || u.protocol === 'postgresql:') && u.hostname !== '';
  } catch { ok = false; }
  if (!ok) return DB_MSG.badUrl;
  // قاعدتان في الإنتاج: ملف SQLite قائم على DB_FILE وAPP_DATABASE_URL معاً تعني أن بيانات قد تبقى في الملف بلا خادم يقرؤها.
  // (DB_FILE نفسه مضبوط دائماً في deploy/Dockerfile، فوجود الملف هو الفحص لا وجود المتغير.)
  if (env['NODE_ENV'] === 'production' && fs.existsSync(path.resolve(env['DB_FILE'] || './dhahab.db'))) return DB_MSG.both;
  return null;
}

const ROLE_ERRORS = new Set(['42501', '22023']); // SET ROLE مرفوض (ليس عضواً)، أو اسم دور غير صالح
const isServerError = (e: any) => typeof e?.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code) && e.severity !== undefined;

/** يقارن ما طُبّق في القاعدة بملفات lib/db/migrations/؛ الرسالة أو null. */
export function migrationProblem(applied: { version: number; name: string; checksum: string }[] | null, files = loadMigrations()): string | null {
  // null: الدالة غير موجودة، أي أن 0021 وما بعده لم يُطبّق (عدد أدنى، فما قبله قد يكون معلّقاً أيضاً)
  if (applied === null) return DB_MSG.pending(files.filter((f) => f.version >= 21).length);
  if (integrityProblems(files, applied).problems.length) return DB_MSG.checksum;
  const done = new Set(applied.map((r) => Number(r.version)));
  const pending = files.filter((f) => !done.has(f.version)).length;
  return pending ? DB_MSG.pending(pending) : null;
}

// ENG-M2 (المراجعة الهندسية 2027-01-01): مهلات الجلسة وحجم المجمّع صراحةً. كان المجمّع 10 اتصالات افتراضياً بلا مهلة: عبارة بطيئة أو قفل
// متجر ينتظر بلا نهاية، ومعاملة علقت خاملة تحجز اتصالاً. تُرسل المهلات معاملات بدء الاتصال مع الدور، وتسري على الاتصال المباشر؛
// وSupavisor يُسقطها كما يُسقط role، فيضبطها ALTER ROLE في docs/operations.md القسم 11 الخطوة 5 أيضاً. الأرقام تُغيَّر بمتغيرات البيئة.
const posInt = (v: unknown, d: number): number => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : d; };
export function poolOptions(env: NodeJS.ProcessEnv): Record<string, unknown> {
  return {
    connection: {
      role: APP_ROLE,
      statement_timeout: String(posInt(env['PG_STATEMENT_TIMEOUT_MS'], 30000)),
      lock_timeout: String(posInt(env['PG_LOCK_TIMEOUT_MS'], 10000)),
      idle_in_transaction_session_timeout: String(posInt(env['PG_IDLE_TX_TIMEOUT_MS'], 60000)),
    },
    max: posInt(env['PG_POOL_MAX'], 10), // أقل من مجمّع Supabase (15 على Nano وMicro)، ويبقى منه لخدمة pgbackup ولوحة Supabase
    idle_timeout: 300, max_lifetime: 30 * 60, // ثوانٍ: يُغلق الخامل بعد 5 دقائق، ويُجدَّد كل اتصال كل نصف ساعة
    onnotice: () => {}, connect_timeout: 15,
  };
}

/** يفتح القاعدة: { db, dialect, close }. على PostgreSQL يرمي BootDbError برسالة السجل عند أي فحص فاشل، بعد أن يغلق الاتصال. */
export async function openDb(env: NodeJS.ProcessEnv = process.env): Promise<{ db: any; dialect: 'sqlite' | 'postgres'; close: () => Promise<void> }> {
  if (!usesPostgres(env)) {
    const db = await require('../../db.js').open(env['DB_FILE'] || './dhahab.db');
    return { db, dialect: 'sqlite', close: async () => {} };
  }
  const problem = dbProblem(env);
  if (problem) throw new BootDbError(problem);
  const client = createPostgresClient(String(env['APP_DATABASE_URL']), poolOptions(env));
  const fail = async (msg: string): Promise<never> => { await client.end({ timeout: 5 }).catch(() => {}); throw new BootDbError(msg); };
  let who: any;
  try { who = await client.one('SELECT current_user AS u'); } catch (e: any) { return fail(isServerError(e) && ROLE_ERRORS.has(e.code) ? DB_MSG.role : DB_MSG.connect); }
  if (!who || who.u !== APP_ROLE) return fail(DB_MSG.role);
  let applied: any[] | null;
  try { applied = (await crossDo(client, 'dhahab_schema_state', [], async () => [])) as any[]; } catch (e: any) {
    if (isServerError(e) && e.code === '42883') applied = null; // undefined_function: قبل 0021
    else return fail(DB_MSG.connect);
  }
  const mp = migrationProblem(applied);
  if (mp) return fail(mp);
  return { db: handleFor(client), dialect: 'postgres', close: () => client.end({ timeout: 5 }) };
}

/** مقبض فارغ مربوط بعميل PostgreSQL، فتعمل شيفرة الإنتاج عليه عبر clientOf(db). الموضع الوحيد في الإنتاج لـ bindClient: يستعمله
 *  openDb للخادم، وbin/db-bootstrap.js (PG.2) لخطوة bootstrap بدور الترحيلات. */
export function handleFor(client: any): object {
  const db = {};
  bindClient(db, client);
  return db;
}
