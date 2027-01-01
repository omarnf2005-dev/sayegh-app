// M1.6.9 (docs/migration-plan.md «M1.6: PR plan»): الموجّه createApp وملفات public/ من server.js، وregister() لمسارات routes.js، بلا تغيير
// منطق ولا حذف سطر؛ الأنواع وحدها مضافة وتُمحى عند التجريد. server.js يستورد createApp ويعيد تصديرها، وroutes.js غلاف يعيد تصدير register.
// ترتيب الاستيرادات أدناه ترتيب تحميل الوحدات نفسه: ما كان routes.js يحمّله، ثم ما كان server.js يحمّله بعده. ومعالج /admin/api يبقى
// كسولاً عبر createRequire كما كان يُحمَّل داخل createApp.
import { track, inMaintenance } from './maintenance.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import '../domain/analytics.ts';
import '../domain/prices.ts';
import '../domain/ops.ts';
import '../../validate.js';
import '../db/client-of.ts';
import '../db/store-lock.ts';
import { withStore } from '../db/store-context.ts';
import '../db/cross-store.ts';
import '../domain/latest-price.ts';
import { sha, jp, HttpErr, need, REJECT_STATUS, clientIp, STREAM, FILE, readText } from './http.ts';
import { hitRate } from '../auth/guard.ts'; // P8a.2: حدّ المعدل في login_guard
import { nextHeaders } from './page.ts';
import '../domain/archive.ts';
import * as apiCustomers from './routes/customers.ts';
import * as apiOps from './routes/ops.ts';
import * as apiReports from './routes/reports.ts';
import * as apiArchive from './routes/archive.ts';
import * as apiPrices from './routes/prices.ts';
import * as apiKeys from './routes/apikeys.ts';
import * as apiLabels from './routes/labels.ts'; // M3.4c.0: ملصقات الباركود
import * as apiInvoiceInfo from './routes/invoice-info.ts'; // INV.1: معلومات الفاتورة
import * as apiLogo from './routes/logo.ts'; // L.1: شعار المحل
import { publicHandler } from './public.ts';
import { secure, isPublicApi } from './headers.ts'; // P8a.3; L.11: isPublicApi
import * as billing from '../domain/billing.ts';
import * as legal from '../domain/legal.ts';
import '../domain/payments.ts';
import * as users from '../domain/users.ts';
import { readToken } from '../auth/token.ts';
import * as apiLegal from './routes/legal.ts';
import * as apiPayments from './routes/payments.ts';
import * as apiSubscription from './routes/subscription.ts'; // P3-S.2: صفحة الاشتراك لمالك المتجر
import * as apiExport from './routes/export.ts'; // P3-S.3: تصدير بيانات المتجر
import * as apiMessages from './routes/messages.ts'; // P4-S.2: رسائل المنصة في المتجر
import * as apiAuth from './routes/auth.ts';
import * as apiUsers from './routes/users.ts';
import * as apiSync from './routes/sync.ts';
import { srv, srvFields } from '../i18n/srv.ts';
import { SRV } from '../i18n/srv-ar.ts';
import { siteKey as turnstileKey } from '../auth/turnstile.ts'; // ENG-M9

const require = createRequire(import.meta.url);
const __dirname = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'); // جذر المستودع، كما كان __dirname لـ server.js
const routes = { register, publicHandler }; // createApp كانت تستدعي routes.register وroutes.publicHandler من routes.js

function register(R?: any, { db, need, HttpErr, archiveDir }: any = {}) {
  // @ts-expect-error TS6133: dt غير مستعمل، كما كان في routes.js (لا تغيير في النقل)
  const PRIV = ['owner', 'accountant'], dt = (d?: any) => new Date(d || Date.now());

  // M1.6.2: أقسام المسارات في lib/api/routes/*.ts (نُقلت بلا تغيير منطق)، تُستدعى بترتيبها الذي كانت عليه هنا، فترتيب التسجيل كما كان
  const ctx = { db, need, HttpErr, archiveDir, PRIV, jp, sha };
  apiCustomers.register(R, ctx);
  apiOps.register(R, ctx);
  apiReports.register(R, ctx);
  apiArchive.register(R, ctx);
  apiPrices.register(R, ctx);
  apiKeys.register(R, ctx);
  apiLabels.register(R, ctx); // M3.4c.0
  apiInvoiceInfo.register(R, ctx); // INV.1
  apiLogo.register(R, ctx); // L.1
}

