'use strict';
// P4-S.4 (docs/migration-plan.md «P4: PR plan»; decision d3, the owner's explicit approval 2026-12-25): WhatsApp messages to suppliers
// and workshops through wa.queue and wa.mark. What it proves, on SQLite (db.js) and on PostgreSQL 16 (migrated, the application's
// adapter), both through applyOp, the path /sync/push takes:
//  1. the four kinds: po_order and po_late for a purchase order, wo_order and wo_late for a work order; the row carries the supplier
//     or the workshop of that order and no customer;
//  2. the number is the supplier's or the workshop's own, never the one the client sends (nor is one needed); a party with no valid
//     number is refused; a customer id is not attached to such a message;
//  3. the order must be the store's own (another store's id is «غير موجود»), and a late reminder for a received order is refused;
//  4. the owner alone: a seller is refused FORBIDDEN, and the customer kinds stay as they were for the seller;
//  5. one live message per order and kind (a dismissed one allows another), as for the consignment reminders;
//  6. wa.mark moves it to opened and sent; the export allowlist carries the two new columns;
//  7. on PostgreSQL: the composite foreign keys, and the two new indexes start with store_id (EXPLAIN uses them).
// Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const dbjs = require('../db.js');
const O = require('../ops');
const { OWNER, withDb } = require('./lib/ops-pg.js');
const { SPEC } = require('../lib/domain/export.ts');

const T = 1_700_000_000_000;
let seq = 0;
const SELLER = { name: 'بائع', role: 'seller', branch_id: 'main' };
const op = (type, payload) => ({ op_id: `op-wa-${++seq}`, type, t: T, payload });

async function sqliteEnv(fn) {
  const db = await dbjs.open(':memory:');
  const run = (q, ...p) => db.prepare(q).run(...p);
  const partner = db.prepare("SELECT id FROM plans WHERE code='partner'").get().id;
  for (const s of ['S1', 'S2']) {
    run('INSERT INTO stores(id,name,created_at) VALUES(?,?,1)', s, 'محل ' + s);
    run("INSERT INTO subscriptions(store_id,plan_id,kind,started_at,last_status,updated_at) VALUES(?,?,'partner',1,'active',1)", s, partner);
    run("INSERT INTO branches(id,store_id,name) VALUES('main',?,'الرئيسي') ON CONFLICT DO NOTHING", s);
  }
  run("INSERT INTO price_history(store_id,t,k,price,by) VALUES('S1',1,21,100000,'م')");
  run("INSERT INTO origins(store_id,name) VALUES('S1','عراقي') ON CONFLICT DO NOTHING");
  run("INSERT INTO workshops(id,store_id,name,token) VALUES('W1','S1','ورشة','tok-S1')");
  run("INSERT INTO suppliers(id,store_id,name) VALUES('SP1','S1','مورد')");
  run("INSERT INTO suppliers(id,store_id,name,phone) VALUES('SPX','S2','مورد آخر','9647700000009')");
  run("INSERT INTO purchase_orders(id,store_id,no,supplier_id,currency,fx_rate,lines,due,created_t,by) VALUES('po-other','S2','PO-9','SPX','IQD',1,'[]','2030-01-01',1,'م')");
  await fn({ h: db, run: async (q, ...p) => run(q, ...p), row: async (q, ...p) => db.prepare(q).get(...p), pg: false });
}
async function pgEnv(fn) {
  await withDb(async ({ ha, sql }) => {
    await sql`INSERT INTO suppliers (id, store_id, name, phone) VALUES ('SPX', 'S2', 'مورد آخر', '9647700000009')`;
    await sql`INSERT INTO purchase_orders (id, store_id, no, supplier_id, currency, fx_rate, lines, due, created_t, by) VALUES ('po-other', 'S2', 'PO-9', 'SPX', 'IQD', 1, '[]', '2030-01-01', 1, 'م')`;
    let n = 0;
    const q = (s) => s.replace(/\?/g, () => '$' + ++n);
    await fn({
      h: ha,
      run: async (s, ...p) => { n = 0; return sql.unsafe(q(s), p); },
      row: async (s, ...p) => {
        n = 0;
        const r = (await sql.unsafe(q(s), p))[0];
        return r && { ...r };
      },
      sql, pg: true,
    });
  }, { items: [] });
}
const ENVS = [['SQLite', sqliteEnv], ['PostgreSQL', pgEnv]];

