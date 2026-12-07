'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open, SCHEMA, EXTRA } = require('./db');
const { createApp, totp } = require('./server');
const A = require('./analytics');
const routes = require('./routes');

let srv, base, db, owner, seller, acct, store, adir;
const id = () => crypto.randomUUID();
// DIAG: surface err.cause (e.g. ECONNRESET, UND_ERR_SOCKET) that "fetch failed" hides
const dfetch = async (...a) => { try { return await fetch(...a); } catch (err) { const c = err && err.cause; throw new Error((err && err.message) + ' | cause: ' + ((c && c.code) || '') + ' ' + ((c && c.message) || String(c)), { cause: err }); } };
const call = async (method, p, token, body, headers = {}) => {
  const r = await dfetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get('content-type') || '';
  return { s: r.status, ...(ct.includes('json') ? await r.json() : { html: await r.text() }) };
};
const push = (tok, ops) => call('POST', '/sync/push', tok, { device: 'd1', ops });
const op = (type, payload, t) => ({ op_id: id(), type, payload, t: t || Date.now() });
const one = async (tok, type, payload, t) => (await push(tok, [op(type, payload, t)])).results[0];
const login = async (name, password) => (await call('POST', '/auth/login', null, { store_id: store, name, password })).token;
const addItem = async (extra = {}, tok = seller) => { const it = { id: id(), name: 'خاتم', w: 5, k: 21, origin: 'عراقي محلي', stamped: true, ...extra }; const r = await one(tok, 'item.add', { item: it }); assert.equal(r.status, 'applied', JSON.stringify(r)); return it; };
const sell = (tok, ids, extra = {}) => one(tok, 'sale', { item_ids: [].concat(ids), pay: 'cash', received: true, ...extra });

before(async () => {
  db = open(':memory:'); adir = path.join(os.tmpdir(), 'dh-arch-' + id());
  srv = http.createServer(createApp(db, { archiveDir: adir })); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  store = (await call('POST', '/auth/register', null, { store_name: 'متجر المرحلة٢', name: 'المالك', password: 'owner-pass-1' })).store_id;
  owner = await login('المالك', 'owner-pass-1');
  await call('POST', '/users', owner, { name: 'علي', role: 'seller', password: 'seller-pass-1' });
  await call('POST', '/users', owner, { name: 'سارة', role: 'accountant', password: 'acct-pass-12' });
  seller = await login('علي', 'seller-pass-1'); acct = await login('سارة', 'acct-pass-12');
  await push(owner, [op('price.set', { prices: { 18: 81000, 21: 94500, 24: 108000, 22: 99000 } }), op('wage.set', { origin: 'عراقي محلي', k: 21, fee: 15000 }), op('wage.set', { origin: 'إماراتي', k: 21, fee: 35000 })]);
});
after(() => srv.close());

test('الزبائن وواتساب: إضافة، تحقق الرقم، طابور رسائل جاهز للمدير، منع التكرار', async () => {
  const cid = id();
  assert.equal((await one(seller, 'customer.set', { id: cid, name: 'أحمد', phone: '+964 770 123 4567', notes: 'يفضل إماراتي' })).status, 'applied');
  assert.equal((await one(seller, 'customer.set', { id: id(), name: 'x', phone: '12' })).code, 'INVALID');
  assert.equal((await one(seller, 'customer.set', { id: id(), name: '' })).code, 'INVALID');
  const st = await call('GET', '/state', owner), c = st.customers.find((x) => x.id === cid);
  assert.equal(c.phone, '9647701234567'); assert.ok(c.token && c.token.length === 32);
  assert.equal((await call('GET', '/state', seller)).customers.find((x) => x.id === cid).token, undefined);
  // طابور واتساب: يجهّزه أي مستخدم ويفتحه المدير
  const q = op('wa.queue', { id: id(), cust_id: cid, phone: '9647701234567', text: 'السلام عليكم أحمد، تذكير بأمانتكم', kind: 'amanat_due', ref: 'am:x:due' });
  assert.equal((await push(seller, [q])).results[0].status, 'applied');
  assert.equal((await one(seller, 'wa.queue', { id: id(), phone: '9647701234567', text: 'مكرر', kind: 'amanat_due', ref: 'am:x:due' })).note, 'exists');
  assert.equal((await one(seller, 'wa.queue', { id: id(), phone: '9647701234567', text: 'x', kind: 'zzz' })).code, 'INVALID');
  const wa = (await call('GET', '/state', owner)).wa; assert.equal(wa.length, 1); assert.equal(wa[0].status, 'pending');
  assert.equal((await call('GET', '/state', seller)).wa.length, 0, 'seller does not see the manager queue');
  assert.equal((await one(seller, 'wa.mark', { id: wa[0].id, status: 'sent' })).code, 'FORBIDDEN');
  assert.equal((await one(owner, 'wa.mark', { id: wa[0].id, status: 'opened' })).status, 'applied');
  assert.equal((await call('GET', '/state', owner)).wa[0].status, 'opened');
  const prof = await call('GET', '/customers/profile?id=' + cid, seller); assert.equal(prof.customer.name, 'أحمد');
});

