'use strict';
// BK.3 (docs/migration-plan.md «15. BK», the owner's explicit approval of 2026-12-30): restore from a backup in /admin/api, for the
// platform owner alone, on SQLite. What it proves:
//  1. the refusals change nothing: another role 403, an unknown name 404, without «استعادة» typed 400 CONFIRM, a wrong or missing
//     TOTP code 400 BAD_TOTP; and the file checks: not a SQLite file 400 BAD_FILE, a damaged one 400 CORRUPT, another schema (a table
//     more, or a trigger dropped) 400 SCHEMA, an encrypted value that this server's secret cannot read 400 SECRET;
//  2. the restore: the live database is the backup's (a store registered after it is gone, the one before it is there), a copy of the
//     state before the restore is kept as dhahab-pre-restore-… (it holds the later store, and the keep-14 pruning leaves it), the
//     integrity check passes, writes work after it, and backup.restore is written in the platform audit of the restored database;
//  3. maintenance: while other work runs past the wait, the restore is refused 503 BUSY and changes nothing;
//  4. restoreFrom puts the database back from the copy when the copy fails half way (FAILED), and refuses a database in memory.
// SQLite files in a temporary folder; run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const dbjs = require('../db.js');
const { createApp, backup } = require('../server.js');
const A = require('../admin');
const Bk = require('../lib/domain/backups.ts');
const M = require('../lib/api/maintenance.ts');
const { totp } = require('../lib/auth/totp.ts');

