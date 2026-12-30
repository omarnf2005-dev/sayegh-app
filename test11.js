'use strict';
// قاعدة هوية الزبون عند الحد (aml_enforce): الافتراضي معطّل. التفعيل والتعطيل للمالك فقط، وكل تغيير يُسجَّل في التدقيق.
// عند التعطيل لا تُرفض أي عملية بسبب الحد أو الهوية؛ تُوسَم الفاتورة (aml_flag) ويُسجَّل تنبيه في التدقيق.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { open } = require('./db');
const { createApp } = require('./server');
const E = require('./engine');

let srv, base, db, owner, seller, acct, store;
const id = () => crypto.randomUUID();
// DIAG: surface err.cause (e.g. ECONNRESET, UND_ERR_SOCKET) that "fetch failed" hides
const dfetch = async (...a) => { try { return await fetch(...a); } catch (err) { const c = err && err.cause; throw new Error((err && err.message) + ' | cause: ' + ((c && c.code) || '') + ' ' + ((c && c.message) || String(c)), { cause: err }); } };
const call = async (method, p, token, body) => {
  const r = await dfetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, ...(await r.json()) };
};
const push = (tok, ops) => call('POST', '/sync/push', tok, { device: 'dev1', ops });
const op = (type, payload, t) => ({ op_id: id(), type, payload, t: t || Date.now() });
const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: store, name, password })).token;
const setAml = (v) => db.prepare('UPDATE stores SET aml_enforce=? WHERE id=?').run(v, store);
const invCount = () => db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE store_id=?').get(store).n;
const amlAudit = () => db.prepare("SELECT type,det FROM audit WHERE store_id=? AND type IN ('تنبيه امتثال','محاولة منع') ORDER BY seq").all(store);

before(async () => {
  db = await open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  store = (await call('POST', '/auth/register', null, { store_name: 'متجر الحد', name: 'المالك', password: 'owner-pass-1' })).store_id;
  owner = await login('المالك', 'owner-pass-1');
  await call('POST', '/users', owner, { name: 'علي', role: 'seller', password: 'seller-pass-1' });
  await call('POST', '/users', owner, { name: 'سارة', role: 'accountant', password: 'acct-pass-12' });
  seller = await login('علي', 'seller-pass-1'); acct = await login('سارة', 'acct-pass-12');
  await push(owner, [
    op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000 } }),
    op('wage.set', { origin: 'إماراتي', k: 21, fee: 35000 }),
    op('wage.set', { origin: 'عراقي محلي', k: 21, fee: 15000 }),
  ]);
});
after(() => srv.close());

const addItem = async (extra = {}) => {
  const it = { id: id(), name: 'خاتم', w: 5, k: 21, origin: 'عراقي محلي', stamped: true, ...extra };
  const r = await push(seller, [op('item.add', { item: it })]);
  assert.equal(r.results[0].status, 'applied'); return it;
};
// قطعة 100غ عيار 24 ≈ 10.8 مليون د.ع: فوق الحد الافتراضي (5,240,000)
const bigItem = () => addItem({ w: 100, k: 24, origin: 'عراقي محلي' });

test('الافتراضي: متجر جديد بقاعدة الهوية معطّلة، والحالة تصل لكل الأدوار', async () => {
  assert.equal(db.prepare('SELECT aml_enforce FROM stores WHERE id=?').get(store).aml_enforce, 0);
  assert.equal((await call('GET', '/state', owner)).store.aml_enforce, 0);
  assert.equal((await call('GET', '/state', seller)).store.aml_enforce, 0);
});