test('الإعدادات الموسّعة: رقم واتساب المدير، مفتاح الدولة، العملة، المثقال، القوالب، حدود التنبيه', async () => {
  assert.equal((await one(seller, 'settings.set', { currency: 'x' })).code, 'FORBIDDEN');
  assert.equal((await one(owner, 'settings.set', { manager_wa: '12' })).code, 'INVALID');
  assert.equal((await one(owner, 'settings.set', { tpl: '[1' })).code, 'INVALID');
  assert.equal((await one(owner, 'settings.set', { mithqal_g: 0.5 })).code, 'INVALID');
  assert.equal((await one(owner, 'settings.set', { manager_wa: '0770 999 8877'.replace(/\D/g, ''), dial_code: '+964', currency: 'د.ع', tpl: JSON.stringify({ amanat_due: 'مرحباً {الاسم}' }), waste_max_pct: 2.5, po_tol_pct: 1, lead_days: 5, conc_pct: 60 })).status, 'applied');
  const s = (await call('GET', '/state', owner)).store;
  assert.equal(s.manager_wa, '07709998877'); assert.equal(s.dial_code, '964'); assert.equal(JSON.parse(s.tpl).amanat_due, 'مرحباً {الاسم}'); assert.equal(s.waste_max_pct, 2.5);
  // المثقال القابل للضبط يغيّر حساب المصنعية
  const it = await addItem({ w: 10, k: 21 }); await one(owner, 'settings.set', { mithqal_g: 4 });
  const r = await sell(seller, it.id); assert.equal(r.lines[0].wage, Math.round(15000 * 10 / 4));
  await one(owner, 'settings.set', { mithqal_g: 5 });
});

test('الفروع: بائع كل فرع يرى ويبيع فرعه فقط، والنقل بين الفروع للمالك', async () => {
  assert.equal((await one(owner, 'branch.set', { id: 'basra', name: 'فرع البصرة' })).status, 'applied');
  assert.equal((await one(owner, 'branch.set', { id: 'main', name: 'x', active: false })).code, 'INVALID');
  assert.equal((await one(seller, 'branch.set', { id: 'z1', name: 'x' })).code, 'FORBIDDEN');
  const u = await call('POST', '/users', owner, { name: 'بصري', role: 'seller', password: 'basra-pass-1', branch_id: 'basra' }); assert.ok(u.id);
  const bs = await login('بصري', 'basra-pass-1');
  const mainItem = await addItem({ name: 'قلادة' }), bItem = await addItem({ name: 'سوار' }, bs);
  assert.equal((await call('GET', '/state', bs)).items.some((i) => i.id === mainItem.id), false);
  assert.equal((await call('GET', '/state', bs)).items.some((i) => i.id === bItem.id), true);
  assert.equal((await sell(bs, mainItem.id)).code, 'WRONG_BRANCH');
  assert.equal((await one(seller, 'item.transfer', { item_id: mainItem.id, to: 'basra' })).code, 'FORBIDDEN');
  assert.equal((await one(owner, 'item.transfer', { item_id: mainItem.id, to: 'basra' })).status, 'applied');
  assert.equal((await sell(bs, mainItem.id)).status, 'applied');
  const a = await addItem({}, owner), b = await addItem({}, bs);
  assert.equal((await sell(owner, [a.id, b.id])).code, 'MIXED_BRANCH');
  assert.ok((await call('GET', '/state', owner)).items.some((i) => i.branch === 'basra'), 'owner sees all branches');
  const inv = (await call('GET', '/invoices', owner)).rows; assert.ok(inv.some((r) => r.branch_id === 'basra'));
});

