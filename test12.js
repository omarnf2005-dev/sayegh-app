'use strict';
// M0.4: اختبارات وحدة لـ users.js بلا HTTP — مسارات النجاح والرفض والحدود.
// تكمّل اختبارات العقود (test8/test9) ولا تستبدلها.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('./db');
const U = require('./users');

const rejectOf = async (fn) => {
  try { await fn(); } catch (e) { return e; }
  assert.fail('كان متوقعاً رمي Reject');
};
const register = async (db, store = 'متجر الوحدة', pw = 'owner-pass-1') =>
  (await U.register(db, { store_name: store, name: 'المالك', password: pw, password_confirm: pw })).store_id;
const ownerOf = (db, sid) => db.prepare("SELECT * FROM users WHERE store_id=? AND role='owner'").get(sid);

test('register: اسم متجر مكرر (بغض النظر عن حالة الأحرف) يرمي NAME_TAKEN', async () => {
  const db = await open(':memory:');
  await register(db, 'Dhahab Shop');
  const e = await rejectOf(() => register(db, 'dhahab shop'));
  assert.ok(e instanceof U.Reject);
  assert.equal(e.code, 'NAME_TAKEN');
  assert.equal(e.message, 'اسم المتجر مستخدم بالفعل — اختر اسماً مختلفاً، أو سجّل الدخول إن كان متجرك');
});

test('login: كلمة مرور خاطئة ترمي AUTH وتسجّل محاولة واحدة في الـ Map', async () => {
  const db = await open(':memory:'), fails = new Map(), sid = await register(db);
  const body = { store_id: sid, name: 'المالك', password: 'wrong-password' };
  const e = await rejectOf(() => U.login(db, fails, body));
  assert.equal(e.code, 'AUTH');
  assert.equal(db.prepare('SELECT fails FROM login_guard WHERE k=?').get('acct:' + sid + '|المالك').fails, 1); // FX.5c: العدّاد في القاعدة
});

test('login: القفل يبدأ عند المحاولة الخامسة الفاشلة (4 محاولات لا تقفل، والسادسة تُرفض LOCKED)', async () => {
  const db = await open(':memory:'), fails = new Map(), sid = await register(db);
  const bad = { store_id: sid, name: 'المالك', password: 'wrong-password' };
  for (let i = 0; i < 4; i++) assert.equal((await rejectOf(() => U.login(db, fails, bad))).code, 'AUTH');
  assert.equal((await rejectOf(() => U.login(db, fails, bad))).code, 'AUTH'); // الخامسة: ما زالت AUTH، ثم يُضبط القفل
  assert.ok(db.prepare('SELECT lock_until FROM login_guard WHERE k=?').get('acct:' + sid + '|المالك').lock_until > Date.now()); // FX.5c
  assert.equal((await rejectOf(() => U.login(db, fails, bad))).code, 'LOCKED');
});

test('login: نجاح يعيد المستخدم واسم المتجر ويمسح عدّاد المحاولات', async () => {
  const db = await open(':memory:'), fails = new Map(), sid = await register(db, 'متجر النجاح');
  const key = sid + '|المالك';
  assert.equal((await rejectOf(() => U.login(db, fails, { store_id: sid, name: 'المالك', password: 'wrong-password' }))).code, 'AUTH');
  assert.equal(db.prepare('SELECT fails FROM login_guard WHERE k=?').get('acct:' + key).fails, 1); // FX.5c
  const r = await U.login(db, fails, { store_id: sid, name: 'المالك', password: 'owner-pass-1' });
  assert.equal(r.storeName, 'متجر النجاح');
  assert.equal(r.user.name, 'المالك');
  assert.equal(r.user.role, 'owner');
  assert.equal(fails.has(key), false, 'النجاح يمسح العدّاد');
});

test('login: تحقق ثنائي مفعّل بلا رمز يرمي TOTP_REQUIRED', async () => {
  const db = await open(':memory:'), fails = new Map(), sid = await register(db);
  db.prepare('UPDATE users SET totp_on=1, totp_secret=? WHERE store_id=?').run('JBSWY3DPEHPK3PXP', sid);
  const e = await rejectOf(() => U.login(db, fails, { store_id: sid, name: 'المالك', password: 'owner-pass-1' }));
  assert.equal(e.code, 'TOTP_REQUIRED');
  assert.equal(fails.has(sid + '|المالك'), false, 'طلب الرمز لا يُحتسب محاولة فاشلة');
});

