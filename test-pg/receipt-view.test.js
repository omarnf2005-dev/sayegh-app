'use strict';
// After P3-S.3 (the coordinator's note on #312): the store's own receipt (GET /payments/receipt, receiptFor with the store) carries the
// receipt's snapshot without approved_by, the name of the platform admin who approved the payment; the receipt read with no store
// (the platform's path) keeps it, and the rest of the snapshot is the same. SQLite in memory; run with test:pg (separate from the 412).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open } = require('../db');
const B = require('../billing');
const P = require('../payments');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

test('the store\'s receipt has no approved_by; the receipt read with no store keeps it; the rest is the same', async () => {
  const db = await open(':memory:'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rcpt-'));
  try {
    const s = crypto.randomUUID(), T0 = Date.UTC(2026, 5, 1, 9, 30, 0);
    db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)').run(s, 'متجر الإيصال', T0);
    db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('main',?,'الرئيسي',1)").run(s);
    db.prepare("INSERT INTO payment_methods(id,kind,label,active,created_at) VALUES('M1','zaincash','زين كاش',1,1)").run();
    await B.startTrial(db, s, { now: T0 });
    const now = T0 + B.DAY, pro = (await B.getPlanByCode(db, 'pro')).id;
    const order = await P.createOrder(db, s, null, { plan_id: pro, period: 'month' }, now);
    await P.submitProof(db, s, null, { order_id: order.id, method_id: 'M1', reference_no: 'REF-3003', paid_at: now, amount: order.amount_iqd, proof: { data: PNG.toString('base64') }, ack_refund_policy: true }, { uploadDir: dir, now });
    const r = await P.approveOrder(db, order.id, { actor: 'مدير المنصة السري', now: now + 1 });
    const no = (r.order || r).receipt_no || db.prepare('SELECT receipt_no FROM payment_orders WHERE id=?').get(order.id).receipt_no;
    const platform = await P.receiptFor(db, no), mine = await P.receiptFor(db, no, s);
    assert.equal(platform.approved_by, 'مدير المنصة السري', 'the platform still sees who approved');
    assert.ok(!('approved_by' in mine), 'the store never sees the admin\'s name');
    const { approved_by, ...rest } = platform; void approved_by;
    assert.deepEqual(mine, rest, 'the rest of the receipt is the same');
    assert.equal(mine.reference_no, 'REF-3003'); assert.equal(mine.store_name, 'متجر الإيصال');
    assert.equal(await P.receiptFor(db, no, crypto.randomUUID()), null, 'another store\'s receipt stays hidden');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