test('الورشة: أمر شغل، منع بيع القطع المرسلة، هدر، توزيع التكلفة، تأخير، إخفاء التكلفة عن البائع', async () => {
  assert.equal((await one(owner, 'workshop.set', { id: 'ws-najaf-1', name: 'ورشة النجف', phone: '07701112233' })).status, 'applied');
  const sent = await addItem({ w: 10, k: 21, name: 'كسر قديم' });
  const bad = await one(owner, 'workorder.create', { id: id(), workshop_id: 'nope', due: '2026-12-01', w_expected: 9, item_ids: [sent.id] }); assert.equal(bad.code, 'NOT_FOUND');
  const oid = id(), c = await one(owner, 'workorder.create', { id: oid, workshop_id: 'ws-najaf-1', due: '2020-01-01', w_expected: 9.5, item_ids: [sent.id], descr: 'سلسلتان' });
  assert.equal(c.status, 'applied'); assert.match(c.order_no, /^W-/);
  assert.equal((await sell(seller, sent.id)).code, 'ITEM_UNAVAILABLE');
  assert.equal((await one(owner, 'workorder.status', { id: oid, status: 'ready' })).status, 'applied');
  const mk = (w, name) => ({ id: id(), name, w, k: 21, origin: 'عراقي محلي', stamped: true });
  assert.equal((await one(owner, 'workorder.receive', { id: oid, items: [{ ...mk(9, 'x'), k: 18 }], fee: 100000 })).code, 'INVALID');
  assert.equal((await one(owner, 'workorder.receive', { id: oid, items: [mk(11, 'كبير')], fee: 0 })).code, 'OUTPUT_EXCEEDS_INPUT');
  const items = [mk(6, 'سلسلة ١'), mk(3, 'سلسلة ٢')], r = await one(owner, 'workorder.receive', { id: oid, items, fee: 90000, note: 'تم' });
  assert.equal(r.status, 'applied'); assert.equal(r.loss_g, 1); assert.equal(r.loss_pct, 10); assert.equal(r.warning, true); assert.ok(r.late_days > 1000);
  assert.equal((await one(owner, 'workorder.receive', { id: oid, items: [mk(1, 'y')] })).code, 'NOT_FOUND', 'cannot receive twice');
  const st = await call('GET', '/state', owner), a = st.items.find((i) => i.id === items[0].id), b = st.items.find((i) => i.id === items[1].id);
  // التكلفة الكلية = (10غ × 94500) + أجرة 90000 + وسم 2000×2، موزعة بنسبة الوزن
  assert.equal(a.cost.total + b.cost.total, 10 * 94500 + 90000 + 4000, 'allocated cost equals total');
  assert.equal(a.cost.workshop, 60000); assert.equal(a.cost.loss, Math.round(1 * 94500 * 6 / 9)); assert.ok(a.cost.total > b.cost.total);
  assert.equal(st.items.some((i) => i.id === sent.id), false, 'consumed item leaves inventory');
  assert.equal((await call('GET', '/state', seller)).items.find((i) => i.id === items[0].id).cost, undefined, 'seller cannot see cost');
  // الهامش: التكلفة تُحفظ في سطر الفاتورة للمالك وتُحجب عن البائع
  const sres = await sell(seller, items[0].id); assert.equal(sres.status, 'applied'); assert.equal(sres.lines[0].cost, undefined);
  const ownerInv = (await call('GET', '/invoices', owner)).rows.find((x) => x.no === sres.invoice_no), sellerInv = (await call('GET', '/invoices', seller)).rows.find((x) => x.no === sres.invoice_no);
  assert.equal(ownerInv.lines[0].cost, a.cost.total); assert.equal(sellerInv.lines[0].cost, undefined);
  assert.ok((await call('GET', '/audit?type=' + encodeURIComponent('هدر مرتفع'), owner)).rows.length >= 1);
  const ov = await call('GET', '/ops/overview', owner), ev = ov.eval.workshops.find((w) => w.id === 'ws-najaf-1');
  assert.equal(ev.avg_loss_pct, 10); assert.equal(ev.alert, true); assert.equal(ev.late_pct, 100);
  assert.equal((await call('GET', '/ops/overview', seller)).s, 403);
  assert.ok(ov.workshops.find((w) => w.id === 'ws-najaf-1').token);
});

