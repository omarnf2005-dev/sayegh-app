'use strict';
// BK.5 (docs/migration-plan.md «15. BK», the owner's explicit approval of 2026-12-30): upload a backup file from outside the server in
// /admin/api, for the platform owner alone, on SQLite. What it proves:
//  1. the refusals leave nothing behind: another role 403, no session 401, a body over the size limit 413 (by content-length, and
//     while streaming without it), and the same file checks as a restore (an empty or non-SQLite file BAD_FILE, a damaged one CORRUPT,
//     another schema SCHEMA, another secret SECRET); no file is added to the folder, no temporary file stays, nothing is audited;
//  2. the upload: the file is in the list as «upload», byte for byte, backup.upload is audited with its name and size, uploading
//     changes nothing in the live database, and a restore from it works with the usual confirmation and code;
//  3. saveUpload: two uploads in the same millisecond get two names, and a file opened for checking does not trust its schema.
// SQLite files in a temporary folder; run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Readable } = require('node:stream');
const { DatabaseSync } = require('node:sqlite');
const dbjs = require('../db.js');
const { createApp, backup } = require('../server.js');
const A = require('../admin');
const Bk = require('../lib/domain/backups.ts');
const { totp } = require('../lib/auth/totp.ts');

let db, srv, small, base, sbase, dir, bdir, owner, ownerSecret, daily, dailyBytes, n = 0;
const appOf = (o = {}) => createApp(db, { backupDir: bdir, uploadDir: path.join(dir, 'uploads'), archiveDir: path.join(dir, 'archives'), googleClientId: '', ...o });
const listen = async (app) => { const s = http.createServer(app); await new Promise((r) => s.listen(0, '127.0.0.1', r)); return s; };
const upload = async (bytes, tok = owner, at = base, extra = {}) => {
  const r = await fetch(at + '/admin/api/backups/upload', { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: bytes, ...extra });
  let j = null; try { j = await r.json(); } catch { /* */ } return { s: r.status, j };
};
const stores = () => db.prepare('SELECT name FROM stores ORDER BY name').all().map((r) => r.name);
const register = async (name) => { const pw = 'owner-pass-1'; const r = await fetch(base + '/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ store_name: name, name: 'المالك', password: pw, password_confirm: pw, accept_legal: true }) }); assert.ok((await r.json()).store_id); };
const edited = (edit) => { const f = path.join(dir, 'edit-' + (++n) + '.db'); fs.writeFileSync(f, dailyBytes); const x = new DatabaseSync(f); try { edit(x); } finally { x.close(); } const b = fs.readFileSync(f); fs.rmSync(f); return b; };
const folder = () => fs.readdirSync(bdir).sort();
const uploaded = () => db.prepare("SELECT COUNT(*) c FROM platform_audit WHERE action='backup.upload'").get().c;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-up-')); bdir = path.join(dir, 'backups');
  db = await dbjs.open(path.join(dir, 'live.db'));
  srv = await listen(appOf()); base = `http://127.0.0.1:${srv.address().port}`;
  small = await listen(appOf({ uploadMax: 4096 })); sbase = `http://127.0.0.1:${small.address().port}`;
  const a = await A.createAdmin(db, { name: 'owner-up', password: 'admin-pass-12345', role: 'owner' }); ownerSecret = a.totp_secret; owner = A.makeToken(a, Date.now());
  await register('متجر قبل النسخة');
  daily = path.basename(await backup(db, bdir)); dailyBytes = fs.readFileSync(path.join(bdir, daily));
  await register('متجر بعد النسخة');
});
after(async () => { await new Promise((r) => srv.close(r)); await new Promise((r) => small.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('BK.5 the refusals leave nothing behind: roles, session, the size limit, and the same file checks as a restore', async () => {
  const was = folder(), st = stores();
  for (const role of ['support', 'finance']) { const t = A.makeToken(await A.createAdmin(db, { name: role + '-up-' + (++n), password: 'admin-pass-12345', role }), Date.now()); assert.equal((await upload(dailyBytes, t)).s, 403, role); }
  assert.equal((await upload(dailyBytes, '')).s, 401);
  const big = await upload(dailyBytes, owner, sbase);
  assert.equal(big.s, 413); assert.deepEqual(big.j, { error: 'TOO_LARGE', message: 'الملف أكبر من حد الرفع (0 ميغابايت).' });
  // a declared length over the limit is refused before the body is read (here the body never comes)
  const early = await new Promise((ok, no) => {
    const rq = http.request(sbase + '/admin/api/backups/upload', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'content-length': '100000', authorization: 'Bearer ' + owner } }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => { rq.destroy(); ok({ s: res.statusCode, j: JSON.parse(b) }); }); });
    rq.on('error', no); rq.setTimeout(3000, () => { rq.destroy(); no(new Error('no answer before the body')); }); rq.write('SQLite');
  });
  assert.equal(early.s, 413); assert.equal(early.j.error, 'TOO_LARGE');
  // without content-length (a stream), the limit is counted while reading
  const chunked = await upload(Readable.from([dailyBytes.subarray(0, 3000), dailyBytes.subarray(3000, 9000)]), owner, sbase, { duplex: 'half' });
  assert.equal(chunked.s, 413); assert.equal(chunked.j.error, 'TOO_LARGE');
  const damaged = Buffer.from(dailyBytes); for (let i = 4096 * 2; i < 4096 * 2 + 2000; i++) damaged[i] = 0x5a;
  const freelist = Buffer.from(dailyBytes); freelist.writeUInt32BE(5, 36);
  const want = [
    [Buffer.alloc(0), 'BAD_FILE', 'الملف ليس نسخة قاعدة بيانات صالحة.'], [Buffer.from('not a database at all, but long enough'), 'BAD_FILE'],
    [damaged, 'CORRUPT', 'النسخة تالفة: فشل فحص السلامة.'], [freelist, 'CORRUPT'],
    [edited((x) => x.exec('CREATE TABLE extra(x)')), 'SCHEMA', 'النسخة من إصدار آخر للتطبيق، فلا تُستعاد من اللوحة. أوقف الخادم واستعدها يدوياً كما في دليل التشغيل.'],
    [edited((x) => x.prepare("UPDATE stores SET iqw_key='v2:k1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'").run()), 'SECRET', 'النسخة بسرّ مختلف عن سرّ هذا الخادم، فلا تُقرأ بياناتها المشفّرة.'],
  ];
  for (const [bytes, code, message] of want) { const r = await upload(bytes); assert.equal(r.s, 400, code); assert.equal(r.j.error, code); if (message) assert.equal(r.j.message, message); }
  assert.deepEqual(folder(), was, 'no file added and no temporary file left');
  assert.equal(uploaded(), 0, 'nothing audited'); assert.deepEqual(stores(), st);
});

