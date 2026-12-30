'use strict';
// PG.2 (docs/migration-plan.md «16. PG»): خطوة bootstrap على PostgreSQL (bin/db-bootstrap.js، npm run db:bootstrap) والمهام الخلفية
// على مقبض الخادم من openDb بدور dhahab_app.
//  - db:bootstrap باتصال الترحيلات (يملك الجداول ويملك EXECUTE على dhahab_bootstrap_partners؛ هنا المستخدم الأعلى كما في الترحيل): الباقات الافتراضية، و«شريك» لكل متجر قائم، وسياسة الاسترداد الأولى؛ والتكرار لا يضيف شيئاً؛
//    وبلا DATABASE_URL يخرج بـ 2، ولخادم لا يُصل إليه بـ 1 بلا سلسلة الاتصال في الخرج.
//  - بعدها يُقلع openDb (الترحيلات مطبّقة)، وكل مهمة يشغّلها boot.ts تعمل على PostgreSQL بلا خطأ بدور التطبيق: tick وexpireOrders
//    وlifecycleTick وpruneGuard واللقطة اليومية (صف لكل متجر) والأرشفة والأسعار وrekeyV1.
// منفصل عن الـ 412. يحتاج DATABASE_URL.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const postgres = require('postgres').default;
const { migrate } = require('../lib/db/migrate.ts');
const { clientOf } = require('../lib/db/client-of.ts');
const { openDb } = require('../lib/db/open.ts');
const { main: bootstrapMain } = require('../bin/db-bootstrap.js');

const URL_ = process.env.DATABASE_URL;
const admin = postgres(URL_, { max: 1, onnotice: () => {} });
after(async () => { await admin.end({ timeout: 5 }); });
const urlOf = (name) => { const u = new URL(URL_); u.pathname = '/' + name; return u.toString(); };
let n = 0;
async function withDb(fn) {
  const name = `t_pgjobs_${process.pid}_${++n}`;
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const sql = postgres(urlOf(name), { max: 1, onnotice: () => {} });
  try { await migrate(sql); return await fn({ name, sql }); } finally {
    await sql.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  }
}
const run = async (env) => { const out = [], err = []; const code = await bootstrapMain(env, (s) => out.push(s), (s) => err.push(s)); return { code, out: out.join('\n'), err: err.join('\n') }; };

test('db:bootstrap with the migrations connection: default plans, the partner plan for each store already there, the first refund policy; a second run adds nothing', async () => {
  await withDb(async ({ name, sql }) => {
    for (const s of ['S1', 'S2']) await sql`INSERT INTO stores (id, name, created_at) VALUES (${s}, ${'محل ' + s}, 1)`;
    const r = await run({ DATABASE_URL: urlOf(name) });
    assert.deepEqual([r.code, r.out, r.err], [0, 'bootstrap done', '']);
    assert.ok((await sql`SELECT 1 FROM plans WHERE code = 'partner'`).length, 'the partner plan');
    assert.deepEqual((await sql`SELECT store_id, kind FROM subscriptions ORDER BY store_id`).map((x) => [x.store_id, x.kind]), [['S1', 'partner'], ['S2', 'partner']]);
    assert.equal((await sql`SELECT count(*)::int c FROM legal_documents WHERE kind = 'refund' AND status = 'published'`)[0].c, 1);
    const counts = async () => (await sql`SELECT (SELECT count(*) FROM plans)::int p, (SELECT count(*) FROM subscription_events)::int e, (SELECT count(*) FROM legal_documents)::int d`)[0];
    const before = await counts();
    assert.equal((await run({ DATABASE_URL: urlOf(name) })).code, 0);
    assert.deepEqual(await counts(), before, 'a second run adds nothing');
  });
});

test('db:bootstrap without DATABASE_URL exits 2; an unreachable server exits 1 and prints no connection detail', async () => {
  assert.deepEqual(await run({}), { code: 2, out: '', err: 'DATABASE_URL is not set' });
  const dead = new URL(URL_); dead.hostname = '127.0.0.1'; dead.port = '1'; dead.password = 'pw-secret-x';
  const r = await run({ DATABASE_URL: dead.toString() });
  assert.equal(r.code, 1);
  assert.match(r.err, /^bootstrap failed: /);
  assert.doesNotMatch(r.err + r.out, /127\.0\.0\.1|pw-secret-x|postgres:\/\//);
});

test('after migrate and db:bootstrap the server opens PostgreSQL, and every background job of boot.ts runs on it as dhahab_app', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-jobs-'));
  try {
    await withDb(async ({ name, sql }) => {
      for (const s of ['S1', 'S2']) await sql`INSERT INTO stores (id, name, created_at) VALUES (${s}, ${'محل ' + s}, 1)`;
      assert.equal((await run({ DATABASE_URL: urlOf(name) })).code, 0);
      const o = await openDb({ APP_DATABASE_URL: urlOf(name) });
      try {
        const db = o.db, now = Date.now();
        assert.equal((await clientOf(db).one('SELECT current_user AS u')).u, 'dhahab_app');
        await require('../lib/domain/rekey.ts').rekeyV1(db);
        await require('../lib/domain/billing.ts').tick(db, now);
        await require('../lib/domain/payments.ts').expireOrders(db, now);
        await require('../lib/domain/messages.ts').lifecycleTick(db, now);
        await require('../lib/auth/guard.ts').pruneGuard(db, now);
        await require('../lib/domain/snapshots.ts').takeDailySnapshots(db, now);
        await require('../lib/domain/archive.ts').archiveMonths(db, dir);
        await require('../lib/domain/prices.ts').syncAll(db);
        const snaps = await sql`SELECT store_id FROM store_daily_snapshots ORDER BY store_id`;
        assert.deepEqual(snaps.map((x) => x.store_id), ['S1', 'S2'], 'the daily snapshot: one row per store');
      } finally { await o.close(); }
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
