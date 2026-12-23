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

const PARTS = ['core.js', 'mods1.js', 'mods2.js', 'mods3.js', 'mods4.js', 'boot.js'];
// الصفحة الرئيسية = القالب + شيفرة الواجهة (نواة + وحدات) مدمجة في صفحة واحدة ليعمل التخزين المؤقت للأوفلاين
function assembleIndex() {
  const dir = path.join(__dirname, 'public'), shell = fs.readFileSync(path.join(dir, 'shell.html'), 'utf8');
  return shell.replace('<!--SCRIPTS-->', () => '<script>\n' + PARTS.map((p) => fs.readFileSync(path.join(dir, p), 'utf8')).join('\n') + '\n</script>');
}
const STATIC = {
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'], '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'], '/icon.svg': ['icon.svg', 'image/svg+xml'] };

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

function createApp(db, opts = {}) {
  const archiveDir = opts.archiveDir || process.env.ARCHIVE_DIR || './archives';
  const fails = new Map(); // حماية بسيطة من تخمين كلمات المرور
  const route = {};
  const R = (m, p, fn, roles) => (route[m + ' ' + p] = { fn, roles });

  apiLegal.register(R, { db, need, HttpErr }); // M1.6.3: مسارات المستندات القانونية في lib/api/routes/legal.ts (نُقلت بلا تغيير منطق)
  const uploadDir = opts.uploadDir || process.env.UPLOAD_DIR || path.join(path.dirname(path.resolve(process.env.DB_FILE || './dhahab.db')), 'uploads');
  apiPayments.register(R, { db, HttpErr, uploadDir }); // M1.6.3: مسارات المدفوعات والاسترداد في lib/api/routes/payments.ts (نُقلت بلا تغيير منطق)
  apiAuth.register(R, { db, HttpErr, opts, fails }); // M1.6.4: مسارات الدخول وGoogle ومساعداتها في lib/api/routes/auth.ts (نُقلت بلا تغيير منطق)

  apiSync.register(R, { db, need }); // M1.6.5: مسارات اللقطة والمزامنة في lib/api/routes/sync.ts (نُقلت بلا تغيير منطق)

  apiReports.registerCore(R, { db, need }); // M1.6.6: مسارات التدقيق والتقارير والفواتير وسجل الأسعار والتعارضات في lib/api/routes/reports.ts (نُقلت بلا تغيير منطق)

  apiUsers.register(R, { db, HttpErr, fails }); // M1.6.4: مسارات المستخدمين وTOTP وكلمة المرور في lib/api/routes/users.ts (نُقلت بلا تغيير منطق)

  routes.register(R, { db, need, HttpErr, archiveDir });
  const pub = routes.publicHandler(db), adm = require('./lib/api/admin.ts').handler(db, { uploadDir }); // M1.6.8: معالج /admin/api في lib/api/admin.ts
  const open_ = new Set(['/auth/register', '/auth/login', '/health', '/auth/config', '/auth/google/register', '/auth/google/login', '/legal/current']);
  return async (req, res) => {
    const send = (s, o) => { res.writeHead(s, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' }); res.end(JSON.stringify(o)); };
    if (req.method === 'OPTIONS') return send(204, {});
    try {
      const url = new URL(req.url, 'http://x');
      if (await adm(req, res, url)) return;
      if (await pub(req, res, url)) return;
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
        return res.end(assembleIndex());
      }
      const asset = req.method === 'GET' && STATIC[url.pathname];
      if (asset) {
        res.writeHead(200, { 'content-type': asset[1], 'cache-control': 'no-cache' });
        return res.end(fs.readFileSync(path.join(__dirname, 'public', asset[0])));
      }
      const r = route[req.method + ' ' + url.pathname];
      if (!r) throw new HttpErr(404, 'غير موجود', 'NOT_FOUND');
      let a = null;
      if (!open_.has(url.pathname)) {
        const t = readToken((req.headers.authorization || '').replace(/^Bearer /, ''));
        // الدفعة 4 PR 4.8 (ملاحظة مراجعة 4.4): makeToken يضع st دائماً، فرمز بلا st لا يُقبل في مسار الخادم (لا قراءة عابرة بالمعرّف)
        a = await users.resolveSession(db, t && typeof t.st === 'string' && t.st ? t : null); // يرمي Reject('AUTH') إن لم يوجد مستخدم نشط
        users.assertRole(r.roles, a.role); // يرمي Reject('FORBIDDEN') إن لم يكن الدور مسموحاً
      }
      // الدفعة 4 PR 4.4 ((س1)): بقية الطلب المصادَق (فحص الاشتراك والمعالج) في سياق متجر المستخدم
      const rest = async () => {
        if (a) {
          const gr = await billing.guardRoute(db, a.store_id, req.method, url.pathname);
          if (gr) throw new HttpErr(gr.status, gr.message, gr.code);
        }
        let body = {};
        if (req.method === 'POST') {
          let raw = ''; for await (const c of req) { raw += c; if (raw.length > (url.pathname === '/payments/orders/submit' ? 3.2e6 : 2e6)) throw new HttpErr(413, 'الطلب كبير', 'TOO_BIG'); }
          try { body = raw ? JSON.parse(raw) : {}; } catch { throw new HttpErr(400, 'JSON غير صالح', 'INVALID'); }
        }
        send(200, await r.fn(Object.fromEntries(url.searchParams), body, a, { ip: clientIp(req) }));
      };
      await (a ? withStore(a.store_id, rest) : rest());
    } catch (err) {
      // رموز Reject من users.js تُحوَّل هنا إلى الحالة نفسها التي كانت تُرسل قبل النقل
      const e = err instanceof users.Reject ? new HttpErr(REJECT_STATUS[err.code] || 500, err.message, err.code) : err;
      if (e instanceof HttpErr) return send(e.s, { error: e.code, message: e.message });
      if (e instanceof billing.BillingError) return send(e.status, { error: e.code, message: e.message, details: e.details });
      console.error(e); send(500, { error: 'SERVER', message: 'خطأ داخلي' });
    }
  };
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
