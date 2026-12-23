'use strict';
const crypto = require('node:crypto');
const A = require('./lib/domain/analytics.ts');
const P = require('./lib/domain/prices.ts');
const { itemOut } = require('./lib/domain/ops.ts');
const { optInt, strictNum } = require('./validate');
const { clientOf } = require('./lib/db/client-of.ts');
const { withStoreTx } = require('./lib/db/store-lock.ts');
const { withStore } = require('./lib/db/store-context.ts');
const { cross } = require('./lib/db/cross-store.ts');
const { latestPrices } = require('./lib/domain/latest-price.ts');

const { sha, jp, esc } = require('./lib/api/http.ts'); // M1.6.7: من هذا الملف إلى lib/api/http.ts (نُقلت بلا تغيير منطق)

// ===== الأرشفة الشهرية: في lib/domain/archive.ts منذ M1.4.8، ويعيد هذا الملف تصدير دوالها الثلاث =====
const { archiveMonths, listArchives, readArchive } = require('./lib/domain/archive.ts');
// M1.6.2: مسارات register() في lib/api/routes/ (تُحمَّل بعد الوحدات التي تستوردها، فترتيب التحميل كما كان)
const apiCustomers = require('./lib/api/routes/customers.ts');
const apiOps = require('./lib/api/routes/ops.ts');
const apiReports = require('./lib/api/routes/reports.ts');
const apiArchive = require('./lib/api/routes/archive.ts');
const apiPrices = require('./lib/api/routes/prices.ts');
const apiKeys = require('./lib/api/routes/apikeys.ts');

function register(R, { db, need, HttpErr, archiveDir }) {
  const PRIV = ['owner', 'accountant'], dt = (d) => new Date(d || Date.now());

  // M1.6.2: أقسام المسارات في lib/api/routes/*.ts (نُقلت بلا تغيير منطق)، تُستدعى بترتيبها الذي كانت عليه هنا، فترتيب التسجيل كما كان
  const ctx = { db, need, HttpErr, archiveDir, PRIV, jp, sha };
  apiCustomers.register(R, ctx);
  apiOps.register(R, ctx);
  apiReports.register(R, ctx);
  apiArchive.register(R, ctx);
  apiPrices.register(R, ctx);
  apiKeys.register(R, ctx);
}

// ===== الواجهات العامة: في lib/api/public.ts منذ M1.6.7 (نُقلت بلا تغيير منطق)، ويعيد هذا الملف تصدير publicHandler =====
const { publicHandler } = require('./lib/api/public.ts');

module.exports = { register, publicHandler, archiveMonths, listArchives, readArchive };