test('الموردون والمشتريات: أمر شراء بالدولار، استلام جزئي، فرق وزن يتطلب تأكيداً، تكلفة هبوط، كشف حساب', async () => {
  assert.equal((await one(owner, 'supplier.set', { id: 'sp-dubai-1', name: 'مورد دبي', phone: '97150123456' })).status, 'applied');
  const poid = id(), lines = [{ w: 100, k: 21, origin: 'إماراتي', price: 70 }, { w: 50, k: 24, origin: 'إماراتي', price: 80 }];
  assert.equal((await one(owner, 'po.create', { id: poid, supplier_id: 'sp-dubai-1', currency: 'USD', lines, due: '2026-12-01' })).code, 'INVALID', 'fx required');
  const c = await one(owner, 'po.create', { id: poid, supplier_id: 'sp-dubai-1', currency: 'USD', fx_rate: 1310, lines, shipping: 150000, fees: 50000, due: '2020-01-01' });
  assert.equal(c.status, 'applied'); assert.match(c.po_no, /^P-/);
  const piece = (w, line, stamped = true) => ({ id: id(), name: 'قطعة', w, k: lines[line].k, origin: 'إماراتي', stamped, line });
  assert.equal((await one(owner, 'po.receive', { po_id: poid, items: [{ ...piece(10, 0), k: 18 }] })).code, 'INVALID');
  const r1 = await one(owner, 'po.receive', { po_id: poid, items: [piece(60, 0), piece(38, 0, false)] }); // استلام جزئي (98غ من 100غ)
  assert.equal(r1.status, 'applied'); assert.equal(r1.closed, false);
  // إغلاق مع نقص: بند 21 ناقص 2% وبند 24 ناقص 100% → يتطلب تأكيداً
  const rej = await one(owner, 'po.receive', { po_id: poid, close: true, items: [piece(1, 0)] }); assert.equal(rej.code, 'VARIANCE_UNCONFIRMED');
  assert.equal((await one(seller, 'po.receive', { po_id: poid, close: true, items: [piece(1, 0)] })).code, 'FORBIDDEN');
  const fin = await one(owner, 'po.receive', { po_id: poid, close: true, confirm: true, note: 'المورد أقرّ بالنقص', items: [piece(48, 1), piece(1, 0)] });
  assert.equal(fin.status, 'applied'); assert.equal(fin.closed, true); assert.ok(fin.variance.length >= 1);
  const st = await call('GET', '/state', owner), landed = st.items.filter((i) => i.cost && i.cost.src === 'po');
  assert.equal(landed.length, 4);
  const first = landed.find((i) => i.w === 60); assert.equal(first.cost.metal, Math.round(60 * 70 * 1310)); assert.equal(first.cost.extra, Math.round(200000 * 60 / 150)); assert.equal(first.cost.total, first.cost.metal + first.cost.extra);
  assert.equal((await one(owner, 'po.receive', { po_id: poid, items: [piece(1, 0)] })).code, 'NOT_FOUND', 'closed PO');
  assert.equal((await one(owner, 'supplier.pay', { id: id(), supplier_id: 'sp-dubai-1', amount: 1000000 })).status, 'applied');
  const ev = (await call('GET', '/ops/overview', acct)).eval.suppliers.find((s) => s.id === 'sp-dubai-1');
  assert.ok(ev.payable > 1000000 && ev.paid === 1000000 && ev.balance === ev.payable - 1000000);
  assert.ok(ev.shortage_pct > 0); assert.ok(ev.unstamped_pct > 0); assert.equal(ev.late_pct, 100); assert.ok(ev.eff_cost_g > 0);
  assert.ok(ev.alerts.length >= 1, 'deterioration alerts');
  assert.ok((await call('GET', '/audit?type=' + encodeURIComponent('فرق وزن مورد'), owner)).rows.length >= 1);
});

test('التنبؤ: هولت واتجاه ودقة وموسمية', () => {
  const lin = A.forecastSeries([10, 12, 14, 16, 18, 20, 22]); assert.ok(lin.f >= 22 && lin.f <= 26, 'trend continues: ' + lin.f); assert.ok(lin.acc >= 80);
  assert.equal(A.forecastSeries([5, 6]).method, 'mean');
  const pat = [10, 12, 30, 12, 10, 8, 20, 25, 12, 10, 9, 11], seas = A.forecastSeries([...pat, ...pat, ...pat].slice(0, 26)); // الشهر التالي = الموضع 2 (30)
  assert.equal(seas.method, 'holt-seasonal'); assert.ok(seas.f > 20, 'seasonal peak predicted: ' + seas.f);
  assert.ok(A.occasions('2026-07').includes('موسم الأعراس')); assert.ok(A.occasions('2026-03').includes('رمضان')); assert.ok(A.occasions('2026-12').includes('رأس السنة'));
});

// ---- بيانات تاريخية اصطناعية للتحليلات
const addInv = (no, t, type, lines, extra = {}) => db.prepare('INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received,cust_id,branch_id,ex_ref) VALUES(?,?,?,?,?,?,?,?,?,1,?,?,?)')
  .run('inv-' + no, store, no, type, t, extra.by || 'علي', JSON.stringify(lines), lines.reduce((a, l) => a + l.total, 0), 'cash', extra.cust || null, extra.branch || 'main', extra.ex || null);
const L = (origin, k, w, total, extra = {}) => ({ item: { name: 'ق', w, k, origin }, gp: 94500, metal: Math.round(w * 94500), wage: total - Math.round(w * 94500) - 2000, stamp: 2000, total, ...extra });

