'use strict';
// PG.3 (docs/migration-plan.md «16. PG»): الخادم الحقيقي (`node server.js`) على PostgreSQL، كما يُشغَّل في الإنتاج: NODE_ENV=production
// وTRUST_PROXY صريح وJWT_SECRET، وAPP_DATABASE_URL إلى قاعدة رُحّلت ثم شُغّل عليها db:bootstrap، ولا ملف SQLite على DB_FILE.
// يُقلع ويكتب سطر النسخ من pgbackup، ثم: تسجيل متجر جديد، ودخول مالكه، والمزامنة (سعر وقطعة)، و/state، والتقرير اليومي، ودخول مالك
// المنصة بكلمة مروره ورمز التحقق، والمشتركون واللوحة. وبعدها: لا ملف SQLite أُنشئ، ولا سطر فشل في السجل (المهام الخلفية دارت عند
// الإقلاع)، ولا «سياق المتجر مفقود». وخادم إلى قاعدة لم يُشغَّل عليها db:migrate:apply يرفض الإقلاع برسالته.
// منفصل عن الـ 412. يحتاج DATABASE_URL (يُنشئ القاعدة ويرحّلها، كـ test:pg). والخادم لا يقرأ DATABASE_URL: يبقى مضبوطاً في بيئته عمداً.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const SECRET = require('node:crypto').randomBytes(32).toString('hex');
process.env.JWT_SECRET = SECRET; // قبل أي استيراد للمفاتيح: بذرة التحقق الثنائي للمدير تُختم بالسر الذي يفتحها به الخادم
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const postgres = require('postgres').default;
const { migrate } = require('../lib/db/migrate.ts');
const { openDb, DB_MSG } = require('../lib/db/open.ts');
const { createAdmin } = require('../lib/domain/admin.ts');
const { totp } = require('../lib/auth/totp.ts');
const { main: bootstrapMain } = require('../bin/db-bootstrap.js');

const SERVER = path.resolve(__dirname, '..', 'server.js');
const URL_ = process.env.DATABASE_URL;
const admin = postgres(URL_, { max: 1, onnotice: () => {} });
after(async () => { await admin.end({ timeout: 5 }); });
const urlOf = (name) => { const u = new URL(URL_); u.pathname = '/' + name; return u.toString(); };
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function server(dbUrl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-server-')), port = await freePort();
  const env = { ...process.env, NODE_ENV: 'production', TRUST_PROXY: '0', JWT_SECRET: SECRET, APP_DATABASE_URL: dbUrl, PORT: String(port),
    DB_FILE: path.join(dir, 'dhahab.db'), BACKUP_DIR: path.join(dir, 'backups'), ARCHIVE_DIR: path.join(dir, 'archives'), UPLOAD_DIR: path.join(dir, 'uploads') };
  for (const k of ['DATA_KEY', 'JWT_SECRET_PREVIOUS', 'BACKUP_MIRROR_DIR', 'TRUST_PROXY_HOPS', 'GOOGLE_CLIENT_ID']) delete env[k];
  let log = '', exited = null;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const done = new Promise((r) => child.on('exit', (code) => { exited = { code }; r(); }));
  const base = `http://127.0.0.1:${port}`, deadline = Date.now() + 30000;
  let up = false;
  while (!exited && !up && Date.now() < deadline) { try { up = (await fetch(base + '/health')).status === 200; } catch { await sleep(100); } }
  const stop = async () => { if (!exited) { child.kill('SIGTERM'); await Promise.race([done, sleep(5000)]); if (!exited) { child.kill('SIGKILL'); await done; } } fs.rmSync(dir, { recursive: true, force: true }); };
  return { up, base, dir, log: () => log, exited: () => exited, stop, done };
}
const call = async (base, method, p, token, body) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j };
};