const apply = (h, user, type, payload) => O.applyOp(h, { store: 'S1', user }, op(type, payload));
const applied = async (h, type, payload, user = OWNER) => {
  const r = await apply(h, user, type, payload);
  assert.equal(r.status, 'applied', `${type}: ${JSON.stringify(r)}`);
  return r;
};
const refused = async (h, type, payload, code, message, user = OWNER) => {
  const r = await apply(h, user, type, payload);
  assert.deepEqual({ status: r.status, code: r.code, message: r.message }, { status: 'rejected', code, message }, `${type} ${payload.kind}: ${JSON.stringify(r)}`);
};
const wa = (id, kind, ref, extra = {}) => ({ id, kind, ref, phone: '9647811111111', text: 'السلام عليكم، نص الرسالة', ...extra });

for (const [name, env] of ENVS) {
  test(`${name}: the four kinds carry the order's supplier or workshop and its own number, never the client's`, async () => {
    await env(async ({ h, run, row }) => {
      await run("UPDATE suppliers SET phone=? WHERE id='SP1' AND store_id='S1'", '+964 770 123 4567');
      await run("UPDATE workshops SET phone=? WHERE id='W1' AND store_id='S1'", '07801234567');
      await applied(h, 'po.create', { id: 'po-one', supplier_id: 'SP1', currency: 'IQD', due: '2030-01-01', lines: [{ w: 10, k: 21, origin: 'عراقي', price: 90000 }] });
      await applied(h, 'workorder.create', { id: 'wo-one', workshop_id: 'W1', due: '2030-01-01', k: 21, w_in: 10, w_expected: 9.9, item_ids: [] });
      await applied(h, 'customer.set', { id: 'cust-real', name: 'زبون', phone: '9647812222222' });
      for (const [id, kind, ref, extra] of [['msg-m1', 'po_order', 'po-one', {}], ['msg-m2', 'po_late', 'po-one', { phone: '' }], ['msg-m3', 'wo_order', 'wo-one', { phone: undefined }], ['msg-m4', 'wo_late', 'wo-one', {}]]) {
        // a real customer of the store and a client number (or none) are both ignored for a supplier or workshop message
        await applied(h, 'wa.queue', wa(id, kind, ref, { cust_id: 'cust-real', ...extra }));
        const r = await row('SELECT kind, ref, phone, cust_id, supplier_id, workshop_id, status, by FROM wa_queue WHERE id=? AND store_id=?', id, 'S1');
        const po = kind.startsWith('po_');
        assert.deepEqual({ ...r }, { kind, ref, phone: po ? '9647701234567' : '07801234567', cust_id: null, supplier_id: po ? 'SP1' : null, workshop_id: po ? null : 'W1', status: 'pending', by: OWNER.name }, kind);
      }
      const au = await row("SELECT det FROM audit WHERE store_id='S1' AND type='رسالة واتساب' ORDER BY seq DESC LIMIT 1");
      assert.equal(au.det, 'جُهِّزت (wo_late) إلى 07801234567', 'audited with the party number');
    });
  });

  test(`${name}: refused: another store's order, no order, a received order's reminder, a party with no number, a seller`, async () => {
    await env(async ({ h, run, row }) => {
      await applied(h, 'po.create', { id: 'po-two', supplier_id: 'SP1', currency: 'IQD', due: '2030-01-01', lines: [{ w: 10, k: 21, origin: 'عراقي', price: 90000 }] });
      await refused(h, 'wa.queue', wa('msg-r1', 'po_order', 'po-two'), 'INVALID', 'لا رقم واتساب صالح للمورد');
      await run("UPDATE suppliers SET phone='1234567' WHERE id='SP1' AND store_id='S1'");
      await refused(h, 'wa.queue', wa('msg-r1', 'po_order', 'po-two'), 'INVALID', 'لا رقم واتساب صالح للمورد', OWNER);
      await run("UPDATE suppliers SET phone='9647701234567' WHERE id='SP1' AND store_id='S1'");
      await refused(h, 'wa.queue', wa('msg-r2', 'po_order', 'po-other'), 'NOT_FOUND', 'أمر الشراء غير موجود');
      await refused(h, 'wa.queue', wa('msg-r3', 'po_order', ''), 'NOT_FOUND', 'أمر الشراء غير موجود');
      await refused(h, 'wa.queue', wa('msg-r4', 'wo_order', 'po-two'), 'NOT_FOUND', 'أمر الشغل غير موجود', OWNER);
      await refused(h, 'wa.queue', wa('msg-r5', 'po_order', 'po-two'), 'FORBIDDEN', 'رسائل الموردين والورش للمالك وحده', SELLER);
      await applied(h, 'wa.queue', { id: 'msg-r6', kind: 'custom', phone: '9647811111111', text: 'نص' }, SELLER);
      await run("UPDATE purchase_orders SET status='received' WHERE id='po-two' AND store_id='S1'");
      await refused(h, 'wa.queue', wa('msg-r7', 'po_late', 'po-two'), 'INVALID', 'أمر الشراء مستلَم، فلا تذكير بتأخّره');
      await applied(h, 'wa.queue', wa('msg-r8', 'po_order', 'po-two'));
      for (const id of ['msg-r1', 'msg-r2', 'msg-r3', 'msg-r4', 'msg-r5', 'msg-r7']) assert.equal(await row('SELECT 1 x FROM wa_queue WHERE id=? AND store_id=?', id, 'S1'), undefined, id + ' not stored');
      assert.equal((await row('SELECT phone FROM wa_queue WHERE id=? AND store_id=?', 'msg-r6', 'S1')).phone, '9647811111111', 'a customer kind keeps the client number');
    });
  });

  test(`${name}: one live message per order and kind; a dismissed one allows another; wa.mark opens and sends`, async () => {
    await env(async ({ h, run, row }) => {
      await applied(h, 'workorder.create', { id: 'wo-three', workshop_id: 'W1', due: '2030-01-01', k: 21, w_in: 10, w_expected: 9.9, item_ids: [] });
      await run("UPDATE workshops SET phone='9647709999999' WHERE id='W1' AND store_id='S1'");
      await applied(h, 'wa.queue', wa('msg-d1', 'wo_late', 'wo-three'));
      const again = await applied(h, 'wa.queue', wa('msg-d2', 'wo_late', 'wo-three'));
      assert.equal(again.note, 'exists', 'a second live reminder is not queued');
      assert.equal(await row('SELECT 1 x FROM wa_queue WHERE id=? AND store_id=?', 'msg-d2', 'S1'), undefined);
      const other = await applied(h, 'wa.queue', wa('msg-d3', 'wo_order', 'wo-three'));
      assert.equal(other.note, undefined, 'another kind for the same order is its own message');
      await applied(h, 'wa.mark', { id: 'msg-d1', status: 'opened' });
      assert.equal((await row('SELECT status FROM wa_queue WHERE id=? AND store_id=?', 'msg-d1', 'S1')).status, 'opened');
      await applied(h, 'wa.mark', { id: 'msg-d1', status: 'dismissed' });
      const after = await applied(h, 'wa.queue', wa('msg-d4', 'wo_late', 'wo-three'));
      assert.equal(after.note, undefined, 'after a dismissal a new reminder is queued');
      await applied(h, 'wa.mark', { id: 'msg-d4', status: 'sent' });
      assert.equal((await row('SELECT status FROM wa_queue WHERE id=? AND store_id=?', 'msg-d4', 'S1')).status, 'sent');
    });
  });
}

