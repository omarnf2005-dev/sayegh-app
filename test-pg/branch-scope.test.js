'use strict';
// BM.4 (docs/migration-plan.md «13. BM»; the owner's answer ب1, 2026-12-30: «1 فرعه», the accountant sees their own branch only):
//  1. every new audit row carries the branch of the user who acted (NULL for a name that is no store user), outside the hash chain;
//     a conflict carries the branch of the op's item, or else of the sender;
//  2. the accountant reads their own branch only, with cost: /state, /invoices, /reports/daily, /reports/large, /reports/unstamped,
//     /reports/attempts, /audit (an untagged row is the owner's alone), /analytics, /assistant, /goaml and /goaml/export;
//     what belongs to the whole store (suppliers and workshops in /ops/overview) stays the store's;
//  3. the owner still reads every branch and every row;
//  4. PostgreSQL (0015): the columns, and EXPLAIN (PERF-1) on the two branch indexes.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const { withDb } = require('./lib/ops-pg.js');

let db, srv, base, SID, O, S1, S2, AC, n = 0, it = 0;
async function call(method, p, token, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { s: r.status, ...(text ? JSON.parse(text) : {}) };
}
async function push(token, type, payload, extra = {}) {
  const op_id = 'op-bs-' + (++n) + '-' + Math.random().toString(36).slice(2, 8);
  const res = await call('POST', '/sync/push', token, { device: 'd', ops: [{ op_id, type, payload, t: Date.now(), ...extra }] });
  assert.equal(res.s, 200, JSON.stringify(res));
  return { ...res.results[0], op_id };
}
const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: SID, name, password })).token;
async function piece(branch, extra = {}) {
  const iid = 'bs-item-' + (++it);
  assert.equal((await push(O, 'item.add', { item: { id: iid, name: 'قلادة ' + it, w: 4, k: 21, origin: 'عراقي محلي', stamped: true, cost: { gp: 100000 }, ...extra } })).status, 'applied');
  if (branch !== 'main') assert.equal((await push(O, 'item.transfer', { item_id: iid, to: branch })).status, 'applied');
  return iid;
}
const auditOf = (det) => db.prepare('SELECT user,branch_id FROM audit WHERE store_id=? AND det LIKE ? ORDER BY seq').all(SID, det).map((r) => [r.user, r.branch_id]);
const sale = (t, ids, extra = {}) => push(t, 'sale', { item_ids: ids, pay: 'cash', received: true, ...extra });
before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  SID = (await call('POST', '/auth/register', null, { store_name: 'متجر الفروع', name: 'مالك', password: 'password-1', password_confirm: 'password-1' })).store_id;
  O = await login('مالك', 'password-1');
  assert.equal((await push(O, 'price.set', { prices: { 18: 98000, 21: 121500, 24: 141000 } })).status, 'applied');
  assert.equal((await push(O, 'branch.set', { id: 'b2', name: 'الكرادة' })).status, 'applied');
  for (const [name, role, branch_id] of [['علي', 'seller', 'main'], ['سعد', 'seller', 'b2'], ['حسن', 'accountant', 'b2']]) assert.equal((await call('POST', '/users', O, { name, role, password: name + '-pass-1', branch_id })).s, 200);
  S1 = await login('علي', 'علي-pass-1'); S2 = await login('سعد', 'سعد-pass-1'); AC = await login('حسن', 'حسن-pass-1');
});
after(() => srv.close());