const STATIC: any = {
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'], '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'], '/icon.svg': ['icon.svg', 'image/svg+xml'] };

// M2.1 (docs/migration-plan.md «M2: PR plan»): الواجهة الجديدة (Vite + React) مبنية في web/dist/ وتُخدم تحت /app/ بجانب القديمة.
// /app و/app/ تعطيان index.html بلا تخزين، والأصول ذات البصمة تحت /app/assets/ تُخزَّن سنة. لا يُخدم إلا اسم بسيط (حروف وأرقام و_ و. و-،
// لا يبدأ بنقطة) بامتداد معروف موجود ملفاً داخل web/dist/assets/، فلا عبور مسارات، و.vite/manifest.json لا يُخدم. GET وHEAD وحدهما،
// وما سوى ذلك (ومنه /app/ بلا بناء) يبقى 404 كما كان. ومنذ M3.1.0 تعطي مسارات الشاشات تحت /app/ الصفحة نفسها (أدناه).
const WEB_TYPES: any = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };
function webFile(webDir: string, pathname: string): [string, string, string] | null {
  if (pathname === '/app' || pathname === '/app/') return [path.join(webDir, 'index.html'), 'text/html; charset=utf-8', 'no-cache'];
  const m = pathname.match(/^\/app\/assets\/([\w-][\w.-]*)$/), type = m ? WEB_TYPES[path.extname(m[1] as string)] : null;
  if (m) return type ? [path.join(webDir, 'assets', m[1] as string), type, 'public, max-age=31536000, immutable'] : null;
  // M3.1.0 (قرار المدير الفني بتفويض المالك 2026-12-23، History API): أي مسار آخر تحت /app/ ليس تحت /app/assets ولا نقطة في آخر جزء
  // منه شاشةٌ في التطبيق، فيُعاد index.html بلا تخزين ويختار الموجّه في الواجهة الشاشة. والأصل المفقود وما فيه نقطة يبقيان 404.
  const last = pathname.slice(pathname.lastIndexOf('/') + 1);
  if (pathname.startsWith('/app/') && !/^\/app\/assets(\/|$)/.test(pathname) && !last.includes('.')) return [path.join(webDir, 'index.html'), 'text/html; charset=utf-8', 'no-cache'];
  return null;
}
// M3.8.0 (docs/migration-plan.md «M3.8: PR plan»، القرار 5): لوحة مالك المنصة الجديدة (/app/admin وما تحته) تُخدم بترويسات /admin نفسها
// (بلا تخزين، ولا تُؤطَّر، وبلا مُحيل)، وبـ CSP صارمة عليها وحدها (اختيار المنسّق): السكربتات من الأصل نفسه بلا unsafe-inline، والخطوط
// من الأصل نفسه (web/src/fonts/، منذ U-fonts بدل Google Fonts)، والصور من الأصل وblob: (الإيصال المرفق) وdata:، والطلبات إلى الأصل وحده. والصفحات الأخرى
// تحت /app/ كما كانت. ويثبتها test-pg/admin-web.test.js.
const ADMIN_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob: data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";
// M4.1.3 (docs/migration-plan.md «M4.1: PR plan»، القرار 6، SEC-5): CSP مفروضة على صفحات التطبيق (/ و/index.html وكل صفحة HTML تحت
// /app/ غير لوحة المنصة، وصفحة «لم تُبنَ الواجهة»)، بعد حذف الواجهة القديمة ونصوصها المضمّنة. كـ ADMIN_CSP ومعها ما يحتاجه زر Google
// (Google Identity Services: السكربت والإطار والطلبات، وورقة أنماطه)، وعامل الخدمة من الأصل. ولا نص مضمّن: لا unsafe-inline ولا unsafe-eval.
// والأصول تحت /app/assets/ و/sw.js بلا CSP كما كانت (الأولى ملفات لا صفحات، والثانية تُطبَّق على عامل الخدمة فتمنع تخزينه الخطوط).
const APP_CSP = "default-src 'none'; script-src 'self' https://accounts.google.com; style-src 'self' https://accounts.google.com; font-src 'self'; img-src 'self' blob: data:; connect-src 'self' https://accounts.google.com; frame-src https://accounts.google.com; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'";
// ENG-M9: حين يكون Turnstile مفعّلاً وحده تسمح CSP التطبيق بسكربته وإطاره من challenges.cloudflare.com، وإلا تبقى APP_CSP كما هي
const APP_CSP_TURNSTILE = APP_CSP.replace("script-src 'self'", "script-src 'self' https://challenges.cloudflare.com").replace('frame-src ', 'frame-src https://challenges.cloudflare.com ');
const appCsp = (): string => (turnstileKey() ? APP_CSP_TURNSTILE : APP_CSP);
const isAdminPage = (pathname: string): boolean => pathname === '/app/admin' || pathname.startsWith('/app/admin/');
const ADMIN_HEADERS = { 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'content-security-policy': ADMIN_CSP };