test('the real server on PostgreSQL in production: boots after migrate and db:bootstrap, serves register, login, sync, state, reports and the platform panel', async () => {
  const name = `t_pgsrv_${process.pid}`;
  await admin.unsafe(`CREATE DATABASE ${name}`);
  let srv;
  try {
    const sql = postgres(urlOf(name), { max: 1, onnotice: () => {} });
    try { await migrate(sql); } finally { await sql.end({ timeout: 5 }); }
    assert.equal(await bootstrapMain({ DATABASE_URL: urlOf(name) }, () => {}, () => {}), 0);
    // مالك المنصة الأول (admin:create يحتاج طرفية؛ الدالة نفسها على مقبض بدور التطبيق)
    const o = await openDb({ APP_DATABASE_URL: urlOf(name) });
    let adm;
    try { adm = await createAdmin(o.db, { name: 'مالك المنصة', password: 'admin-pass-1234', role: 'owner' }); } finally { await o.close(); }

    srv = await server(urlOf(name));
    assert.equal(srv.up, true, srv.log());
    const { base } = srv;
    assert.ok(srv.log().includes(DB_MSG.pgBackups), 'the backup line: pgbackup takes the copy');

    const reg = await call(base, 'POST', '/auth/register', null, { store_name: 'محل بوستغرس', name: 'المالك', password: 'password-1', password_confirm: 'password-1' });
    assert.equal(reg.s, 200, JSON.stringify(reg.j));
    const login = await call(base, 'POST', '/auth/login', null, { store_id: reg.j.store_id, name: 'المالك', password: 'password-1' });
    assert.equal(login.s, 200, JSON.stringify(login.j));
    const tok = login.j.token, t = Date.now();
    const push = await call(base, 'POST', '/sync/push', tok, { device: 'd1', ops: [
      { op_id: 'op-pg-1', type: 'price.set', t, payload: { prices: { 18: 98000, 21: 121500, 24: 141000 } } },
      { op_id: 'op-pg-2', type: 'item.add', t: t + 1, payload: { item: { id: 'it-pg-1', name: 'خاتم', w: 3.5, k: 21, origin: 'عراقي محلي' } } },
    ] });
    assert.equal(push.s, 200, JSON.stringify(push.j));
    assert.deepEqual((push.j.results || []).map((x) => x.status), ['applied', 'applied'], JSON.stringify(push.j));
    const st = await call(base, 'GET', '/state', tok);
    assert.equal(st.s, 200);
    assert.ok(JSON.stringify(st.j).includes('it-pg-1'), 'the item is in the state');
    const day = new Date(t + 3 * 3600e3).toISOString().slice(0, 10);
    assert.equal((await call(base, 'GET', '/reports/daily?date=' + day, tok)).s, 200);
    assert.equal((await call(base, 'GET', '/audit/verify', tok)).j.ok, true, 'the audit chain on PostgreSQL');
    assert.equal((await call(base, 'GET', '/state')).s, 401, 'no token, no state');

    const al = await call(base, 'POST', '/admin/api/login', null, { name: 'مالك المنصة', password: 'admin-pass-1234', code: totp(adm.totp_secret) });
    assert.equal(al.s, 200, JSON.stringify(al.j));
    const subs = await call(base, 'GET', '/admin/api/subscribers', al.j.token);
    assert.equal(subs.s, 200);
    assert.ok(JSON.stringify(subs.j).includes(reg.j.store_id), 'the new store is listed for the platform owner');
    assert.equal((await call(base, 'GET', '/admin/api/overview', al.j.token)).s, 200);
    assert.equal((await call(base, 'GET', '/admin/api/backups', al.j.token)).j.restore, false, 'on PostgreSQL the panel lists and downloads only');

    await sleep(500);
    const log = srv.log();
    assert.equal(fs.existsSync(path.join(srv.dir, 'dhahab.db')), false, 'no SQLite file was written');
    assert.doesNotMatch(log, /فشل|STORE_CONTEXT_MISSING|سياق المتجر مفقود|Error/, log);
  } finally {
    if (srv) await srv.stop();
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  }
});

test('the real server refuses to start on a database the migrations did not reach, with its message', async () => {
  const name = `t_pgsrv_empty_${process.pid}`;
  await admin.unsafe(`CREATE DATABASE ${name}`);
  let srv;
  try {
    srv = await server(urlOf(name));
    if (!srv.exited()) await Promise.race([srv.done, sleep(20000)]);
    assert.equal(srv.up, false, srv.log());
    assert.notEqual(srv.exited() && srv.exited().code, 0);
    assert.ok(srv.log().includes('لا يُقلع الخادم: ترحيلات PostgreSQL غير مطبّقة') || srv.log().includes(DB_MSG.role), srv.log());
    assert.doesNotMatch(srv.log(), /postgres:\/\/|127\.0\.0\.1|localhost:5432/);
  } finally {
    if (srv) await srv.stop();
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  }
});
