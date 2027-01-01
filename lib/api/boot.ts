// M2.0 (docs/migration-plan.md «M2: PR plan»): إقلاع الخادم من server.js، بلا تغيير منطق ولا ترتيب، ليستدعيه مدخلان: server.js
// اليوم، ومدخل Next.js من M2.1 (next start لا يمرّ بكتلة require.main في server.js). ومعه النسخ الاحتياطي (backup وbackupOnce)
// كما كان، ويعيد server.js تصديره. الأنواع وحدها مضافة وتُمحى عند التجريد.
// مرة واحدة لكل عملية: webpack يبني instrumentation ومعالج المسار في حزمتين، فلكلٍّ نسخته من هذه الوحدة، والمفتاح على globalThis
// يجعل الاستدعاء الثاني يعيد نتيجة الأول، فلا تُفتح القاعدة مرتين ولا تعمل المهام الخلفية مرتين.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { clientOf } from '../db/client-of.ts';
import * as billing from '../domain/billing.ts';
import * as payments from '../domain/payments.ts';
import * as pricesMod from '../domain/prices.ts';
import * as msgs from '../domain/messages.ts';
import { pruneGuard } from '../auth/guard.ts'; // FX.5b: حذف عدّادات الدخول القديمة
import { sizeCheck } from '../db/size.ts'; // M1: حجم القاعدة مقابل حدّ الباقة
import { offsiteTick } from '../domain/offsite.ts'; // L3: نسخة مشفّرة خارج الخادم
import * as snapshots from '../domain/snapshots.ts';
import { archiveMonths } from '../domain/archive.ts'; // routes.archiveMonths في server.js كانت إعادة تصدير لهذه الدالة نفسها
import { loadSecret } from '../auth/token.ts';
import { createApp } from './router.ts';
import { background } from './maintenance.ts';

const require = createRequire(import.meta.url);

// نسخة احتياطية متسقة من قاعدة البيانات (VACUUM INTO) مع الاحتفاظ بآخر N نسخة
// غير متزامنة (M1.2b-3a PR 8): VACUUM INTO على العميل الجذري خارج أي معاملة (داخلها يفشل)، والمسار وسيط مربوط بدل النص المُهرَّب
// تنفيذ واحد في الوقت نفسه لكل مجلد داخل العملية (3b PR 10، ح2-6): بين فحص وجود الملف وVACUUM INTO انتظار، فتشغيلان متزامنان (المؤقّت
// والطلب) كانا يكتبان الملف نفسه فيفشل الثاني؛ الآن يشارك المتأخر نتيجة الجاري. خاص بـ SQLite، ويُحذف معه.
const backupRuns = new Map();
function backup(db?: any, dir?: any, keep = 14) {
  const k = path.resolve(dir);
  if (!backupRuns.has(k)) backupRuns.set(k, backupOnce(db, dir, keep).finally(() => backupRuns.delete(k)));
  return backupRuns.get(k);
}
async function backupOnce(db?: any, dir?: any, keep?: any) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'dhahab-' + new Date().toISOString().slice(0, 10) + '.db');
  if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs > 6 * 3600e3) fs.unlinkSync(f);
  if (!fs.existsSync(f)) await clientOf(db).run('VACUUM INTO ?', [f]);
  const all = fs.readdirSync(dir).filter((x?: any) => /^dhahab-\d{4}-\d{2}-\d{2}\.db$/.test(x)).sort();
  for (const x of all.slice(0, Math.max(0, all.length - keep))) fs.unlinkSync(path.join(dir, x));
  return f;
}

