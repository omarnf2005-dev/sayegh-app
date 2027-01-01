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

// M2.0 (docs/migration-plan.md «M2: PR plan»): النسخ الاحتياطي (backup) وكتلة الإقلاع في lib/api/boot.ts (نُقلت بلا تغيير منطق)، ليستدعيها
// مدخل Next.js أيضاً من M2.1. ويعيد هذا الملف تصدير backup كما كان.
const { boot, backup } = require('./lib/api/boot.ts');

if (require.main === module) {
  (async () => {
    const port = process.env.PORT || 8787;
    const { app, close } = await boot(); // فحص السر، وفتح القاعدة، والمهام الخلفية، وcreateApp (lib/api/boot.ts)
    const srv = http.createServer(app).listen(port, () => console.log('ذَهَب API → http://localhost:' + port));
    // L14 (eng review 2027-01-01): on SIGTERM (docker stop, a redeploy) or SIGINT, stop taking new connections, let the requests
    // under way finish, then end the database pool and exit. Compose waits 10 s before it kills the container, so after 8 s
    // the rest are cut and the process exits anyway. Idle keep-alive connections are closed at once so they do not hold it open.
    let stopping = false;
    const stop = (sig) => {
      if (stopping) return; stopping = true;
      console.log(`[shutdown] ${sig}: closing`);
      setTimeout(() => { console.error('[shutdown] requests still open after 8 s, exiting'); process.exit(0); }, 8000).unref();
      srv.close(async () => { try { if (close) await close(); } catch (e) { console.error('[shutdown] database close:', e.message); } process.exit(0); });
      srv.closeIdleConnections();
    };
    process.on('SIGTERM', () => stop('SIGTERM')); process.on('SIGINT', () => stop('SIGINT'));
  })().catch((e) => { console.error(e); process.exit(1); });
}
module.exports = { createApp, backup, totp, verifyTotp, b32enc, loadSecret };
