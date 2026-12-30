'use strict';
// BK.2 (docs/migration-plan.md «15. BK», the owner's explicit approval of 2026-12-30): the «النسخ الاحتياطي» section's list and
// download in /admin/api, for the platform owner alone. What it proves:
//  1. listBackups lists the three kinds by name (daily, before a restore, uploaded), newest first, with time and size, and skips any
//     other file, a folder and a symbolic link; a missing folder is an empty list; backupPath refuses a name that is not a backup's,
//     a path out of the folder and a name that is not there;
//  2. GET /admin/api/backups for the owner: the list and restore true on SQLite; support and finance 403; no session 401;
//  3. GET /admin/api/backups/:name downloads the file byte for byte as an attachment, no-store and nosniff, and writes
//     backup.download in the platform audit; an unknown name, a traversal and another file in the folder 404 and write nothing.
// SQLite in memory; run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const A = require('../admin');
const Bk = require('../lib/domain/backups.ts');

let db, srv, base, dir, bdir, owner, n = 0;
const call = async (p, tok) => { const r = await fetch(base + '/admin/api' + p, { headers: tok ? { authorization: 'Bearer ' + tok } : {} }); const buf = Buffer.from(await r.arrayBuffer()); let j = null; try { j = JSON.parse(buf.toString('utf8')); } catch { /* */ } return { s: r.status, j, buf, h: r.headers }; };
const tokOf = async (role) => A.makeToken(await A.createAdmin(db, { name: role + '-bk-' + (++n), password: 'admin-pass-12345', role }), Date.now());
const put = (name, body, t) => { const f = path.join(bdir, name); fs.writeFileSync(f, body); if (t) fs.utimesSync(f, t / 1000, t / 1000); return f; };

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-bk-')); bdir = path.join(dir, 'backups'); fs.mkdirSync(bdir);
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { backupDir: bdir, uploadDir: path.join(dir, 'uploads'), archiveDir: path.join(dir, 'archives'), googleClientId: '' }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}`;
  owner = await tokOf('owner');
});
after(async () => { await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('BK.2 listBackups and backupPath: the three kinds, newest first, nothing else', () => {
  const T = Date.parse('2026-12-29T10:00:00Z');
  put('dhahab-2026-12-28.db', 'a', T - 86400e3); put('dhahab-2026-12-29.db', 'bb', T);
  put('dhahab-pre-restore-20261229T120000000Z.db', 'ccc', T + 3600e3); put('dhahab-upload-20261229T130000000Z.db', 'dddd', T + 2 * 3600e3);
  put('notes.txt', 'x'); put('dhahab-2026-12-29.db-wal', 'x'); put('dhahab-pre-restore-2026.db', 'x'); fs.mkdirSync(path.join(bdir, 'dhahab-2026-12-27.db'));
  fs.symlinkSync(path.join(bdir, 'dhahab-2026-12-29.db'), path.join(bdir, 'dhahab-2026-12-26.db'));
  assert.deepEqual(Bk.listBackups(bdir), [
    { name: 'dhahab-upload-20261229T130000000Z.db', kind: 'upload', t: T + 2 * 3600e3, size: 4 },
    { name: 'dhahab-pre-restore-20261229T120000000Z.db', kind: 'pre_restore', t: T + 3600e3, size: 3 },
    { name: 'dhahab-2026-12-29.db', kind: 'daily', t: T, size: 2 },
    { name: 'dhahab-2026-12-28.db', kind: 'daily', t: T - 86400e3, size: 1 },
  ]);
  assert.deepEqual(Bk.listBackups(path.join(dir, 'missing')), []);
  for (const bad of ['notes.txt', '../backups/dhahab-2026-12-29.db', 'dhahab-2026-12-27.db', 'dhahab-2026-12-26.db', 'dhahab-2026-12-25.db', '', null, 7])
    assert.equal(Bk.backupPath(bdir, bad), null, String(bad));
  assert.equal(Bk.backupPath(bdir, 'dhahab-2026-12-29.db'), path.join(bdir, 'dhahab-2026-12-29.db'));
  assert.deepEqual(Bk.backupsView(bdir, 'postgres'), { backups: Bk.listBackups(bdir), restore: false }, 'PostgreSQL: list and download, no restore');
  assert.equal(Bk.backupsView(bdir, 'sqlite').restore, true);
  assert.equal(Bk.kindOf('dhahab-2026-12-29.db'), 'daily'); assert.equal(Bk.kindOf('dhahab-2026-1-29.db'), null);
});

test('BK.2 GET /admin/api/backups: the owner gets the list and restore true on SQLite; the other roles and no session do not', async () => {
  const r = await call('/backups', owner);
  assert.equal(r.s, 200); assert.equal(r.j.restore, true);
  assert.deepEqual(r.j.backups, Bk.listBackups(bdir));
  assert.ok(r.j.backups.length >= 4);
  for (const role of ['support', 'finance']) assert.equal((await call('/backups', await tokOf(role))).s, 403, role);
  assert.equal((await call('/backups')).s, 401);
});

test('BK.2 GET /admin/api/backups/:name downloads byte for byte and writes backup.download; anything else 404 with no audit', async () => {
  const body = Buffer.from([0, 1, 2, 250, 255, 10, 13]); put('dhahab-2026-12-30.db', body);
  const count = () => db.prepare("SELECT COUNT(*) c FROM platform_audit WHERE action='backup.download'").get().c;
  const before0 = count();
  const r = await call('/backups/dhahab-2026-12-30.db', owner);
  assert.equal(r.s, 200); assert.deepEqual(r.buf, body);
  assert.equal(r.h.get('content-disposition'), 'attachment; filename="dhahab-2026-12-30.db"');
  assert.equal(r.h.get('content-type'), 'application/octet-stream'); assert.equal(r.h.get('cache-control'), 'no-store'); assert.equal(r.h.get('x-content-type-options'), 'nosniff');
  assert.equal(r.h.get('content-length'), String(body.length));
  assert.equal(count(), before0 + 1);
  const row = db.prepare("SELECT target,admin_name,role FROM platform_audit WHERE action='backup.download' ORDER BY id DESC LIMIT 1").get();
  assert.deepEqual({ ...row }, { target: 'dhahab-2026-12-30.db', admin_name: 'owner-bk-1', role: 'owner' });
  for (const bad of ['notes.txt', '..%2Fbackups%2Fdhahab-2026-12-30.db', 'dhahab-2026-12-25.db', 'dhahab-2026-12-26.db', '%2Fetc%2Fpasswd']) {
    const x = await call('/backups/' + bad, owner); assert.equal(x.s, 404, bad); assert.equal(x.j.error, 'NOT_FOUND', bad); assert.equal(x.j.message, 'النسخة غير موجودة', bad);
  }
  assert.equal(count(), before0 + 1, 'nothing written for a refused name');
  assert.equal((await call('/backups/dhahab-2026-12-30.db', await tokOf('finance'))).s, 403);
});
