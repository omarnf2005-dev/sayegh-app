'use strict';
// M13 (المراجعة الهندسية 2027-01-01): رمز التحقق من الإيصال فريد على مستوى المنصة ويختاره الجهاز. متجر سجّل رمز إيصال متجر آخر قبل مزامنته
// كان يجعل بيع ذلك المتجر مرفوضاً للأبد (والرفض محفوظ بمعرّف العملية). يثبت على PostgreSQL (حيث يُفسد التكرار المعاملة لولا النطاق المتداخل):
//  1. البيع وشراء الكسر والمرتجع برمز يملكه متجر آخر تُحفظ برمز جديد من الخادم، والنتيجة تحمله، ومستند المتجر الآخر كما هو؛
//  2. إعادة إرسال العملية نفسها تعيد النتيجة نفسها بالرمز نفسه، ولا مستند ثانٍ؛
//  3. رمز غير مكرّر يُحفظ كما هو، والنتيجة بلا verify_token كما كانت؛
//  4. رمز مكرّر في المتجر نفسه يأخذ رمزاً جديداً أيضاً، والمستندان محفوظان.
// منفصل عن npm test (الـ 412 كما هي).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const O = require('../ops');
const { ctx, withDb } = require('./lib/ops-pg.js');

const tok = () => crypto.randomBytes(16).toString('hex');
const T0 = 1_700_000_000_000;
const sale = (opId, ids, vt) => ({ op_id: opId, type: 'sale', t: T0, payload: { item_ids: ids, pay: 'cash', received: true, ...(vt ? { verify_token: vt } : {}) } });
const scrap = (opId, vt) => ({ op_id: opId, type: 'scrap.buy', t: T0, payload: { w: 1, k: 21, price: 90000, received: true, verify_token: vt } });

test('M13: a code another store holds no longer refuses the sale, scrap sheet or return: each is kept under a fresh code', async () => {
  await withDb(async ({ ha, sql }) => {
    const stolen = tok();
    // store S2 writes the code first (say, from a receipt of S1's it saw before S1 synced)
    assert.equal((await O.applyOp(ha, ctx('S2'), sale('op-s2-sale', ['i1'], stolen))).status, 'applied');
    const r = await O.applyOp(ha, ctx('S1'), sale('op-s1-sale', ['i1'], stolen));
    assert.equal(r.status, 'applied', JSON.stringify(r));
    assert.match(r.verify_token, /^[0-9a-f]{32}$/);
    assert.notEqual(r.verify_token, stolen);
    const rows = await sql`SELECT store_id, verify_token FROM invoices WHERE id IN ('inv-op-s1-sale','inv-op-s2-sale') ORDER BY store_id`;
    assert.deepEqual(rows.map((x) => [x.store_id, x.verify_token]), [['S1', r.verify_token], ['S2', stolen]], 'S2\'s invoice is untouched');
    // the same operation sent again: the stored result, with the same code, and no second invoice
    const again = await O.applyOp(ha, ctx('S1'), sale('op-s1-sale', ['i1'], stolen));
    assert.equal(again.verify_token, r.verify_token);
    assert.equal(Number((await sql`SELECT COUNT(*) n FROM invoices WHERE store_id='S1' AND type='sale'`)[0].n), 1);
    // the scrap sheet and the return, the same way
    const k = tok();
    assert.equal((await O.applyOp(ha, ctx('S2'), scrap('op-s2-scrap', k))).status, 'applied');
    const sc = await O.applyOp(ha, ctx('S1'), scrap('op-s1-scrap', k));
    assert.equal(sc.status, 'applied', JSON.stringify(sc));
    assert.ok(sc.verify_token && sc.verify_token !== k);
    const rt = tok();
    assert.equal((await O.applyOp(ha, ctx('S2'), { op_id: 'op-s2-ret', type: 'sale.return', t: T0 + 1, payload: { invoice_id: 'inv-op-s2-sale', item_ids: ['i1'], verify_token: rt } })).status, 'applied');
    const rr = await O.applyOp(ha, ctx('S1'), { op_id: 'op-s1-ret', type: 'sale.return', t: T0 + 1, payload: { invoice_id: 'inv-op-s1-sale', item_ids: ['i1'], verify_token: rt } });
    assert.equal(rr.status, 'applied', JSON.stringify(rr));
    assert.ok(rr.verify_token && rr.verify_token !== rt);
    assert.equal((await sql`SELECT verify_token FROM sale_returns WHERE store_id='S1'`)[0].verify_token, rr.verify_token);
  });
});

test('M13: a code nobody holds is kept as sent, with the result as before; a code repeated inside one store gets a fresh one too', async () => {
  await withDb(async ({ ha, sql }) => {
    const mine = tok();
    const r = await O.applyOp(ha, ctx('S1'), sale('op-own', ['i2'], mine));
    assert.equal(r.status, 'applied', JSON.stringify(r));
    assert.equal(r.verify_token, undefined, 'no verify_token in the result when the device\'s code was kept');
    assert.equal((await sql`SELECT verify_token FROM invoices WHERE id='inv-op-own'`)[0].verify_token, mine);
    // the same scrap sheet id twice under two operation ids cannot happen through applyOp; a second scrap sheet with the
    // first one's code in the same store gets a fresh code too, and both sheets are kept
    const k = tok();
    const k1 = await O.applyOp(ha, ctx('S1'), scrap('op-scrap-one', k));
    assert.equal(k1.status, 'applied', JSON.stringify(k1));
    const k2 = await O.applyOp(ha, ctx('S1'), scrap('op-scrap-two', k));
    assert.equal(k2.status, 'applied', JSON.stringify(k2));
    assert.notEqual(k2.verify_token, k);
    assert.equal(Number((await sql`SELECT COUNT(*) n FROM invoices WHERE store_id='S1' AND type='scrap'`)[0].n), 2);
  });
});