test('the export allowlist carries the supplier and the workshop of a message', () => {
  assert.deepEqual(SPEC.wa_queue.cols, ['id', 't', 'cust_id', 'supplier_id', 'workshop_id', 'phone', 'text', 'kind', 'ref', 'status', 'by', 'updated_t']);
});

test('PostgreSQL: the composite foreign keys hold, and the new indexes start with store_id', async () => {
  await pgEnv(async ({ sql }) => {
    const fk = await sql`SELECT conname, pg_get_constraintdef(oid) d FROM pg_constraint WHERE conrelid='wa_queue'::regclass AND contype='f' ORDER BY conname`;
    assert.deepEqual(fk.map((r) => [r.conname, r.d]), [
      ['wa_queue_store_id_cust_id_fkey', 'FOREIGN KEY (store_id, cust_id) REFERENCES customers(store_id, id)'],
      ['wa_queue_supplier_fk', 'FOREIGN KEY (store_id, supplier_id) REFERENCES suppliers(store_id, id)'],
      ['wa_queue_workshop_fk', 'FOREIGN KEY (store_id, workshop_id) REFERENCES workshops(store_id, id)'],
    ]);
    await assert.rejects(sql`INSERT INTO wa_queue (id, store_id, t, supplier_id, phone, text, kind, status, by, updated_t) VALUES ('x', 'S1', 1, 'SPX', '1', 't', 'po_order', 'pending', 'م', 1)`, /foreign key/, 'another store\'s supplier is refused by the key');
    const ix = await sql`SELECT indexname, indexdef FROM pg_indexes WHERE tablename='wa_queue' AND indexname IN ('ix_wa_supplier','ix_wa_workshop') ORDER BY indexname`;
    assert.deepEqual(ix.map((r) => r.indexdef.replace(/^.* USING btree /, '')), ['(store_id, supplier_id)', '(store_id, workshop_id)']);
    // a store with many suppliers, workshops and messages: the per-party lookup uses its own index
    await sql.unsafe("INSERT INTO suppliers (id, store_id, name) SELECT 'sp'||g, 'S1', 'مورد' FROM generate_series(1,60) g");
    await sql.unsafe("INSERT INTO workshops (id, store_id, name, token) SELECT 'ws'||g, 'S1', 'ورشة', 'tk'||g FROM generate_series(1,60) g");
    await sql.unsafe("INSERT INTO wa_queue (id, store_id, t, supplier_id, workshop_id, phone, text, kind, status, by, updated_t) SELECT 'q'||g, 'S1', g, CASE WHEN g%2=0 THEN 'sp'||(g%60+1) END, CASE WHEN g%2=1 THEN 'ws'||(g%60+1) END, '1', 't', 'po_order', 'pending', 'م', g FROM generate_series(1,3000) g");
    await sql`ANALYZE wa_queue`;
    for (const [col, ixn, v] of [['supplier_id', 'ix_wa_supplier', 'sp7'], ['workshop_id', 'ix_wa_workshop', 'ws8']]) {
      const plan = (await sql.unsafe(`EXPLAIN SELECT id FROM wa_queue WHERE store_id='S1' AND ${col}='${v}'`)).map((r) => r['QUERY PLAN']).join('\n');
      assert.match(plan, new RegExp(ixn), plan);
    }
  });
});