test('التحليلات: دوران، أعمار، تغطية، هوامش، موسمية، تركّز، شذوذ، توصيات، تقرير أسبوعي', async () => {
  const now = Date.now(), DAY = 864e5, cid = id();
  await one(owner, 'customer.set', { id: cid, name: 'زبون وفي', phone: '9647700000001' });
  // مبيعات 14 شهراً: إماراتي 21 مرتفع وبوتيرة موسمية
  for (let m = 14; m >= 1; m--) for (let i = 0; i < 3; i++) addInv(`H${m}-${i}`, now - m * 30 * DAY - i * DAY, 'sale', [L('إماراتي', 21, 5 + (m % 3), 600000 + m * 10000, { cost: 520000 })], { cust: cid });
  for (let d = 1; d <= 10; d++) addInv(`R${d}`, now - d * DAY, 'sale', [L('إماراتي', 21, 20, 2500000, { cost: 2000000 })], { cust: cid });
  addInv('ODD1', now - 2 * DAY, 'sale', [L('عراقي محلي', 21, 5, 800000, { wage_override: true, fee: 100 })], { by: 'نبيل' });
  // مخزون: صنف ميت قديم + صنف قليل التغطية
  db.prepare("UPDATE items SET status='مباع' WHERE store_id=? AND origin='إماراتي' AND status='جديد'").run(store); // تنظيف مخزون الاختبارات السابقة
  const dead = await addItem({ name: 'ميت', w: 8, k: 21, origin: 'تركي' }); db.prepare('UPDATE items SET added_at=? WHERE id=?').run(now - 300 * DAY, dead.id);
  await addItem({ name: 'قليل', w: 4, k: 21, origin: 'إماراتي' });
  const an = await call('GET', '/analytics', owner); assert.equal(an.s, 200);
  const em = an.turnover.find((t) => t.cat === 'إماراتي|21'); assert.ok(em.sold_g >= 200); assert.equal(em.level, 'red'); assert.ok(em.cover_days < 7);
  assert.equal(an.turnover.find((t) => t.cat === 'تركي|21').level, 'yellow', 'unsold stock flagged');
  assert.ok(an.aging[4].count >= 1 && an.dead.some((d) => d.name === 'ميت') && an.dead_value > 0);
  const mg = an.margins.find((m) => m.origin === 'إماراتي'); assert.ok(mg.net_g > 0 && mg.margin_pct > 0); assert.equal(mg.est, false);
  assert.ok(an.monthly.length >= 12 && an.monthly.every((m) => Array.isArray(m.occ))); assert.ok(an.yoy.length >= 1); assert.match(an.season_tip, /اشترِ/);
  const f = an.forecast.find((x) => x.cat === 'إماراتي|21'); assert.ok(f.f > 0 && f.n >= 12 && f.hi >= f.f);
  const ro = an.reorder.find((x) => x.cat === 'إماراتي|21'); assert.equal(ro.trigger, true); assert.ok(ro.suggest_qty_g > 0 && ro.critical);
  assert.ok(an.concentration.alerts.length >= 1, 'single-origin sales concentration'); assert.ok(an.concentration.customers[0].name === 'زبون وفي');
  assert.ok(an.anomalies.some((a) => a.type === 'fraud' && /أجرة/.test(a.title)), 'override anomaly');
  assert.ok(an.recs.length >= 1); assert.ok(an.baseline.find((b) => b.cat === 'إماراتي|21').daily_g > 0);
  assert.match(an.weekly.text, /اشترِ الآن/); assert.match(an.weekly.text, /السيولة/);
  // تغذية راجعة تغيّر ترتيب التوصيات
  const top = an.recs[0].cat; for (let i = 0; i < 4; i++) await one(owner, 'rec.feedback', { cat: top, accepted: false });
  const an2 = await call('GET', '/analytics', owner); assert.ok(an2.recs.find((r) => r.cat === top).score < an.recs[0].score, 'rejections lower score');
  // الزبائن: التفضيل ومطابقة القطع
  const stats = (await call('GET', '/customers/stats', seller)).stats[cid]; assert.equal(stats.pref_origin, 'إماراتي'); assert.equal(stats.pref_k, 21);
  const match = await call('GET', '/customers/match?item_id=' + (await addItem({ origin: 'إماراتي', k: 21, name: 'جديد' })).id, seller); assert.ok(match.count >= 1 && match.customers[0].phone === '9647700000001');
  assert.equal((await call('GET', '/analytics', seller)).s, 403); assert.equal((await call('GET', '/analytics', acct)).s, 200);
});

