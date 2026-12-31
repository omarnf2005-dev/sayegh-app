'use strict';
// L.12.18 (docs/migration-plan.md «17. L»; the owner's answer 4): an optional Kurdish title and text for a platform message
// (lib/db/migrations/0023_message_ckb.sql and db.js). Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL. What it
// proves:
//  1. on PostgreSQL (0023) and on SQLite, new and upgraded (db.js EXTRA): the two columns, nullable, and an old row reads NULL;
//  2. the server's rule: both or neither, each checked as the Arabic; a message without them answers exactly as before; with them,
//     the console and the store get them, an edit can clear them, and a copy keeps them;
//  3. the console form checks as the server does; and the store shows the Kurdish pair in Kurdish only, the Arabic otherwise.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const dbjs = require('../db.js');
const B = require('../billing');
const M = require('../lib/domain/messages.ts');
const { withDb } = require('./lib/ops-pg.js');
const { DatabaseSync } = require('node:sqlite');

const T0 = Date.UTC(2026, 5, 1, 9, 30, 0);
const caught = async (p) => { try { await p; return null; } catch (e) { return e; } };

test('0023 on PostgreSQL: two nullable columns, and a row written without them reads NULL', async () => {
  await withDb(async ({ sql }) => {
    const cols = await sql`SELECT column_name, is_nullable, column_default FROM information_schema.columns WHERE table_name='platform_messages' AND column_name IN ('title_ckb','body_ckb') ORDER BY column_name`;
    assert.deepEqual(cols.map((c) => [c.column_name, c.is_nullable, c.column_default]), [['body_ckb', 'YES', null], ['title_ckb', 'YES', null]]);
    await sql`INSERT INTO platform_messages(id,title,body,kind,target,starts_at,status,source,created_at,updated_at) VALUES('m1','ع','ن','info','{"all":true}',1,'draft','admin',1,1)`;
    assert.deepEqual([...await sql`SELECT title_ckb, body_ckb FROM platform_messages WHERE id='m1'`].map((r) => ({ ...r })), [{ title_ckb: null, body_ckb: null }]);
  });
});

test('db.js: a new SQLite database has the columns, and an old one gets them at first start', async () => {
  const fresh = await dbjs.open(':memory:');
  const names = (d) => d.prepare('PRAGMA table_info(platform_messages)').all().map((c) => c.name);
  assert.ok(names(fresh).includes('title_ckb') && names(fresh).includes('body_ckb'), 'new database');
  const file = require('node:path').join(require('node:os').tmpdir(), `mckb_${process.pid}.db`);
  for (const f of [file, file + '-wal', file + '-shm']) { try { require('node:fs').unlinkSync(f); } catch { /* none */ } }
  await dbjs.open(file); // the database as a server before L.12.18 would leave it: the same, without the two columns
  const old = new DatabaseSync(file);
  old.exec('ALTER TABLE platform_messages DROP COLUMN title_ckb; ALTER TABLE platform_messages DROP COLUMN body_ckb;');
  old.prepare("INSERT INTO platform_messages(id,title,body,kind,target,starts_at,status,source,created_at,updated_at) VALUES('old','ع','ن','info','{\"all\":true}',1,'draft','admin',1,1)").run();
  assert.ok(!names(old).includes('title_ckb'), 'an old database, before');
  old.close();
  const again = await dbjs.open(file);
  assert.ok(names(again).includes('title_ckb') && names(again).includes('body_ckb'), 'after the first start');
  assert.deepEqual({ ...again.prepare("SELECT title_ckb, body_ckb FROM platform_messages WHERE id='old'").get() }, { title_ckb: null, body_ckb: null }, 'the old row reads NULL');
  for (const f of [file, file + '-wal', file + '-shm']) { try { require('node:fs').unlinkSync(f); } catch { /* none */ } }
});