// M4.1.1: الصفحة حين لا يوجد بناء للواجهة الجديدة (npm run build:web)، للوحة المنصة ومنذ M4.1.2 لـ / أيضاً. بلا سكربت ولا نمط مضمّن، فتوافق CSP اللوحة.
const NO_BUILD = '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ذَهَب</title></head><body><main><h1>ذَهَب</h1><p>لم تُبنَ الواجهة على هذا الخادم بعد. شغّل <code>npm run build:web</code> ثم أعد تحميل الصفحة.</p></main></body></html>';
function readWebFile(f: string): Buffer | null {
  try { return fs.statSync(f).isFile() ? fs.readFileSync(f) : null; } catch { return null; } // غائب أو مجلد: 404 كما كان
}

// M2.3 (docs/migration-plan.md «M2: PR plan»): /sw.js بمعرّف بناء وبأصول الواجهة الجديدة. اسم الذاكرة dhahab-shell-<id>: من DHAHAB_BUILD_ID
// (تضبطه مرحلة بناء Docker من commit البناء) إن كان حروفاً وأرقاماً و. و_ و- حتى 64، وإلا من بصمة manifest البناء (w ثم 12 خانة) إن وُجد
// بناء. وتُضاف إلى SHELL صفحة /app/ وكل ملف يذكره manifest ويخدمه webFile فعلاً (موجود، باسم بسيط وامتداد معروف)، فلا يفشل install بملف
// غائب. وبلا معرّف صالح وبلا بناء يبقى /sw.js كما هو حرفياً. و activate يحذف كل ذاكرة dhahab- غير الحالية، فتغيّر الاسم يكفي لإعادة التخزين.
const SW_NAME = "'dhahab-shell-v1'", SW_SHELL = "SHELL = ['/', '/icon.svg', '/manifest.webmanifest']", SW_BASE = ['/', '/icon.svg', '/manifest.webmanifest'];
function webShell(webDir: string): { files: string[], hash: string } | null {
  let raw: string, m: any;
  try { raw = fs.readFileSync(path.join(webDir, '.vite', 'manifest.json'), 'utf8'); m = JSON.parse(raw); } catch { return null; }
  if (!m || typeof m !== 'object' || !readWebFile(path.join(webDir, 'index.html'))) return null;
  const files = new Set(['/app/']);
  for (const e of Object.values(m) as any[]) {
    for (const f of [e && e.file, ...(Array.isArray(e && e.css) ? e.css : []), ...(Array.isArray(e && e.assets) ? e.assets : [])]) {
      const w = typeof f === 'string' ? webFile(webDir, '/app/' + f) : null;
      if (w && fs.statSync(w[0], { throwIfNoEntry: false })?.isFile()) files.add('/app/' + f);
    }
  }
  return { files: [...files].sort(), hash: sha(raw).slice(0, 12) };
}
function swBody(webDir: string): Buffer {
  const src = fs.readFileSync(path.join(__dirname, 'public', 'sw.js'));
  const env = process.env.DHAHAB_BUILD_ID, shell = webShell(webDir);
  const id = typeof env === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(env) ? env : shell ? 'w' + shell.hash : null;
  if (!id) return src;
  let text = src.toString('utf8');
  if (!text.includes(SW_NAME) || !text.includes(SW_SHELL)) throw new Error('public/sw.js: سطر V وSHELL تغيّر، فلا يُبنى المعرّف');
  text = text.replace(SW_NAME, () => `'dhahab-shell-${id}'`);
  if (shell) text = text.replace(SW_SHELL, () => 'SHELL = ' + JSON.stringify([...SW_BASE, ...shell.files]).replace(/,/g, ', '));
  return Buffer.from(text, 'utf8');
}