test('المساعد الذكي: أسئلة عربية عن المبيعات والمخزون والأمانات', async () => {
  const q = async (s) => (await call('POST', '/assistant', owner, { q: s })).text;
  assert.match(await q('كم بعت من الإماراتي هذا الشهر؟'), /بعت [\d.]+ غرام/);
  assert.match(await q('كم يكفي مخزون عيار 21؟'), /يكفي|بلا مبيعات/);
  assert.match(await q('ما هو المخزون من التركي؟'), /المخزون/);
  assert.match(await q('كم أمانة مفتوحة؟'), /أمانة مفتوحة/);
  assert.match(await q('ما سعر عيار 21؟'), /عيار 21: 94,500/);
  assert.match(await q('ما هامش الربح؟'), /صافي/);
  assert.match(await q('كم عدد الفواتير اليوم'), /فاتورة/);
  assert.match(await q('بلا معنى xyz'), /لم أفهم/);
  assert.equal((await call('POST', '/assistant', seller, { q: 'x' })).s, 403);
});

test('الامتثال: سجل العمليات الكبيرة، قالب GoAML ووسم حالته، أرشفة شهرية بكشف العبث', async () => {
  await one(owner, 'settings.set', { aml_usd: 4000, usd_rate: 1310 });
  const big = await addItem({ w: 100, k: 24, name: 'سبيكة' });
  const r = await sell(owner, big.id, { customer: { name: 'خالد', id_no: '99887766' } }); assert.equal(r.status, 'applied');
  const lg = await call('GET', '/reports/large', owner); const row = lg.rows.find((x) => x.no === r.invoice_no); assert.ok(row && row.over && row.customer.id_no === '99887766');
  const ex = await call('GET', '/goaml/export?no=' + r.invoice_no, acct); assert.equal(ex.party.id_number, '99887766'); assert.equal(ex.transaction.reference, r.invoice_no); assert.match(ex.note, /ليس ملف XML/);
  assert.equal((await one(owner, 'goaml.mark', { invoice_no: r.invoice_no, status: 'reported', ref: 'GA-1' })).status, 'applied');
  assert.equal((await one(owner, 'goaml.mark', { invoice_no: 'S-NOPE', status: 'reported' })).code, 'NOT_FOUND');
  assert.equal((await call('GET', '/reports/large', owner)).rows.find((x) => x.no === r.invoice_no).goaml.status, 'reported');
  const made = routes.archiveMonths(db, adir); assert.ok(made.length >= 1);
  const list = (await call('GET', '/archive/list', owner)).rows; assert.ok(list.length >= 1 && list.every((x) => x.intact));
  const m = list[0].month, got = await call('GET', '/archive/get?m=' + m, owner); assert.ok(got.intact && got.data.invoices.length > 0);
  fs.appendFileSync(path.join(adir, store, m + '.json'), ' '); assert.equal((await call('GET', '/archive/list', owner)).rows.find((x) => x.month === m).intact, false, 'tamper detected');
  assert.equal((await call('GET', '/archive/get?m=../../etc', owner)).s, 400);
});

test('مفاتيح API وAPI المفتوح v1 وSandbox وإشعار POS والتحقق من الدفع', async () => {
  const k = await call('POST', '/apikeys', owner, { name: 'محاسبة', scopes: 'read,pos' }); assert.match(k.key, /^dhs_live_/);
  const H = { 'x-api-key': k.key };
  assert.equal((await call('GET', '/api/v1/prices', null, null, { 'x-api-key': 'bad' })).s, 401);
  const pr = await call('GET', '/api/v1/prices', null, null, H); assert.equal(pr.prices[21].price, 94500);
  const inv = await call('GET', '/api/v1/inventory', null, null, H); assert.ok(inv.items.length > 0 && inv.items.every((i) => i.cost === undefined));
  const sl = await call('GET', '/api/v1/sales', null, null, H); assert.ok(sl.sales.length > 0 && sl.sales.every((s) => s.lines.every((l) => l.cost === undefined)));
  assert.equal((await call('GET', '/api/v1/reports/daily', null, null, H)).s, 200);
  assert.equal((await call('GET', '/api/v1/openapi.json')).openapi, '3.0.3');
  const sb = await call('POST', '/apikeys', owner, { name: 'تجريب', sandbox: true }); assert.match(sb.key, /^dhs_test_/);
  assert.equal((await call('GET', '/api/v1/sales', null, null, { 'x-api-key': sb.key })).sandbox, true);
  assert.equal((await call('POST', '/pos/webhook', null, { tx_id: 'T1', amount: 1 }, { 'x-api-key': sb.key })).s, 403);
  assert.equal((await call('POST', '/apikeys', seller, { name: 'x' })).s, 403);
  // التحقق من POS: لا يمنع البيع لكنه يسجّل «قبض غير مؤكد» إذا لم يصل إشعار المزوّد
  await one(owner, 'settings.set', { pos_verify: 1 });
  const a = await addItem({ w: 2, k: 21 }), b = await addItem({ w: 2, k: 21 });
  const before = (await call('GET', '/audit?type=' + encodeURIComponent('قبض غير مؤكد'), owner)).rows.length;
  const s1 = await sell(seller, a.id, { pay: 'card', card_no: 'TX-NOPE' }); assert.equal(s1.status, 'applied'); assert.equal(s1.pos_verified, false);
  assert.equal((await call('GET', '/audit?type=' + encodeURIComponent('قبض غير مؤكد'), owner)).rows.length, before + 1);
  const exp = 2 * 94500 + 30000 + 2000; // وزن×سعر + مصنعية(15000×2/… ) تُحسب أدناه من الاستجابة الفعلية
  const probe = await sell(seller, b.id, { pay: 'card', card_no: 'TX-OK' }); assert.equal(probe.pos_verified, false);
  const w = await call('POST', '/pos/webhook', null, { tx_id: 'TX-OK', amount: probe.total }, H); assert.equal(w.matched_invoice, probe.invoice_no, 'late webhook matches invoice');
  const c = await addItem({ w: 2, k: 21 }), tot = Math.round(2 * 94500) + Math.round(15000 * 2 / 5) + 2000;
  await call('POST', '/pos/webhook', null, { tx_id: 'TX-PRE', amount: tot }, H);
  assert.equal((await sell(seller, c.id, { pay: 'card', card_no: 'TX-PRE' })).pos_verified, true, 'prior webhook verifies');
  await one(owner, 'settings.set', { pos_verify: 0 });
  assert.equal((await call('POST', '/apikeys/revoke', owner, { id: k.id })).ok, true);
  assert.equal((await call('GET', '/api/v1/prices', null, null, H)).s, 401);
});

