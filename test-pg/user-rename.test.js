'use strict';
// BM.5 (docs/migration-plan.md «13. BM»; the owner's approval 2026-12-29: «تغيير اسم الدخول نفسه لعامل أو مدير ... مع تسجيله في السجل
// وإبقاء العمليات القديمة باسمها الأول»):
//  1. the store owner renames any user of their store (and themselves): the new name signs in with the same password, the old one no
//     longer does, the session stays valid, the old name is kept for its owner in user_names, and the change is audited;
//  2. old records keep the first name, and a seller's own invoices are those under every name they had;
//  3. the refusals: the same name, a current name, another user's former name (also for a new user), an empty name, and anyone but the owner;
//  4. a user may take back a former name of their own, and be renamed again after it;
//  5. the platform owner renames an admin, on SQLite and PostgreSQL: the rules of creation, unique among admins, audited.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const os = require('node:os');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const A = require('../admin');
const { withDb } = require('./lib/ops-pg.js');

let db, srv, base, SID, O, S, M, n = 0, it = 0;
const id = {};
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function push(token, type, payload) {
  const op_id = 'op-rn-' + (++n) + '-' + Math.random().toString(36).slice(2, 8);
  const res = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id, type, payload, t: Date.now() }] });
  assert.equal(res.s, 200, JSON.stringify(res));
  return { ...res.results[0], op_id };
}
const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: SID, name, password })).token;
const rename = (t, who, name) => call('POST', '/users/update', t, { id: id[who] || who, name });
async function piece() {
  const iid = 'rn-item-' + (++it);
  assert.equal((await push(O, 'item.add', { item: { id: iid, name: 'محبس ' + it, w: 2, k: 21, origin: 'عراقي محلي', stamped: true } })).status, 'applied');
  return iid;
}
before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  SID = (await call('POST', '/auth/register', null, { store_name: 'متجر الأسماء', name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
  O = await login('مالك', 'password-1');
  id['مالك'] = db.prepare("SELECT id FROM users WHERE store_id=? AND role='owner'").get(SID).id;
  assert.equal((await push(O, 'price.set', { prices: { 18: 98000, 21: 121500, 24: 141000 } })).status, 'applied');
  for (const [name, role] of [['علي', 'seller'], ['سعد', 'seller'], ['منير', 'manager']]) {
    const r = await call('POST', '/users', O, { name, role, password: name + '-pass-1' }); assert.equal(r.s, 200); id[name] = r.id;
  }
  S = await login('علي', 'علي-pass-1'); M = await login('منير', 'منير-pass-1');
});
after(() => srv.close());

test('the owner renames a user: the new name signs in, the old does not, the session ends (FX.6), the old name is kept and audited', async () => {
  const first = await push(S, 'sale', { item_ids: [await piece()], pay: 'cash', received: true });
  assert.equal(first.status, 'applied');
  const r = await rename(O, 'علي', '  علي حسن  ');
  assert.deepEqual([r.s, r.ok], [200, true]);
  assert.equal(await login('علي', 'علي-pass-1'), undefined, 'the old name no longer signs in');
  assert.equal((await call('GET', '/state', S)).s, 401, 'FX.6 (SEC-4): the renamed user\'s session ends (it held before FX.6)');
  S = await login('علي حسن', 'علي-pass-1'); assert.ok(S, 'the new name (trimmed), same password');
  assert.equal((await call('GET', '/state', S)).me.name, 'علي حسن', 'signed in again, under the new name');
  assert.deepEqual(db.prepare('SELECT name,user_id FROM user_names WHERE store_id=?').all(SID).map((x) => [x.name, x.user_id]), [['علي', id['علي']]]);
  const au = db.prepare("SELECT user,det,branch_id FROM audit WHERE store_id=? AND det LIKE 'تغيير اسم%'").all(SID).map((x) => [x.user, x.det, x.branch_id]);
  assert.deepEqual(au, [['مالك', 'تغيير اسم علي إلى علي حسن', 'main']]);
  // old records keep the first name; the seller's own invoices are those under every name
  const second = await push(S, 'sale', { item_ids: [await piece()], pay: 'cash', received: true });
  const by = db.prepare('SELECT by FROM invoices WHERE store_id=? ORDER BY t').all(SID).map((x) => x.by);
  assert.deepEqual(by, ['علي', 'علي حسن']);
  assert.deepEqual((await call('GET', '/invoices?op=1', S)).rows.map((x) => x.op_id).sort(), [first.op_id, second.op_id].sort(), 'both, under the old and the new name');
  const sa = await login('سعد', 'سعد-pass-1');
  assert.deepEqual((await call('GET', '/invoices', sa)).rows, [], 'another seller sees none of them');
  assert.ok(db.prepare("SELECT 1 FROM audit WHERE store_id=? AND user='علي'").get(SID), 'audit rows keep the first name');
});

test('the refusals: the same name, a current one, another\'s former one, an empty one, and anyone but the owner', async () => {
  const no = async (t, who, name, s, error, message) => {
    const r = await rename(t, who, name);
    assert.deepEqual([r.s, r.error, r.message], [s, error, message], `${who} → ${JSON.stringify(name)}`);
  };
  await no(O, 'سعد', 'سعد', 400, 'INVALID', 'الاسم الجديد مثل الحالي');
  await no(O, 'سعد', 'منير', 409, 'EXISTS', 'الاسم مستخدم في هذا المتجر');
  await no(O, 'سعد', 'علي', 409, 'EXISTS', 'هذا الاسم كان لمستخدم آخر في المتجر، فلا يُعاد استعماله');
  for (const name of ['', '   ', 5, null]) await no(O, 'سعد', name, 400, 'INVALID', 'بيانات المستخدم غير صالحة');
  await no(M, 'سعد', 'سعد الجديد', 403, 'FORBIDDEN', 'تغيير الاسم للمالك وحده');
  assert.equal((await rename(S, 'سعد', 'سعد الجديد')).s, 403, 'a seller: the route');
  const add = await call('POST', '/users', O, { name: 'علي', role: 'seller', password: 'password-9' });
  assert.deepEqual([add.s, add.message], [409, 'هذا الاسم كان لمستخدم آخر في المتجر، فلا يُعاد استعماله'], 'a new user cannot take it either');
  assert.ok(await login('سعد', 'سعد-pass-1'), 'nothing changed');
});

test('a user may take back a former name of their own, and be renamed again after it; the owner renames themselves', async () => {
  for (const name of ['علي', 'علي ح.', 'علي']) assert.equal((await rename(O, 'علي', name)).s, 200, name);
  assert.ok(await login('علي', 'علي-pass-1'));
  assert.deepEqual(db.prepare('SELECT name FROM user_names WHERE store_id=? AND user_id=? ORDER BY name').all(SID, id['علي']).map((x) => x.name), ['علي', 'علي ح.', 'علي حسن']);
  assert.equal((await rename(O, 'مالك', 'صاحب المحل')).s, 200);
  assert.ok(await login('صاحب المحل', 'password-1'));
  assert.equal(db.prepare("SELECT user FROM audit WHERE store_id=? AND det='تغيير اسم مالك إلى صاحب المحل'").get(SID).user, 'مالك', 'audited under the name it had');
  assert.equal((await call('GET', '/state', O)).me.name, 'صاحب المحل');
});

test('the platform owner renames an admin, on SQLite and PostgreSQL: the creation rules, unique among admins, audited', async () => {
  const run = async (h) => {
    const tag = crypto.randomUUID().slice(0, 6);
    const owner = await A.createAdmin(h, { name: 'own-' + tag, password: 'password-12', role: 'owner' });
    const other = await A.createAdmin(h, { name: 'sup-' + tag, password: 'password-12', role: 'support' });
    const handler = A.handler(h, { uploadDir: os.tmpdir() }), token = A.makeToken(owner, Date.now());
    const call2 = async (p, body, tok = token) => {
      const payload = Buffer.from(JSON.stringify(body));
      const req = { method: 'POST', headers: { authorization: 'Bearer ' + tok }, socket: { remoteAddress: '127.0.0.1' }, async *[Symbol.asyncIterator]() { yield payload; } };
      let status, out; const res = { writeHead(s) { status = s; }, end(b) { out = b; } };
      assert.equal(await handler(req, res, new URL('http://local' + p)), true);
      return { status, ...JSON.parse(out) };
    };
    const no = async (name, status, error, message) => assert.deepEqual(Object.values((({ status: s, error: e, message: m }) => ({ s, e, m }))(await call2('/admin/api/admins/' + other.id, { name }))), [status, error, message], String(name));
    await no('ab', 400, 'BAD_NAME', 'اسم المدير من 3 إلى 40 حرفاً');
    await no('x'.repeat(41), 400, 'BAD_NAME', 'اسم المدير من 3 إلى 40 حرفاً');
    await no('sup-' + tag, 400, 'SAME_NAME', 'الاسم الجديد مثل الحالي');
    await no('own-' + tag, 409, 'EXISTS', 'الاسم مستخدم لمدير آخر');
    const r = await call2('/admin/api/admins/' + other.id, { name: '  dsk-' + tag + '  ' });
    assert.deepEqual([r.status, r.ok], [200, true]);
    const supTok = A.makeToken({ ...other, name: 'dsk-' + tag, sess_ver: 1 }, Date.now()); // FX.6: the rename raised its session version
    assert.equal((await call2('/admin/api/admins/' + owner.id, { name: 'any-' + tag }, supTok)).status, 403, 'the support role: not theirs');
    return tag;
  };
  const tag1 = await run(await dbjs.open(':memory:'));
  assert.ok(tag1);
  await withDb(async ({ ha, sql }) => {
    const tag = await run(ha);
    const [a] = await sql`SELECT name FROM platform_admins WHERE name=${'dsk-' + tag}`;
    assert.ok(a, 'renamed on PostgreSQL');
    const [au] = await sql`SELECT after FROM platform_audit WHERE action='admin.update' ORDER BY t DESC LIMIT 1`;
    assert.equal(JSON.parse(au.after).name, 'dsk-' + tag, 'the new name in the audit');
  }, { items: [] });
});