test('ترحيل: متجر قائم قبل هذا الإصدار يصبح معطّلاً، وعمود الوسم يُضاف دون فقد بيانات', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dhahab-aml-'));
  try {
    const file = path.join(dir, 'legacy.db');
    const raw = new DatabaseSync(file);
    raw.exec(`CREATE TABLE stores(id TEXT PRIMARY KEY, name TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0,
      stamp_fee INTEGER NOT NULL DEFAULT 2000, aml_usd INTEGER NOT NULL DEFAULT 4000, usd_rate INTEGER NOT NULL DEFAULT 1310, created_at INTEGER NOT NULL);
      INSERT INTO stores(id,name,created_at) VALUES('old','قديم',1);
      CREATE TABLE invoices(id TEXT PRIMARY KEY, store_id TEXT NOT NULL, no TEXT NOT NULL, type TEXT NOT NULL CHECK(type IN('sale','scrap')),
      t INTEGER NOT NULL, by TEXT NOT NULL, lines TEXT NOT NULL, total INTEGER NOT NULL, pay TEXT NOT NULL, card_no TEXT,
      received INTEGER NOT NULL CHECK(received=1), customer TEXT, ex_ref TEXT, device TEXT, UNIQUE(store_id,no));
      INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received) VALUES('inv-1','old','S-1','sale',1,'u','[]',6000000,'cash',1);`);
    raw.close();
    const migrated = await open(file);
    assert.equal(migrated.prepare("SELECT aml_enforce FROM stores WHERE id='old'").get().aml_enforce, 0, 'متجر قائم يبدأ معطّلاً');
    const inv = migrated.prepare("SELECT total,aml_flag FROM invoices WHERE id='inv-1'").get();
    assert.equal(inv.total, 6000000, 'الفاتورة القديمة لم تتغير');
    assert.equal(inv.aml_flag, null, 'الفواتير القديمة بلا وسم');
    assert.equal((await open(file)).prepare("SELECT COUNT(*) AS n FROM invoices WHERE store_id='old'").get().n, 1, 'إعادة الفتح لا تكرر البيانات');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ON: بيع فوق الحد دون هوية يُرفض AML_ID_REQUIRED ولا تُنشأ فاتورة (السلوك القديم)', async () => {
  setAml(1);
  const it = await bigItem(), n = invCount();
  assert.equal((await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0].code, 'AML_ID_REQUIRED');
  assert.equal(invCount(), n);
  assert.equal(db.prepare("SELECT status FROM items WHERE id=?").get(it.id).status, 'جديد');
});

test('OFF: بيع فوق الحد دون هوية يكتمل، ويُوسَم بـ AML_ID_MISSING ويُسجَّل تنبيه في التدقيق', async () => {
  setAml(0);
  const it = await bigItem();
  const r = (await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0];
  assert.equal(r.status, 'applied');
  const inv = db.prepare('SELECT aml_flag,total FROM invoices WHERE no=?').get(r.invoice_no);
  assert.equal(inv.aml_flag, 'AML_ID_MISSING');
  assert.ok(inv.total >= 5240000);
  assert.equal(db.prepare('SELECT status FROM items WHERE id=?').get(it.id).status, 'مباع');
  const a = amlAudit().filter((x) => x.det.startsWith(r.invoice_no + ' · AML_ID_MISSING'));
  assert.equal(a.length, 1);
  assert.equal(a[0].type, 'تنبيه امتثال');
});

test('OFF: بيع فوق الحد مع اسم الزبون ورقم هويته يكتمل بلا وسم ولا تنبيه', async () => {
  setAml(0);
  const it = await bigItem(), before = amlAudit().length;
  const r = (await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true, customer: { name: 'محمد', id_no: '1234567' } })])).results[0];
  assert.equal(r.status, 'applied');
  assert.equal(db.prepare('SELECT aml_flag FROM invoices WHERE no=?').get(r.invoice_no).aml_flag, null);
  assert.equal(amlAudit().length, before);
});

test('OFF: بيع دون الحد يكتمل بلا وسم حتى دون زبون', async () => {
  setAml(0);
  const it = await addItem({ w: 1, k: 24, origin: 'عراقي محلي' });
  const r = (await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0];
  assert.equal(r.status, 'applied');
  assert.equal(db.prepare('SELECT aml_flag FROM invoices WHERE no=?').get(r.invoice_no).aml_flag, null);
});

test('OFF: إجمالي غير رقمي (إعداد تالف) يكتمل ويُوسَم بـ TOTAL_INVALID بدل الرفض', async () => {
  setAml(0);
  const it = await bigItem();
  const orig = db.prepare('SELECT stamp_fee FROM stores WHERE id=?').get(store).stamp_fee;
  db.prepare('UPDATE stores SET stamp_fee=? WHERE id=?').run('غير رقمي', store);
  try {
    const r = (await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0];
    assert.equal(r.status, 'applied');
    assert.equal(db.prepare('SELECT aml_flag FROM invoices WHERE no=?').get(r.invoice_no).aml_flag, 'TOTAL_INVALID');
  } finally {
    db.prepare('UPDATE stores SET stamp_fee=? WHERE id=?').run(orig, store);
  }
});

