'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { open } = require('./db');
const { dbErrorKind } = require('./lib/db/errors.ts');
const { clientOf } = require('./lib/db/client-of.ts');
const { withStoreTx } = require('./lib/db/store-lock.ts');
const { withStore } = require('./lib/db/store-context.ts');
const { applyOp, audit, verifyAudit, itemOut, itemFull } = require('./lib/domain/ops.ts');
const { CARATS } = require('./lib/domain/engine.ts');
const { latestPrices } = require('./lib/domain/latest-price.ts');
const routes = require('./routes');
const billing = require('./lib/domain/billing.ts');
const legal = require('./lib/domain/legal.ts');
const payments = require('./lib/domain/payments.ts');
const pricesMod = require('./lib/domain/prices.ts');
const users = require('./lib/domain/users.ts'); // M1.5.2: من users.js
const { optInt } = require('./validate');
const { b32enc, totp, verifyTotp } = users; // تُعاد تصديرها أدناه (تستوردها الاختبارات من ./server؛ ولوحة المنصة من lib/auth/totp.ts منذ M1.5.3)

// M1.5.4: رمز الجلسة وسرّه في lib/auth/token.ts (نُقلت الأسطر بلا تغيير منطق)، وsecretKey ما زال مزوّد سر billing هنا كما كان
const { secretKey, loadSecret, makeToken, readToken } = require('./lib/auth/token.ts');
billing.setSecretProvider(() => secretKey());
// M1.6.1: أخطاء HTTP وneed وREJECT_STATUS وdayRange وclientIp في lib/api/http.ts (نُقلت الأسطر بلا تغيير منطق)
const { HttpErr, need, REJECT_STATUS, dayRange, clientIp } = require('./lib/api/http.ts');
// M1.6.3: مسارات المستندات القانونية والمدفوعات (تُحمَّل بعد الوحدات التي تستوردها، فترتيب التحميل كما كان)
const apiLegal = require('./lib/api/routes/legal.ts');
const apiPayments = require('./lib/api/routes/payments.ts');
// M1.6.4: مسارات الدخول والمستخدمين
const apiAuth = require('./lib/api/routes/auth.ts');
const apiUsers = require('./lib/api/routes/users.ts');
// M1.6.5: مسارات اللقطة والمزامنة
const apiSync = require('./lib/api/routes/sync.ts');
// M1.6.6: مسارات التدقيق والتقارير (الملف نفسه الذي يستدعيه routes.js لمساراته منذ M1.6.2)
const apiReports = require('./lib/api/routes/reports.ts');

// M1.6.9: ملفات public/ وcreateApp في lib/api/router.ts (نُقلت بلا تغيير منطق)، ويعيد هذا الملف تصدير createApp
const { createApp } = require('./lib/api/router.ts');

// نسخة احتياطية متسقة من قاعدة البيانات (VACUUM INTO) مع الاحتفاظ بآخر N نسخة
// غير متزامنة (M1.2b-3a PR 8): VACUUM INTO على العميل الجذري خارج أي معاملة (داخلها يفشل)، والمسار وسيط مربوط بدل النص المُهرَّب
// تنفيذ واحد في الوقت نفسه لكل مجلد داخل العملية (3b PR 10، ح2-6): بين فحص وجود الملف وVACUUM INTO انتظار، فتشغيلان متزامنان (المؤقّت
// والطلب) كانا يكتبان الملف نفسه فيفشل الثاني؛ الآن يشارك المتأخر نتيجة الجاري. خاص بـ SQLite، ويُحذف معه.
const backupRuns = new Map();
function backup(db, dir, keep = 14) {
  const k = path.resolve(dir);
  if (!backupRuns.has(k)) backupRuns.set(k, backupOnce(db, dir, keep).finally(() => backupRuns.delete(k)));
  return backupRuns.get(k);
}
async function backupOnce(db, dir, keep) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'dhahab-' + new Date().toISOString().slice(0, 10) + '.db');
  if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs > 6 * 3600e3) fs.unlinkSync(f);
  if (!fs.existsSync(f)) await clientOf(db).run('VACUUM INTO ?', [f]);
  const all = fs.readdirSync(dir).filter((x) => /^dhahab-\d{4}-\d{2}-\d{2}\.db$/.test(x)).sort();
  for (const x of all.slice(0, Math.max(0, all.length - keep))) fs.unlinkSync(path.join(dir, x));
  return f;
}

if (require.main === module) {
  (async () => {
    const noSecret = require('./lib/auth/keys.ts').bootProblem(); // M1.5.8 (SEC-1): الإنتاج لا يُقلع بلا سر كافٍ، قبل فتح القاعدة
    if (noSecret) { console.error(noSecret); process.exit(1); }
    if (!process.env.JWT_SECRET && !process.env.DATA_KEY) process.env.JWT_SECRET = loadSecret(path.join(path.dirname(path.resolve(process.env.DB_FILE || './dhahab.db')), '.dhahab-secret'));
    const db = await open(process.env.DB_FILE || './dhahab.db'), port = process.env.PORT || 8787;
    const bdir = process.env.BACKUP_DIR || './backups', bk = async () => { try { await backup(db, bdir); } catch (e) { console.error('[نسخ احتياطي] فشل:', e.message); } }; // backup غير متزامنة (M1.2b-3a PR 8)
    const mirror = process.env.BACKUP_MIRROR_DIR, adir = process.env.ARCHIVE_DIR || './archives';
    const bk2 = async () => { await bk(); try { const f = await backup(db, bdir); if (mirror) { fs.mkdirSync(mirror, { recursive: true }); fs.copyFileSync(f, path.join(mirror, path.basename(f))); } await routes.archiveMonths(db, adir); } catch (e) { console.error('[أرشفة] فشل:', e.message); } };
    await bk2(); setInterval(() => bk2().catch((e) => console.error('[أرشفة] فشل:', e.message)), 6 * 3600e3).unref(); // archiveMonths غير متزامنة (M1.2b-3a PR 7b): الأولى تُنتظر قبل الاستماع كما كانت، والمؤقّت بـ .catch
    const tk = () => billing.tick(db).then(() => payments.expireOrders(db)).catch((e) => console.error('[اشتراكات] tick:', e.message)); // تسجيل انتقالات حالة الاشتراك
    tk(); setInterval(tk, 10 * 60e3).unref();
    const ps = () => pricesMod.syncAll(db).catch((e) => console.error('[أسعار] فشل:', e.message)); // جلب أسعار IQWealth للمتاجر المفعَّلة (يحترم الفاصل والحد اليومي)
    setTimeout(ps, 5000).unref(); setInterval(ps, 5 * 60e3).unref();
    http.createServer(createApp(db)).listen(port, () => console.log('ذَهَب API → http://localhost:' + port));
  })().catch((e) => { console.error(e); process.exit(1); });
}
module.exports = { createApp, backup, totp, verifyTotp, b32enc, loadSecret };