test('assertRole: الدور غير المسموح يرمي FORBIDDEN، والمسموح وغياب القائمة يمرّان', async () => {
  assert.equal((await rejectOf(() => U.assertRole(['owner'], 'seller'))).code, 'FORBIDDEN');
  assert.doesNotThrow(() => U.assertRole(['owner'], 'owner'));
  assert.doesNotThrow(() => U.assertRole(undefined, 'seller'));
});

test('resolveSession: بلا رمز أو لمستخدم معطّل يرمي AUTH، والنشط يُعاد', async () => {
  const db = await open(':memory:'), sid = await register(db), owner = ownerOf(db, sid);
  assert.equal((await rejectOf(() => U.resolveSession(db, null))).code, 'AUTH');
  assert.equal((await U.resolveSession(db, { sub: owner.id })).id, owner.id);
  db.prepare('UPDATE users SET active=0 WHERE id=?').run(owner.id);
  assert.equal((await rejectOf(() => U.resolveSession(db, { sub: owner.id }))).code, 'AUTH');
});

test('validateNewUser: كلمة المرور 7 أحرف مرفوضة و8 مقبولة، والدور غير المعروف مرفوض', async () => {
  const db = await open(':memory:'), sid = await register(db);
  const ok = { name: 'سارة', role: 'seller', password: '12345678' };
  assert.equal(await U.validateNewUser(db, sid, ok), 'main');
  assert.equal((await rejectOf(() => U.validateNewUser(db, sid, { ...ok, password: '1234567' }))).code, 'INVALID');
  assert.equal((await rejectOf(() => U.validateNewUser(db, sid, { ...ok, role: 'boss' }))).code, 'INVALID');
});

test('googleLogin: حساب Google غير مرتبط يرمي NO_ACCOUNT', async () => {
  const db = await open(':memory:');
  assert.equal((await rejectOf(() => U.googleLogin(db, 'g-unknown', ''))).code, 'NO_ACCOUNT');
});

test('totpSetup: إعادة الإعداد مع تفعيل التحقق بلا رمز ترمي TOTP_REQUIRED ولا تغيّر السر', async () => {
  const db = await open(':memory:'), fails = new Map(), sid = await register(db), owner = ownerOf(db, sid);
  db.prepare('UPDATE users SET totp_on=1, totp_secret=? WHERE id=?').run('JBSWY3DPEHPK3PXP', owner.id);
  const a = { id: owner.id, store_id: sid, name: 'المالك' };
  assert.equal((await rejectOf(() => U.totpSetup(db, fails, a, {}))).code, 'TOTP_REQUIRED');
  assert.equal(db.prepare('SELECT totp_secret FROM users WHERE id=?').get(owner.id).totp_secret, 'JBSWY3DPEHPK3PXP');
});

test('الدور غير المسموح يُرفض بـ 403 على مسار محمي بعد انتظار resolveSession (فحص الصلاحية لا ينكسر بصمت)', async () => {
  const http = require('node:http'), { createApp } = require('./server');
  const db = await open(':memory:'), srv = http.createServer(createApp(db));
  await new Promise((r) => srv.listen(0, r));
  const base = 'http://localhost:' + srv.address().port;
  const call = async (m, p, tok, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json() }; };
  try {
    const sid = (await call('POST', '/auth/register', null, { store_name: 'متجر الصلاحيات', name: 'المالك', password: 'owner-pass-1' })).j.store_id;
    const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: sid, name, password })).j.token;
    const owner = await login('المالك', 'owner-pass-1');
    assert.equal((await call('POST', '/users', owner, { name: 'علي', role: 'seller', password: 'seller-pass-1' })).s, 200);
    const seller = await login('علي', 'seller-pass-1');
    const denied = await call('GET', '/users', seller);
    assert.equal(denied.s, 403);
    assert.equal(denied.j.error, 'FORBIDDEN');
    assert.equal((await call('POST', '/users/update', seller, { id: 'x', active: false })).s, 403);
    assert.equal((await call('GET', '/users', owner)).s, 200, 'المالك يمرّ');
  } finally { srv.close(); }
});

