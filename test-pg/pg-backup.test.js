'use strict';
// P8a.5 (docs/migration-plan.md «14. FX ثم P8a»): نسخة PostgreSQL بـ pg_dump -Fc كما تأخذها خدمة pgbackup (deploy/pg-backup.sh)، ثم
// استعادتها بـ pg_restore في قاعدة فارغة، ثم فحص التكامل على النسخة المستعادة: العدد نفسه في كل جدول، وسلسلة بصمة التدقيق لكل متجر
// (verifyAudit) بدور التطبيق تحت RLS، والترحيلات كلها مطبّقة ببصماتها بلا مشكلة، وRLS مفعّلة مفروضة على جداول المتاجر، وأن دور
// التطبيق لا يرى في سياق متجر إلا صفوفه. وهو الأمر نفسه الذي يجريه اختبار الاستعادة الشهري (docs/user-guide.md ٦-ز).
// ويحتاج pg_dump وpg_restore على الجهاز (مع PostgreSQL المحلي، وفي مشغّل CI) وDATABASE_URL. منفصل عن الـ 412.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const postgres = require('postgres').default;
const O = require('../lib/domain/ops.ts');
const { status } = require('../lib/db/migrate.ts');
const { createPostgresClient } = require('../lib/db/adapters/postgres.ts');
const { bindClient } = require('../lib/db/client-of.ts');
const { withStore } = require('../lib/db/store-context.ts');
const { withDb, OWNER, URL_ } = require('./lib/ops-pg.js');

const urlOf = (name) => { const u = new URL(URL_); u.pathname = '/' + name; return u.toString(); };
const T = Date.UTC(2026, 11, 30, 9);
const op = (store, id, type, payload) => [store, { op_id: id, type, t: T, payload }];
// pg_dump وpg_restore بالنسخة الكبرى لخادم الاختبار، كما يضبط PG_MAJOR صورة pgbackup: أداة أحدث من الخادم تكتب في الاستعادة
// إعداداً لا يعرفه (SET transaction_timeout، أدوات 18 على مشغّل CI وخادمه 16). فإن ضُبط PG_TOOLS_CONTAINER (حاوية الخادم في CI)
// تعمل الأداتان داخلها بالمجرى (ملف النسخة من stdout وإلى stdin)، وإلا فأدوات الجهاز، ويُشترط أن تطابق نسخة الخادم.
const CT = process.env.PG_TOOLS_CONTAINER || '';
const tool = (bin, args, input) => CT
  ? execFileSync('docker', ['exec', '-i', CT, bin, ...args], { input, maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'pipe'] })
  : execFileSync(bin, args, { input, maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'pipe'] });
const major = (out) => Number(/(\d+)/.exec(String(out))[1]);
const counts = async (sql) => {
  const tabs = await sql`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`;
  const out = {};
  for (const { tablename } of tabs) out[tablename] = Number((await sql.unsafe(`SELECT count(*)::int AS n FROM "${tablename}"`))[0].n);
  return out;
};

