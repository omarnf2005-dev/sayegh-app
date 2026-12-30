#!/usr/bin/env node
'use strict';
// PG.2 (docs/migration-plan.md «16. PG»): خطوة bootstrap على PostgreSQL، بعد `npm run db:migrate:apply` وقبل تشغيل الخادم.
// على SQLite يشغّلها db.js open() عند كل إقلاع؛ وعلى PostgreSQL لا يشغّلها الخادم أبداً (دور التطبيق لا يملك dhahab_bootstrap_partners)،
// فتجري هنا باتصال الترحيلات (DATABASE_URL، المستخدم الذي يرحّل): الباقات الافتراضية، واشتراك «شريك» لكل متجر قائم قبل نظام
// الاشتراكات (billing.bootstrap)، والإصدار الأول من سياسة الاسترداد (legal.seed). تكرارها لا يضيف شيئاً.
// الاستعمال: DATABASE_URL=… npm run db:bootstrap. السلسلة لا تُطبع: الخطأ يُختصر إلى نوعه وSQLSTATE، كـ lib/db/migrate-cli.ts.
const { createPostgresClient } = require('../lib/db/adapters/postgres.ts');
const { handleFor } = require('../lib/db/open.ts');

async function main(env = process.env, out = console.log, err = console.error) {
  const url = env.DATABASE_URL;
  if (!url) { err('DATABASE_URL is not set'); return 2; }
  // بلا role: المستخدم نفسه الذي يرحّل (يملك الجداول، وعضو في dhahab_migrator فيملك EXECUTE على dhahab_bootstrap_partners)
  const client = createPostgresClient(url, { max: 1, onnotice: () => {}, connect_timeout: 15 });
  try {
    const db = handleFor(client);
    await require('../lib/domain/billing.ts').bootstrap(db);
    await require('../lib/domain/legal.ts').seed(db);
    out('bootstrap done');
    return 0;
  } catch (e) {
    const cls = e instanceof Error ? e.constructor.name : typeof e;
    const code = e && typeof e.code === 'string' ? ` [${e.code}]` : '';
    err(`bootstrap failed: ${cls}${code}`);
    return 1;
  } finally {
    await client.end({ timeout: 5 }).catch(() => {});
  }
}

if (require.main === module) main().then((c) => { process.exitCode = c; });
module.exports = { main };