test('بوابتا الزبون والورشة بروابط سرية، والعرض للزبائن', async () => {
  const cid = id(); await one(owner, 'customer.set', { id: cid, name: 'ليث', phone: '9647711111111' });
  const tok = (await call('GET', '/state', owner)).customers.find((c) => c.id === cid).token;
  const it = await addItem({ name: 'طقم ذهب', w: 12, k: 21 }); await one(owner, 'item.setpub', { item_id: it.id, pub: true });
  await one(seller, 'amanah.add', { customer: 'ليث', cust_id: cid, name: 'ساعة', w: 3, k: 18, reason: 'إصلاح', due: '2026-12-01' });
  const page = await call('GET', '/c/' + tok); assert.equal(page.s, 200); assert.ok(page.html.includes('ساعة') && page.html.includes('طقم ذهب') && page.html.includes('wa.me/07709998877')); assert.ok(!page.html.includes('cost'));
  assert.equal((await call('GET', '/c/' + '0'.repeat(32))).s, 404);
  assert.equal((await one(seller, 'item.setpub', { item_id: it.id, pub: false })).code, 'FORBIDDEN');
  const ws = (await call('GET', '/ops/overview', owner)).workshops[0], oid = id();
  await one(owner, 'workorder.create', { id: oid, workshop_id: ws.id, due: '2026-12-30', w_in: 20, k: 21, w_expected: 19 });
  const wp = await call('GET', '/w/' + ws.token); assert.equal(wp.s, 200); assert.ok(wp.html.includes('ورشة النجف')); assert.ok(!wp.html.includes('94500'));
  assert.equal((await call('POST', `/w/${ws.token}/status`, null, { id: oid, status: 'ready' })).ok, true);
  assert.equal((await call('GET', '/ops/overview', owner)).orders.find((o) => o.id === oid).status, 'ready');
  assert.equal((await call('POST', `/w/${'1'.repeat(32)}/status`, null, { id: oid, status: 'ready' })).s, 404);
});