let db, srv, base, dir, bdir, owner, ownerSecret, daily, n = 0;
const post = async (p, body, tok) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(body) }); let j = null; try { j = await r.json(); } catch { /* */ } return { s: r.status, j }; };
const restore = (name, body, tok = owner) => post('/admin/api/backups/' + name + '/restore', body, tok);
const ok = () => ({ confirm: 'استعادة', code: totp(ownerSecret) });
const stores = () => db.prepare('SELECT name FROM stores ORDER BY name').all().map((r) => r.name);
const register = async (name) => { const pw = 'owner-pass-1'; const r = await post('/auth/register', { store_name: name, name: 'المالك', password: pw, password_confirm: pw, accept_legal: true }); assert.ok(r.j.store_id, JSON.stringify(r.j)); };
const copyOf = (name, edit) => { const f = path.join(bdir, name); fs.copyFileSync(path.join(bdir, daily), f); if (edit) { const x = new DatabaseSync(f); try { edit(x); } finally { x.close(); } } return f; };

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-rs-')); bdir = path.join(dir, 'backups');
  db = await dbjs.open(path.join(dir, 'live.db'));
  srv = http.createServer(createApp(db, { backupDir: bdir, uploadDir: path.join(dir, 'uploads'), archiveDir: path.join(dir, 'archives'), googleClientId: '' }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}`;
  const a = await A.createAdmin(db, { name: 'owner-rs', password: 'admin-pass-12345', role: 'owner' }); ownerSecret = a.totp_secret; owner = A.makeToken(a, Date.now());
  await register('متجر قبل النسخة');
  daily = path.basename(await backup(db, bdir));
  await register('متجر بعد النسخة');
});
after(async () => { await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('BK.3 the refusals change nothing: roles, name, the typed word, the TOTP code, and the file checks', async () => {
  const was = stores();
  for (const role of ['support', 'finance']) { const t = A.makeToken(await A.createAdmin(db, { name: role + '-rs-' + (++n), password: 'admin-pass-12345', role }), Date.now()); assert.equal((await restore(daily, ok(), t)).s, 403, role); }
  assert.deepEqual((await restore('dhahab-2026-01-01.db', ok())).j, { error: 'NOT_FOUND', message: 'النسخة غير موجودة', key: 'console.backup_missing' }); // L.11: with the message key
  for (const confirm of [undefined, '', 'استعاده', 'restore', ' استعادة']) { const r = await restore(daily, { ...ok(), confirm }); assert.equal(r.s, 400, String(confirm)); assert.deepEqual(r.j, { error: 'CONFIRM', message: 'اكتب «استعادة» للتأكيد.', key: 'console.restore_confirm' }); }
  for (const code of [undefined, '', '000000', String((Number(totp(ownerSecret)) + 1) % 1e6).padStart(6, '0')]) { const r = await restore(daily, { confirm: 'استعادة', code }); assert.equal(r.s, 400, String(code)); assert.deepEqual(r.j, { error: 'BAD_TOTP', message: 'رمز التحقق غير صحيح', key: 'auth.totp_wrong' }); }
  fs.writeFileSync(path.join(bdir, 'dhahab-2026-01-02.db'), 'not a database at all, but long enough');
  const damaged = copyOf('dhahab-2026-01-03.db'); { const b = fs.readFileSync(damaged); for (let i = 4096 * 2; i < 4096 * 2 + 2000; i++) b[i] = 0x5a; fs.writeFileSync(damaged, b); }
  const freelist = copyOf('dhahab-2026-01-09.db'); { const b = fs.readFileSync(freelist); b.writeUInt32BE(5, 36); fs.writeFileSync(freelist, b); } // integrity_check answers, not throws
  copyOf('dhahab-2026-01-04.db', (x) => x.exec('CREATE TABLE extra(x)'));
  copyOf('dhahab-2026-01-05.db', (x) => { const tr = x.prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name LIMIT 1").get(); x.exec('DROP TRIGGER ' + tr.name); });
  copyOf('dhahab-2026-01-06.db', (x) => x.prepare("INSERT INTO payment_methods(id,kind,label,account_ref,created_at) VALUES('pm1','visa','v','v2:k1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',1)").run());
  copyOf('dhahab-2026-01-07.db', (x) => x.prepare("UPDATE stores SET iqw_key='v2:k1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'").run());
  const want = { 'dhahab-2026-01-02.db': ['BAD_FILE', 'الملف ليس نسخة قاعدة بيانات صالحة.'], 'dhahab-2026-01-03.db': ['CORRUPT', 'النسخة تالفة: فشل فحص السلامة.'], 'dhahab-2026-01-09.db': ['CORRUPT'],
    'dhahab-2026-01-04.db': ['SCHEMA', 'النسخة من إصدار آخر للتطبيق، فلا تُستعاد من اللوحة. أوقف الخادم واستعدها يدوياً كما في دليل التشغيل.'], 'dhahab-2026-01-05.db': ['SCHEMA'],
    'dhahab-2026-01-06.db': ['SECRET', 'النسخة بسرّ مختلف عن سرّ هذا الخادم، فلا تُقرأ بياناتها المشفّرة.'], 'dhahab-2026-01-07.db': ['SECRET'] };
  for (const [name, [code, message]] of Object.entries(want)) { const r = await restore(name, ok()); assert.equal(r.s, 400, name); assert.equal(r.j.error, code, name); if (message) assert.equal(r.j.message, message, name); }
  // a value this server can read passes the secret check
  const { seal } = require('../lib/domain/payments.ts');
  await Bk.checkBackup(copyOf('dhahab-2026-01-08.db', (x) => x.prepare("INSERT INTO payment_methods(id,kind,label,account_ref,created_at) VALUES('pm1','visa','v',?,1)").run(seal('4111111111111111'))), db);
  assert.deepEqual(stores(), was, 'nothing restored');
  assert.equal(Bk.listBackups(bdir).filter((b) => b.kind === 'pre_restore').length, 0, 'no copy taken for a refused restore');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM platform_audit WHERE action='backup.restore'").get().c, 0);
});

test('BK.3 maintenance: while other work runs past the wait, the restore is refused 503 BUSY and changes nothing', async () => {
  const was = stores(); let end; const job = M.track(() => new Promise((r) => { end = r; }));
  const app2 = http.createServer(createApp(db, { backupDir: bdir, uploadDir: path.join(dir, 'uploads'), archiveDir: path.join(dir, 'archives'), googleClientId: '', quiesceMs: 150 }));
  // quiesceMs goes to the admin handler through opts
  await new Promise((r) => app2.listen(0, '127.0.0.1', r));
  try {
    const r = await fetch(`http://127.0.0.1:${app2.address().port}/admin/api/backups/${daily}/restore`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + owner }, body: JSON.stringify(ok()) });
    assert.equal(r.status, 503); assert.deepEqual(await r.json(), { error: 'BUSY', message: 'الخادم مشغول الآن، أعد المحاولة بعد قليل.', key: 'console.server_busy' }); // L.11: with the message key
  } finally { end(); await job; await new Promise((r) => app2.close(r)); }
  assert.equal(M.inMaintenance(), false); assert.deepEqual(stores(), was);
  assert.equal(Bk.listBackups(bdir).filter((b) => b.kind === 'pre_restore').length, 0);
});

