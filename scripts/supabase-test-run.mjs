// The Supabase test-project run (docs/operations.md §11, docs/launch-checklist.md «مشروع Supabase تجريبي»): run by hand in
// .github/workflows/supabase-test.yml, on the URL in the secret SUPABASE_TEST_DB_URL (the Session pooler, user postgres.<ref>,
// port 5432, sslmode=require). Two parts:
//   node scripts/supabase-test-run.mjs run      masks, migrations, grant, bootstrap ×2, app role, SEC-9 checks, server smoke, PERF-5
//   node scripts/supabase-test-run.mjs backup   pg_dump of the test database and pg_restore --list on it, then deleted
// The repository is public, so its Actions log is too. First thing, every part of the URL is masked (::add-mask::), and after that
// nothing from the database is printed: each step prints its name and ok/failed with a short code, and the numbers of the bench.
// Child processes (migrations, bootstrap, server, bench, pg_dump) run with their output kept here, never printed, except the bench's
// own table when it ends well. It writes nothing to the repository and keeps no file after it ends.
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createRequire } from 'node:module';
import { DB_MSG } from '../lib/db/open.ts';
const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');

const RAW = process.env.SUPABASE_TEST_DB_URL || '';
const mode = process.argv[2];
const out = (s) => process.stdout.write(s + '\n');
const summary = [];
const line = (name, ok, extra = '') => { const s = `${ok ? 'ok' : 'FAILED'}  ${name}${extra ? '  ' + extra : ''}`; out(s); summary.push(s); };
const done = (code) => {
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['```', ...summary, '```', ''].join('\n'));
  process.exit(code);
};

// 1. the URL: mask every part, then check its form without printing it
let u;
try { u = new URL(RAW); } catch { out('FAILED  url  (not a URL)'); done(1); }
for (const v of [RAW, u.hostname, u.username, decodeURIComponent(u.username), u.password, decodeURIComponent(u.password), u.host, u.username.split('.').slice(1).join('.')]) {
  if (v && v.length >= 3) out('::add-mask::' + v);
}
const form = /^postgres(ql)?:$/.test(u.protocol) && u.port === '5432' && u.searchParams.get('sslmode') === 'require' && !!u.password;
line('url form (postgres, port 5432, sslmode=require)', form);
if (!form) done(1);
const refPart = u.username.includes('.') ? '.' + u.username.split('.').slice(1).join('.') : '';

const postgres = require('postgres').default ?? require('postgres');
const env = (extra) => ({ PATH: process.env.PATH, HOME: process.env.HOME, TZ: 'UTC', ...extra });
const quiet = (cmd, args, e, ms = 300000) => new Promise((res) => {
  const c = spawn(cmd, args, { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
  let o = '';
  c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { o += d; });
  const t = setTimeout(() => c.kill('SIGKILL'), ms);
  c.on('exit', (code) => { clearTimeout(t); res({ code: code ?? 1, out: o }); });
});
const pgCode = (e) => (e && typeof e === 'object' && 'code' in e ? String(e.code) : 'error');
const node = (script, args, e, ms) => quiet(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, script), ...args], e, ms);