// ---- توصيف (M1.2.11 characterization): createStore حين يفشل بعد أن كُتبت معظم صفوفه
test('توصيف createStore: فشل متأخر (إدراج الفرع الرئيسي) يتراجع عن كل شيء، وما بعده ينجح كاملاً', async () => {
  const db = await open(':memory:');
  const tables = () => db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  const counts = () => Object.fromEntries(tables().map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n]));
  const head = () => db.prepare('SELECT seq,hash FROM audit ORDER BY seq DESC LIMIT 1').get() || null;
  const storeTables = () => tables().filter((t) => db.prepare(`PRAGMA table_info("${t}")`).all().some((c) => c.name === 'store_id'));
  await register(db, 'متجر سابق'); // بيانات موجودة مسبقاً كي لا تكون المقارنة على قاعدة فارغة
  const before = counts(), headBefore = head();
  assert.ok(storeTables().length > 10, 'الفحص العام يشمل كل جداول store_id');

  db.exec("CREATE TEMP TRIGGER fail_branch BEFORE INSERT ON branches BEGIN SELECT RAISE(ABORT, 'محاكاة فشل إدراج الفرع'); END");
  try {
    // الفشل يقع بعد stores والمالك والتجربة والأصول والأجور، وقبل التدقيق
    await assert.rejects(() => U.createStore(db, 'متجر فاشل', 'المالك', 'owner-pass-1'), (e) => e.message === 'محاكاة فشل إدراج الفرع');
    assert.deepEqual(counts(), before, 'عدد صفوف كل جدول كما كان (الكل أو لا شيء)');
    assert.deepEqual(head(), headBefore, 'رأس سلسلة التدقيق كما كان');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM stores WHERE name='متجر فاشل'").get().n, 0);
    for (const t of storeTables()) {
      const n = db.prepare(`SELECT COUNT(*) AS n FROM "${t}" WHERE store_id NOT IN (SELECT id FROM stores)`).get().n;
      assert.equal(n, 0, 'لا صفوف يتيمة في ' + t);
    }
  } finally {
    db.exec('DROP TRIGGER IF EXISTS fail_branch');
  }

  // بعد زوال سبب الفشل: استدعاء عادي ينجح بمجموعة كاملة
  const sid = await U.createStore(db, 'متجر لاحق', 'المالك', 'owner-pass-1');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM stores WHERE name='متجر لاحق'").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE store_id=? AND role='owner'").get(sid).n, 1);
  assert.equal(db.prepare("SELECT kind FROM subscriptions WHERE store_id=?").get(sid).kind, 'trial');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM origins WHERE store_id=?').get(sid).n, 5);
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM wages WHERE store_id=?').get(sid).n >= 5);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM branches WHERE store_id=? AND id='main'").get(sid).n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit WHERE store_id=? AND det='إنشاء المتجر'").get(sid).n, 1);
  assert.equal(counts().stores, before.stores + 1);
});

// ---- توصيف (M1.2.11d): createStore حين يفشل billing.startTrial (من البيانات لا من الشيفرة)
test('توصيف createStore: فشل startTrial (BAD_DAYS من إعداد trial_days) يرمي BillingError ويتراجع عن كل شيء، وبعد الاستعادة ينجح', async () => {
  const B = require('./billing');
  const db = await open(':memory:');
  const tables = () => db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  const counts = () => Object.fromEntries(tables().map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n]));
  const head = () => db.prepare('SELECT seq,hash FROM audit ORDER BY seq DESC LIMIT 1').get() || null;
  await register(db, 'متجر سابق');
  const raw = db.prepare("SELECT value FROM platform_settings WHERE key='trial_days'").get();
  // إعداد تالف مباشرة في الجدول (setSettings يرفضه)، فتفشل startTrial بعد أن كُتب المتجر والمالك
  db.prepare("INSERT INTO platform_settings(key,value,updated_at) VALUES('trial_days',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run('999', Date.now());
  const before = counts(), headBefore = head(); // اللقطة بعد ضبط الإعداد التالف كي لا يُحسب صفه ضمن الفرق
  try {
    await assert.rejects(() => U.createStore(db, 'متجر فاشل', 'المالك', 'owner-pass-1'), (e) => e instanceof B.BillingError && e.code === 'BAD_DAYS');
    assert.deepEqual(counts(), before, 'عدد صفوف كل جدول كما كان (الكل أو لا شيء)');
    assert.deepEqual(head(), headBefore, 'رأس سلسلة التدقيق كما كان');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM stores WHERE name='متجر فاشل'").get().n, 0);
  } finally {
    if (raw) db.prepare("UPDATE platform_settings SET value=? WHERE key='trial_days'").run(raw.value);
    else db.prepare("DELETE FROM platform_settings WHERE key='trial_days'").run();
  }
  const sid = await U.createStore(db, 'متجر لاحق', 'المالك', 'owner-pass-1');
  assert.equal(db.prepare('SELECT kind FROM subscriptions WHERE store_id=?').get(sid).kind, 'trial');
  assert.equal(counts().stores, before.stores + 1);
});