test('the server: both or neither, checked as the Arabic; without them the answer is as before; with them, console, store, edit and copy', async () => {
  const db = await dbjs.open(':memory:');
  const store = crypto.randomUUID();
  db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)').run(store, 'م', T0);
  db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('main',?,'الرئيسي',1)").run(store);
  await B.startTrial(db, store, { now: T0 });
  const base = { title: 'صيانة', body: 'نص', kind: 'info', target: { all: true }, starts_at: T0 };
  const plain = await M.create(db, { ...base, publish: true }, 'a', T0);
  assert.ok(!('title_ckb' in plain) && !('body_ckb' in plain), 'no Kurdish: the answer has no new fields');
  assert.deepEqual(M.validate({ ...base, title_ckb: '', body_ckb: '  ' }, T0), M.validate(base, T0), 'empty Kurdish fields are absent');
  for (const b of [{ title_ckb: 'ناونیشان' }, { body_ckb: 'دەق' }, { title_ckb: 'ناونیشان', body_ckb: '' }]) {
    const e = await caught(M.create(db, { ...base, ...b }, 'a', T0));
    assert.equal(e && e.message, 'العنوان والنص بالكردية: اكتبهما معاً أو اتركهما فارغين', JSON.stringify(b));
    assert.equal(e.key, 'messages.ckb_pair');
  }
  const bad = await caught(M.create(db, { ...base, title_ckb: 'سطر\nثانٍ', body_ckb: 'دەق' }, 'a', T0));
  assert.equal(bad.message, 'العنوان بالكردية: محارف غير مقبولة', 'the Kurdish title is one line, as the Arabic');
  assert.equal((await caught(M.create(db, { ...base, title_ckb: 'ن', body_ckb: '<b>x</b>' }, 'a', T0))).message, 'النص بالكردية: لا يُقبل HTML، اكتب نصاً عادياً');
  const k = await M.create(db, { ...base, title_ckb: ' ناونیشان ', body_ckb: 'دەق\r\nدێڕی دووەم', publish: true }, 'a', T0);
  assert.equal(k.title_ckb, 'ناونیشان'); assert.equal(k.body_ckb, 'دەق\nدێڕی دووەم', 'trimmed, line breaks as the Arabic');
  const seen = (await M.storeMessages(db, store, 'u1', T0 + 1)).messages;
  assert.deepEqual(seen.filter((m) => m.id === k.id).map((m) => [m.title, m.title_ckb, m.body_ckb]), [['صيانة', 'ناونیشان', 'دەق\nدێڕی دووەم']], 'the store gets both pairs');
  assert.ok(!('title_ckb' in seen.find((m) => m.id === plain.id)), 'a message without them, as before');
  const copy = await M.duplicate(db, k.id, 'a', T0 + 2);
  assert.equal(copy.title_ckb, 'ناونیشان', 'a copy keeps them');
  const cleared = await M.update(db, copy.id, { ...base }, T0 + 3);
  assert.ok(!('title_ckb' in cleared), 'an edit without them clears them');
  assert.deepEqual({ ...db.prepare('SELECT title_ckb, body_ckb FROM platform_messages WHERE id=?').get(copy.id) }, { title_ckb: null, body_ckb: null });
});

test('the console form checks as the server, and the store shows the Kurdish pair in Kurdish only', async () => {
  const AM = require('../web/src/admin/messages.ts'), N = require('../web/src/app/notices.ts'), L = require('../web/src/i18n/lang.ts');
  const f = { ...AM.emptyForm(T0), title: 'صيانة', body: 'نص', starts: '2026-06-01T15:00' };
  assert.ok(!('title_ckb' in AM.bodyOf(f).body), 'no Kurdish: the body as before');
  assert.equal(AM.bodyOf({ ...f, title_ckb: 'ناونیشان' }).error, 'العنوان والنص بالكردية: اكتبهما معاً أو اتركهما فارغين', 'as the server');
  assert.equal(AM.bodyOf({ ...f, title_ckb: 'سطر\nثانٍ', body_ckb: 'دەق' }).error, 'العنوان بالكردية: محارف غير مقبولة');
  const ok = AM.bodyOf({ ...f, title_ckb: ' ناونیشان ', body_ckb: 'دەق' }).body;
  assert.deepEqual([ok.title_ckb, ok.body_ckb], ['ناونیشان', 'دەق']);
  assert.deepEqual(M.validate(ok, T0), ok, 'the server keeps the body as sent');
  assert.equal(AM.formOf({ ...ok, id: 'm', status: 'draft', source: 'admin', created_by: 'a', created_at: 0, updated_at: 0 }).title_ckb, 'ناونیشان', 'an edit opens with them');
  assert.equal(AM.previewCkbOf(f), null, 'no Kurdish preview without them');
  const n = { id: 'x', title: 'عنوان', body: 'نص', title_ckb: 'ناونیشان', body_ckb: 'دەق', kind: 'info', starts_at: 1, ends_at: null, dismissible: true, delivered_at: 1, read: false, dismissed: false, banner: false };
  assert.equal(N.shownOf(n, 'ar').title, 'عنوان', 'Arabic screen: Arabic');
  assert.deepEqual([N.shownOf(n, 'ckb').title, N.shownOf(n, 'ckb').body], ['ناونیشان', 'دەق'], 'Kurdish screen: Kurdish');
  assert.equal(N.shownOf({ ...n, title_ckb: undefined, body_ckb: undefined }, 'ckb').title, 'عنوان', 'Kurdish screen without them: Arabic');
  await L.useLang('ckb');
  try { assert.equal(N.shownOf(n).title, 'ناونیشان', 'by the screen language'); } finally { await L.useLang('ar'); }
  assert.equal(N.shownOf(n).title, 'عنوان');
});
