'use strict';
// M4.1.0 (docs/migration-plan.md «M4.1: PR plan»، القراران 3 و5): النسخة المجمّدة من الواجهة القديمة في test-pg/fixtures/old-ui/، التي
// يقارن بها test-pg/client-compat.test.js وtest-pg/admin-web.test.js بعد حذفها من public/ في M4.1.2. يثبت: الملفات الثمانية ببصماتها في
// SOURCE.json ومعرّف commit مصدرها، وأنها ما زالت ما في public/ بايتاً ببايت ما دامت هناك، وأن oldIndex() هي الصفحة التي يخدمها الخادم على
// /old/ اليوم. وفي M4.1.2 يصير الفحص الثاني والثالث: public/ بلا هذه الملفات، والخادم لا يخدمها.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const OLD = require('./lib/old-ui.cjs');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = JSON.parse(fs.readFileSync(path.join(OLD.DIR, 'SOURCE.json'), 'utf8'));
const FILES = ['shell.html', 'core.js', 'mods1.js', 'mods2.js', 'mods3.js', 'mods4.js', 'boot.js', 'admin.html'];
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('M4.1.0: the frozen old interface is the eight files of SOURCE.json, each with its SHA-256, from one named commit', () => {
  assert.match(SOURCE.commit, /^[0-9a-f]{40}$/, 'the commit it was copied from');
  assert.equal(SOURCE.from, 'public/');
  assert.deepEqual(Object.keys(SOURCE.files), FILES);
  for (const f of FILES) assert.equal(sha(fs.readFileSync(path.join(OLD.DIR, f))), SOURCE.files[f], f);
  assert.deepEqual(fs.readdirSync(OLD.DIR).sort(), [...FILES, 'SOURCE.json', 'freeze.cjs'].sort(), 'nothing else in the folder');
  assert.deepEqual(OLD.PARTS, ['core.js', 'mods1.js', 'mods2.js', 'mods3.js', 'mods4.js', 'boot.js']);
});

test('M4.1.0: while public/ still holds the old interface, the frozen copy is the same bytes, and oldIndex() is the page on /old/', async () => {
  for (const f of FILES) assert.deepEqual(fs.readFileSync(path.join(ROOT, 'public', f)), fs.readFileSync(path.join(OLD.DIR, f)), f);
  const dbjs = require('../db.js'), { createApp } = require('../server.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-ui-')), db = await dbjs.open(':memory:');
  const srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'a'), uploadDir: path.join(dir, 'u'), webDir: path.join(dir, 'no-build') }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    assert.equal(await (await fetch(base + '/old/')).text(), OLD.oldIndex(), 'the page the server serves');
    assert.equal(await (await fetch(base + '/old/admin')).text(), OLD.oldAdmin(), 'the old panel the server serves (on /old/admin since M4.1.1)');
  } finally { await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); }
});

// Condition of the coordinator's review on #301: the frozen copy is for test-pg alone. The Docker image does not copy test-pg/ (deploy/Dockerfile
// copies the root *.js, lib/, public/ and the built web/dist/ only), and the server serves none of its files by any path.
test('M4.1.0: the frozen copy is not in the Docker image and the server serves none of it', async () => {
  const docker = fs.readFileSync(path.join(ROOT, 'deploy', 'Dockerfile'), 'utf8');
  const copies = docker.split('\n').filter((l) => /^\s*COPY\s/.test(l)).map((l) => l.trim().split(/\s+/).slice(1).filter((x) => !x.startsWith('--')));
  assert.ok(copies.length >= 4, 'the COPY lines were read');
  for (const c of copies) for (const src of c.slice(0, -1)) assert.ok(!/test-pg|fixtures|^\.$|^\.\/$/.test(src), 'COPY ' + c.join(' ') + ': no test-pg, fixtures or whole tree');
  const dbjs = require('../db.js'), { createApp } = require('../server.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-ui-')), db = await dbjs.open(':memory:');
  const srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'a'), uploadDir: path.join(dir, 'u') }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    for (const f of [...FILES, 'SOURCE.json', 'freeze.cjs']) for (const p of ['/test-pg/fixtures/old-ui/' + f, '/fixtures/old-ui/' + f, '/old-ui/' + f, '/app/../test-pg/fixtures/old-ui/' + f, '/app/assets/' + f]) {
      assert.equal((await fetch(base + p)).status, 404, p);
    }
  } finally { await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); }
});