test('ترحيل قاعدة قديمة جداً (بلا أي من أعمدة وجداول المراحل ٢-٤) دون فقد بيانات', () => {
  let old = SCHEMA.replace('9,14,18,21,22,24', '18,21,24').replace(",'مُسلَّمة'", '');
  for (const cols of Object.values(EXTRA)) for (const c of cols) old = old.replace(', ' + c, '');
  const f = path.join(os.tmpdir(), 'dh-old-' + id() + '.db'), { DatabaseSync } = require('node:sqlite'), raw = new DatabaseSync(f);
  raw.exec(old);
  raw.exec("INSERT INTO stores(id,name,created_at) VALUES('s1','قديم',1)");
  raw.exec("INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES('old-item-1','s1','خاتم',5,21,'عراقي محلي',1234)");
  raw.exec("INSERT INTO wages(store_id,origin,k,fee) VALUES('s1','عراقي محلي',21,0)");
  assert.throws(() => raw.exec('SELECT cost FROM items'), /no such column/);
  raw.close();
  const d = open(f);
  const it = d.prepare('SELECT * FROM items').get(); assert.equal(it.name, 'خاتم'); assert.equal(it.added_at, 1234); assert.equal(it.branch_id, 'main'); assert.equal(it.pub, 0);
  const s = d.prepare('SELECT * FROM stores').get(); assert.equal(s.mithqal_g, 5); assert.equal(s.dial_code, '964'); assert.equal(s.currency, 'د.ع'); assert.equal(s.scrap_pct, 93);
  assert.equal(d.prepare('SELECT name FROM branches').get().name, 'الفرع الرئيسي'); assert.equal(d.prepare('SELECT name FROM origins').get().name, 'عراقي محلي');
  d.exec("INSERT INTO items(id,store_id,name,w,k,origin,status,updated_at) VALUES('new-1','s1','x',1,22,'عراقي محلي','مُسلَّمة',1)");
  assert.equal(d.prepare('SELECT COUNT(*) c FROM items').get().c, 2);
});

test('التحقق الثنائي TOTP: مطابق لمتجه RFC 6238، يُطلب عند الدخول، ويُعاد ضبطه من المالك', async () => {
  assert.equal(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59000), '287082');
  const u = await call('POST', '/users', owner, { name: 'مدير2', role: 'seller', password: 'mfa-pass-1234' }), tk = await login('مدير2', 'mfa-pass-1234');
  const su = await call('POST', '/auth/totp/setup', tk, {}); assert.ok(su.secret && su.uri.startsWith('otpauth://totp/'));
  assert.equal((await call('POST', '/auth/totp/enable', tk, { code: '000000' })).s, 400);
  assert.equal((await call('POST', '/auth/totp/enable', tk, { code: totp(su.secret) })).ok, true);
  const L = (code) => call('POST', '/auth/login', null, { store_id: store, name: 'مدير2', password: 'mfa-pass-1234', code });
  const r1 = await L(); assert.equal(r1.s, 401); assert.equal(r1.error, 'TOTP_REQUIRED');
  assert.equal((await L('123456')).error, 'AUTH');
  const ok = await L(totp(su.secret)); assert.equal(ok.s, 200); assert.ok(ok.token);
  assert.equal((await call('GET', '/state', ok.token)).totp, true);
  assert.equal((await call('POST', '/auth/totp/disable', ok.token, { password: 'خطأ' })).s, 401);
  assert.equal((await call('POST', '/users/update', seller, { id: u.id, totp_reset: true })).s, 403);
  assert.equal((await call('POST', '/users/update', owner, { id: u.id, totp_reset: true })).ok, true);
  assert.equal((await call('POST', '/auth/login', null, { store_id: store, name: 'مدير2', password: 'mfa-pass-1234' })).s, 200, 'reset removes the second factor');
});

test('قوائم الورش والموردين لا تتعطل ببيانات تاريخية تالفة، والتحليلات لا تنهار', async () => {
  // فاتورة قديمة بأسطر ناقصة (بلا item) كانت تُسقط التحليلات وبالتالي كانت تُسقط قائمة الورش
  db.prepare("INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received) VALUES('inv-corrupt',?,'S-BAD','sale',?,'علي','[{\"bad\":1},null]',1000,'cash',1)").run(store, Date.now() - 864e5);
  const ov = await call('GET', '/ops/overview', owner); assert.equal(ov.s, 200); assert.ok(Array.isArray(ov.workshops) && ov.workshops.length >= 1); assert.equal(ov.eval_error, null);
  assert.equal((await call('GET', '/analytics', owner)).s, 200, 'analytics tolerates malformed history');
  const t0 = Date.now(); await call('GET', '/ops/overview', owner); assert.ok(Date.now() - t0 < 1500, 'overview is fast (no full analytics)');
  const res = await fetch(base + '/ops/overview', { headers: { authorization: 'Bearer ' + owner } }); assert.equal(res.headers.get('cache-control'), 'no-store');
  // ورشة جديدة تظهر في القائمة فوراً بعد المزامنة وفي أمر الشغل
  const wid = id(); assert.equal((await one(owner, 'workshop.set', { id: wid, name: 'ورشة جديدة', phone: '07705550000' })).status, 'applied');
  const ov2 = await call('GET', '/ops/overview', owner); assert.ok(ov2.workshops.some((w) => w.id === wid && w.active === true));
  assert.equal((await one(owner, 'workshop.set', { id: id(), name: 'x', phone: '12' })).code, 'INVALID', 'invalid phone is rejected with a clear reason');
});