// P3-S.4، د6 (موافقة المالك الصريحة 2026-12-25): حين ينتظر المتجر موافقة على مستند نشره مالك المنصة بطلب إعادة الموافقة
// (legal.pendingFor بـ requires_reacceptance، كما يعرضه /legal/status)، تُرفض كتابات المالك وحده. ومستند نُشر بلا طلب إعادة موافقة
// لا يمنع شيئاً، ولو لم يوافق عليه متجر سُجّل قبل نشره، لأن مالك المنصة لم يطلبها: يبقى في /legal/status لتعرضه الواجهة. والبائع والمحاسب يستمران، ويرون تنبيهاً في الواجهة (P3-U). وGET لا يُمنع أبداً.
// ويُستثنى ما يلزم ليوافق المالك أو يدير اشتراكه وبياناته: الدخول والحساب، والمستندات، والاشتراك، والدفع والاسترداد، والتصدير.
// و/sync/push لا يُرفض بسبب الشروط في أي حال، حتى لا تضيع عمليات تمت دون اتصال. ويُحسب pendingFor لطلب كتابة المالك غير المستثنى
// وحده، فلا كلفة على غيره، ولا يُخزَّن، فنشر مستند أو موافقة يظهر أثرهما في الطلب التالي من أي نسخة.
const REACCEPT_ALLOW = ['/auth/', '/legal/', '/subscription', '/payments', '/refunds', '/export/', '/sync/push', '/messages']; // P4-S.2: قراءة رسائل المنصة وإغلاقها
async function mustReaccept(db?: any, a?: any, method?: any, p?: any) {
  if (!a || a.role !== 'owner' || method === 'GET' || REACCEPT_ALLOW.some((x) => p.startsWith(x))) return false;
  return (await legal.pendingFor(db, a.store_id)).some((d: any) => d.requires_reacceptance);
}

// P3-S.3: يكتب جواباً مجرىً (streamed في http.ts) بضغط خلفي. خطأ بعد الترويسات يقطع الاتصال (destroy)، فلا يُقرأ ملف ناقص كأنه كامل.
// ويُنتظر، فخطأ قبل الترويسات يصل إلى catch الموجّه.
async function pipeOut(res?: any, { headers, fn }: any = {}) {
  const head = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers };
  if (typeof res.write !== 'function') { // جواب بلا write (من يستدعي الموجّه داخل العملية): الجسم كله مرة واحدة، والخطأ قبل الترويسات فيصير 500 كغيره
    let body = ''; await fn(async (chunk: string) => { body += chunk; });
    res.writeHead(200, head); return res.end(body);
  }
  res.writeHead(200, head);
  const write = (chunk: string) => new Promise<void>((ok, bad) => {
    if (res.destroyed || res.writableEnded) return bad(new Error('closed'));
    if (res.write(chunk)) return ok();
    const done = () => { res.off('close', closed); ok(); }, closed = () => { res.off('drain', done); bad(new Error('closed')); };
    res.once('drain', done); res.once('close', closed);
  });
  try { await fn(write); res.end(); } catch (e: any) { if (e && e.message !== 'closed') console.error(e); res.destroy(); }
}