test('OFF: حد قانوني تالف يكتمل ويُوسَم بـ THRESHOLD_INVALID بدل الرفض', async () => {
  setAml(0);
  const it = await addItem({ w: 1, k: 24, origin: 'عراقي محلي' });
  const orig = db.prepare('SELECT aml_usd FROM stores WHERE id=?').get(store).aml_usd;
  db.prepare('UPDATE stores SET aml_usd=? WHERE id=?').run('abc', store);
  try {
    const r = (await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0];
    assert.equal(r.status, 'applied');
    assert.equal(db.prepare('SELECT aml_flag FROM invoices WHERE no=?').get(r.invoice_no).aml_flag, 'THRESHOLD_INVALID');
  } finally {
    db.prepare('UPDATE stores SET aml_usd=? WHERE id=?').run(orig, store);
  }
});

test('OFF: شراء كسر فوق الحد يكتمل ويُوسَم، وسعر صرف تالف لا يمنعه', async () => {
  setAml(0);
  const r = (await push(seller, [op('scrap.buy', { w: 100, k: 24, price: 100000, received: true })])).results[0];
  assert.equal(r.status, 'applied');
  assert.equal(db.prepare('SELECT aml_flag FROM invoices WHERE no=?').get(r.invoice_no).aml_flag, 'AML_ID_MISSING');
  const orig = db.prepare('SELECT usd_rate FROM stores WHERE id=?').get(store).usd_rate;
  db.prepare('UPDATE stores SET usd_rate=? WHERE id=?').run('abc', store);
  try {
    const r2 = (await push(seller, [op('scrap.buy', { w: 1, k: 21, price: 80000, received: true })])).results[0];
    assert.equal(r2.status, 'applied');
    assert.equal(db.prepare('SELECT aml_flag FROM invoices WHERE no=?').get(r2.invoice_no).aml_flag, 'THRESHOLD_INVALID');
  } finally {
    db.prepare('UPDATE stores SET usd_rate=? WHERE id=?').run(orig, store);
  }
});

test('التقرير الموجود يعرض الفاتورة الموسومة حتى دون زبون (وهي في نطاق الحد)', async () => {
  setAml(0);
  const it = await bigItem();
  const r = (await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0];
  const row = (await call('GET', '/reports/large', owner)).rows.find((x) => x.no === r.invoice_no);
  assert.ok(row, 'الفاتورة الموسومة ضمن تقرير العمليات الكبيرة');
  assert.equal(row.aml_flag, 'AML_ID_MISSING');
  assert.equal(row.over, true);
});

test('التفعيل والتعطيل للمالك فقط: البائع والمحاسب يُرفضان FORBIDDEN والإعداد لا يتغيّر', async () => {
  setAml(0);
  for (const tok of [seller, acct]) {
    const r = (await push(tok, [op('settings.set', { aml_enforce: true })])).results[0];
    assert.equal(r.status, 'rejected');
    assert.equal(r.code, 'FORBIDDEN');
  }
  assert.equal(db.prepare('SELECT aml_enforce FROM stores WHERE id=?').get(store).aml_enforce, 0);
  const denied = db.prepare("SELECT COUNT(*) AS n FROM audit WHERE store_id=? AND type='عملية مرفوضة' AND det LIKE 'settings.set · FORBIDDEN%'").get(store).n;
  assert.equal(denied, 2, 'كل محاولة مرفوضة مسجّلة');
});

test('المالك يفعّل ثم يعطّل، وكل تغيير يُسجَّل بالمستخدم والقيمة القديمة والجديدة', async () => {
  setAml(0);
  assert.equal((await push(owner, [op('settings.set', { aml_enforce: true })])).results[0].status, 'applied');
  assert.equal(db.prepare('SELECT aml_enforce FROM stores WHERE id=?').get(store).aml_enforce, 1);
  assert.equal((await push(owner, [op('settings.set', { aml_enforce: false })])).results[0].status, 'applied');
  assert.equal(db.prepare('SELECT aml_enforce FROM stores WHERE id=?').get(store).aml_enforce, 0);
  const rows = db.prepare("SELECT user,det FROM audit WHERE store_id=? AND type='تعديل إعدادات' AND det LIKE '%aml_enforce%' ORDER BY seq").all(store);
  assert.deepEqual(rows.map((r) => [r.user, r.det]), [['المالك', 'aml_enforce: 0 ← 1'], ['المالك', 'aml_enforce: 1 ← 0']]);
});

