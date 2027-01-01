'use strict';
// متابعة مراجعة الهندسة (طلب المنسّق بعد #478): البيع المرفوض أو المتعارض يظهر في «المراجعة» بقطعه وأوزانها وعياراتها والإجمالي، لا برسالة
// الخادم وحدها، فيعرف البائع أي بيع رُفض. كانت الفاتورة المحلية (invL) تُحذف عند الرفض؛ الآن يبقى منها على سطر rej ملخص (RejInv):
// اسم كل قطعة ووزنها وعيارها ومبلغها، والإجمالي، بلا زبون ولا بطاقة ولا رمز تحقق. بنصوص موجودة، لا نص جديد. يثبت:
//  1. الرفض والتعارض يحفظان الملخص كما كان في الفاتورة المحلية، وتُحذف الفاتورة المحلية كما كانت؛
//  2. الملخص لا يحمل بيانات الزبون أو البطاقة أو رمز التحقق؛
//  3. المقبول يمضي إلى invS برقمه كما كان، والمرفوض بلا فاتورة محلية (عملية غير البيع) بلا ملخص؛ وقيمة تالفة في الفاتورة لا تكسر المزامنة.
// منفصل عن npm test (الـ 412 كما هي). لا يحتاج قاعدة بيانات؛ DATABASE_URL لأن test:pg يطلبه من كل ملف.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../web/src/client/index.ts');

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
const auth = { token: 'tk', store_id: 'S1', user: { name: 'بائع', role: 'seller' } };
const inv = (op_id, lines, total) => ({
  op_id, no: null, type: 'sale', t: 1, by: 'بائع', total, pay: 'card', card_no: '4111', card_last4: '1111', customer: { name: 'زبون', phone: '07700000000', id_no: 'A123' }, verify_token: 'vt-secret',
  lines: lines.map(([name, w, k, total]) => ({ item: { id: 'it-' + name, name, w, k, origin: 'عراقي', barcode: 'b' }, gp: 100, metal: total, wage: 0, stamp: 0, total })),
});
function seed(ops, invL) {
  const st = mem();
  C.save(st, { ...C.defaults(), auth, outbox: ops, invL });
  return st;
}
const apiOf = (results) => async () => ({ status: 200, body: { results } });

test('a refused and a conflicting sale keep their pieces, weights, carats and total on the review line; the local invoice goes as before', async () => {
  const ops = [{ op_id: 'o1', type: 'sale', payload: {}, t: 1 }, { op_id: 'o2', type: 'sale', payload: {}, t: 2 }];
  const st = seed(ops, [inv('o1', [['خاتم', 5.25, 21, 450000], ['سوار', 12, 18, 900000]], 1350000), inv('o2', [['قلادة', 8.1, 21, 700000]], 700000)]);
  await C.pushAll(st, apiOf([{ status: 'rejected', code: 'ITEM_UNAVAILABLE', message: 'القطعة غير متاحة' }, { status: 'conflict', reason: 'ITEM_ALREADY_SOLD', message: 'بيعت مسبقاً: قلادة' }]));
  const s = C.load(st);
  assert.equal(s.invL.length, 0); assert.equal(s.outbox.length, 0);
  const byMsg = Object.fromEntries(s.rej.map((r) => [r.msg, r]));
  assert.deepEqual(byMsg['القطعة غير متاحة'].inv, { lines: [{ name: 'خاتم', w: 5.25, k: 21, total: 450000 }, { name: 'سوار', w: 12, k: 18, total: 900000 }], total: 1350000 });
  assert.deepEqual(byMsg['بيعت مسبقاً: قلادة'].inv, { lines: [{ name: 'قلادة', w: 8.1, k: 21, total: 700000 }], total: 700000 });
  assert.equal(byMsg['بيعت مسبقاً: قلادة'].status, 'conflict');
});

test('the summary carries no customer, card or verification token', async () => {
  const st = seed([{ op_id: 'o3', type: 'sale', payload: {}, t: 3 }], [inv('o3', [['حلق', 3, 21, 250000]], 250000)]);
  await C.pushAll(st, apiOf([{ status: 'rejected', code: 'X', message: 'مرفوض' }]));
  const text = JSON.stringify(C.load(st).rej[0]);
  for (const bad of ['زبون', '07700000000', 'A123', '4111', '1111', 'vt-secret', 'عراقي', 'card']) assert.ok(!text.includes(bad), bad);
});

test('an applied sale still moves to invS with its number; a refusal with no local invoice has no summary; a damaged local invoice does not break the sync', async () => {
  const ops = [{ op_id: 'o4', type: 'sale', payload: {}, t: 4 }, { op_id: 'o5', type: 'customer.set', payload: {}, t: 5 }, { op_id: 'o6', type: 'sale', payload: {}, t: 6 }];
  const st = seed(ops, [inv('o4', [['خاتم', 4, 21, 300000]], 300000), { op_id: 'o6', type: 'sale', lines: [null, { item: null, total: 'x' }], total: null }]);
  const sum = await C.pushAll(st, apiOf([{ status: 'applied', invoice_no: 'S-2027-000001' }, { status: 'rejected', code: 'BAD', message: 'رقم واتساب غير صالح' }, { status: 'rejected', code: 'Y', message: 'تالفة' }]));
  assert.equal(sum.applied, 1);
  const s = C.load(st);
  assert.equal(s.invS[0].no, 'S-2027-000001');
  const byMsg = Object.fromEntries(s.rej.map((r) => [r.msg, r]));
  assert.equal('inv' in byMsg['رقم واتساب غير صالح'], false);
  assert.deepEqual(byMsg['تالفة'].inv, { lines: [{ name: '', w: 0, k: 0, total: 0 }, { name: '', w: 0, k: 0, total: 0 }], total: 0 });
});
