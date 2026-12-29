'use strict';
// BM.1 (docs/migration-plan.md «13. BM»): what each store role may do today, before the branch manager role and the login-name rename,
// so that any unintended change after them shows. Tests only, no production change. What it pins, on SQLite through the real HTTP paths:
//  1. the users routes are the owner's alone (and the branch manager's since BM.3); a user's role is one of three (four since BM.3);
//     a new user is tied to an active branch, the main one by default;
//  2. a login name never changes today: /users/update ignores a name, the old name still signs in, and the name is unique in a store;
//  3. the conflicts routes are the owner's alone, and a conflict carries no branch (its branch since BM.4);
//  4. /invoices: the seller sees only the invoices recorded under their name as text, the owner every branch (the accountant theirs since BM.4);
//  5. a sale: the seller only in their own branch (WRONG_BRANCH), the owner in any, the accountant never (FORBIDDEN);
//  6. records keep the name as text (invoices.by, audit.user);
//  7. the roles of the routes BM will touch, as fixtures/routes.json (the live route table) has them.
// Needs DATABASE_URL only because test:pg asks it of every file (this one runs on SQLite).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

let db, srv, base, SID, O, S1, S2, AC, n = 0, it = 0;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function push(token, type, payload) {
  const op_id = 'op-rt-' + (++n) + '-' + Math.random().toString(36).slice(2, 8);
  const res = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id, type, payload, t: Date.now() }] });
  assert.equal(res.s, 200, JSON.stringify(res));
  return { ...res.results[0], op_id };
}
const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: SID, name, password })).token;
async function piece(branch) {
  const id = 'rt-item-' + (++it);
  assert.equal((await push(O, 'item.add', { item: { id, name: 'خاتم ' + it, w: 2, k: 21, origin: 'عراقي محلي', stamped: true } })).status, 'applied');
  if (branch !== 'main') assert.equal((await push(O, 'item.transfer', { item_id: id, to: branch })).status, 'applied');
  return id;
}
before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  SID = (await call('POST', '/auth/register', null, { store_name: 'متجر الأدوار', name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
  O = await login('مالك', 'password-1');
  assert.equal((await push(O, 'price.set', { prices: { 18: 98000, 21: 121500, 24: 141000 } })).status, 'applied');
  assert.equal((await push(O, 'branch.set', { id: 'b2', name: 'الكرادة' })).status, 'applied');
  assert.equal((await call('POST', '/users', O, { name: 'علي', role: 'seller', password: 'seller-pass-1' })).s, 200);
  assert.equal((await call('POST', '/users', O, { name: 'سعد', role: 'seller', password: 'seller-pass-2', branch_id: 'b2' })).s, 200);
  assert.equal((await call('POST', '/users', O, { name: 'حسن', role: 'accountant', password: 'accnt-pass-1', branch_id: 'b2' })).s, 200);
  S1 = await login('علي', 'seller-pass-1'); S2 = await login('سعد', 'seller-pass-2'); AC = await login('حسن', 'accnt-pass-1');
});
after(() => srv.close());

test('the users routes are the owner\'s alone; three roles only; a new user in an active branch, main by default', async () => {
  for (const t of [S1, AC]) {
    assert.equal((await call('GET', '/users', t)).s, 403);
    assert.equal((await call('POST', '/users', t, { name: 'جديد', role: 'seller', password: 'password-9' })).s, 403);
    assert.equal((await call('POST', '/users/update', t, { id: 'x', active: false })).s, 403);
  }
  const list = (await call('GET', '/users', O)).users;
  assert.deepEqual(list.map((u) => [u.name, u.role, u.branch_id]), [['مالك', 'owner', 'main'], ['علي', 'seller', 'main'], ['سعد', 'seller', 'b2'], ['حسن', 'accountant', 'b2']]);
  const m = await call('POST', '/users', O, { name: 'مدير', role: 'boss', password: 'password-9', branch_id: 'b2' });
  assert.deepEqual([m.s, m.message], [400, 'بيانات المستخدم غير صالحة'], 'an unknown role (the manager role since BM.3: test-pg/branch-manager.test.js)');
  for (const br of ['nowhere', 'b3']) assert.equal((await call('POST', '/users', O, { name: 'جديد', role: 'seller', password: 'password-9', branch_id: br })).message, 'فرع غير صالح');
  assert.equal((await push(O, 'branch.set', { id: 'b3', name: 'معطّل', active: false })).status, 'applied');
  assert.equal((await call('POST', '/users', O, { name: 'جديد', role: 'seller', password: 'password-9', branch_id: 'b3' })).message, 'فرع غير صالح', 'an inactive branch');
  // BM.2: the CHECK takes 'manager' since 0014 (db.js the same), and the route since BM.3
  assert.throws(() => db.prepare("INSERT INTO users(id,store_id,name,role,salt,hash) VALUES('u-x',?,'س','boss','s','h')").run(SID), /CHECK/, 'the CHECK refuses an unknown role');
});

test('a login name never changes today, and it is unique in the store', async () => {
  const sa = (await call('GET', '/users', O)).users.find((u) => u.name === 'علي');
  assert.equal((await call('POST', '/users/update', O, { id: sa.id, name: 'علي الجديد' })).s, 200, 'accepted, and the name ignored');
  assert.ok((await call('GET', '/users', O)).users.some((u) => u.id === sa.id && u.name === 'علي'));
  assert.ok(await login('علي', 'seller-pass-1'), 'the old name still signs in');
  assert.equal(await login('علي الجديد', 'seller-pass-1'), undefined);
  const dup = await call('POST', '/users', O, { name: 'سعد', role: 'seller', password: 'password-9' });
  assert.deepEqual([dup.s, dup.error, dup.message], [409, 'EXISTS', 'الاسم مستخدم']);
});

test('the conflicts routes are the owner\'s alone, and a conflict carries its branch since BM.4', async () => {
  for (const t of [S1, AC]) {
    assert.equal((await call('GET', '/conflicts', t)).s, 403);
    assert.equal((await call('POST', '/conflicts/resolve', t, { id: 1 })).s, 403);
  }
  assert.equal((await call('GET', '/conflicts', O)).s, 200);
  const cols = db.prepare('PRAGMA table_info(conflicts)').all().map((c) => c.name);
  assert.ok(cols.includes('branch_id'), 'a conflict carries its branch since BM.4 (0015): ' + cols.join(','));
});

test('sales by branch, and /invoices by role: the seller by name, the accountant and the owner every branch', async () => {
  const inMain = await piece('main'), inB2 = await piece('b2'), inB2b = await piece('b2');
  const w = await push(S1, 'sale', { item_ids: [inB2], pay: 'cash', received: true });
  assert.deepEqual([w.status, w.code], ['rejected', 'WRONG_BRANCH'], 'the seller: own branch only');
  const ac = await push(AC, 'sale', { item_ids: [inB2], pay: 'cash', received: true });
  assert.deepEqual([ac.status, ac.code], ['rejected', 'FORBIDDEN'], 'the accountant never sells');
  const a = await push(S1, 'sale', { item_ids: [inMain], pay: 'cash', received: true });
  const b = await push(S2, 'sale', { item_ids: [inB2], pay: 'cash', received: true });
  const c = await push(O, 'sale', { item_ids: [inB2b], pay: 'cash', received: true });
  assert.deepEqual([a.status, b.status, c.status], ['applied', 'applied', 'applied'], 'the owner sells in any branch');
  const ops = (t) => call('GET', '/invoices?op=1', t).then((r) => r.rows.map((x) => x.op_id).sort());
  assert.deepEqual(await ops(S1), [a.op_id], 'the seller: their own');
  assert.deepEqual(await ops(S2), [b.op_id]);
  assert.deepEqual(await ops(AC), [b.op_id, c.op_id].sort(), 'the accountant (in b2): their branch alone since BM.4 (the owner\'s answer ب1)');
  assert.deepEqual(await ops(O), [a.op_id, b.op_id, c.op_id].sort());
  const by = db.prepare('SELECT by,branch_id FROM invoices WHERE store_id=? ORDER BY t').all(SID).map((r) => [r.by, r.branch_id]);
  assert.deepEqual(by, [['علي', 'main'], ['سعد', 'b2'], ['مالك', 'b2']], 'the name kept as text, with the item\'s branch');
  const au = db.prepare("SELECT user FROM audit WHERE store_id=? AND type='مستخدم'").all(SID).map((r) => r.user);
  assert.ok(au.length && au.every((u) => u === 'مالك'), 'audit keeps the actor\'s name as text');
});

test('the roles of the routes the branch manager will touch, as the live route table has them today', () => {
  const want = {
    'GET /users': ['owner', 'manager'], 'POST /users': ['owner', 'manager'], 'POST /users/update': ['owner', 'manager'], // BM.3 'GET /conflicts': ['owner', 'manager'], 'POST /conflicts/resolve': ['owner', 'manager'], // BM.4b
    'GET /invoices': ['owner', 'seller', 'accountant', 'manager'], 'GET /audit': ['owner', 'accountant', 'manager'], 'GET /reports/daily': ['owner', 'accountant', 'manager'],
    'GET /reports/large': ['owner', 'accountant', 'manager'], 'GET /reports/attempts': ['owner', 'accountant', 'manager'], 'GET /reports/unstamped': ['owner', 'accountant', 'manager'],
    'GET /state': ['owner', 'seller', 'accountant', 'manager'],
  };
  const got = Object.fromEntries(require('./fixtures/routes.json').store.map((x) => [x.method + ' ' + x.path, x.roles]));
  for (const [k, roles] of Object.entries(want)) assert.deepEqual(got[k], roles, k);
});