test('BK.3 the restore: the backup is live, the state before it is kept apart and never pruned, and the audit says so', async () => {
  assert.deepEqual(stores(), ['متجر بعد النسخة', 'متجر قبل النسخة']);
  const r = await restore(daily, ok());
  assert.equal(r.s, 200, JSON.stringify(r.j)); assert.equal(r.j.ok, true); assert.equal(r.j.restored, daily); assert.match(r.j.safety, /^dhahab-pre-restore-\d{8}T\d{9}Z\.db$/);
  assert.deepEqual(stores(), ['متجر قبل النسخة'], 'the store registered after the backup is gone');
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  const safe = new DatabaseSync(path.join(bdir, r.j.safety), { readOnly: true });
  try { assert.deepEqual(safe.prepare('SELECT name FROM stores ORDER BY name').all().map((x) => x.name), ['متجر بعد النسخة', 'متجر قبل النسخة'], 'the state before the restore is kept'); } finally { safe.close(); }
  const aud = db.prepare("SELECT admin_name,role,target,after FROM platform_audit WHERE action='backup.restore'").all();
  assert.deepEqual(aud.map((x) => ({ ...x, after: JSON.parse(x.after) })), [{ admin_name: 'owner-rs', role: 'owner', target: daily, after: { safety: r.j.safety } }]);
  await register('متجر بعد الاستعادة'); assert.deepEqual(stores(), ['متجر بعد الاستعادة', 'متجر قبل النسخة'], 'writes work after it');
  await backup(db, bdir, 0);
  assert.ok(Bk.listBackups(bdir).some((b) => b.name === r.j.safety && b.kind === 'pre_restore'), 'the keep-14 pruning leaves it');
  assert.equal(M.inMaintenance(), false, 'maintenance ended');
});

test('BK.3 restoreFrom: back from the copy when the restore fails half way, and a database in memory is refused', async () => {
  const snap = path.join(bdir, 'dhahab-2026-02-01.db'); db.prepare('VACUUM INTO ?').run(snap);
  const atSnap = stores(); await register('متجر بعد اللقطة'); const was = stores();
  await assert.rejects(Bk.restoreFrom(db, path.join(bdir, 'gone.db'), bdir, Date.now()), (e) => e.code === 'FAILED' && e.message === 'فشلت الاستعادة، وأُعيدت القاعدة إلى حالتها قبلها.');
  assert.deepEqual(stores(), was); assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  // a failure after the copy reached the live database: the copy taken before the restore puts it back
  let copied = null;
  await assert.rejects(Bk.restoreFrom(db, snap, bdir, Date.now() + 1, { afterCopy: () => { copied = stores(); throw new Error('after the copy'); } }), (e) => e.code === 'FAILED');
  assert.deepEqual(copied, atSnap, 'the backup had reached the live database'); assert.deepEqual(stores(), was, 'and it is back as it was');
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  const mem = await dbjs.open(':memory:');
  await assert.rejects(Bk.restoreFrom(mem, snap, bdir, Date.now()), (e) => e.code === 'NOT_FILE' && e.message === 'قاعدة البيانات ليست ملفاً على القرص، فلا تُستعاد إليها نسخة.');
});
