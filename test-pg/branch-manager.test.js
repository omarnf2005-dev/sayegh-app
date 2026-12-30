'use strict';
// BM.3 (docs/migration-plan.md «13. BM»): the branch manager on the server, on SQLite through the real HTTP paths (owner's decision 2026-12-29
// «الخيار 1», and 2026-12-30 «2 نعم»: several managers per branch, and no manager manages another):
//  1. the owner alone creates a manager, in an active branch; a manager adds a seller only, in their own branch;
//  2. a manager lists the users of their branch, and manages its sellers alone (activate, deactivate, password, 2FA reset), audited by name;
//  3. a manager works like a seller (sells in their branch only) and changes no price, wage, setting, branch or transfer;
//  4. /state and /invoices: a manager sees their branch only, with no cost;
//  5. the owner's and accountant's routes stay closed to a manager; the route table says which routes a manager has;
//  6. BM.4b: the branch's reports, audit, «تمت المراجعة» and conflicts, with no cost; another branch's and untagged rows are not theirs.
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

let db, srv, base, SID, O, M, M2, S1, AC, n = 0, it = 0;
const id = {};
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function push(token, type, payload) {
  const op_id = 'op-bm-' + (++n) + '-' + Math.random().toString(36).slice(2, 8);
  const res = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id, type, payload, t: Date.now() }] });
  assert.equal(res.s, 200, JSON.stringify(res));
  return { ...res.results[0], op_id };
}
const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: SID, name, password })).token;
async function piece(branch) {
  const iid = 'bm-item-' + (++it);
  assert.equal((await push(O, 'item.add', { item: { id: iid, name: 'سوار ' + it, w: 3, k: 21, origin: 'عراقي محلي', stamped: true, cost: { gp: 100000 } } })).status, 'applied');
  if (branch !== 'main') assert.equal((await push(O, 'item.transfer', { item_id: iid, to: branch })).status, 'applied');
  return iid;
}
const add = (t, body) => call('POST', '/users', t, { password: 'password-' + (++n), ...body });
const usersOf = async (t) => (await call('GET', '/users', t)).users;
before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  SID = (await call('POST', '/auth/register', null, { store_name: 'متجر المدير', name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
  O = await login('مالك', 'password-1');
  assert.equal((await push(O, 'price.set', { prices: { 18: 98000, 21: 121500, 24: 141000 } })).status, 'applied');
  assert.equal((await push(O, 'branch.set', { id: 'b2', name: 'الكرادة' })).status, 'applied');
  assert.equal((await push(O, 'branch.set', { id: 'b3', name: 'مغلق', active: false })).status, 'applied');
  for (const [name, role, branch_id] of [['علي', 'seller', 'main'], ['سعد', 'seller', 'b2'], ['حسن', 'accountant', 'b2']]) {
    const r = await call('POST', '/users', O, { name, role, password: name + '-pass-1', branch_id });
    assert.equal(r.s, 200, JSON.stringify(r)); id[name] = r.id;
  }
  S1 = await login('علي', 'علي-pass-1'); AC = await login('حسن', 'حسن-pass-1');
});
after(() => srv.close());

test('the owner alone creates a manager, in an active branch; a manager adds a seller only, in their own branch', async () => {
  for (const t of [S1, AC]) assert.equal((await add(t, { name: 'مدير س', role: 'manager', branch_id: 'b2' })).s, 403, 'a seller or an accountant: no');
  for (const br of ['nowhere', 'b3']) assert.equal((await add(O, { name: 'مدير س', role: 'manager', branch_id: br })).message, 'فرع غير صالح', br);
  for (const name of ['منير', 'ماجد']) {
    const r = await call('POST', '/users', O, { name, role: 'manager', password: name + '-pass-1', branch_id: 'b2' });
    assert.deepEqual([r.s, r.role], [200, 'manager']); id[name] = r.id;
  }
  M = await login('منير', 'منير-pass-1'); M2 = await login('ماجد', 'ماجد-pass-1');
  assert.ok(M && M2, 'two managers of one branch, and both sign in');
  for (const role of ['manager', 'accountant', 'owner']) {
    const r = await add(M, { name: 'جديد ' + role, role });
    assert.deepEqual([r.s, r.error, r.message], [403, 'FORBIDDEN', 'مدير الفرع يضيف بائعاً فقط'], role);
  }
  for (const br of ['main', 'b3', 'nowhere']) {
    const r = await add(M, { name: 'جديد', role: 'seller', branch_id: br });
    assert.deepEqual([r.s, r.message], [403, 'هذا المستخدم في فرع آخر'], br);
  }
  assert.equal((await add(M, { name: 'جديد', role: 'seller', password: 'short' })).message, 'بيانات المستخدم غير صالحة', 'the usual rules still apply');
  const a = await add(M, { name: 'كريم', role: 'seller' }), b = await add(M, { name: 'كرار', role: 'seller', branch_id: 'b2' });
  assert.deepEqual([a.s, b.s], [200, 200]); id['كريم'] = a.id; id['كرار'] = b.id;
  const rows = db.prepare('SELECT name,role,branch_id FROM users WHERE store_id=? AND name IN (?,?,?,?) ORDER BY name').all(SID, 'كريم', 'كرار', 'منير', 'ماجد').map((r) => [r.name, r.role, r.branch_id]);
  assert.deepEqual(rows, [['كرار', 'seller', 'b2'], ['كريم', 'seller', 'b2'], ['ماجد', 'manager', 'b2'], ['منير', 'manager', 'b2']], 'the manager\'s sellers are in the manager\'s branch');
  const au = db.prepare("SELECT user,det FROM audit WHERE store_id=? AND type='مستخدم' AND det LIKE 'إنشاء كر%' ORDER BY seq").all(SID).map((r) => [r.user, r.det]);
  assert.deepEqual(au, [['منير', 'إنشاء كريم (seller)'], ['منير', 'إنشاء كرار (seller)']], 'audited under the manager\'s name');
});

test('a manager lists the users of their branch, and manages its sellers alone', async () => {
  assert.deepEqual((await usersOf(M)).map((u) => u.name), ['سعد', 'حسن', 'منير', 'ماجد', 'كريم', 'كرار'], 'b2 only, the accountant and the other manager included');
  assert.ok((await usersOf(O)).some((u) => u.name === 'علي'), 'the owner still sees every branch');
  const upd = (body) => call('POST', '/users/update', M, body);
  for (const who of ['علي', 'مالك']) {
    const uid = who === 'مالك' ? db.prepare("SELECT id FROM users WHERE store_id=? AND role='owner'").get(SID).id : id[who];
    const r = await upd({ id: uid, active: false });
    assert.deepEqual([r.s, r.error, r.message], [403, 'FORBIDDEN', 'هذا المستخدم في فرع آخر'], who);
  }
  for (const who of ['حسن', 'ماجد', 'منير']) {
    for (const body of [{ active: false }, { password: 'password-new-1' }, { totp_reset: true }]) {
      const r = await upd({ id: id[who], ...body });
      assert.deepEqual([r.s, r.message], [403, 'مدير الفرع يدير بائعي فرعه وحده'], who + ' ' + JSON.stringify(body));
    }
  }
  assert.ok(await login('ماجد', 'ماجد-pass-1'), 'the other manager is untouched');
  assert.equal((await upd({ id: 'nobody', active: false })).message, 'مستخدم غير موجود');
  const S2 = id['سعد'];
  assert.equal((await upd({ id: S2, active: false })).s, 200);
  assert.equal(await login('سعد', 'سعد-pass-1'), undefined, 'deactivated');
  assert.equal((await upd({ id: S2, active: true })).s, 200);
  assert.equal((await upd({ id: S2, password: 'saad-pass-2' })).s, 200);
  assert.ok(await login('سعد', 'saad-pass-2'), 'the new password signs in');
  db.prepare('UPDATE users SET totp_on=1,totp_secret=? WHERE id=?').run('JBSWY3DPEHPK3PXP', S2);
  assert.equal((await upd({ id: S2, totp_reset: true })).s, 200);
  assert.deepEqual({ ...db.prepare('SELECT totp_on,totp_secret FROM users WHERE id=?').get(S2) }, { totp_on: 0, totp_secret: null });
  const au = db.prepare("SELECT user,det FROM audit WHERE store_id=? AND type='مستخدم' AND det LIKE '%سعد' ORDER BY seq").all(SID).map((r) => [r.user, r.det]);
  assert.deepEqual(au, [['منير', 'تعطيل سعد'], ['منير', 'تفعيل سعد'], ['منير', 'إعادة تعيين كلمة مرور سعد'], ['منير', 'إعادة ضبط التحقق الثنائي لـ سعد']]);
});

test('a manager sells in their branch only, like a seller, and changes no price, wage, setting, branch or transfer', async () => {
  const inMain = await piece('main'), inB2 = await piece('b2');
  const w = await push(M, 'sale', { item_ids: [inMain], pay: 'cash', received: true });
  assert.deepEqual([w.status, w.code], ['rejected', 'WRONG_BRANCH']);
  assert.equal((await push(M, 'sale', { item_ids: [inB2], pay: 'cash', received: true })).status, 'applied');
  assert.equal((await push(M, 'customer.set', { id: 'cu-bm-1', name: 'زبون المدير', phone: '9647701234567' })).status, 'applied');
  const forbidden = [['price.set', { prices: { 21: 1 } }], ['wage.set', { origin: 'عراقي محلي', k: 21, fee: 1 }], ['settings.set', { stamp_fee: 1 }],
    ['origin.set', { name: 'جديد' }], ['branch.set', { id: 'b4', name: 'جديد' }], ['item.transfer', { item_id: inMain, to: 'b2' }],
    ['invoice_info.set', { address: 'س' }], ['labels.set', { enabled: true }], ['supplier.set', { supplier: { id: 'sp-1', name: 'س' } }]];
  for (const [type, p] of forbidden) {
    const r = await push(M, type, p);
    assert.deepEqual([r.status, r.code], ['rejected', 'FORBIDDEN'], type);
  }
  assert.equal(db.prepare("SELECT price FROM price_history WHERE store_id=? AND k=21 ORDER BY t DESC LIMIT 1").get(SID).price, 121500, 'the price unchanged');
});

test('/state and /invoices: a manager sees their branch only, with no cost', async () => {
  await piece('b2'); await piece('main');
  const st = await call('GET', '/state', M);
  assert.equal(st.role, 'manager');
  assert.ok(st.items.length && st.items.every((i) => i.branch === 'b2'), 'the branch\'s items only');
  assert.ok(st.items.every((i) => !('cost' in i)), 'no cost');
  assert.ok((await call('GET', '/state', O)).items.some((i) => i.branch === 'main' && 'cost' in i), 'the owner: every branch, with cost');
  const s2 = await login('سعد', 'saad-pass-2'), inB2 = await piece('b2'), inMain = await piece('main');
  const a = await push(s2, 'sale', { item_ids: [inB2], pay: 'cash', received: true }), b = await push(S1, 'sale', { item_ids: [inMain], pay: 'cash', received: true });
  assert.deepEqual([a.status, b.status], ['applied', 'applied']);
  const rows = (await call('GET', '/invoices?op=1', M)).rows;
  assert.ok(rows.length >= 2 && rows.every((r) => r.branch_id === 'b2'), 'the branch\'s invoices, every seller\'s');
  assert.ok(rows.some((r) => r.op_id === a.op_id) && !rows.some((r) => r.op_id === b.op_id));
  assert.ok(rows.every((r) => r.lines.every((l) => !('cost' in l))), 'no cost in the lines');
  assert.ok((await call('GET', '/invoices', O)).rows.some((r) => r.lines.some((l) => 'cost' in l)), 'the owner sees the cost');
  assert.equal((await call('GET', '/invoices', s2)).rows.every((r) => r.by === 'سعد'), true, 'the seller still sees their own alone');
});

test('the owner\'s and accountant\'s routes stay closed to a manager, and the route table says which routes a manager has', async () => {
  for (const p of ['/analytics', '/ops/overview', '/goaml', '/archive/list', '/pos/tx', '/audit/verify', '/subscription', '/export/data', '/apikeys', '/refunds']) {
    const r = await call('GET', p, M);
    assert.deepEqual([r.s, r.error], [403, 'FORBIDDEN'], p);
  }
  assert.equal((await call('GET', '/messages', M)).s, 200, 'platform messages reach every role');
  const table = require('./fixtures/routes.json').store;
  const mine = table.filter((x) => x.roles.includes('manager')).map((x) => x.method + ' ' + x.path);
  const seller = table.filter((x) => x.roles.includes('seller')).map((x) => x.method + ' ' + x.path);
  assert.deepEqual(mine.filter((r) => !seller.includes(r)).sort(), ['GET /audit', 'GET /conflicts', 'GET /reports/attempts', 'GET /reports/daily', 'GET /reports/large', 'GET /reports/register', 'GET /reports/unstamped',
    'GET /returns', 'GET /users', 'POST /conflicts/resolve', 'POST /users', 'POST /users/update'], 'the seller\'s routes, the users routes, and the branch\'s reports, audit and conflicts (BM.4b)');
  assert.deepEqual(seller.filter((r) => !mine.includes(r)), [], 'every route a seller has');
});

test('BM.4b: the branch\'s reports, audit, review and conflicts for a manager, with no cost; nothing of another branch or untagged', async () => {
  const s2 = await login('سعد', 'saad-pass-2');
  const inB2 = await piece('b2'), inMain = await piece('main'), unB2 = await piece('b2'), unMain = await piece('main');
  db.prepare('UPDATE items SET stamped=0 WHERE store_id=? AND id IN (?,?)').run(SID, unB2, unMain);
  const a = await push(s2, 'sale', { item_ids: [inB2], pay: 'cash', received: true }), b = await push(S1, 'sale', { item_ids: [inMain], pay: 'cash', received: true });
  assert.deepEqual([a.status, b.status], ['applied', 'applied']);
  // reports
  const sum = (br) => db.prepare(`SELECT COALESCE(SUM(total),0) s FROM invoices WHERE store_id=? AND type='sale' AND branch_id=?`).get(SID, br).s;
  assert.equal((await call('GET', '/reports/daily', M)).total, sum('b2'), 'the daily report of b2');
  const un = (await call('GET', '/reports/unstamped', M)).items.map((i) => i.id);
  assert.ok(un.includes(unB2) && !un.includes(unMain) && (await call('GET', '/reports/unstamped', M)).items.every((i) => !('cost' in i)));
  const large = await call('GET', '/reports/large', M);
  assert.equal(large.s, 200); assert.ok(large.rows.every((r) => r.no !== b.invoice_no));
  for (const t of [s2, S1]) assert.equal((await push(t, 'attempt.log', { kind: 'later' })).status, 'applied');
  const at = (await call('GET', '/reports/attempts', M)).rows.map((r) => r.user);
  assert.ok(at.includes('سعد') && !at.includes('علي'));
  // audit and review
  const { audit } = require('../lib/domain/ops.ts');
  await audit(db, SID, 'النظام', 'نظام', 'بلا فرع');
  const rows = (await call('GET', '/audit?limit=500', M)).rows;
  assert.ok(rows.some((r) => r.user === 'سعد') && rows.every((r) => r.user !== 'علي' && r.user !== 'النظام'), 'b2 rows only');
  const mine = rows.find((r) => r.user === 'سعد'), main = db.prepare("SELECT seq FROM audit WHERE store_id=? AND user='علي' ORDER BY seq DESC LIMIT 1").get(SID).seq;
  const untagged = db.prepare("SELECT seq FROM audit WHERE store_id=? AND user='النظام'").get(SID).seq;
  assert.equal((await push(M, 'review.mark', { seq: mine.seq })).status, 'applied');
  assert.ok((await call('GET', '/audit?limit=500', M)).rows.find((r) => r.seq === mine.seq).reviewed);
  for (const seq of [main, untagged]) {
    const r = await push(M, 'review.mark', { seq });
    assert.deepEqual([r.status, r.code, r.message], ['rejected', 'NOT_FOUND', 'السجل غير موجود'], 'another branch\'s row, or an untagged one');
  }
  assert.equal((await push(O, 'review.mark', { seq: untagged })).status, 'applied', 'the owner reviews any row');
  // conflicts: a b2 sale sold twice, and a main one
  const c1 = await push(O, 'sale', { item_ids: [inB2], pay: 'cash', received: true }), c2 = await push(O, 'sale', { item_ids: [inMain], pay: 'cash', received: true });
  assert.deepEqual([c1.status, c2.status], ['conflict', 'conflict']);
  const list = (await call('GET', '/conflicts', M)).rows;
  assert.deepEqual(list.map((r) => r.op_id), [c1.op_id], 'b2\'s conflict alone');
  const all = (await call('GET', '/conflicts', O)).rows.map((r) => r.op_id);
  assert.ok(all.includes(c1.op_id) && all.includes(c2.op_id));
  const id2 = db.prepare('SELECT id FROM conflicts WHERE store_id=? AND op_id=?').get(SID, c2.op_id).id;
  assert.equal((await call('POST', '/conflicts/resolve', M, { id: id2, note: 'x' })).message, 'تعارض غير موجود', 'another branch\'s conflict');
  assert.equal((await call('POST', '/conflicts/resolve', M, { id: list[0].id, note: 'تمت' })).s, 200);
  assert.deepEqual({ ...db.prepare('SELECT status,resolved_by FROM conflicts WHERE id=?').get(list[0].id) }, { status: 'resolved', resolved_by: 'منير' });
  // no cost in a conflict's op, for a manager
  db.prepare("INSERT INTO conflicts(store_id,op_id,reason,op,t,branch_id) VALUES(?,?,?,?,?,'b2')").run(SID, 'op-cost-1', 'x', JSON.stringify({ type: 'item.add', payload: { item: { id: 'z', cost: { gp: 1 } }, cost: 5 } }), 1);
  const op = (await call('GET', '/conflicts', M)).rows.find((r) => r.op_id === 'op-cost-1').op;
  assert.deepEqual(op.payload, { item: { id: 'z' } });
  assert.deepEqual((await call('GET', '/conflicts', O)).rows.find((r) => r.op_id === 'op-cost-1').op.payload, { item: { id: 'z', cost: { gp: 1 } }, cost: 5 }, 'the owner sees it whole');
});