// كتلة require.main في server.js حتى createApp، بترتيبها: فحص السر قبل فتح القاعدة، والنسخة والأرشفة الأولى تُنتظران، ثم المؤقّتات بـ .unref()
async function run() {
  const noSecret = require('../auth/keys.ts').bootProblem(); // M1.5.8 (SEC-1): الإنتاج لا يُقلع بلا سر كافٍ، قبل فتح القاعدة
  if (noSecret) { console.error(noSecret); process.exit(1); }
  const noProxy = require('./http.ts').proxyProblem(); // M2.4: الإنتاج لا يُقلع بلا TRUST_PROXY صريح، قبل فتح القاعدة
  if (noProxy) { console.error(noProxy); process.exit(1); }
  const dbm = require('../db/open.ts');
  const noDb = dbm.dbProblem(); // PG.1: APP_DATABASE_URL صالح، ولا قاعدتان في الإنتاج، قبل أي اتصال
  if (noDb) { console.error(noDb); process.exit(1); }
  if (!process.env.JWT_SECRET && !process.env.DATA_KEY) process.env.JWT_SECRET = loadSecret(path.join(path.dirname(path.resolve(process.env.DB_FILE || './dhahab.db')), '.dhahab-secret'));
  let opened: any; // PG.1: SQLite على DB_FILE، أو PostgreSQL بدور التطبيق بعد فحص الاتصال والدور والترحيلات
  try { opened = await dbm.openDb(); } catch (e: any) { if (e instanceof dbm.BootDbError) { console.error(e.message); process.exit(1); } throw e; }
  const db = opened.db, onPg = opened.dialect === 'postgres';
  try { await require('../domain/rekey.ts').rekeyV1(db); } catch (e: any) { console.error('[rekeyV1]', e.message); } // P8a.4 (SEC-1): نص v1: القائم إلى v2 قبل أي طلب
  const bdir = process.env.BACKUP_DIR || './backups', bk = async () => { try { await backup(db, bdir); } catch (e: any) { console.error('[نسخ احتياطي] فشل:', e.message); } }; // backup غير متزامنة (M1.2b-3a PR 8)
  const mirror = process.env.BACKUP_MIRROR_DIR, adir = process.env.ARCHIVE_DIR || './archives';
  // PG.1: على PostgreSQL لا VACUUM INTO؛ النسخة اليومية من خدمة pgbackup (P8a.5)، والمهمة نفسها تؤرشف الأشهر وحدها
  if (onPg) console.log(dbm.DB_MSG.pgBackups);
  const bk2 = onPg ? async () => { try { await archiveMonths(db, adir); } catch (e: any) { console.error('[أرشفة] فشل:', e.message); } } : async () => { await bk(); try { const f = await backup(db, bdir); if (mirror) { fs.mkdirSync(mirror, { recursive: true }); fs.copyFileSync(f, path.join(mirror, path.basename(f))); } await archiveMonths(db, adir); } catch (e: any) { console.error('[أرشفة] فشل:', e.message); } };
  // L3: النسخة المشفّرة خارج الخادم (lib/domain/offsite.ts) بعد كل دورة نسخ، ومعطّلة حتى تُضبط متغيراتها؛ والأولى لا تُنتظر قبل الاستماع
  const updir = process.env.UPLOAD_DIR || path.join(path.dirname(path.resolve(process.env.DB_FILE || './dhahab.db')), 'uploads');
  const off = () => offsiteTick({ backupDir: bdir, uploadDir: updir, archiveDir: adir }).catch((e?: any) => console.error('[offsite]', e.message));
  const bk3 = async () => { await bk2(); await off(); };
  await bk2(); setInterval(() => background(bk3).catch((e?: any) => console.error('[أرشفة] فشل:', e.message)), 6 * 3600e3).unref(); // archiveMonths غير متزامنة (M1.2b-3a PR 7b): الأولى تُنتظر قبل الاستماع كما كانت، والمؤقّت بـ .catch
  void background(off);
  const tk = () => billing.tick(db).then(() => payments.expireOrders(db)).then(() => msgs.lifecycleTick(db)).then(() => pruneGuard(db, Date.now())).catch((e?: any) => console.error('[اشتراكات] tick:', e.message)); // FX.5b: ومعه حذف عدّادات الدخول التي لم تُلمس 24 ساعة // تسجيل انتقالات حالة الاشتراك
  tk(); setInterval(() => background(tk), 10 * 60e3).unref(); // BK.1: المهام الخلفية تتخطّى دورتها أثناء الصيانة
  const sn = () => snapshots.takeDailySnapshots(db).catch((e?: any) => console.error('[لقطة يومية] فشل:', e.message))
    .then(() => sizeCheck(db)).catch((e?: any) => console.error('[db-size]', e.message)); // P5-S1.2: rev 1 لكل متجر مرة في اليوم (يوم بغداد منذ P5-S2.1)
  sn(); setInterval(() => background(sn), 3600e3).unref(); // M1: ومعها حجم القاعدة كل ساعة (sizeCheck)، سطر في السجل حين يقترب من الحدّ
  const ps = () => pricesMod.syncAll(db).catch((e?: any) => console.error('[أسعار] فشل:', e.message)); // جلب أسعار IQWealth للمتاجر المفعَّلة (يحترم الفاصل والحد اليومي)
  setTimeout(() => background(ps), 5000).unref(); setInterval(() => background(ps), 5 * 60e3).unref();
  return { db, app: createApp(db), close: opened.close }; // L14: close ends the PostgreSQL pool (nothing to end on SQLite)
}

const ONCE = Symbol.for('dhahab.boot');
/** الإقلاع مرة واحدة لكل عملية: يعيد { db, app } حيث app هو createApp(db). */
function boot(): Promise<{ db: any, app: any }> {
  const g: any = globalThis;
  if (!g[ONCE]) g[ONCE] = run();
  return g[ONCE];
}

export { boot, backup };
