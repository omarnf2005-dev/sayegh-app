'use strict';
// M1.2b step 3a (PR 3 review fixes): atomicity of users.js after the DbClient conversion. Runs users.js on an in-memory SQLite
// database (no PostgreSQL needed); separate from `npm test` on purpose.
// A) login(): the lock counter must survive concurrent attempts. Everything between reading the `fails` entry and failLock is one
//    synchronous section, so a burst of wrong passwords locks after 5 attempts instead of every request holding its own fresh counter.
// B) insertUser(): the INSERT (mkUser) and the branch UPDATE share one transaction, so a failing UPDATE leaves no user behind, and a
//    UNIQUE conflict still reaches the caller as a UNIQUE error (server.js maps it with dbErrorKind).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../db');
const U = require('../users');
const { dbErrorKind } = require('../lib/db/errors.ts');

const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));
const codes = (rs) => rs.map((r) => (r.ok ? 'OK' : r.e.code));
async function newStore(db) {
  return (await U.register(db, { store_name: 'متجر الذرّية', name: 'المالك', password: 'owner-pass-1', password_confirm: 'owner-pass-1' })).store_id;
}

test('login: 12 محاولة كلمة مرور خاطئة متوازية تقفل بعد 5، ثم الدخول الصحيح يُرفض LOCKED', async () => {
  const db = await open(':memory:'), fails = new Map(), sid = await newStore(db);
  const bad = { store_id: sid, name: 'المالك', password: 'wrong-password' };
  const rs = await Promise.all(Array.from({ length: 12 }, () => settle(U.login(db, fails, { ...bad }))));
  assert.ok(rs.every((r) => !r.ok && (r.e.code === 'AUTH' || r.e.code === 'LOCKED')), codes(rs).join(','));
  assert.equal(codes(rs).filter((c) => c === 'AUTH').length, 5, 'exactly 5 attempts are counted: ' + codes(rs).join(','));
  assert.equal(codes(rs).filter((c) => c === 'LOCKED').length, 7);
  const e = await settle(U.login(db, fails, { store_id: sid, name: 'المالك', password: 'owner-pass-1' }));
  assert.equal(e.ok, false);
  assert.equal(e.e.code, 'LOCKED');
});

test('login: تسلسلياً 5 محاولات خاطئة ثم السادسة LOCKED والصحيحة LOCKED (السلوك نفسه)', async () => {
  const db = await open(':memory:'), fails = new Map(), sid = await newStore(db);
  const bad = { store_id: sid, name: 'المالك', password: 'wrong-password' };
  for (let i = 0; i < 5; i++) assert.equal((await settle(U.login(db, fails, { ...bad }))).e.code, 'AUTH');
  assert.equal((await settle(U.login(db, fails, { ...bad }))).e.code, 'LOCKED');
  assert.equal((await settle(U.login(db, fails, { store_id: sid, name: 'المالك', password: 'owner-pass-1' }))).e.code, 'LOCKED');
});

test('insertUser: فشل تحديث الفرع لا يترك مستخدماً (INSERT والتحديث معاملة واحدة)', async () => {
  const db = await open(':memory:'), sid = await newStore(db), a = { store_id: sid, name: 'المالك' };
  const before = db.prepare('SELECT COUNT(*) c FROM users WHERE store_id=?').get(sid).c;
  await assert.rejects(() => U.insertUser(db, a, { name: 'سارة', role: 'seller', password: '12345678' }, null)); // branch_id NOT NULL يفشل التحديث
  assert.equal(db.prepare('SELECT COUNT(*) c FROM users WHERE store_id=?').get(sid).c, before);
  assert.equal(db.prepare('SELECT 1 FROM users WHERE store_id=? AND name=?').get(sid, 'سارة'), undefined);
  const u = await U.insertUser(db, a, { name: 'سارة', role: 'seller', password: '12345678' }, 'main'); // المسار العادي
  assert.equal(db.prepare('SELECT branch_id FROM users WHERE id=?').get(u.id).branch_id, 'main');
});

test('insertUser: تعارض UNIQUE على الاسم يصل إلى المستدعي بنوع unique كما كان', async () => {
  const db = await open(':memory:'), sid = await newStore(db), a = { store_id: sid, name: 'المالك' };
  await U.insertUser(db, a, { name: 'سارة', role: 'seller', password: '12345678' }, 'main');
  const e = await settle(U.insertUser(db, a, { name: 'سارة', role: 'seller', password: '12345678' }, 'main'));
  assert.equal(e.ok, false);
  assert.equal(dbErrorKind(e.e), 'unique');
});
