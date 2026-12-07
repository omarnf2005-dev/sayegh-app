'use strict';
// bin/admin-create.js — قاعدة بيانات مؤقتة فقط، وكلمة المرور تُحقن عبر prompt (لا طرفية).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { run } = require('./bin/admin-create');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-create-')), file = path.join(tmp, 't.db');
const seq = (...a) => async () => a.shift();
const rows = () => { const d = new DatabaseSync(file); try { return d.prepare('SELECT name,role,active FROM platform_admins').all(); } finally { d.close(); } };
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('admin-create: creates an owner and prints only name and success', async () => {
  const lines = []; await run({ name: 'owner-one', dbFile: file, prompt: seq('long-enough-1', 'long-enough-1'), out: (s) => lines.push(s) });
  assert.deepEqual(rows().map((r) => ({ ...r })), [{ name: 'owner-one', role: 'owner', active: 1 }]);
  assert.equal(lines.length, 2); assert.ok(!lines.join('').includes('long-enough-1'));
});
test('admin-create: mismatched passwords are refused and nothing is written', async () => {
  await assert.rejects(run({ name: 'owner-two', dbFile: file, prompt: seq('long-enough-1', 'long-enough-2') }), /غير متطابقتين/);
  assert.equal(rows().length, 1);
});
test('admin-create: duplicate name is refused', async () => {
  await assert.rejects(run({ name: 'owner-one', dbFile: file, prompt: seq('long-enough-1', 'long-enough-1') }), (e) => e.code === 'EXISTS');
  assert.equal(rows().length, 1);
});
test('admin-create: weak password boundary (9 refused, 10 accepted)', async () => {
  await assert.rejects(run({ name: 'owner-w', dbFile: file, prompt: seq('123456789', '123456789') }), (e) => e.code === 'WEAK_PASSWORD');
  await run({ name: 'owner-w', dbFile: file, prompt: seq('1234567890', '1234567890'), out: () => {} });
  assert.equal(rows().length, 2);
});
test('admin-create: CLI without a TTY fails non-zero and touches no DB', () => {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, 'bin/admin-create.js'), 'x-admin'], { env: { ...process.env, DB_FILE: path.join(tmp, 'never.db') }, input: 'pw\npw\n', encoding: 'utf8' });
  assert.equal(r.status, 1); assert.match(r.stderr, /TTY/); assert.ok(!fs.existsSync(path.join(tmp, 'never.db')));
});