test('a new audit row carries the acting user\'s branch, outside the hash chain; a conflict the item\'s branch, or else the sender\'s', async () => {
  const m = await piece('main'), b = await piece('b2');
  for (const [t, iid] of [[S1, m], [S2, b]]) assert.equal((await push(t, 'item.setstatus', { item_id: iid, status: 'محجوزة', customer: 'زبون' })).status, 'applied');
  const st = db.prepare("SELECT user,branch_id FROM audit WHERE store_id=? AND type='تغيير حالة' ORDER BY seq").all(SID).map((r) => [r.user, r.branch_id]);
  assert.deepEqual(st, [['علي', 'main'], ['سعد', 'b2']], 'the seller\'s branch');
  assert.ok(auditOf('إنشاء%').every(([u, br]) => u === 'مالك' && br === 'main'), 'the owner\'s branch, main');
  const { audit } = require('../lib/domain/ops.ts');
  await audit(db, SID, 'النظام', 'نظام', 'سطر بلا مستخدم');
  assert.deepEqual(auditOf('سطر بلا مستخدم'), [['النظام', null]], 'a name that is no store user: untagged');
  assert.deepEqual(await call('GET', '/audit/verify', O).then((r) => r.ok), true, 'the chain verifies: the branch is outside it');
  // a conflict: the owner (in main) sells a b2 piece that the b2 seller sold first: the item's branch, not the sender's
  const sold = await piece('b2');
  assert.equal((await sale(S2, [sold])).status, 'applied');
  const c1 = await sale(O, [sold]);
  assert.equal(c1.status, 'conflict');
  assert.deepEqual(db.prepare('SELECT branch_id FROM conflicts WHERE store_id=? AND op_id=?').get(SID, c1.op_id).branch_id, 'b2');
  assert.deepEqual(db.prepare("SELECT user,branch_id FROM audit WHERE store_id=? AND type='تعارض مزامنة' ORDER BY seq DESC LIMIT 1").get(SID).branch_id, 'main', 'its audit row: the sender\'s');
});

