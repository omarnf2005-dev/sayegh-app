'use strict';
// L12 (المراجعة الهندسية 2027-01-01): على SQLite معرّفات الصفوف مفاتيح عامة (لا store_id معها كما في PostgreSQL)، ومعرّف العملية فريد لكل متجر.
// فعمليتان من متجرين بالمعرّف نفسه: scrap.buy تُدرج القطعة ks-<op_id> وpo.receive سند الاستلام rc-<op_id>، فكان الثاني يرمي خطأ القاعدة كما هو (500)
// وتعيد الـ outbox العملية إلى الأبد. الآن يُرفض رفضاً نظيفاً («المعرّف مستخدم»)، ويُحفظ الرفض، ولا يمسّ المتجر الأول. منفصل عن npm test (الـ 412 كما هي).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const dbjs = require('../db.js');
const O = require('../ops');
const { ctx } = require('./lib/ops-pg.js');

const T = 1_700_000_000_000;
async function twoStores() {
  const db = await dbjs.open(':memory:');
  const run = (q, ...p) => db.prepare(q).run(...p);
  const partner = db.prepare("SELECT id FROM plans WHERE code='partner'").get().id;
  for (const s of ['S1', 'S2']) {
    run('INSERT INTO stores(id,name,created_at) VALUES(?,?,1)', s, 'محل ' + s);
    run("INSERT INTO subscriptions(store_id,plan_id,kind,started_at,last_status,updated_at) VALUES(?,?,'partner',1,'active',1)", s, partner);
    run("INSERT INTO price_history(store_id,t,k,price,by) VALUES(?,1,21,100000,'م')", s);
    run("INSERT INTO suppliers(id,store_id,name) VALUES(?,?,'مورد')", 'SP-' + s, s);
    run("INSERT INTO origins(store_id,name) VALUES(?,'عراقي') ON CONFLICT DO NOTHING", s);
    run("INSERT INTO branches(id,store_id,name) VALUES('main',?,'الرئيسي') ON CONFLICT DO NOTHING", s);
  }
  return db;
}
const apply = (db, store, op_id, type, payload) => O.applyOp(db, ctx(store), { op_id, type, t: T, payload });

test('L12 SQLite: scrap.buy with an op id another store already used is refused cleanly, not a 500', async () => {
  const db = await twoStores();
  const p = { w: 2, k: 21, price: 100000, received: true };
  assert.equal((await apply(db, 'S1', 'op-same-scrap', 'scrap.buy', p)).status, 'applied');
  const r = await apply(db, 'S2', 'op-same-scrap', 'scrap.buy', p);
  assert.deepEqual({ status: r.status, code: r.code, message: r.message }, { status: 'rejected', code: 'INVALID', message: 'المعرّف مستخدم' });
  assert.equal((await apply(db, 'S2', 'op-same-scrap', 'scrap.buy', p)).duplicate, true, 'the refusal is kept, so the device stops resending');
  assert.equal(db.prepare("SELECT store_id FROM items WHERE id='ks-op-same-scrap'").get().store_id, 'S1', 'the first store keeps its item');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE store_id='S2'").get().n, 0, 'nothing half-written in the second store');
  assert.equal((await apply(db, 'S2', 'op-other-scrap', 'scrap.buy', p)).status, 'applied', 'the second store buys scrap with its own op id');
});

test('L12 SQLite: po.receive with an op id another store already used is refused cleanly, not a 500', async () => {
  const db = await twoStores();
  const recv = (s, id) => ({ po_id: 'po-order-' + s, close: true, items: [{ id, line: 0, name: 'سوار', w: 10, k: 21, origin: 'عراقي', stamped: true }] });
  for (const s of ['S1', 'S2'])
    assert.equal((await apply(db, s, 'op-po-' + s, 'po.create', { id: 'po-order-' + s, supplier_id: 'SP-' + s, currency: 'IQD', due: '2030-01-01', lines: [{ w: 10, k: 21, origin: 'عراقي', price: 90000 }] })).status, 'applied');
  assert.equal((await apply(db, 'S1', 'op-same-recv', 'po.receive', recv('S1', 'pur-s1'))).status, 'applied');
  const r = await apply(db, 'S2', 'op-same-recv', 'po.receive', recv('S2', 'pur-s2'));
  assert.deepEqual({ status: r.status, code: r.code, message: r.message }, { status: 'rejected', code: 'INVALID', message: 'المعرّف مستخدم' });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM items WHERE id='pur-s2'").get().n, 0, 'the received item is not left behind');
  assert.equal((await apply(db, 'S2', 'op-other-recv', 'po.receive', recv('S2', 'pur-s2'))).status, 'applied');
});
