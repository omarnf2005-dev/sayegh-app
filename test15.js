'use strict';
// إصلاح تسريب الزمن في دخول مدير المنصة + تدقيق محاولات الدخول الفاشلة (قاعدة بيانات مؤقتة في الذاكرة فقط)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { open } = require('./db');
const { createApp, totp } = require('./server');
const A = require('./admin');

async function harness() {
  const db = await open(':memory:'), srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r)); const base = 'http://localhost:' + srv.address().port;
  const login = async (body) => { const r = await fetch(base + '/admin/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { s: r.status, text: await r.text() }; };
  return { db, login, close: () => srv.close() };
}
const failedRows = (db) => db.prepare("SELECT * FROM platform_audit WHERE action='admin.login_failed'").all();

test('اسم غير موجود وكلمة مرور خاطئة ورمز خاطئ: نفس الحالة ونفس الرمز ونفس الجسم', async () => {
  const h = await harness(); try {
    const a = await A.createAdmin(h.db, { name: 'boss-admin', password: 'admin-pass-123' }), good = totp(a.totp_secret);
    const wrongCode = good === '000000' ? '111111' : '000000';
    const unknown = await h.login({ name: 'ghost-admin', password: 'admin-pass-123', code: good });
    const wrongPw = await h.login({ name: 'boss-admin', password: 'wrong-pass-123', code: good });
    const badCode = await h.login({ name: 'boss-admin', password: 'admin-pass-123', code: wrongCode });
    assert.equal(unknown.s, 401); assert.equal(JSON.parse(unknown.text).error, 'AUTH');
    assert.deepEqual([wrongPw.s, wrongPw.text], [unknown.s, unknown.text]);
    assert.deepEqual([badCode.s, badCode.text], [unknown.s, unknown.text]);
  } finally { h.close(); }
});

test('كل محاولة فاشلة تكتب صفاً واحداً admin.login_failed بالاسم فقط', async () => {
  const h = await harness(); try {
    const a = await A.createAdmin(h.db, { name: 'boss-admin', password: 'admin-pass-123' });
    assert.equal(failedRows(h.db).length, 0);
    await h.login({ name: 'ghost-admin', password: 'zzz-secret-pw-1', code: '123456' }); assert.equal(failedRows(h.db).length, 1);
    await h.login({ name: 'boss-admin', password: 'wrong-pass-123', code: totp(a.totp_secret) }); assert.equal(failedRows(h.db).length, 2);
    const r = failedRows(h.db)[0]; assert.equal(r.admin_name, 'ghost-admin'); assert.equal(r.action, 'admin.login_failed'); assert.ok(r.t > 0);
  } finally { h.close(); }
});

test('صف التدقيق الفاشل لا يحوي كلمة مرور ولا رمزاً ولا سراً', async () => {
  const h = await harness(); try {
    const a = await A.createAdmin(h.db, { name: 'boss-admin', password: 'admin-pass-123' });
    await h.login({ name: 'boss-admin', password: 'my-unique-pw-987', code: '654321' });
    const dump = JSON.stringify(failedRows(h.db)); assert.ok(!dump.includes('my-unique-pw-987')); assert.ok(!dump.includes('654321')); assert.ok(!dump.includes(a.totp_secret));
    const r = failedRows(h.db)[0]; assert.equal(r.before, null); assert.equal(r.after, null); assert.equal(r.reason, '');
  } finally { h.close(); }
});

test('الدخول الناجح لا يكتب admin.login_failed ويبقى admin.login', async () => {
  const h = await harness(); try {
    const a = await A.createAdmin(h.db, { name: 'boss-admin', password: 'admin-pass-123' });
    assert.equal((await h.login({ name: 'boss-admin', password: 'admin-pass-123', code: totp(a.totp_secret) })).s, 200);
    assert.equal(failedRows(h.db).length, 0); assert.equal(h.db.prepare("SELECT count(*) c FROM platform_audit WHERE action='admin.login'").get().c, 1);
  } finally { h.close(); }
});