test('pg_dump -Fc then pg_restore into an empty database: same rows, the audit chain, the migrations and RLS all hold', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-backup-'));
  const file = path.join(dir, 'dhahab-pg-2026-12-30.dump');
  const copy = `t_restore_${process.pid}`;
  const admin = postgres(URL_, { max: 1, onnotice: () => {} });
  try {
    await withDb(async ({ ha, sql, name }) => {
      // بيانات في متجرين، كل عملية تكتب سطر تدقيق في سلسلة متجرها
      for (const [s, o] of [
        op('S1', 'op-bk-001', 'price.set', { prices: { 18: 80000, 21: 100000, 24: 115000 } }),
        op('S1', 'op-bk-002', 'item.add', { item: { id: 'item-001', name: 'خاتم', w: 3.5, k: 21, origin: 'عراقي' } }),
        op('S1', 'op-bk-003', 'item.add', { item: { id: 'item-002', name: 'سوار', w: 12, k: 21, origin: 'عراقي' } }),
        op('S2', 'op-bk-004', 'price.set', { prices: { 18: 81000, 21: 101000, 24: 116000 } }),
        op('S2', 'op-bk-005', 'item.add', { item: { id: 'item-003', name: 'قلادة', w: 7, k: 18, origin: 'عراقي' } }),
      ]) { const x = await O.applyOp(ha, { store: s, user: OWNER }, o); assert.equal(x.status, 'applied', o.op_id + ' ' + JSON.stringify(x)); }
      const before = await counts(sql);
      assert.ok(before.audit >= 5 && before.items === 3, JSON.stringify({ audit: before.audit, items: before.items }));

      // الأدوات بالنسخة الكبرى للخادم (PG_MAJOR في الإنتاج)
      const server = Math.floor(Number((await sql`SHOW server_version_num`)[0].server_version_num) / 10000);
      assert.equal(major(tool('pg_restore', ['--version'])), server, 'pg_restore must be the server major (set PG_TOOLS_CONTAINER, or install the matching client)');
      // النسخة: الأمر نفسه في deploy/pg-backup.sh، ثم الفحص نفسه (pg_restore --list)
      fs.writeFileSync(file, tool('pg_dump', ['-Fc', '--no-password', '-d', urlOf(name)]));
      assert.ok(fs.statSync(file).size > 0);
      assert.match(String(tool('pg_restore', ['--list'], fs.readFileSync(file))), /TABLE DATA public audit/);

      // الاستعادة في قاعدة فارغة، والأدوار الثلاثة موجودة في الخادم نفسه (كائنات خادم لا قاعدة، ينشئها 0002_roles_rls.sql مرة)
      await admin.unsafe(`CREATE DATABASE ${copy}`);
      tool('pg_restore', ['--no-password', '--exit-on-error', '--single-transaction', '-d', urlOf(copy)], fs.readFileSync(file));
      const r = postgres(urlOf(copy), { max: 1, onnotice: () => {} });
      try {
        assert.deepEqual(await counts(r), before, 'the same row count in every table');
        const st = await status(r);
        assert.deepEqual(st.pending, [], 'no migration pending'); assert.deepEqual(st.problems, [], 'no checksum problem');
        assert.ok(st.applied.length >= 20);
        const rls = (q) => q`SELECT c.relname, c.relrowsecurity AS on, c.relforcerowsecurity AS forced, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid=c.oid) AS policies
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' ORDER BY 1`.then((x) => x.map((y) => ({ ...y })));
        const was = await rls(sql);
        assert.ok(was.filter((x) => x.on && x.forced).length >= 35, 'the source has RLS on its store tables');
        assert.deepEqual(await rls(r), was, 'RLS on, forced and the same policies on every table, as in the source');
        // دوال SECURITY DEFINER بمالكها نفسه، وصلاحيات الأدوار الثلاثة على الجداول نفسها
        const fns = (q) => q`SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'dhahab_%' ORDER BY 1, 2`.then((x) => x.map((y) => ({ ...y })));
        const f0 = await fns(sql);
        assert.ok(f0.some((x) => x.definer && x.owner === 'dhahab_definer'));
        assert.deepEqual(await fns(r), f0, 'the DEFINER functions keep their owner');
        const grants = (q) => q`SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants WHERE table_schema='public' AND grantee IN ('dhahab_app','dhahab_definer','dhahab_migrator') ORDER BY 1, 2, 3`.then((x) => x.map((y) => ({ ...y })));
        const g0 = await grants(sql);
        assert.ok(g0.length > 50);
        assert.deepEqual(await grants(r), g0, 'the same table grants for the three roles');
        // دور التطبيق على النسخة المستعادة: السلسلة سليمة لكل متجر، ولا يرى متجر صفوف الآخر
        const app = createPostgresClient(urlOf(copy), { max: 2, connection: { role: 'dhahab_app' } });
        try {
          const h = {}; bindClient(h, app);
          for (const s of ['S1', 'S2']) {
            const v = await O.verifyAudit(h, s);
            assert.equal(v.ok, true, s + ': ' + JSON.stringify(v));
          }
          const mine = await withStore('S2', () => app.all('SELECT id FROM items ORDER BY id'));
          assert.deepEqual(mine.map((x) => x.id), ['item-003']);
        } finally { await app.end({ timeout: 5 }); }
      } finally { await r.end({ timeout: 5 }); }
    }, { items: [] });
  } finally {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${copy} WITH (FORCE)`);
    await admin.end({ timeout: 5 });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('deploy/pg-backup.sh --once: one dump named by the UTC day, checked, the newest BACKUP_KEEP kept, other backups untouched, shown as daily', async () => {
  const { listBackups } = require('../lib/domain/backups.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-backup-sh-'));
  const script = path.join(__dirname, '..', 'deploy', 'pg-backup.sh');
  try {
    await withDb(async ({ name }) => {
      for (const d of ['2026-01-01', '2026-01-02', '2026-01-03']) fs.writeFileSync(path.join(dir, `dhahab-pg-${d}.dump`), 'old');
      for (const keep of ['dhahab-2026-01-01.db', 'dhahab-upload-20260101T000000000Z.db', 'notes.txt']) fs.writeFileSync(path.join(dir, keep), 'x');
      const out = execFileSync('sh', [script, '--once'], { env: { ...process.env, PGBACKUP_URL: urlOf(name), BACKUP_DIR: dir, BACKUP_KEEP: '2' }, encoding: 'utf8' });
      const day = new Date().toISOString().slice(0, 10);
      assert.match(out, new RegExp(`\\[pgbackup\\] dhahab-pg-${day}\\.dump \\d+ bytes`));
      const left = fs.readdirSync(dir).sort();
      assert.deepEqual(left, ['dhahab-2026-01-01.db', 'dhahab-pg-2026-01-03.dump', `dhahab-pg-${day}.dump`, 'dhahab-upload-20260101T000000000Z.db', 'notes.txt'].sort(), 'the newest 2 dumps, and nothing else removed');
      assert.match(execFileSync('pg_restore', ['--list', path.join(dir, `dhahab-pg-${day}.dump`)], { encoding: 'utf8' }), /TABLE DATA public stores/);
      const shown = listBackups(dir).find((b) => b.name === `dhahab-pg-${day}.dump`);
      assert.equal(shown && shown.kind, 'daily', 'the panel lists it as a daily backup');
      // BACKUP_REMOTE مضبوطاً: تنبيه ولا رفع (L3: الرفع من التطبيق)
      const r = require('node:child_process').spawnSync('sh', [script, '--once'], { env: { ...process.env, PGBACKUP_URL: urlOf(name), BACKUP_DIR: dir, BACKUP_REMOTE: 'r2:bucket' }, encoding: 'utf8' });
      assert.equal(r.status, 0); assert.match(r.stderr, /BACKUP_REMOTE is not used: the app uploads the encrypted off-server copy \(OFFSITE_\* settings\); nothing uploaded here/); // L3
    }, { items: [] });
    // بلا PGBACKUP_URL، أو بـ BACKUP_KEEP غير صالح: يتوقف قبل أي نسخة
    for (const [env, msg] of [[{ PGBACKUP_URL: '' }, /PGBACKUP_URL is required/], [{ PGBACKUP_URL: 'postgres://x/y', BACKUP_KEEP: '0' }, /BACKUP_KEEP must be a positive integer/], [{ PGBACKUP_URL: 'postgres://x/y', BACKUP_EVERY: 'x' }, /BACKUP_EVERY must be/]]) {
      const r = require('node:child_process').spawnSync('sh', [script, '--once'], { env: { PATH: process.env.PATH, BACKUP_DIR: dir, ...env }, encoding: 'utf8' });
      assert.notEqual(r.status, 0); assert.match(r.stderr, msg);
    }
    // ملف لا يقرؤه pg_restore (pg_dump مزيّف يكتب نصاً) يُرفض قبل أن يأخذ الاسم اليومي
    const shim = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-shim-'));
    fs.writeFileSync(path.join(shim, 'pg_dump'), '#!/bin/sh\nwhile [ "$1" != "-f" ]; do shift; done\necho garbage > "$2"\n', { mode: 0o755 });
    const names0 = fs.readdirSync(dir).filter((f) => !f.startsWith('.')).sort();
    const g = require('node:child_process').spawnSync('sh', [script, '--once'], { env: { ...process.env, PATH: shim + ':' + process.env.PATH, PGBACKUP_URL: 'postgres://x/y', BACKUP_DIR: dir, BACKUP_KEEP: '99' }, encoding: 'utf8' });
    fs.rmSync(shim, { recursive: true, force: true });
    assert.notEqual(g.status, 0, 'an unreadable dump fails the run');
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.part')), [], 'its temporary file removed');
    assert.deepEqual(fs.readdirSync(dir).filter((f) => !f.startsWith('.')).sort(), names0.filter((f) => !/^dhahab-pg-/.test(f) || names0.includes(f)), 'no daily name for it');
    for (const f of fs.readdirSync(dir).filter((x) => /^dhahab-pg-/.test(x))) assert.notEqual(fs.readFileSync(path.join(dir, f), 'utf8'), 'garbage\n', f);
    // نسخة فاشلة (قاعدة غير موجودة) لا تترك ملفاً مؤقتاً ولا اسماً يومياً
    const before = fs.readdirSync(dir).sort();
    const bad = require('node:child_process').spawnSync('sh', [script, '--once'], { env: { ...process.env, PGBACKUP_URL: urlOf('no_such_db_p8a5'), BACKUP_DIR: dir }, encoding: 'utf8' });
    assert.notEqual(bad.status, 0);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => !f.startsWith('.')).sort(), before.filter((f) => !f.startsWith('.')));
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.part')), [], 'no temporary file left');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('deploy/docker-compose.yml: pgbackup is a separate postgres:17-alpine service behind the pg profile, sharing the data volume, given only PGBACKUP_URL, BACKUP_REMOTE and PG_MAJOR from .env; the app image is unchanged', () => {
  const c = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'docker-compose.yml'), 'utf8');
  const svc = c.slice(c.indexOf('  pgbackup:'), c.indexOf('  caddy:'));
  assert.match(svc, /image: postgres:\$\{PG_MAJOR:-17\}-alpine/); // النسخة الكبرى لخادم القاعدة
  assert.match(svc, /profiles: \[ "pg" \]/);
  assert.match(svc, /"dhahab-data:\/data"/);
  assert.match(svc, /BACKUP_DIR: \/data\/backups/);
  // لا env_file: الحاوية لا تأخذ من .env إلا سلسلة الاتصال وBACKUP_REMOTE، فلا تصلها أسرار التطبيق (مراجعة المنسّق على #401)
  assert.doesNotMatch(svc, /env_file/);
  assert.deepEqual([...svc.matchAll(/\$\{([A-Z_]+)/g)].map((m) => m[1]).sort(), ['BACKUP_REMOTE', 'PGBACKUP_URL', 'PG_MAJOR']);
  assert.doesNotMatch(svc, /JWT_SECRET|DATA_KEY|KEY_GEN_/);
  assert.match(c, /environment: \{ DB_FILE: \/data\/dhahab\.db, BACKUP_DIR: \/data\/backups/); // المجلد نفسه الذي تعرضه اللوحة
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'deploy', 'Dockerfile'), 'utf8'), /postgresql-client|pg_dump/);
});