test('قيمة غير منطقية لـ aml_enforce تُرفض ولا تُكتب', async () => {
  setAml(0);
  const r = (await push(owner, [op('settings.set', { aml_enforce: 2 })])).results[0];
  assert.equal(r.code, 'INVALID');
  assert.equal(db.prepare('SELECT aml_enforce FROM stores WHERE id=?').get(store).aml_enforce, 0);
});

test('بعد التفعيل يعود السلوك القديم كاملاً: الرفض بـ AML_ID_REQUIRED وبلا وسم', async () => {
  setAml(1);
  const it = await bigItem();
  assert.equal((await push(seller, [op('sale', { item_id: it.id, pay: 'cash', received: true })])).results[0].code, 'AML_ID_REQUIRED');
  const it2 = await bigItem();
  const ok = (await push(seller, [op('sale', { item_id: it2.id, pay: 'cash', received: true, customer: { name: 'محمد', id_no: '1234567' } })])).results[0];
  assert.equal(ok.status, 'applied');
  assert.equal(db.prepare('SELECT aml_flag FROM invoices WHERE no=?').get(ok.invoice_no).aml_flag, null);
});

// ---- توصيف (M1.2.11 characterization): يثبّت السلوك الحالي دون حكم عليه
test('توصيف scrap.buy مع aml_enforce=1 فوق الحد: رُفض، لا صنف ولا فاتورة ولا قفزة في عدّاد الترقيم، وسجل «محاولة منع» فقط', async () => {
  setAml(1);
  // INV.2 (موافقة المالك الصريحة 2026-12-30، ق1): عدّاد الكسر لكل فرع وسنة في doc_counters بدل stores.seq
  const seqOf = () => db.prepare("SELECT COALESCE(MAX(n),0) AS n FROM doc_counters WHERE store_id=? AND branch_id='main' AND kind='KS'").get(store).n;
  const itemsN = () => db.prepare('SELECT COUNT(*) AS n FROM items WHERE store_id=?').get(store).n;
  const changesN = () => db.prepare('SELECT COUNT(*) AS n FROM changes WHERE store_id=?').get(store).n;
  const auditAll = () => db.prepare('SELECT type,det FROM audit WHERE store_id=? ORDER BY seq').all(store);
  const seq0 = seqOf(), inv0 = invCount(), items0 = itemsN(), chg0 = changesN(), aud0 = auditAll().length;
  const o = op('scrap.buy', { w: 100, k: 24, price: 100000, received: true }); // 10,000,000 د.ع ≥ 5,240,000
  const r = (await push(seller, [o])).results[0];
  // الاستجابة
  assert.equal(r.status, 'rejected');
  assert.equal(r.code, 'AML_ID_REQUIRED');
  assert.equal(r.invoice_no, undefined);
  // لا صنف كسر ولا فاتورة ولا سجل تغييرات
  assert.equal(itemsN(), items0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM items WHERE id=?').get('ks-' + o.op_id).n, 0);
  assert.equal(invCount(), inv0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE id=?').get('inv-' + o.op_id).n, 0);
  assert.equal(changesN(), chg0);
  // العدّاد: docNo يزيد doc_counters قبل checkAml، لكن معاملة المعالج تتراجع فلا يبقى أثر ولا فجوة
  assert.equal(seqOf(), seq0);
  // التدقيق: سطر واحد فقط، من نوع «محاولة منع» (لأن AML_ID_REQUIRED ضمن COMPLIANCE)، ولا «تنبيه امتثال» ولا «شراء كسر»
  const added = auditAll().slice(aud0);
  assert.equal(added.length, 1);
  assert.equal(added[0].type, 'محاولة منع');
  assert.ok(added[0].det.startsWith('scrap.buy · AML_ID_REQUIRED: '));
  // CURRENT BEHAVIOR — possible bug (غير مؤكَّد، قد يكون مقصوداً كـ idempotency): الرفض نفسه يُخزَّن في ops، فعملية مرفوضة
  // لا يمكن إعادة محاولتها بنفس op_id حتى بعد تعطيل القاعدة؛ يلزم op_id جديد. لا يُصلَح هنا.
  // النتيجة مخزَّنة في ops: إعادة إرسال العملية نفسها تعيد الرفض نفسه (duplicate) ولو أصبح الإعداد معطّلاً
  setAml(0);
  const again = (await push(seller, [o])).results[0];
  assert.equal(again.status, 'rejected');
  assert.equal(again.code, 'AML_ID_REQUIRED');
  assert.equal(again.duplicate, true);
  assert.equal(seqOf(), seq0);
  assert.equal(invCount(), inv0);
  // الرقم التالي المقبول يلي مباشرة آخر رقم دون فجوة
  setAml(1);
  const ok = (await push(seller, [op('scrap.buy', { w: 100, k: 24, price: 100000, received: true, customer: { name: 'محمد', id_no: '1234567' } })])).results[0];
  assert.equal(ok.status, 'applied');
  assert.equal(seqOf(), seq0 + 1);
  assert.equal(ok.invoice_no, 'KS-1-' + db.prepare("SELECT year FROM doc_counters WHERE store_id=? AND branch_id='main' AND kind='KS'").get(store).year + '-' + String(seq0 + 1).padStart(5, '0'));
  assert.equal(db.prepare('SELECT aml_flag FROM invoices WHERE no=?').get(ok.invoice_no).aml_flag, null);
});

// ---- الدالة النقية: العقد نفسه دون قاعدة بيانات
test('checkAml OFF لا يرفض أبداً لأي إجمالي غير منتهٍ أو حد أو سعر تالف', () => {
  const thrs = [
    { amlUsd: NaN, usdRate: 1310 }, { amlUsd: 4000, usdRate: NaN }, { amlUsd: 0, usdRate: 1310 }, { amlUsd: 4000, usdRate: -1310 },
    { amlUsd: -4000, usdRate: -1310 }, { amlUsd: 'abc', usdRate: 1310 }, { amlUsd: Infinity, usdRate: 1310 }, { amlUsd: null, usdRate: null },
  ];
  for (const thr of thrs)
    for (const total of [NaN, Infinity, -Infinity, 'abc', undefined, 0, 5240000, 1e12])
      for (const c of [undefined, null, {}, { name: 'محمد' }, { id_no: '1234567' }, { name: 'محمد', id_no: '1234567' }])
        assert.doesNotThrow(() => E.checkAml(total, { ...thr, enforce: false }, c), `thr=${String(thr.amlUsd)}/${String(thr.usdRate)} total=${String(total)}`);
});

test('checkAml OFF: الوسم يُعاد فقط عند بلوغ الحد أو تعذّر التحقق، ولا وسم مع الهوية الكاملة', () => {
  const thr = { amlUsd: 4000, usdRate: 1310, enforce: false }; // الحد 5,240,000
  assert.deepEqual(E.checkAml(5239999, thr, undefined), { flagged: false, reason: null });
  assert.deepEqual(E.checkAml(5240000, thr, undefined), { flagged: true, reason: 'AML_ID_MISSING' });
  assert.deepEqual(E.checkAml(5240000, thr, { name: 'محمد' }), { flagged: true, reason: 'AML_ID_MISSING' }, 'الاسم وحده لا يكفي');
  assert.deepEqual(E.checkAml(5240000, thr, { id_no: '1' }), { flagged: true, reason: 'AML_ID_MISSING' }, 'الهوية وحدها لا تكفي');
  assert.deepEqual(E.checkAml(5240000, thr, { name: 'محمد', id_no: '1234567' }), { flagged: false, reason: null });
  assert.deepEqual(E.checkAml(NaN, thr, undefined), { flagged: true, reason: 'TOTAL_INVALID' });
  assert.deepEqual(E.checkAml(NaN, thr, { name: 'محمد', id_no: '1234567' }), { flagged: false, reason: null });
  assert.deepEqual(E.checkAml(5240000, { ...thr, amlUsd: NaN }, undefined), { flagged: true, reason: 'THRESHOLD_INVALID' });
});

test('checkAml: إلا false الصريحة تبقى القاعدة مفعّلة (فشل مغلق)', () => {
  for (const enforce of [undefined, null, 0, 1, 'false'])
    assert.throws(() => E.checkAml(5240000, { amlUsd: 4000, usdRate: 1310, enforce }, undefined), (e) => e.code === 'AML_ID_REQUIRED', `enforce=${String(enforce)}`);
  assert.throws(() => E.checkAml(NaN, { amlUsd: 4000, usdRate: 1310, enforce: true }, undefined), (e) => e.code === 'TOTAL_INVALID');
});