test('the accountant reads their own branch only, with cost; the owner every branch and every row', async () => {
  const m = await piece('main', { stamped: false }), b = await piece('b2', { stamped: false }), m2 = await piece('main'), b2 = await piece('b2');
  const sm = await sale(S1, [m2]), sb = await sale(S2, [b2]);
  assert.deepEqual([sm.status, sb.status], ['applied', 'applied']);
  // /state
  const st = await call('GET', '/state', AC);
  assert.ok(st.items.length && st.items.every((i) => i.branch === 'b2') && st.items.every((i) => 'cost' in i), 'b2 items, with cost');
  assert.ok((await call('GET', '/state', O)).items.some((i) => i.branch === 'main'));
  // /invoices
  const inv = (await call('GET', '/invoices?op=1', AC)).rows;
  assert.ok(inv.some((r) => r.op_id === sb.op_id) && !inv.some((r) => r.op_id === sm.op_id) && inv.every((r) => r.branch_id === 'b2'));
  assert.ok(inv.some((r) => r.lines.some((l) => 'cost' in l)), 'the accountant keeps the cost');
  assert.ok((await call('GET', '/invoices?op=1', O)).rows.some((r) => r.op_id === sm.op_id));
  // /reports/daily
  const day = await call('GET', '/reports/daily', AC), dayO = await call('GET', '/reports/daily', O);
  const sum = (br) => db.prepare(`SELECT COALESCE(SUM(total),0) s FROM invoices WHERE store_id=? AND type='sale'${br ? ' AND branch_id=?' : ''}`).get(...[SID, ...(br ? [br] : [])]).s;
  assert.ok(sum('main') > 0 && sum('b2') > 0);
  assert.equal(day.total, sum('b2'), 'b2\'s sales alone');
  assert.equal(dayO.total, sum(null), 'the owner: every branch');
  // /reports/unstamped
  const un = (await call('GET', '/reports/unstamped', AC)).items.map((i) => i.id);
  assert.ok(un.includes(b) && !un.includes(m), 'b2\'s unstamped pieces');
  assert.ok((await call('GET', '/reports/unstamped', O)).items.some((i) => i.id === m));
  // /reports/large: every invoice with a customer, so a customer on each sale
  const big1 = await piece('main'), big2 = await piece('b2');
  const lm = await sale(S1, [big1], { customer: { name: 'زبون الرئيسي', id_no: '123' } }), lb = await sale(S2, [big2], { customer: { name: 'زبون الكرادة', id_no: '456' } });
  const large = (await call('GET', '/reports/large', AC)).rows.map((r) => r.no);
  assert.ok(large.includes(lb.invoice_no) && !large.includes(lm.invoice_no));
  assert.ok((await call('GET', '/reports/large', O)).rows.some((r) => r.no === lm.invoice_no));
  // /goaml/export and /goaml
  assert.equal((await call('GET', '/goaml/export?no=' + encodeURIComponent(lm.invoice_no), AC)).message, 'فاتورة غير موجودة', 'another branch\'s invoice');
  assert.equal((await call('GET', '/goaml/export?no=' + encodeURIComponent(lb.invoice_no), AC)).s, 200);
  for (const no of [lm.invoice_no, lb.invoice_no]) assert.equal((await push(O, 'goaml.mark', { invoice_no: no, status: 'reported', ref: 'R-' + no })).status, 'applied');
  assert.deepEqual((await call('GET', '/goaml', AC)).rows.map((r) => r.invoice_no), [lb.invoice_no]);
  assert.equal((await call('GET', '/goaml', O)).rows.length, 2);
  // /audit and /reports/attempts: the branch's rows; an untagged one is the owner's alone
  const au = (await call('GET', '/audit?limit=500', AC)).rows;
  assert.ok(au.length && au.every((r) => r.user !== 'علي' && r.user !== 'النظام'), 'no main seller row, no untagged row');
  assert.ok(au.some((r) => r.user === 'سعد'));
  const auO = (await call('GET', '/audit?limit=500', O)).rows;
  assert.ok(auO.some((r) => r.user === 'علي') && auO.some((r) => r.user === 'النظام'));
  for (const t of [S1, S2]) assert.equal((await push(t, 'attempt.log', { kind: 'later', note: 'x' })).status, 'applied');
  const at = (await call('GET', '/reports/attempts', AC)).rows.map((r) => r.user), atO = (await call('GET', '/reports/attempts', O)).rows.map((r) => r.user);
  assert.ok(at.includes('سعد') && !at.includes('علي') && atO.includes('علي'));
  // /analytics and /assistant: as the owner asking for b2, whatever branch is asked
  const an = await call('GET', '/analytics?branch=main', AC), anO = await call('GET', '/analytics?branch=b2', O);
  const strip = (x) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'generated' || k === 't' ? undefined : v))); // the two read times apart
  assert.deepEqual(strip(an), strip(anO), 'the accountant\'s analytics are b2\'s');
  const ask = async (t) => (await call('POST', '/assistant', t, { q: 'كم فاتورة اليوم؟' })).text;
  const cnt = (br) => db.prepare(`SELECT COUNT(*) c FROM invoices WHERE store_id=? AND type='sale'${br ? ' AND branch_id=?' : ''}`).get(...[SID, ...(br ? [br] : [])]).c;
  assert.ok(cnt('b2') < cnt(null));
  assert.match(await ask(AC), new RegExp(`: ${cnt('b2')} فاتورة بيع`)); assert.match(await ask(O), new RegExp(`: ${cnt(null)} فاتورة بيع`));
  // what belongs to the whole store
  assert.equal((await call('GET', '/ops/overview', AC)).s, 200, 'suppliers and workshops stay the store\'s');
});

test('PostgreSQL (0015): the two columns, and EXPLAIN (PERF-1) on ix_audit_branch and ix_conflicts_branch', async () => {
  await withDb(async ({ sql }) => {
    const cols = await sql`SELECT table_name, column_name, is_nullable FROM information_schema.columns WHERE table_name IN ('audit','conflicts') AND column_name='branch_id' ORDER BY table_name`;
    assert.deepEqual(cols.map((c) => [c.table_name, c.is_nullable]), [['audit', 'YES'], ['conflicts', 'YES']]);
    await sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      const plan = async (q) => (await tx.unsafe(`EXPLAIN ${q}`)).map((r) => r['QUERY PLAN']).join('\n');
      assert.match(await plan("SELECT seq FROM audit WHERE store_id='S1' AND branch_id='b2' ORDER BY seq DESC LIMIT 100"), /ix_audit_branch/);
      assert.match(await plan("SELECT id FROM conflicts WHERE store_id='S1' AND branch_id='b2' AND status='open' ORDER BY id LIMIT 501"), /ix_conflicts_branch/);
      throw new Error('rollback');
    }).catch((e) => { if (e.message !== 'rollback') throw e; });
  });
});
