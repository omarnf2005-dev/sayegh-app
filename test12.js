'use strict';
// M0.4: اختبارات وحدة لـ users.js بلا HTTP — مسارات النجاح والرفض والحدود.
// تكمّل اختبارات العقود (test8/test9) ولا تستبدلها.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('./db');
const U = require('./users');

const rejectOf = (fn) => {
  try { fn(); } catch (e) { return e; }
  assert.fail('كان متوقعاً رمي Reject');
};
const register = (db, store = 'متجر الوحدة', pw = 'owner-pass-1') =>
  U.register(db, { store_name: store, name: 'المالك', password: pw, password_confirm: pw }).store_id;
const ownerOf = (db, sid) => db.prepare("SELECT * FROM users WHERE store_id=? AND role='owner'").get(sid);

test('register: اسم متجر مكرر (بغض النظر عن حالة الأحرف) يرمي NAME_TAKEN', () => {
  const db = open(':memory:');
  register(db, 'Dhahab Shop');
  const e = rejectOf(() => register(db, 'dhahab shop'));
  assert.ok(e instanceof U.Reject);
  assert.equal(e.code, 'NAME_TAKEN');
  assert.equal(e.message, 'اسم المتجر مستخدم بالفعل — اختر اسماً مختلفاً، أو سجّل الدخول إن كان متجرك');
});

test('login: كلمة مرور خاطئة ترمي AUTH وتسجّل محاولة واحدة في الـ Map', () => {
  const db = open(':memory:'), fails = new Map(), sid = register(db);
  const body = { store_id: sid, name: 'المالك', password: 'wrong-password' };
  const e = rejectOf(() => U.login(db, fails, body));
  assert.equal(e.code, 'AUTH');
  assert.equal(fails.get(sid + '|المالك').n, 1);
});

test('login: القفل يبدأ عند المحاولة الخامسة الفاشلة (4 محاولات لا تقفل، والسادسة تُرفض LOCKED)', () => {
  const db = open(':memory:'), fails = new Map(), sid = register(db);
  const bad = { store_id: sid, name: 'المالك', password: 'wrong-password' };
  for (let i = 0; i < 4; i++) assert.equal(rejectOf(() => U.login(db, fails, bad)).code, 'AUTH');
  assert.equal(rejectOf(() => U.login(db, fails, bad)).code, 'AUTH'); // الخامسة: ما زالت AUTH، ثم يُضبط القفل
  assert.ok(fails.get(sid + '|المالك').until > Date.now());
  assert.equal(rejectOf(() => U.login(db, fails, bad)).code, 'LOCKED');
});

test('login: نجاح يعيد المستخدم واسم المتجر ويمسح عدّاد المحاولات', () => {
  const db = open(':memory:'), fails = new Map(), sid = register(db, 'متجر النجاح');
  const key = sid + '|المالك';
  assert.equal(rejectOf(() => U.login(db, fails, { store_id: sid, name: 'المالك', password: 'wrong-password' })).code, 'AUTH');
  assert.equal(fails.get(key).n, 1);
  const r = U.login(db, fails, { store_id: sid, name: 'المالك', password: 'owner-pass-1' });
  assert.equal(r.storeName, 'متجر النجاح');
  assert.equal(r.user.name, 'المالك');
  assert.equal(r.user.role, 'owner');
  assert.equal(fails.has(key), false, 'النجاح يمسح العدّاد');
});

test('login: تحقق ثنائي مفعّل بلا رمز يرمي TOTP_REQUIRED', () => {
  const db = open(':memory:'), fails = new Map(), sid = register(db);
  db.prepare('UPDATE users SET totp_on=1, totp_secret=? WHERE store_id=?').run('JBSWY3DPEHPK3PXP', sid);
  const e = rejectOf(() => U.login(db, fails, { store_id: sid, name: 'المالك', password: 'owner-pass-1' }));
  assert.equal(e.code, 'TOTP_REQUIRED');
  assert.equal(fails.has(sid + '|المالك'), false, 'طلب الرمز لا يُحتسب محاولة فاشلة');
});

test('assertRole: الدور غير المسموح يرمي FORBIDDEN، والمسموح وغياب القائمة يمرّان', () => {
  assert.equal(rejectOf(() => U.assertRole(['owner'], 'seller')).code, 'FORBIDDEN');
  assert.doesNotThrow(() => U.assertRole(['owner'], 'owner'));
  assert.doesNotThrow(() => U.assertRole(undefined, 'seller'));
});

test('resolveSession: بلا رمز أو لمستخدم معطّل يرمي AUTH، والنشط يُعاد', () => {
  const db = open(':memory:'), sid = register(db), owner = ownerOf(db, sid);
  assert.equal(rejectOf(() => U.resolveSession(db, null)).code, 'AUTH');
  assert.equal(U.resolveSession(db, { sub: owner.id }).id, owner.id);
  db.prepare('UPDATE users SET active=0 WHERE id=?').run(owner.id);
  assert.equal(rejectOf(() => U.resolveSession(db, { sub: owner.id })).code, 'AUTH');
});

test('validateNewUser: كلمة المرور 7 أحرف مرفوضة و8 مقبولة، والدور غير المعروف مرفوض', () => {
  const db = open(':memory:'), sid = register(db);
  const ok = { name: 'سارة', role: 'seller', password: '12345678' };
  assert.equal(U.validateNewUser(db, sid, ok), 'main');
  assert.equal(rejectOf(() => U.validateNewUser(db, sid, { ...ok, password: '1234567' })).code, 'INVALID');
  assert.equal(rejectOf(() => U.validateNewUser(db, sid, { ...ok, role: 'boss' })).code, 'INVALID');
});

test('googleLogin: حساب Google غير مرتبط يرمي NO_ACCOUNT', () => {
  const db = open(':memory:');
  assert.equal(rejectOf(() => U.googleLogin(db, 'g-unknown', '')).code, 'NO_ACCOUNT');
});

test('totpSetup: إعادة الإعداد مع تفعيل التحقق بلا رمز ترمي TOTP_REQUIRED ولا تغيّر السر', () => {
  const db = open(':memory:'), fails = new Map(), sid = register(db), owner = ownerOf(db, sid);
  db.prepare('UPDATE users SET totp_on=1, totp_secret=? WHERE id=?').run('JBSWY3DPEHPK3PXP', owner.id);
  const a = { id: owner.id, store_id: sid, name: 'المالك' };
  assert.equal(rejectOf(() => U.totpSetup(db, fails, a, {})).code, 'TOTP_REQUIRED');
  assert.equal(db.prepare('SELECT totp_secret FROM users WHERE id=?').get(owner.id).totp_secret, 'JBSWY3DPEHPK3PXP');
});
