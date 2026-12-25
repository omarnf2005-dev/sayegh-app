'use strict';
// M2.0 (docs/migration-plan.md «M2: PR plan»): the boot of server.js moved to lib/api/boot.ts, so that the Next.js entry (M2.1) runs
// it too. Next.js builds instrumentation and the route handler into two bundles, each with its own copy of the module, so boot() must
// run once per process whatever the copy: the same database handle, the same app, one backup, and the background timers once (three
// intervals, four since P5-S1.2, and the 5-second price fetch). And the secret check stays before the database is opened, as in server.js (boot-secret).
// Each case runs in a child process in a temporary folder. No database server is needed: run with test:pg (separate from the 412).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const BOOT = path.resolve(__dirname, '..', 'lib', 'api', 'boot.ts');

/** Runs `src` (an ES module; BOOT is the file URL of lib/api/boot.ts) in a child process with a fresh folder; resolves { code, out, dir files }. */
function child(src, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-boot-'));
  const e = { ...process.env, DB_FILE: path.join(dir, 'boot.db'), BACKUP_DIR: path.join(dir, 'backups'), ARCHIVE_DIR: path.join(dir, 'archives'), BOOT: require('node:url').pathToFileURL(BOOT).href };
  for (const k of ['JWT_SECRET', 'DATA_KEY', 'NODE_ENV', 'JWT_SECRET_PREVIOUS', 'BACKUP_MIRROR_DIR']) delete e[k];
  Object.assign(e, env);
  return new Promise((resolve) => {
    let out = '';
    const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', src], { cwd: dir, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    const kill = setTimeout(() => c.kill('SIGKILL'), 30000);
    c.on('exit', (code) => {
      clearTimeout(kill);
      const files = { db: fs.existsSync(path.join(dir, 'boot.db')), backups: fs.existsSync(path.join(dir, 'backups')) ? fs.readdirSync(path.join(dir, 'backups')) : [] };
      fs.rmSync(dir, { recursive: true, force: true });
      resolve({ code, out, files });
    });
  });
}

test('boot() runs once per process, from two copies of the module: one database, one app, one backup, the timers once', async () => {
  const src = `
    const n = { interval: 0, price: 0 };
    const si = globalThis.setInterval, st = globalThis.setTimeout;
    const { boot } = await import(process.env.BOOT);
    globalThis.setInterval = (...a) => { n.interval++; return si(...a); };
    globalThis.setTimeout = (f, ms, ...a) => { if (ms === 5000) n.price++; return st(f, ms, ...a); };
    const second = await import(process.env.BOOT + '?copy'); // a second module instance, like a second bundle
    if (second.boot === boot) throw new Error('not a second copy');
    const [a, b] = await Promise.all([boot(), second.boot()]);
    const c = await boot();
    const r = { same: a === b && b === c, db: typeof a.db.prepare, app: typeof a.app, n };
    process.stdout.write('RESULT' + JSON.stringify(r) + '\\n');
    process.exit(0);`;
  const r = await child(src, { JWT_SECRET: 'b'.repeat(48) });
  assert.equal(r.code, 0, r.out);
  const got = JSON.parse(r.out.split('RESULT')[1]);
  assert.deepEqual(got, { same: true, db: 'function', app: 'function', n: { interval: 4, price: 1 } }); // P5-S1.2: the hourly daily-snapshot job is the fourth interval
  assert.equal(r.files.db, true);
  assert.equal(r.files.backups.length, 1, 'one backup file: ' + r.files.backups.join(' '));
});

test('boot() in production without JWT_SECRET exits non-zero before the database is opened, from any copy', async () => {
  const src = `
    const { boot } = await import(process.env.BOOT + '?copy');
    await boot();
    process.stdout.write('STARTED\\n'); process.exit(0);`;
  const r = await child(src, { NODE_ENV: 'production' });
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /JWT_SECRET غير مضبوط/);
  assert.ok(!r.out.includes('STARTED'), r.out);
  assert.deepEqual(r.files, { db: false, backups: [] });
});