// P8a.2 (docs/migration-plan.md «14. FX ثم P8a»، جزء SEC-3): حدود معدل لمسارات المصادقة والدفع، فوق عدّادات الفشل (FX.5) وفي جدولها.
// لكل مسار: بمَ يُعدّ (العنوان للمسارات المفتوحة، والمستخدم لمسارات حسابه، والمتجر للدفع)، وكم طلباً في كم دقيقة. الحدود عالية لأن
// شبكات الهاتف في العراق تشارك عنواناً واحداً بين محلات كثيرة، وهي لصدّ الإغراق لا لعدّ الأخطاء (ذاك FX.5). والرفض 429
// RATE_LIMITED بالنص الموجود «محاولات كثيرة، انتظر قليلاً» ومعه Retry-After بالثواني. قراري التقني بتفويض المالك العام، وللمالك أن يغيّره.
const MIN = 60e3;
const RATE: Record<string, { by: 'ip' | 'user' | 'store'; max: number; win: number }> = {
  'POST /auth/register': { by: 'ip', max: 30, win: 60 * MIN },
  'POST /auth/google/register': { by: 'ip', max: 30, win: 60 * MIN },
  'POST /auth/login': { by: 'ip', max: 300, win: 10 * MIN },
  'POST /auth/google/login': { by: 'ip', max: 300, win: 10 * MIN },
  'POST /auth/password': { by: 'user', max: 20, win: 10 * MIN },
  'POST /auth/totp/setup': { by: 'user', max: 20, win: 10 * MIN },
  'POST /auth/totp/enable': { by: 'user', max: 20, win: 10 * MIN },
  'POST /auth/totp/disable': { by: 'user', max: 20, win: 10 * MIN },
  'POST /auth/google/link': { by: 'user', max: 20, win: 10 * MIN },
  'POST /auth/google/unlink': { by: 'user', max: 20, win: 10 * MIN }, // H3
  'POST /auth/logout': { by: 'user', max: 30, win: 10 * MIN }, // L2
  'POST /payments/orders': { by: 'store', max: 60, win: 60 * MIN },
  'POST /payments/orders/submit': { by: 'store', max: 60, win: 60 * MIN },
  'POST /payments/orders/cancel': { by: 'store', max: 60, win: 60 * MIN },
  'POST /refunds': { by: 'store', max: 30, win: 60 * MIN },
};
// P8a.2: حدّ الجسم لكل مسار: 64 KB لكل مسار POST في المتجر (أجسامها نماذج صغيرة)، إلا المزامنة (2 MB: دفعة عمليات قد تحمل صور هوية
// واستيراد Excel) وإرسال إثبات الدفع (3.2 MB: صورة الإيصال). كان 2 MB لكل مسار.
const BODY_MAX: Record<string, number> = { '/sync/push': 2e6, '/payments/orders/submit': 3.2e6, '/store-logo': 140000 }; // L.1: أطول نص data: مقبول مع هامش
const BODY_DEFAULT = 65536;