test('BK.5 the upload: in the list as «upload», byte for byte, audited, the live database unchanged, and a restore from it works', async () => {
  const st = stores();
  const r = await upload(dailyBytes);
  assert.equal(r.s, 200, JSON.stringify(r.j)); assert.equal(r.j.ok, true); assert.match(r.j.name, /^dhahab-upload-\d{8}T\d{9}Z\.db$/); assert.equal(r.j.size, dailyBytes.length);
  assert.ok(fs.readFileSync(path.join(bdir, r.j.name)).equals(dailyBytes), 'byte for byte');
  assert.equal(fs.statSync(path.join(bdir, r.j.name)).mode & 0o077, 0, 'readable by the server user alone');
  assert.ok(Bk.listBackups(bdir).some((b) => b.name === r.j.name && b.kind === 'upload' && b.size === dailyBytes.length));
  assert.deepEqual(folder().filter((f) => !Bk.kindOf(f)), [], 'no temporary file left');
  const aud = db.prepare("SELECT admin_name,role,target,after FROM platform_audit WHERE action='backup.upload'").all();
  assert.deepEqual(aud.map((x) => ({ ...x, after: JSON.parse(x.after) })), [{ admin_name: 'owner-up', role: 'owner', target: r.j.name, after: { size: dailyBytes.length } }]);
  assert.deepEqual(stores(), st, 'uploading changes nothing in the live database');
  const g = await fetch(base + '/admin/api/backups/' + r.j.name, { headers: { authorization: 'Bearer ' + owner, 'x-totp': totp(ownerSecret) } }); // L3: with the 2FA code
  assert.equal(g.status, 200); assert.ok(Buffer.from(await g.arrayBuffer()).equals(dailyBytes), 'downloads as uploaded');
  const rs = await fetch(base + '/admin/api/backups/' + r.j.name + '/restore', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + owner }, body: JSON.stringify({ confirm: 'استعادة', code: totp(ownerSecret) }) });
  assert.equal(rs.status, 200); assert.deepEqual(stores(), ['متجر قبل النسخة'], 'restored from the uploaded file');
});

test('BK.5 saveUpload: two uploads in the same millisecond get two names, and a file opened for checking does not trust its schema', async () => {
  const t = Date.now() + 60e3;
  const a = await Bk.saveUpload(db, [dailyBytes], bdir, t), b = await Bk.saveUpload(db, [dailyBytes], bdir, t);
  assert.notEqual(a.name, b.name); assert.ok(fs.existsSync(path.join(bdir, a.name)) && fs.existsSync(path.join(bdir, b.name)));
  await assert.rejects(Bk.saveUpload(db, [dailyBytes.subarray(0, 100), dailyBytes.subarray(100)], bdir, t, 200), (e) => e.code === 'TOO_LARGE' && e.status === 413);
  assert.deepEqual(folder().filter((f) => !Bk.kindOf(f)), [], 'no temporary file left');
  const x = dbjs.openReadOnly(path.join(bdir, a.name));
  try { assert.equal(x.prepare('PRAGMA trusted_schema').get().trusted_schema, 0); } finally { x.close(); }
});