if (mode === 'backup') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbk-')), file = path.join(dir, 'test.dump');
  try {
    const d = await quiet('pg_dump', ['--format=custom', '--no-owner', '--file', file, '--dbname', RAW], env({}), 600000);
    line('pg_dump of the test database', d.code === 0, d.code === 0 ? `${Math.round(fs.statSync(file).size / 1024)} KiB` : 'exit ' + d.code);
    if (d.code !== 0) done(1);
    const l = await quiet('pg_restore', ['--list', file], env({}));
    const n = l.out.split('\n').filter((x) => x && !x.startsWith(';')).length;
    line('pg_restore --list reads it', l.code === 0 && n > 0, `${n} entries`);
    done(l.code === 0 && n > 0 ? 0 : 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
if (mode !== 'run') { out('usage: supabase-test-run.mjs run|backup'); done(2); }

let failed = 0;
const step = (name, ok, extra) => { line(name, ok, extra); if (!ok) failed++; return ok; };
const admin = postgres(RAW, { max: 1, onnotice: () => {} });
const fin = async (code) => { await admin.end({ timeout: 5 }).catch(() => {}); done(code); };
try {
  const [{ v }] = await admin`SELECT current_setting('server_version_num')::int / 10000 AS v`;
  step('connected as the migrations user', true, `server ${v}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `pg_major=${v}\n`);
} catch (e) { step('connect', false, pgCode(e)); await fin(1); }

// what anon and authenticated hold in public before this run's migrations: counts only, a line that fails nothing
try {
  const R = "(VALUES ('anon'), ('authenticated')) r(n) WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.n)";
  const [c] = await admin.unsafe(`SELECT
    (SELECT count(*)::int FROM pg_class c CROSS JOIN ${R} AND c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
       AND has_table_privilege(r.n, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) AS t,
    (SELECT count(*)::int FROM pg_class c CROSS JOIN ${R} AND c.relnamespace = 'public'::regnamespace AND c.relkind = 'S'
       AND has_sequence_privilege(r.n, c.oid, 'USAGE,SELECT,UPDATE')) AS s,
    (SELECT count(*)::int FROM pg_proc p CROSS JOIN ${R} AND p.pronamespace = 'public'::regnamespace
       AND has_function_privilege(r.n, p.oid, 'EXECUTE')) AS f`);
  line('before the migrations: privileges of anon and authenticated in public', true, `tables ${c.t}, sequences ${c.s}, functions ${c.f}`);
} catch (e) { line('before the migrations: privileges of anon and authenticated in public', false, pgCode(e)); }

// 2–4. migrations, the migrations role, bootstrap twice (docs/operations.md §11 steps 2–4)
// On Supabase the migrations user is not a superuser. Two checks then bite in the migrations that hand definer functions to
// dhahab_definer (0003 and after): ALTER … OWNER TO needs SET on that role (PostgreSQL 16+: its creator holds ADMIN only), and the
// new owner needs CREATE on the schema. So, as docs/operations.md §11 says: SET on dhahab_definer without INHERIT (kept, for the
// next migrations), and CREATE on public for dhahab_definer during the migrations alone (taken back right after). The roles come
// in 0002, so on a fresh database the first apply stops at 0003 and the second, after these grants, finishes.
const sqlstate = (o) => (/\[([0-9A-Z]{5})\]/.exec(o) || [])[1] || '';
const definerGrants = async (on) => {
  if (!(await admin`SELECT 1 FROM pg_roles WHERE rolname = 'dhahab_definer'`).length) return false;
  if (on) {
    await admin.unsafe('GRANT dhahab_definer TO CURRENT_USER WITH INHERIT FALSE, SET TRUE');
    await admin.unsafe('GRANT CREATE ON SCHEMA public TO dhahab_definer');
  } else await admin.unsafe('REVOKE CREATE ON SCHEMA public FROM dhahab_definer');
  return true;
};
const dbEnv = env({ DATABASE_URL: RAW });
let r;
try {
  let ready = await definerGrants(true);
  r = await node('lib/db/migrate-cli.ts', ['apply'], dbEnv);
  if (r.code !== 0 && !ready && (ready = await definerGrants(true))) {
    line('db:migrate:apply, first pass (stops where the roles come in)', true, 'SQLSTATE ' + (sqlstate(r.out) || '?'));
    r = await node('lib/db/migrate-cli.ts', ['apply'], dbEnv);
  }
  step('SET on dhahab_definer for the migrations user, CREATE on public for dhahab_definer', ready);
} catch (e) { step('grants for the migrations', false, pgCode(e)); }
finally { try { if (await definerGrants(false)) step('CREATE on public taken back from dhahab_definer', true); } catch (e) { step('CREATE on public taken back from dhahab_definer', false, pgCode(e)); } }
if (!step('db:migrate:apply', !!r && r.code === 0, r && r.code === 0 ? '' : 'exit ' + (r ? r.code : '?') + ' SQLSTATE ' + (r && sqlstate(r.out) || '?'))) await fin(1);
r = await node('lib/db/migrate-cli.ts', ['status'], dbEnv);
step('db:migrate:status: nothing pending, no problem', r.code === 0 && /pending:\n  \(none\)\nproblems: none/.test(r.out), r.code === 0 ? '' : 'exit ' + r.code);
try { await admin.unsafe('GRANT dhahab_migrator TO CURRENT_USER'); step('GRANT dhahab_migrator to the migrations user', true); }
catch (e) { step('GRANT dhahab_migrator to the migrations user', false, pgCode(e) + ' (run it in the SQL editor: GRANT dhahab_migrator TO postgres;)'); }
for (const n of [1, 2]) {
  r = await node('bin/db-bootstrap.js', [], dbEnv);
  step(`db:bootstrap, run ${n}`, r.code === 0, r.code === 0 ? '' : 'exit ' + r.code);
}

// 5. the server's login role, a member of dhahab_app only, with a password made here and used in this run alone
const pw = randomBytes(24).toString('base64url');
out('::add-mask::' + pw);
try {
  const [{ n }] = await admin`SELECT count(*)::int AS n FROM pg_roles WHERE rolname = 'dhahab_server'`;
  if (n) await admin.unsafe(`ALTER ROLE dhahab_server LOGIN PASSWORD '${pw}'`);
  else await admin.unsafe(`CREATE ROLE dhahab_server LOGIN PASSWORD '${pw}' IN ROLE dhahab_app`);
  // Supavisor drops the startup parameter role=dhahab_app the server sends (run 3), so the role's own setting makes each new
  // session of dhahab_server start as dhahab_app (docs/operations.md §11 step 5). It applies to a session opened after it only, so
  // it comes here, before any app connection, and the pooler's sessions of dhahab_server opened before it are ended where allowed.
  await admin.unsafe("ALTER ROLE dhahab_server SET role = 'dhahab_app'");
  const [{ m }] = await admin`SELECT count(*)::int AS m FROM pg_auth_members a JOIN pg_roles g ON g.oid = a.roleid JOIN pg_roles s ON s.oid = a.member WHERE s.rolname = 'dhahab_server'`;
  step('app role dhahab_server (member of dhahab_app only)', m === 1, `memberships ${m}`);
} catch (e) { step('app role dhahab_server', false, pgCode(e)); await fin(1); }
try {
  const [{ k }] = await admin`SELECT count(*) FILTER (WHERE pg_terminate_backend(pid))::int AS k FROM pg_stat_activity WHERE usename = 'dhahab_server'`;
  line('older sessions of dhahab_server ended (opened before its role setting)', true, `${k}`);
} catch (e) { line('older sessions of dhahab_server ended (opened before its role setting)', true, 'not allowed here (' + pgCode(e) + '); matters only if the pooler kept some'); }
const appUrl = new URL(RAW);
appUrl.username = 'dhahab_server' + refPart; appUrl.password = pw;
const APP = appUrl.toString();
out('::add-mask::' + APP); out('::add-mask::' + appUrl.username);

// 6. SEC-9 item 6 (docs/migration-plan.md): read-only questions, answered as numbers or yes/no
const one = async (q, ...a) => (await admin.unsafe(q, a))[0];
try {
  const roles = (await admin`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`).map((x) => x.rolname);
  for (const ro of roles) {
    const t = await one(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
      WHERE s.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
      AND (has_table_privilege($1, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))`, ro);
    // trigger functions (forbid_change) are left out of the count: PostgreSQL never lets a trigger function be called directly
    const f = await one(`SELECT count(*) FILTER (WHERE p.prorettype <> 'trigger'::regtype)::int AS n, count(*) FILTER (WHERE p.prorettype = 'trigger'::regtype)::int AS trg
      FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'public' AND has_function_privilege($1, p.oid, 'EXECUTE')`, ro);
    // default grants in public: of the roles that create our objects (the migrations user, dhahab_definer), which must be none,
    // and of Supabase's own roles (supabase_admin), which create nothing of ours
    const d = await one(`SELECT count(*) FILTER (WHERE a.defaclrole IN (CURRENT_USER::regrole, 'dhahab_definer'::regrole))::int AS ours, count(*)::int AS n
      FROM pg_default_acl a JOIN pg_namespace s ON s.oid = a.defaclnamespace
      WHERE s.nspname = 'public' AND array_to_string(a.defaclacl, ',') ~ ('(^|,)' || $1 || '=')`, ro);
    step(`SEC-9: ${ro} has no privilege on our tables, sequences or functions`, t.n === 0 && f.n === 0 && d.ours === 0,
      `tables ${t.n}, functions ${f.n}, trigger functions ${f.trg}, default grants: ours ${d.ours}, Supabase's own roles ${d.n - d.ours}`);
  }
  if (!roles.length) step('SEC-9: no anon or authenticated role on this server', true, 'n/a');
  const me = await one('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user');
  step('SEC-9: the migrations user', true, `superuser ${me.rolsuper ? 'yes' : 'no'}, bypasses RLS ${me.rolbypassrls ? 'yes' : 'no'}`);
} catch (e) { step('SEC-9 checks', false, pgCode(e)); }
// the new password can take a moment to reach Supavisor (run 3: 28P01 on the first connection), so the first one is retried
const connectApp = async () => {
  for (let tries = 1; ; tries++) {
    const c = postgres(APP, { max: 1, onnotice: () => {} });
    try { await c`SELECT 1`; return { c, tries }; } catch (e) {
      await c.end({ timeout: 5 }).catch(() => {});
      if (pgCode(e) !== '28P01' || tries >= 7) throw e;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
};
let app = null;
try {
  const got = await connectApp(); app = got.c;
  step('app connection over the pooler (dhahab_server, its new password)', true, got.tries > 1 ? `after ${got.tries} tries` : '');
  const [inTx] = await app.begin(async (tx) => {
    await tx`SELECT set_config('dhahab.smoke', 'x1', true)`;
    return tx`SELECT current_setting('dhahab.smoke', true) AS v`;
  });
  const [after] = await app`SELECT coalesce(current_setting('dhahab.smoke', true), '') AS v`;
  step('Supavisor: set_config(…, true) holds in its transaction and is gone after it', inTx.v === 'x1' && after.v === '', '');
  const [{ cu, su }] = await app`SELECT current_user AS cu, session_user AS su`;
  step('the app session starts as dhahab_app (the role setting), logged in as dhahab_server', cu === 'dhahab_app' && su === 'dhahab_server',
    `current_user ${cu === 'dhahab_app' ? 'dhahab_app' : 'not dhahab_app'}, session_user ${su === 'dhahab_server' ? 'dhahab_server' : 'other'}`);
} catch (e) { step('app connection over the pooler', false, pgCode(e)); }
if (app) await app.end({ timeout: 5 }).catch(() => {});

// 7. the real server on APP_DATABASE_URL, as production starts it (as test-pg/pg-server.test.js does locally)
const smoke = async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssm-'));
  const port = await new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const SECRET = randomBytes(32).toString('hex');
  const senv = env({ NODE_ENV: 'production', TRUST_PROXY: '0', JWT_SECRET: SECRET, APP_DATABASE_URL: APP, PORT: String(port),
    DB_FILE: path.join(dir, 'dhahab.db'), BACKUP_DIR: path.join(dir, 'backups'), ARCHIVE_DIR: path.join(dir, 'archives'), UPLOAD_DIR: path.join(dir, 'uploads') });
  let log = '', exited = false;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server.js')], { cwd: dir, env: senv, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  child.on('exit', () => { exited = true; });
  const base = `http://127.0.0.1:${port}`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const call = async (method, p, token, body) => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await res.json(); } catch { j = null; }
    return { s: res.status, j };
  };
  try {
    let up = false;
    for (const until = Date.now() + 45000; !exited && !up && Date.now() < until;) { try { up = (await fetch(base + '/health')).status === 200; } catch { await sleep(200); } }
    // on a refusal, which of the server's own start-up messages (lib/db/open.ts DB_MSG) its log holds: a name, never the log
    const why = () => { const k = Object.entries(DB_MSG).filter(([n]) => n !== 'pgBackups').find(([, m]) => log.includes(typeof m === 'function' ? String(m(0)).split('(')[0] : m)); return k ? 'refused: ' + k[0] : 'no start-up message'; };
    if (!step('server boots on APP_DATABASE_URL (role, migrations, fingerprint)', up, up ? '' : (exited ? 'exited, ' + why() : 'timeout'))) return;
    const tag = randomBytes(3).toString('hex'), pass = randomBytes(12).toString('base64url');
    const reg = await call('POST', '/auth/register', null, { store_name: 'متجر اختبار ' + tag, name: 'المالك', password: pass, password_confirm: pass });
    if (!step('register a test store', reg.s === 200, 'HTTP ' + reg.s)) return;
    const login = await call('POST', '/auth/login', null, { store_id: reg.j.store_id, name: 'المالك', password: pass });
    if (!step('log in as its owner', login.s === 200, 'HTTP ' + login.s)) return;
    const tok = login.j.token, t = Date.now();
    const push = await call('POST', '/sync/push', tok, { device: 'smoke', ops: [
      { op_id: 'sm-' + tag + '-1', type: 'price.set', t, payload: { prices: { 18: 98000, 21: 121500, 24: 141000 } } },
      { op_id: 'sm-' + tag + '-2', type: 'wage.set', t: t + 1, payload: { k: 21, origin: 'إماراتي', fee: 10000 } },
      { op_id: 'sm-' + tag + '-3', type: 'item.add', t: t + 2, payload: { item: { id: 'sm-' + tag, name: 'خاتم', w: 3.5, k: 21, origin: 'إماراتي' } } },
      { op_id: 'sm-' + tag + '-4', type: 'sale', t: t + 3, payload: { item_id: 'sm-' + tag, pay: 'cash', received: true } },
    ] });
    const sts = (push.j && push.j.results || []).map((x) => x.status);
    step('sync: price, wage, item, sale', push.s === 200 && sts.length === 4 && sts.every((x) => x === 'applied'), 'HTTP ' + push.s + ' ' + sts.join(','));
    const st = await call('GET', '/state', tok);
    step('GET /state', st.s === 200, 'HTTP ' + st.s);
    const av = await call('GET', '/audit/verify', tok);
    step('GET /audit/verify is sound', av.s === 200 && av.j && av.j.ok === true, 'HTTP ' + av.s);
    await sleep(500);
    step('no SQLite file, and no failure or store-context line in the server log',
      !fs.existsSync(path.join(dir, 'dhahab.db')) && !/فشل|STORE_CONTEXT_MISSING|سياق المتجر مفقود|Error/.test(log));
  } finally {
    if (!exited) { child.kill('SIGTERM'); await sleep(1500); if (!exited) child.kill('SIGKILL'); }
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
try { await smoke(); } catch (e) { step('server smoke', false, e && e.name ? e.name : 'error'); }

// 8. PERF-5 over the network: the RLS bench in a scratch schema (Supabase's user may not CREATE DATABASE), dropped at the end
r = await node('bench/rls-cost.mjs', [process.env.BENCH_ITERATIONS || '200', '--schema'], env({ DATABASE_URL: RAW, BENCH_APP_URL: APP }), 900000);
if (step('PERF-5: bench/rls-cost.mjs --schema', r.code === 0, r.code === 0 ? '' : 'exit ' + r.code)) {
  const table = r.out.split('\n').filter((x) => /^(PERF-5|statement|item|items|invoices|invoice|price)\b/.test(x));
  for (const x of table) { out(x); summary.push(x); }
}
try {
  const [{ n }] = await admin`SELECT count(*)::int AS n FROM pg_namespace WHERE nspname LIKE 'bench\\_rls\\_%'`;
  step('no scratch schema left behind', n === 0, n ? `${n} left` : '');
} catch (e) { step('scratch schema check', false, pgCode(e)); }

await fin(failed ? 1 : 0);
