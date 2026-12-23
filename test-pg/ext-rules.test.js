'use strict';
// Behavioural tests of the workshop, purchasing and customer rules in lib/domain/ext.ts, asked for by the coordinator's review of
// M1.4.4 (docs/migration-plan.md, M1.4). Eight mutations of ext.ts survived the 412 and a full test:pg run, on the moved file and on
// ext.js of main alike (the strip diff shows the same code): gaps that were there before the move. Each test below kills one of them:
//  1. settings.set: the lowest scrap_pct accepted is 50 (49 is refused, 50 is applied);
//  2. workorder.receive: the loss is never negative when the received weight is above the weight sent but within the 0.1% margin;
//  3. po.receive: a weight difference exactly AT the store's tolerance needs no confirmation, one above it does;
//  4. po.receive: the origin of a received item must match its order line (the carat alone is not enough);
//  5. workorder.create: the expected delivery date is required and must be YYYY-MM-DD;
//  6. customer.set: a WhatsApp number is 8 to 15 digits (7 and 16 are refused, empty is allowed);
//  7. customer.set: an ID image must be a data:image/ URL;
//  8. weights are rounded to three decimals (the sent weight of a work order, the received weight, the received weight of a PO).
// The same assertions run on SQLite (db.js, in memory) and on PostgreSQL 16 (the migrated baseline, the application's adapter),
// both through applyOp, the path that /sync/push takes. Needs DATABASE_URL for the PostgreSQL half (npm run test:pg).
// Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const dbjs = require('../db.js');
const O = require('../ops');
const { ctx, withDb } = require('./lib/ops-pg.js');

const T = 1_700_000_000_000;
let seq = 0;
const op = (type, payload) => ({ op_id: `op-rule-${++seq}`, type, t: T, payload });

/** SQLite: a fresh in-memory database through db.js, seeded like withDb (one store, since SQLite ids are global keys). */
async function sqliteEnv(fn) {
  const db = await dbjs.open(':memory:');
  const run = (q, ...p) => db.prepare(q).run(...p);
  const partner = db.prepare("SELECT id FROM plans WHERE code='partner'").get().id; // db.js seeds the partner plan with every feature
  run('INSERT INTO stores(id,name,created_at) VALUES(?,?,1)', 'S1', 'محل S1');
  run("INSERT INTO subscriptions(store_id,plan_id,kind,started_at,last_status,updated_at) VALUES('S1',?,'partner',1,'active',1)", partner);
  run("INSERT INTO price_history(store_id,t,k,price,by) VALUES('S1',1,21,100000,'م')");
  run("INSERT INTO workshops(id,store_id,name,token) VALUES('W1','S1','ورشة','tok-S1')");
  run("INSERT INTO suppliers(id,store_id,name) VALUES('SP1','S1','مورد')");
  for (const o of ['عراقي', 'تركي']) run('INSERT INTO origins(store_id,name) VALUES(?,?) ON CONFLICT DO NOTHING', 'S1', o);
  run("INSERT INTO branches(id,store_id,name) VALUES('main','S1','الرئيسي') ON CONFLICT DO NOTHING");
  await fn({
    h: db,
    item: async (id, w) => run("INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES(?,'S1',?,?,21,'عراقي',1)", id, 'قطعة ' + id, w),
    row: async (q, ...p) => db.prepare(q).get(...p),
  });
}
/** PostgreSQL: a fresh migrated database (test-pg/lib/ops-pg.js withDb), production calls through the application's adapter. */
async function pgEnv(fn) {
  await withDb(async ({ ha, sql }) => {
    await sql`INSERT INTO origins (store_id, name) VALUES ('S1', 'تركي')`;
    await fn({
      h: ha,
      item: async (id, w) => sql`INSERT INTO items (id, store_id, name, w, k, origin, updated_at) VALUES (${id}, 'S1', ${'قطعة ' + id}, ${w}, 21, 'عراقي', 1)`,
      row: async (q, ...p) => {
        let n = 0;
        const r = (await sql.unsafe(q.replace(/\?/g, () => '$' + ++n), p))[0];
        return r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v]));
      },
    });
  }, { items: [] });
}
const ENVS = [['SQLite', sqliteEnv], ['PostgreSQL', pgEnv]];