// P4-U.4: the web app (web/src/app/partner-wa.ts) refuses before the queue what wa.queue refuses, with its message, and what it queues
// is applied with the same number the server takes; the purchase order's lines carry no price; the reminder is offered for a late
// order alone, and nothing for a received or unnumbered one.
const PW = require('../web/src/app/partner-wa.ts');
test('SQLite: the web app refuses as wa.queue does, and what it queues is applied with the server\'s number', async () => {
  await sqliteEnv(async ({ h, run, row }) => {
    const S = (role) => ({ auth: { user: { name: OWNER.name, role } }, st: { name: 'محل S1' }, wa: [] });
    await applied(h, 'po.create', { id: 'po-web', supplier_id: 'SP1', currency: 'IQD', due: '2030-01-01', lines: [{ w: 12.5, k: 21, origin: 'عراقي', price: 90000 }, { w: 3, k: 18, origin: 'عراقي', price: 80000 }] });
    await applied(h, 'workorder.create', { id: 'wo-web', workshop_id: 'W1', due: '2030-01-01', k: 21, w_in: 10, w_expected: 9.9, item_ids: [] });
    const po = { ...(await row("SELECT * FROM purchase_orders WHERE id='po-web' AND store_id='S1'")), lines: [{ w: 12.5, k: 21, origin: 'عراقي', price: 90000 }, { w: 3, k: 18, origin: 'عراقي', price: 80000 }] };
    const wo = { ...(await row("SELECT * FROM work_orders WHERE id='wo-web' AND store_id='S1'")), item_ids: [] };
    const cases = [
      ['po_order', po, '', OWNER], ['po_order', po, '1234567', OWNER], ['wo_order', wo, '', OWNER], ['po_order', po, '9647701234567', SELLER],
    ];
    for (const [kind, o, phone, user] of cases) {
      await run("UPDATE suppliers SET phone=? WHERE id='SP1' AND store_id='S1'", phone);
      await run("UPDATE workshops SET phone=? WHERE id='W1' AND store_id='S1'", phone);
      const text = kind.startsWith('po_') ? PW.poText(S(user.role), kind, o, { name: 'مورد' }) : PW.woText(S(user.role), kind, o, { name: 'ورشة' });
      const mine = PW.partnerProblem(S(user.role), kind, o, phone, text);
      const r = await apply(h, user, 'wa.queue', { id: 'msg-c' + ++seq, kind, ref: o.id, phone, text });
      assert.equal(r.status, 'rejected', kind + ' ' + phone);
      assert.equal(mine, r.message, `${kind} ${phone} ${user.role}`);
    }
    await run("UPDATE suppliers SET phone='9647701234567' WHERE id='SP1' AND store_id='S1'");
    const text = PW.poText(S('owner'), 'po_order', po, { name: 'مورد' });
    assert.ok(text.includes('\n- 12.5 غ عيار 21 عراقي\n- 3 غ عيار 18 عراقي') && !/90000|90,000|80000/.test(text), 'the lines by weight, carat and origin, no price: ' + text);
    assert.equal(PW.partnerProblem(S('owner'), 'po_order', po, '9647701234567', text), null);
    await applied(h, 'wa.queue', { id: 'msg-ok', kind: 'po_order', ref: 'po-web', phone: '9647701234567', text });
    assert.equal((await row("SELECT phone FROM wa_queue WHERE id='msg-ok' AND store_id='S1'")).phone, '9647701234567', 'the number the link opens is the one stored');
    assert.equal(PW.partnerProblem(S('owner'), 'po_order', po, '9647701234567', 'x'.repeat(1501)), 'نص الرسالة مطلوب (حتى 1500 حرف)');
    await run("UPDATE purchase_orders SET status='received' WHERE id='po-web' AND store_id='S1'");
    const rec = { ...po, status: 'received' }, late = await apply(h, OWNER, 'wa.queue', { id: 'msg-late', kind: 'po_late', ref: 'po-web', phone: '', text });
    assert.equal(PW.partnerProblem(S('owner'), 'po_late', rec, '9647701234567', text), late.message);
    const now = Date.parse('2030-01-05T12:00:00');
    assert.equal(PW.offered(S('owner'), 'po_late', { ...po, status: 'open' }, now), true, 'late, open');
    assert.equal(PW.offered(S('owner'), 'po_late', { ...po, status: 'open' }, Date.parse('2029-12-30T12:00:00')), false, 'not late yet');
    assert.equal(PW.offered(S('owner'), 'po_order', rec, now), false, 'received');
    assert.equal(PW.offered(S('owner'), 'po_order', { ...po, status: 'open', no: '' }, now), false, 'not numbered yet');
    assert.equal(PW.offered(S('accountant'), 'po_order', { ...po, status: 'open' }, now), false, 'the owner alone');
  });
});