function createApp(db?: any, opts: any = {}) {
  const archiveDir = opts.archiveDir || process.env.ARCHIVE_DIR || './archives';
  const webDir = opts.webDir || path.join(__dirname, 'web', 'dist'); // M2.1: ناتج vite build
  const fails = new Map(); // حماية بسيطة من تخمين كلمات المرور
  const route: any = {};
  const R = (m?: any, p?: any, fn?: any, roles?: any) => (route[m + ' ' + p] = { fn, roles });

  apiLegal.register(R, { db, need, HttpErr }); // M1.6.3: مسارات المستندات القانونية في lib/api/routes/legal.ts (نُقلت بلا تغيير منطق)
  const uploadDir = opts.uploadDir || process.env.UPLOAD_DIR || path.join(path.dirname(path.resolve(process.env.DB_FILE || './dhahab.db')), 'uploads');
  apiPayments.register(R, { db, HttpErr, uploadDir }); // M1.6.3: مسارات المدفوعات والاسترداد في lib/api/routes/payments.ts (نُقلت بلا تغيير منطق)
  apiSubscription.register(R, { db }); // P3-S.2: GET /subscription والسجل والإلغاء والتراجع والجدولة وإلغاؤها (للمالك وحده، د4)
  apiExport.register(R, { db }); // P3-S.3: GET /export/data (للمالك وحده، متاح دائماً)
  apiMessages.register(R, { db }); // P4-S.2: GET /messages والقراءة والإغلاق (كل الأدوار)
  apiAuth.register(R, { db, HttpErr, opts, fails }); // M1.6.4: مسارات الدخول وGoogle ومساعداتها في lib/api/routes/auth.ts (نُقلت بلا تغيير منطق)

  apiSync.register(R, { db, need }); // M1.6.5: مسارات اللقطة والمزامنة في lib/api/routes/sync.ts (نُقلت بلا تغيير منطق)

  apiReports.registerCore(R, { db, need }); // M1.6.6: مسارات التدقيق والتقارير والفواتير وسجل الأسعار والتعارضات في lib/api/routes/reports.ts (نُقلت بلا تغيير منطق)

  apiUsers.register(R, { db, HttpErr, fails }); // M1.6.4: مسارات المستخدمين وTOTP وكلمة المرور في lib/api/routes/users.ts (نُقلت بلا تغيير منطق)

  routes.register(R, { db, need, HttpErr, archiveDir });
  const pub = routes.publicHandler(db), adm = require('./admin.ts').handler(db, { uploadDir, backupDir: opts.backupDir, quiesceMs: opts.quiesceMs, uploadMax: opts.uploadMax }); // BK.2 وBK.3 وBK.5: backupDir (وإلا BACKUP_DIR) ومهلة الصيانة وحد الرفع للاختبارات // M1.6.8: معالج /admin/api في lib/api/admin.ts
  const open_ = new Set(['/auth/register', '/auth/login', '/health', '/ready', '/auth/config', '/auth/google/register', '/auth/google/login', '/legal/current']);
  return async (req?: any, res?: any) => track(async () => { // BK.1: كل طلب عمل جارٍ يعدّه وضع الصيانة
    secure(res); // P8a.3 (SEC-5): ترويسات الأمان على كل جواب من أي معالج بعده (lib/api/headers.ts)
    const send = (s?: any, o?: any, extra: any = {}) => { res.writeHead(s, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra }); res.end(JSON.stringify(o)); }; // M1.6.12 (PERF-6): مؤشّر الصفحة التالية في x-next-cursor. وP8a.3: بلا CORS، فالتطبيق من الأصل نفسه ويقرأ كل الترويسات
    if (req.method === 'OPTIONS') return send(204, {});
    try {
      const url = new URL(req.url, 'http://x');
      // BK.1: أثناء الاستعادة يُرفض كل طلب يمسّ القاعدة، وتبقى ملفات الواجهة (/app/ و/ والملفات الثابتة) تُخدم
      if (inMaintenance() && !((req.method === 'GET' || req.method === 'HEAD') && (STATIC[url.pathname] || url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/app' || url.pathname.startsWith('/app/')))) throw new HttpErr(503, srv('http.maintenance'), 'MAINTENANCE');
      if (await adm(req, res, url)) return;
      if (await pub(req, res, url)) return;
      // M4.0.1 ثم M4.1.2 (docs/migration-plan.md «M4.1: PR plan»، القرار 2): / يخدم الواجهة الجديدة، وبلا بناء صفحة قصيرة تقول إن الواجهة
      // لم تُبنَ وكيف تُبنى (test:pg وtest:on-pg لا يبنيان الواجهة، والصورة تبنيها دائماً). والقديمة حُذفت، فـ /old/ لا شيء (404).
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const newIndex = readWebFile(path.join(webDir, 'index.html'));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': appCsp() }); // M4.1.3
        return res.end(newIndex ?? NO_BUILD);
      }
      const asset = req.method === 'GET' && STATIC[url.pathname];
      if (asset) {
        const body = url.pathname === '/sw.js' ? swBody(webDir) : fs.readFileSync(path.join(__dirname, 'public', asset[0])); // M2.3
        res.writeHead(200, { 'content-type': asset[1], 'cache-control': 'no-cache' });
        return res.end(body);
      }
      const web = (req.method === 'GET' || req.method === 'HEAD') && webFile(webDir, url.pathname); // M2.1: الواجهة الجديدة تحت /app/
      const webBody = web ? readWebFile(web[0]) : null; // يُقرأ الملف قبل الترويسات، فلا جواب نصفي إن غاب بين الفحص والقراءة
      if (web && webBody) {
        res.writeHead(200, { 'content-type': web[1], 'cache-control': web[2], 'x-content-type-options': 'nosniff', ...(isAdminPage(url.pathname) ? ADMIN_HEADERS : web[1].startsWith('text/html') ? { 'content-security-policy': appCsp() } : {}) }); // M3.8.0، وM4.1.3
        return res.end(webBody); // خادم node:http لا يرسل الجسم لـ HEAD
      }
      // M4.1.1: بلا بناء تعطي لوحة المنصة (/app/admin وما تحته) صفحة قصيرة بترويساتها تقول إن الواجهة لم تُبنَ، لا 404، لأن /admin يحوّل إليها.
      if (web && !webBody && isAdminPage(url.pathname)) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff', ...ADMIN_HEADERS });
        return res.end(NO_BUILD);
      }
      const r = route[req.method + ' ' + url.pathname];
      if (!r) throw new HttpErr(404, srv('http.not_found'), 'NOT_FOUND');
      let a: any = null;
      if (!open_.has(url.pathname)) {
        const t = readToken((req.headers.authorization || '').replace(/^Bearer /, ''));
        // الدفعة 4 PR 4.8 (ملاحظة مراجعة 4.4): makeToken يضع st دائماً، فرمز بلا st لا يُقبل في مسار الخادم (لا قراءة عابرة بالمعرّف)
        a = await users.resolveSession(db, t && typeof t.st === 'string' && t.st ? t : null); // يرمي Reject('AUTH') إن لم يوجد مستخدم نشط
        users.assertRole(r.roles, a.role); // يرمي Reject('FORBIDDEN') إن لم يكن الدور مسموحاً
      }
      // الدفعة 4 PR 4.4 ((س1)): بقية الطلب المصادَق (فحص الاشتراك والمعالج) في سياق متجر المستخدم
      const rest = async () => {
        const rl = RATE[req.method + ' ' + url.pathname];
        if (rl) {
          const who = rl.by === 'ip' ? clientIp(req) : rl.by === 'user' ? a && a.id : a && a.store_id;
          const wait = who ? await hitRate(db, url.pathname + '|' + rl.by + ':' + who, rl, Date.now()) : 0;
          if (wait) { const e: any = new HttpErr(429, srv('http.rate'), 'RATE_LIMITED'); e.headers = { 'retry-after': String(Math.ceil(wait / 1000)) }; throw e; }
        }
        if (a) {
          const gr = await billing.guardRoute(db, a.store_id, req.method, url.pathname);
          if (gr) throw Object.assign(new HttpErr(gr.status, gr.message, gr.code), srvFields(gr)); // L.11: رمز رسالة الحارس
          // P3-S.4، د6 (موافقة المالك الصريحة 2026-12-25): مستند قانوني ينتظر موافقة المتجر يمنع المالك وحده من الكتابة حتى يوافق
          if (await mustReaccept(db, a, req.method, url.pathname)) throw new HttpErr(403, srv('http.reaccept'), 'LEGAL_REACCEPT_REQUIRED');
        }
        let body: any = {};
        if (req.method === 'POST') {
          const max = BODY_MAX[url.pathname] || BODY_DEFAULT, raw = await readText(req, max, () => new HttpErr(413, srv('http.too_big'), 'TOO_BIG'));
          try { body = raw ? JSON.parse(raw) : {}; } catch { throw new HttpErr(400, 'JSON غير صالح', 'INVALID'); } // بلا رمز: الواجهة لا ترسل JSON غير صالح، وجوابه كله يثبته test8.js
        }
        const out = await r.fn(Object.fromEntries(url.searchParams), body, a, { ip: clientIp(req), inm: req.headers['if-none-match'] });
        if (out && out[STREAM]) return pipeOut(res, out[STREAM]); // P3-S.3: التصدير مجرىً، في سياق المتجر نفسه
        if (out && out[FILE]) { const f = out[FILE]; res.writeHead(f.status, { 'x-content-type-options': 'nosniff', ...f.headers }); return res.end(f.body); } // L.1: صورة الشعار
        send(200, out, nextHeaders(out)); // M1.6.12 (PERF-6): الترويسة حين علّق المعالج مؤشّراً، والجسم كما هو
      };
      await (a ? withStore(a.store_id, rest) : rest());
    } catch (err: any) {
      // رموز Reject من users.js تُحوَّل هنا إلى الحالة نفسها التي كانت تُرسل قبل النقل
      const e = err instanceof users.Reject ? Object.assign(new HttpErr(REJECT_STATUS[err.code] || 500, err.message, err.code), srvFields(err)) : err;
      // L.11: رمز الرسالة وخاناتها مع message العربية، إلا في واجهة API العامة (/api/v1/) فجوابها كما هو لمن يبرمج عليها
      const k = (x: any) => (isPublicApi(String(req.url || '').split('?')[0] ?? '') ? {} : srvFields(x));
      if (e instanceof HttpErr) return send(e.s, { error: e.code, message: e.message, ...k(e) }, (e as any).headers || {}); // P8a.2: Retry-After مع 429
      if (e instanceof billing.BillingError) return send(e.status, { error: e.code, message: e.message, details: e.details, ...k(e) });
      console.error(e); send(500, { error: 'SERVER', message: SRV['http.internal'], ...k(srv('http.internal')) });
    }
  });
}

export { createApp, register };