const apply = (h, type, payload) => O.applyOp(h, ctx(), op(type, payload));
const applied = async (h, type, payload) => {
  const r = await apply(h, type, payload);
  assert.equal(r.status, 'applied', `${type}: ${JSON.stringify(r)}`);
  return r;
};
const refused = async (h, type, payload, code, message) => {
  const r = await apply(h, type, payload);
  assert.deepEqual({ status: r.status, code: r.code, message: r.message }, { status: 'rejected', code, message }, `${type}: ${JSON.stringify(payload).slice(0, 120)}`);
};
const woCreate = (id, extra = {}) => ({ id, workshop_id: 'W1', due: '2030-01-01', k: 21, w_in: 10, w_expected: 9.9, item_ids: [], ...extra });
const poCreate = (id, lines) => ({ id, supplier_id: 'SP1', currency: 'IQD', due: '2030-01-01', lines });

for (const [name, env] of ENVS) {
  test(`${name}: scrap_pct is accepted from 50 up, and 49 is refused`, async () => {
    await env(async ({ h, row }) => {
      await refused(h, 'settings.set', { scrap_pct: 49 }, 'INVALID', 'قيمة scrap_pct غير صالحة');
      assert.equal((await row('SELECT scrap_pct FROM stores WHERE id=?', 'S1')).scrap_pct, 93, 'the refused value is not stored');
      await applied(h, 'settings.set', { scrap_pct: 50 });
      assert.equal((await row('SELECT scrap_pct FROM stores WHERE id=?', 'S1')).scrap_pct, 50);
    });
  });

  test(`${name}: a work order received slightly above the weight sent (within 0.1%) has no negative loss`, async () => {
    await env(async ({ h, row }) => {
      await applied(h, 'workorder.create', woCreate('wo-loss'));
      const r = await applied(h, 'workorder.receive', { id: 'wo-loss', items: [{ id: 'rcv-loss', name: 'خاتم', w: 10.005, k: 21, origin: 'عراقي' }] });
      assert.equal(r.loss_g, 0, 'loss_g');
      assert.equal(r.loss_pct, 0, 'loss_pct');
      const wo = await row('SELECT w_out, loss_g, loss_pct FROM work_orders WHERE id=? AND store_id=?', 'wo-loss', 'S1');
      assert.deepEqual({ w_out: wo.w_out, loss_g: wo.loss_g, loss_pct: wo.loss_pct }, { w_out: 10.005, loss_g: 0, loss_pct: 0 });
      const cost = JSON.parse((await row('SELECT cost FROM items WHERE id=? AND store_id=?', 'rcv-loss', 'S1')).cost);
      assert.equal(cost.loss, 0, 'the item carries no negative loss in its cost');
    });
  });

  test(`${name}: a PO weight difference exactly at the tolerance needs no confirmation, one above it does`, async () => {
    await env(async ({ h }) => {
      // the default po_tol_pct is 0.5: 10.05 g for 10 g ordered is exactly 0.5%, 10.051 g is 0.51%
      await applied(h, 'po.create', poCreate('po-at-tol', [{ w: 10, k: 21, origin: 'عراقي', price: 90000 }]));
      const r = await applied(h, 'po.receive', { po_id: 'po-at-tol', close: true, items: [{ id: 'pur-at', line: 0, name: 'سوار', w: 10.05, k: 21, origin: 'عراقي', stamped: true }] });
      assert.deepEqual(r.variance, [], 'at the tolerance: no variance');
      await applied(h, 'po.create', poCreate('po-over', [{ w: 10, k: 21, origin: 'عراقي', price: 90000 }]));
      await refused(h, 'po.receive', { po_id: 'po-over', close: true, items: [{ id: 'pur-over', line: 0, name: 'سوار', w: 10.051, k: 21, origin: 'عراقي', stamped: true }] },
        'VARIANCE_UNCONFIRMED', 'فرق وزن يتجاوز 0.5% في 1 بند — يتطلب تأكيداً وملاحظة (بند 1: +0.051غ)');
    });
  });

  test(`${name}: a received PO item must have the origin of its order line`, async () => {
    await env(async ({ h, row }) => {
      await applied(h, 'po.create', poCreate('po-org', [{ w: 10, k: 21, origin: 'عراقي', price: 90000 }]));
      await refused(h, 'po.receive', { po_id: 'po-org', items: [{ id: 'pur-org', line: 0, name: 'سوار', w: 10, k: 21, origin: 'تركي', stamped: true }] },
        'INVALID', 'عيار/منشأ القطعة لا يطابق بند الأمر');
      assert.equal(await row('SELECT id FROM items WHERE id=? AND store_id=?', 'pur-org', 'S1'), undefined, 'no item is added');
      await applied(h, 'po.receive', { po_id: 'po-org', items: [{ id: 'pur-org', line: 0, name: 'سوار', w: 10, k: 21, origin: 'عراقي', stamped: true }] });
    });
  });

  test(`${name}: a work order needs an expected delivery date in YYYY-MM-DD form`, async () => {
    await env(async ({ h, row }) => {
      for (const due of [undefined, '', '2030-1-1', '01-01-2030']) {
        await refused(h, 'workorder.create', woCreate('wo-due', { due }), 'INVALID', 'تاريخ التسليم المتوقع مطلوب');
      }
      assert.equal(await row('SELECT id FROM work_orders WHERE id=? AND store_id=?', 'wo-due', 'S1'), undefined, 'no work order is created');
      await applied(h, 'workorder.create', woCreate('wo-due', { due: '2030-01-01' }));
    });
  });

  test(`${name}: a customer's WhatsApp number is 8 to 15 digits, or empty`, async () => {
    await env(async ({ h }) => {
      const msg = 'رقم واتساب غير صالح (8 إلى 15 رقماً مع مفتاح الدولة)';
      await refused(h, 'customer.set', { id: 'cu-ph7', name: 'زبون', phone: '1234567' }, 'INVALID', msg);
      await refused(h, 'customer.set', { id: 'cu-ph16', name: 'زبون', phone: '1234567890123456' }, 'INVALID', msg);
      await applied(h, 'customer.set', { id: 'cu-ph8', name: 'زبون', phone: '12345678' });
      await applied(h, 'customer.set', { id: 'cu-ph15', name: 'زبون', phone: '+123 456 789 012 345' });
      await applied(h, 'customer.set', { id: 'cu-ph0', name: 'زبون', phone: '' });
    });
  });

  test(`${name}: a customer's ID image must be a data:image/ URL`, async () => {
    await env(async ({ h, row }) => {
      const msg = 'صورة الهوية غير صالحة أو كبيرة';
      for (const id_image of ['data:text/html;base64,PGI+', 'https://example.invalid/id.png', 'iVBORw0KGgo=']) {
        await refused(h, 'customer.set', { id: 'cu-img', name: 'زبون', phone: '', id_image }, 'INVALID', msg);
      }
      assert.equal(await row('SELECT id FROM customers WHERE id=? AND store_id=?', 'cu-img', 'S1'), undefined, 'no customer is added');
      await applied(h, 'customer.set', { id: 'cu-img', name: 'زبون', phone: '', id_image: 'data:image/png;base64,iVBORw0KGgo=' });
      assert.equal((await row('SELECT id_image FROM customers WHERE id=? AND store_id=?', 'cu-img', 'S1')).id_image, 'data:image/png;base64,iVBORw0KGgo=');
    });
  });

  test(`${name}: weights are rounded to three decimals (work order sent and received, PO received)`, async () => {
    await env(async ({ h, item, row }) => {
      await item('rw-1', 1.2341);
      await item('rw-2', 2.0003);
      await applied(h, 'workorder.create', woCreate('wo-round', { item_ids: ['rw-1', 'rw-2'], w_in: undefined, w_expected: 3 }));
      assert.equal((await row('SELECT w_in FROM work_orders WHERE id=? AND store_id=?', 'wo-round', 'S1')).w_in, 3.234, 'w_in: 3.2344 rounds to 3.234');
      await applied(h, 'workorder.receive', { id: 'wo-round', items: [{ id: 'rw-out1', name: 'خاتم', w: 1.1114, k: 21, origin: 'عراقي' }, { id: 'rw-out2', name: 'خاتم', w: 2.0012, k: 21, origin: 'عراقي' }] });
      const wo = await row('SELECT w_out, loss_g FROM work_orders WHERE id=? AND store_id=?', 'wo-round', 'S1');
      assert.deepEqual({ w_out: wo.w_out, loss_g: wo.loss_g }, { w_out: 3.113, loss_g: 0.121 }, 'w_out: 3.1126 rounds to 3.113, loss 3.234 − 3.113');
      await applied(h, 'po.create', poCreate('po-round', [{ w: 3.113, k: 21, origin: 'عراقي', price: 90000 }]));
      await applied(h, 'po.receive', { po_id: 'po-round', items: [{ id: 'rw-pur1', line: 0, name: 'سوار', w: 1.1114, k: 21, origin: 'عراقي', stamped: true }, { id: 'rw-pur2', line: 0, name: 'سوار', w: 2.0012, k: 21, origin: 'عراقي', stamped: true }] });
      assert.equal((await row('SELECT w_total FROM po_receipts WHERE po_id=? AND store_id=?', 'po-round', 'S1')).w_total, 3.113, 'w_total: 3.1126 rounds to 3.113');
    });
  });
}
