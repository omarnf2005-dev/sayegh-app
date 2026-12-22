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
  db = await open(':memory:'); adir = path.join(os.tmpdir(), 'dh-arch-' + id());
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
  const made = await routes.archiveMonths(db, adir); assert.ok(made.length >= 1);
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

test('ترحيل قاعدة قديمة جداً (بلا أي من أعمدة وجداول المراحل ٢-٤) دون فقد بيانات', async () => {
  let old = SCHEMA.replace('9,14,18,21,22,24', '18,21,24').replace(",'مُسلَّمة'", '');
  for (const cols of Object.values(EXTRA)) for (const c of cols) old = old.replace(', ' + c, '');
  const f = path.join(os.tmpdir(), 'dh-old-' + id() + '.db'), { DatabaseSync } = require('node:sqlite'), raw = new DatabaseSync(f);
  raw.exec(old);
  raw.exec("INSERT INTO stores(id,name,created_at) VALUES('s1','قديم',1)");
  raw.exec("INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES('old-item-1','s1','خاتم',5,21,'عراقي محلي',1234)");
  raw.exec("INSERT INTO wages(store_id,origin,k,fee) VALUES('s1','عراقي محلي',21,0)");
  assert.throws(() => raw.exec('SELECT cost FROM items'), /no such column/);
  raw.close();
  const d = await open(f);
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

// ===== توصيف عمليات ops (قبل M1.2.11-H1): تثبّت سلوك main الحالي حرفياً، بلا أي تغيير في الشيفرة الإنتاجية =====
// أدوات مشتركة: قراءة مباشرة من قاعدة المتجر (سجل التدقيق وتغذية التغييرات والصفوف)، وكل المعرّفات فريدة.
const cMax = () => db.prepare('SELECT COALESCE(MAX(cursor),0) c FROM changes WHERE store_id=?').get(store).c;
const feedOf = (since, entity) => db.prepare('SELECT cursor,entity,data FROM changes WHERE store_id=? AND cursor>? ORDER BY cursor').all(store, since)
  .map((r) => ({ cursor: r.cursor, entity: r.entity, data: JSON.parse(r.data) })).filter((r) => !entity || r.entity === entity);
const aMax = () => db.prepare('SELECT COALESCE(MAX(seq),0) s FROM audit WHERE store_id=?').get(store).s;
const aRows = (since) => db.prepare('SELECT seq,type,user,det FROM audit WHERE store_id=? AND seq>? ORDER BY seq').all(store, since);
const itemRow = (iid) => db.prepare('SELECT * FROM items WHERE id=?').get(iid);
// شكل لقطة القطعة في تغذية التغييرات (itemOut) كما يُبنى من صف القاعدة
const snapOf = (r) => ({ id: r.id, name: r.name, w: r.w, k: r.k, origin: r.origin, status: r.status, stamped: !!r.stamped, stamp_no: r.stamp_no, barcode: r.barcode, note: r.note, ver: r.ver,
  branch: r.branch_id || 'main', pub: !!r.pub, added_at: r.added_at || r.updated_at });
const lastSnap = (since, iid) => feedOf(since, 'item').filter((c) => c.data.id === iid).pop();
const chainIsSound = async () => { // السلسلة سليمة وعدّها يساوي عدد صفوف التدقيق في القاعدة
  const v = await call('GET', '/audit/verify', owner);
  assert.equal(v.ok, true); assert.equal(v.count, db.prepare('SELECT COUNT(*) n FROM audit WHERE store_id=?').get(store).n); return v.count;
};
const amanahOf = (extra = {}) => ({ customer: 'زبون توصيف', w: 2, k: 21, due: '2030-01-01', reason: 'فحص', ...extra });

test('توصيف item.stamp: يقصّ الرقم ويرفع ver ويكتب التغيير والتدقيق، والأخطاء لا تغيّر الصف', async () => {
  const it = await addItem({ stamped: false, name: 'خاتم للوسم', w: 4 });
  const row0 = itemRow(it.id); assert.equal(row0.stamped, 0); assert.equal(row0.stamp_no, null);
  const cur = cMax(), s0 = aMax(), t = Date.now() - 5000;
  const r = await one(seller, 'item.stamp', { item_id: it.id, stamp_no: '  S-123 ' }, t);
  assert.equal(r.status, 'applied');
  const row = itemRow(it.id);
  assert.equal(row.stamped, 1); assert.equal(row.stamp_no, 'S-123', 'trimmed'); assert.equal(row.ver, row0.ver + 1); assert.equal(row.updated_at, t);
  const pull = await call('GET', '/sync/pull?since=' + cur, owner), ch = pull.changes.filter((c) => c.entity === 'item' && c.data.id === it.id);
  assert.equal(ch.length, 1); assert.deepEqual(ch[0].data, snapOf(row)); assert.equal(ch[0].data.stamped, true); assert.equal(ch[0].data.stamp_no, 'S-123'); assert.equal(ch[0].data.ver, row0.ver + 1);
  const au = aRows(s0); assert.equal(au.length, 1); assert.equal(au[0].type, 'وسم قطعة'); assert.equal(au[0].user, 'علي'); assert.ok(au[0].det.startsWith('خاتم للوسم · وسمة') && au[0].det.includes('S-123')); // نص التدقيق يضمّن اسم القطعة ورقم الوسمة (انظر البلاغ: يُكتب الرقم كما أُرسل بلا قصّ)
  // الأخطاء: رقم ناقص أو فارغ، وقطعة مجهولة؛ لا تغيير في الصف ولا في تغذية القطعة
  const u = await addItem({ stamped: false, name: 'قطعة بلا وسم' }), uRow = itemRow(u.id), cur2 = cMax();
  for (const bad of [{}, { stamp_no: '' }, { stamp_no: '   ' }]) assert.equal((await one(seller, 'item.stamp', { item_id: u.id, ...bad })).code, 'INVALID');
  assert.equal((await one(seller, 'item.stamp', { item_id: 'no-such-item-char', stamp_no: 'X-1' })).code, 'NOT_FOUND');
  assert.deepEqual(itemRow(u.id), uRow); assert.equal(feedOf(cur2, 'item').filter((c) => c.data.id === u.id).length, 0);
  await chainIsSound();
});

test('توصيف اختيار الفرع (pickBranch): المالك يوجّه لفرع فعّال، وغيره يسقط إلى فرعه، والبائع يُتجاهَل', async () => {
  assert.equal((await one(owner, 'branch.set', { id: 'char-b1', name: 'فرع توصيف ١' })).status, 'applied');
  assert.equal((await one(owner, 'branch.set', { id: 'char-b2', name: 'فرع توصيف ٢' })).status, 'applied');
  assert.equal((await one(owner, 'branch.set', { id: 'char-b2', name: 'فرع توصيف ٢', active: false })).status, 'applied', 'now deactivated');
  try {
    const ownBranch = (await call('GET', '/state', owner)).branch; assert.equal(ownBranch, 'main');
    // amanah.add
    const a1 = (await one(owner, 'amanah.add', amanahOf({ branch: 'char-b1' }))); assert.equal(a1.status, 'applied'); assert.equal(itemRow(a1.item_id).branch_id, 'char-b1');
    const a2 = (await one(owner, 'amanah.add', amanahOf({ branch: 'char-no-such' }))); assert.equal(itemRow(a2.item_id).branch_id, ownBranch, 'unknown branch');
    const a3 = (await one(owner, 'amanah.add', amanahOf({ branch: 'char-b2' }))); assert.equal(itemRow(a3.item_id).branch_id, ownBranch, 'deactivated branch');
    const a4 = (await one(seller, 'amanah.add', amanahOf({ branch: 'char-b1' }))); assert.equal(a4.status, 'applied'); assert.equal(itemRow(a4.item_id).branch_id, 'main', 'seller ignored');
    const a5 = (await one(owner, 'amanah.add', amanahOf())); assert.equal(itemRow(a5.item_id).branch_id, ownBranch, 'no branch given');
    // scrap.buy: القطعة والفاتورة
    const inv = (n) => db.prepare('SELECT branch_id FROM invoices WHERE store_id=? AND no=?').get(store, n).branch_id;
    const k1 = await one(owner, 'scrap.buy', { w: 1, k: 21, price: 80000, received: true, branch: 'char-b1' }); assert.equal(k1.status, 'applied');
    assert.equal(itemRow(k1.item_id).branch_id, 'char-b1'); assert.equal(inv(k1.invoice_no), 'char-b1');
    const k2 = await one(owner, 'scrap.buy', { w: 1, k: 21, price: 80000, received: true, branch: 'char-no-such' }); assert.equal(itemRow(k2.item_id).branch_id, ownBranch); assert.equal(inv(k2.invoice_no), ownBranch);
    const k3 = await one(owner, 'scrap.buy', { w: 1, k: 21, price: 80000, received: true, branch: 'char-b2' }); assert.equal(itemRow(k3.item_id).branch_id, ownBranch); assert.equal(inv(k3.invoice_no), ownBranch);
    const k4 = await one(seller, 'scrap.buy', { w: 1, k: 21, price: 80000, received: true, branch: 'char-b1' }); assert.equal(itemRow(k4.item_id).branch_id, 'main'); assert.equal(inv(k4.invoice_no), 'main');
  } finally { await one(owner, 'branch.set', { id: 'char-b1', name: 'فرع توصيف ١', active: false }); }
});

test('توصيف ربط الزبون (cust_id): يُربط إن وُجد في المتجر نفسه، وإلا NULL (مجهول أو من متجر آخر)', async () => {
  const cid = id(); assert.equal((await one(seller, 'customer.set', { id: cid, name: 'زبون الربط', phone: '07701112223' })).status, 'applied');
  // زبون في متجر آخر
  const s2 = (await call('POST', '/auth/register', null, { store_name: 'متجر التوصيف الآخر', name: 'مالك٢', password: 'owner2-pass-1' })).store_id;
  const o2 = (await call('POST', '/auth/login', null, { store_id: s2, name: 'مالك٢', password: 'owner2-pass-1' })).token; assert.ok(o2);
  const foreign = id(); assert.equal((await one(o2, 'customer.set', { id: foreign, name: 'زبون غريب', phone: '07702223334' })).status, 'applied');
  const amC = (iid) => db.prepare('SELECT cust_id FROM amanat WHERE item_id=?').get(iid).cust_id;
  const invC = (n) => db.prepare('SELECT cust_id FROM invoices WHERE store_id=? AND no=?').get(store, n).cust_id;
  // amanah.add
  assert.equal(amC((await one(seller, 'amanah.add', amanahOf({ cust_id: cid }))).item_id), cid);
  assert.equal(amC((await one(seller, 'amanah.add', amanahOf({ cust_id: 'char-no-such-cust' }))).item_id), null);
  assert.equal(amC((await one(seller, 'amanah.add', amanahOf({ cust_id: foreign }))).item_id), null, 'other store');
  assert.equal(amC((await one(seller, 'amanah.add', amanahOf())).item_id), null);
  // sale
  const s = [await addItem(), await addItem(), await addItem(), await addItem()];
  assert.equal(invC((await sell(seller, s[0].id, { cust_id: cid })).invoice_no), cid);
  assert.equal(invC((await sell(seller, s[1].id, { cust_id: 'char-no-such-cust' })).invoice_no), null);
  assert.equal(invC((await sell(seller, s[2].id, { cust_id: foreign })).invoice_no), null, 'other store');
  assert.equal(invC((await sell(seller, s[3].id)).invoice_no), null);
  // scrap.buy
  const ks = (extra) => one(seller, 'scrap.buy', { w: 1, k: 21, price: 80000, received: true, ...extra });
  assert.equal(invC((await ks({ cust_id: cid })).invoice_no), cid);
  assert.equal(invC((await ks({ cust_id: 'char-no-such-cust' })).invoice_no), null);
  assert.equal(invC((await ks({ cust_id: foreign })).invoice_no), null, 'other store');
  assert.equal(invC((await ks({})).invoice_no), null);
  // الزبون الغريب لم يُمَسّ
  assert.equal(db.prepare('SELECT store_id FROM customers WHERE id=?').get(foreign).store_id, s2);
});

test('توصيف origin.set: الحارس NOT_FOUND قبل التحقق من القيمة، ثم INVALID، ثم التطبيق وتغذية التغييرات', async () => {
  const name = 'منشأ توصيف ٤';
  assert.equal((await one(owner, 'wage.set', { origin: name, k: 21, fee: 1000 })).status, 'applied'); // ينشئ المنشأ
  const unknown = 'منشأ غير موجود ٤';
  assert.equal((await one(owner, 'origin.set', { name: unknown, active: false })).code, 'NOT_FOUND');
  assert.equal((await one(owner, 'origin.set', { name: unknown, active: 'yes' })).code, 'NOT_FOUND', 'guard runs before validation');
  assert.equal((await one(owner, 'origin.set', { name: unknown })).code, 'NOT_FOUND');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM origins WHERE store_id=? AND name=?').get(store, unknown).n, 0, 'nothing created');
  for (const bad of ['yes', 1, null, undefined]) assert.equal((await one(owner, 'origin.set', { name, active: bad })).code, 'INVALID');
  assert.equal(db.prepare('SELECT active FROM origins WHERE store_id=? AND name=?').get(store, name).active, 1, 'unchanged');
  const cur = cMax(), s0 = aMax();
  assert.equal((await one(owner, 'origin.set', { name, active: false })).status, 'applied');
  assert.equal(db.prepare('SELECT active FROM origins WHERE store_id=? AND name=?').get(store, name).active, 0);
  assert.deepEqual(feedOf(cur, 'origin').map((c) => c.data), [{ name, active: false }]);
  assert.deepEqual(aRows(s0).map((r) => [r.type, r.det]), [['تعديل منشأ', name + ': تعطيل']]);
  assert.equal((await one(owner, 'origin.set', { name, active: true })).status, 'applied');
  assert.equal(db.prepare('SELECT active FROM origins WHERE store_id=? AND name=?').get(store, name).active, 1);
  assert.deepEqual(feedOf(cur, 'origin').map((c) => c.data), [{ name, active: false }, { name, active: true }]);
  assert.equal((await one(seller, 'origin.set', { name, active: false })).code, 'FORBIDDEN');
});

test('توصيف wage.set: نص التدقيق يعرض الأجرة السابقة (— عند الإنشاء) ثم الجديدة، وصفوف wages وorigins وتغذية wage', async () => {
  const origin = 'منشأ أجور ٥', cur = cMax(), s0 = aMax();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM origins WHERE store_id=? AND name=?').get(store, origin).n, 0);
  assert.equal((await one(owner, 'wage.set', { origin, k: 18, fee: 7000 })).status, 'applied');
  assert.equal((await one(owner, 'wage.set', { origin, k: 18, fee: 9000 })).status, 'applied');
  assert.equal((await one(owner, 'wage.set', { origin, k: 18, fee: 0 })).status, 'applied');
  assert.deepEqual(aRows(s0).map((r) => [r.type, r.det]), [['تعديل أجور', origin + ' عيار 18: — ← 7000'], ['تعديل أجور', origin + ' عيار 18: 7000 ← 9000'], ['تعديل أجور', origin + ' عيار 18: 9000 ← 0']]);
  assert.equal(db.prepare('SELECT fee FROM wages WHERE store_id=? AND origin=? AND k=18').get(store, origin).fee, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM wages WHERE store_id=? AND origin=?').get(store, origin).n, 1);
  assert.equal(db.prepare('SELECT active FROM origins WHERE store_id=? AND name=?').get(store, origin).active, 1);
  assert.deepEqual(feedOf(cur, 'wage').map((c) => c.data), [{ origin, k: 18, fee: 7000 }, { origin, k: 18, fee: 9000 }, { origin, k: 18, fee: 0 }]);
  // عيار آخر لنفس المنشأ: ما زال «—» لأن الصف السابق لعيار مختلف
  assert.equal((await one(owner, 'wage.set', { origin, k: 21, fee: 500 })).status, 'applied');
  assert.equal(aRows(s0).pop().det, origin + ' عيار 21: — ← 500');
  await chainIsSound();
});

test('توصيف scrap.buy: لقطة القطعة في الفاتورة هي نفسها في تغذية التغييرات وفي حالة المتجر، وتغيير الفاتورة كامل', async () => {
  const cur = cMax(), t = Date.now() - 3000, o = op('scrap.buy', { w: 3.5, k: 21, price: 80000, received: true }, t);
  const r = (await push(seller, [o])).results[0]; assert.equal(r.status, 'applied'); assert.equal(r.total, Math.round(3.5 * 80000)); assert.equal(r.item_id, 'ks-' + o.op_id);
  const inv = db.prepare('SELECT * FROM invoices WHERE store_id=? AND no=?').get(store, r.invoice_no), lines = JSON.parse(inv.lines);
  assert.equal(inv.id, 'inv-' + o.op_id); assert.equal(inv.type, 'scrap'); assert.equal(lines.length, 1);
  const row = itemRow(r.item_id), snap = snapOf(row);
  assert.deepEqual(lines[0].item, snap);
  assert.equal(snap.id, 'ks-' + o.op_id); assert.equal(snap.name, 'كسر'); assert.equal(snap.w, 3.5); assert.equal(snap.k, 21); assert.equal(snap.origin, 'كسر'); assert.equal(snap.status, 'كسر'); assert.equal(snap.stamped, true);
  assert.deepEqual({ ...lines[0], item: undefined }, { item: undefined, gp: 80000, metal: 280000, wage: 0, stamp: 0, total: 280000 });
  const ch = feedOf(cur); assert.deepEqual(ch.map((c) => c.entity), ['item', 'invoice']);
  assert.deepEqual(ch[0].data, lines[0].item);
  assert.deepEqual(ch[1].data, { no: r.invoice_no, type: 'scrap', t, total: 280000, pay: 'cash', by: 'علي' });
  const st = (await call('GET', '/state', owner)).items.find((i) => i.id === r.item_id); assert.ok(st);
  const { cost, ...rest } = st; assert.deepEqual(rest, lines[0].item);
});

test('توصيف لقطات القطع في تغذية التغييرات: تعكس الحالة بعد الكتابة (status وver)، لا قبلها ولا كائناً فارغاً', async () => {
  const expectSnap = (since, iid, status, ver) => {
    const c = lastSnap(since, iid), row = itemRow(iid);
    assert.ok(c, 'change exists for ' + iid); assert.ok(Object.keys(c.data).length > 5); assert.equal(c.data.id, iid); assert.equal(c.data.name, row.name);
    assert.deepEqual(c.data, snapOf(row)); assert.equal(c.data.status, status); assert.equal(c.data.ver, ver); assert.equal(row.status, status); assert.equal(row.ver, ver);
  };
  // item.setstatus
  const a = await addItem({ name: 'قطعة اللقطة ١' }), v0 = itemRow(a.id).ver, c1 = cMax();
  assert.equal((await one(seller, 'item.setstatus', { item_id: a.id, status: 'محجوزة', note: 'للزبون' })).status, 'applied');
  expectSnap(c1, a.id, 'محجوزة', v0 + 1); assert.equal(lastSnap(c1, a.id).data.note, 'للزبون');
  // item.stamp
  const b = await addItem({ name: 'قطعة اللقطة ٢', stamped: false }), vb = itemRow(b.id).ver, c2 = cMax();
  assert.equal((await one(seller, 'item.stamp', { item_id: b.id, stamp_no: 'Z-9' })).status, 'applied');
  expectSnap(c2, b.id, 'جديد', vb + 1); assert.equal(lastSnap(c2, b.id).data.stamp_no, 'Z-9');
  // amanah.add ثم amanah.return
  const c3 = cMax(), am = await one(seller, 'amanah.add', amanahOf({ name: 'أمانة اللقطة', customer: 'صاحب الأمانة' })); assert.equal(am.status, 'applied');
  const amRow = itemRow(am.item_id); assert.equal(amRow.status, 'أمانة'); expectSnap(c3, am.item_id, 'أمانة', amRow.ver); assert.equal(lastSnap(c3, am.item_id).data.name, 'أمانة اللقطة');
  const c4 = cMax(); assert.equal((await one(seller, 'amanah.return', { item_id: am.item_id })).status, 'applied');
  expectSnap(c4, am.item_id, 'مُسلَّمة', amRow.ver + 1); assert.equal(lastSnap(c4, am.item_id).data.note, 'سُلِّمت للزبون صاحب الأمانة');
  // sale بقطعتين: حلقة rows تعمل مرتين وكل لقطة بعد التحديث
  const x = await addItem({ name: 'قطعة اللقطة ٣' }), y = await addItem({ name: 'قطعة اللقطة ٤' }), vx = itemRow(x.id).ver, vy = itemRow(y.id).ver, c5 = cMax();
  assert.equal((await sell(seller, [x.id, y.id])).status, 'applied');
  expectSnap(c5, x.id, 'مباع', vx + 1); expectSnap(c5, y.id, 'مباع', vy + 1);
  assert.deepEqual(feedOf(c5).map((c) => c.entity + ':' + (c.data.id || '')), ['item:' + x.id, 'item:' + y.id, 'invoice:'], 'items in line order, then the invoice');
});

test('توصيف لقطات القطع في عمليات ext.js: النقل والعرض وأمر الشغل واستلام الورشة واستلام المشتريات تكتب اللقطة بعد التحديث', async () => {
  const expectSnap = (since, iid, status, ver) => {
    const c = lastSnap(since, iid), row = itemRow(iid);
    assert.ok(c, 'change exists for ' + iid); assert.ok(Object.keys(c.data).length > 5); assert.equal(c.data.id, iid); assert.equal(c.data.name, row.name);
    assert.deepEqual(c.data, snapOf(row)); assert.equal(c.data.status, status); assert.equal(c.data.ver, ver); assert.equal(row.ver, ver); return c.data;
  };
  assert.equal((await one(owner, 'branch.set', { id: 'char-b3', name: 'فرع توصيف ٣' })).status, 'applied');
  try {
    // item.transfer
    const a = await addItem({ name: 'قطعة النقل' }), va = itemRow(a.id).ver, c1 = cMax();
    assert.equal((await one(owner, 'item.transfer', { item_id: a.id, to: 'char-b3' })).status, 'applied');
    assert.equal(expectSnap(c1, a.id, 'جديد', va + 1).branch, 'char-b3');
    // item.setpub
    const b = await addItem({ name: 'قطعة العرض' }), vb = itemRow(b.id).ver, c2 = cMax();
    assert.equal((await one(owner, 'item.setpub', { item_id: b.id, pub: true })).status, 'applied');
    assert.equal(expectSnap(c2, b.id, 'جديد', vb + 1).pub, true);
    // workorder.create ثم workorder.receive (القطعة المرسلة تُحدَّث، والقطع المستلمة جديدة بلقطة كاملة)
    assert.equal((await one(owner, 'workshop.set', { id: 'ws-char-7', name: 'ورشة التوصيف', phone: '07701230000' })).status, 'applied');
    const sent = await addItem({ w: 10, k: 21, name: 'قطعة الورشة' }), vs = itemRow(sent.id).ver, c3 = cMax(), oid = id();
    const wc = await one(owner, 'workorder.create', { id: oid, workshop_id: 'ws-char-7', due: '2030-01-01', w_expected: 9.5, item_ids: [sent.id] }); assert.equal(wc.status, 'applied');
    assert.equal(expectSnap(c3, sent.id, 'عند الورشة', vs + 1).note, wc.order_no);
    const got = { id: id(), name: 'قطعة مستلمة من الورشة', w: 9.6, k: 21, origin: 'عراقي محلي', stamped: true }, c4 = cMax();
    const wr = await one(owner, 'workorder.receive', { id: oid, items: [got] }); assert.equal(wr.status, 'applied');
    const gd = expectSnap(c4, got.id, 'جديد', 1); assert.equal(gd.note, 'من ' + wc.order_no);
    // po.create ثم po.receive
    assert.equal((await one(owner, 'supplier.set', { id: 'sp-char-7', name: 'مورد التوصيف', phone: '07701239999' })).status, 'applied');
    const poid = id(), po = await one(owner, 'po.create', { id: poid, supplier_id: 'sp-char-7', currency: 'IQD', lines: [{ w: 20, k: 21, origin: 'عراقي محلي', price: 80000 }], due: '2030-01-01' }); assert.equal(po.status, 'applied');
    const piece = { id: id(), name: 'قطعة مستلمة من المورد', w: 20, k: 21, origin: 'عراقي محلي', stamped: true, line: 0 }, c5 = cMax();
    assert.equal((await one(owner, 'po.receive', { po_id: poid, items: [piece], close: true })).status, 'applied');
    assert.equal(expectSnap(c5, piece.id, 'جديد', 1).note, 'من ' + po.po_no);
  } finally { await one(owner, 'branch.set', { id: 'char-b3', name: 'فرع توصيف ٣', active: false }); }
  await chainIsSound();
});

test('توصيف سلسلة التدقيق (١): تعديل يدوي للسعر على مصدر تلقائي يكتب صفّين بالترتيب (إيقاف الجلب ثم تحديث السعر) وتبقى السلسلة سليمة', async () => {
  const st0 = db.prepare('SELECT price_source,iqw_pause_until,iqw_override_h FROM stores WHERE id=?').get(store);
  db.prepare("UPDATE stores SET price_source='iqwealth' WHERE id=?").run(store);
  try {
    const n0 = await chainIsSound(), s0 = aMax(), t = Date.now() - 2000;
    const r = await one(owner, 'price.set', { prices: { 18: 81000, 21: 94500, 24: 108000, 22: 99000 } }, t); assert.equal(r.status, 'applied');
    const au = aRows(s0); assert.equal(au.length, 2);
    assert.deepEqual(au.map((x) => x.type), ['مصدر الأسعار', 'تحديث سعر']);
    assert.equal(au[0].det, `إيقاف الجلب التلقائي ${st0.iqw_override_h} ساعات بعد تعديل يدوي`);
    assert.equal(au[1].det, '24: 108000 · 22: 99000 · 21: 94500 · 18: 81000');
    assert.equal(db.prepare('SELECT iqw_pause_until FROM stores WHERE id=?').get(store).iqw_pause_until, t + st0.iqw_override_h * 3600e3);
    assert.equal(await chainIsSound(), n0 + 2);
    // على مصدر يدوي: صف واحد فقط (لا إيقاف)
    db.prepare("UPDATE stores SET price_source='manual' WHERE id=?").run(store);
    const s1 = aMax(); assert.equal((await one(owner, 'price.set', { prices: { 18: 81000, 21: 94500, 24: 108000, 22: 99000 } })).status, 'applied');
    assert.deepEqual(aRows(s1).map((x) => x.type), ['تحديث سعر']);
  } finally { db.prepare('UPDATE stores SET price_source=?,iqw_pause_until=? WHERE id=?').run(st0.price_source, st0.iqw_pause_until, store); }
  await chainIsSound();
});

test('توصيف سلسلة التدقيق (٢): بيع قطعتين بمصنعية معدّلة يكتب صفَّي «تعديل مصنعية» بترتيب الأسطر ثم صف البيع', async () => {
  const x = await addItem({ name: 'قطعة مصنعية ١' }), y = await addItem({ name: 'قطعة مصنعية ٢' }), n0 = await chainIsSound(), s0 = aMax();
  const r = await sell(seller, [x.id, y.id], { wage_overrides: { [x.id]: 1000, [y.id]: 2500 } }); assert.equal(r.status, 'applied');
  assert.deepEqual(r.lines.map((l) => [l.fee, l.wage_override]), [[1000, true], [2500, true]]);
  const au = aRows(s0), tot = r.total;
  assert.deepEqual(au.map((a) => [a.type, a.det]), [
    ['تعديل مصنعية', `${r.invoice_no} · قطعة مصنعية ١: ← 1000`],
    ['تعديل مصنعية', `${r.invoice_no} · قطعة مصنعية ٢: ← 2500`],
    ['بيع نقدي', `${r.invoice_no} · ${tot} د.ع · قبض مؤكد`]]);
  assert.equal(await chainIsSound(), n0 + 3);
  // قيمة سالبة غير صالحة ترفض كل العملية بلا أثر على القطع
  const z = await addItem({ name: 'قطعة مصنعية ٣' }), s1 = aMax(), bad = await sell(seller, z.id, { wage_overrides: { [z.id]: -1 } });
  assert.equal(bad.code, 'INVALID'); assert.equal(itemRow(z.id).status, 'جديد');
  assert.deepEqual(aRows(s1).map((a) => a.type), ['عملية مرفوضة']);
});

test('توصيف سلسلة التدقيق (٣): الرفض يكتب صفاً واحداً («عملية مرفوضة» أو «محاولة منع» للامتثال)، والتعارض يكتب صف conflicts وصف «تعارض مزامنة»', async () => {
  const n0 = await chainIsSound(), sStart = aMax();
  // رفض غير امتثالي
  let s = aMax(); const o1 = op('item.stamp', { item_id: 'char-no-such-item', stamp_no: 'Q-1' });
  const r1 = (await push(seller, [o1])).results[0]; assert.equal(r1.code, 'NOT_FOUND');
  let au = aRows(s); assert.equal(au.length, 1); assert.deepEqual([au[0].type, au[0].user, au[0].det], ['عملية مرفوضة', 'علي', 'item.stamp · NOT_FOUND: القطعة غير موجودة']);
  // رفض امتثالي
  const it = await addItem({ name: 'قطعة الرفض' }); s = aMax(); const o2 = op('sale', { item_ids: [it.id], pay: 'later', received: true });
  const r2 = (await push(seller, [o2])).results[0]; assert.equal(r2.code, 'RIBA_DEFERRED');
  au = aRows(s); assert.equal(au.length, 1); assert.equal(au[0].type, 'محاولة منع'); assert.ok(au[0].det.startsWith('sale · RIBA_DEFERRED: ')); assert.equal(itemRow(it.id).status, 'جديد');
  // تعارض: بيع قطعة مباعة
  const sold = await addItem({ name: 'قطعة مباعة سلفاً' }); assert.equal((await sell(seller, sold.id)).status, 'applied');
  s = aMax(); const o3 = op('sale', { item_ids: [sold.id], pay: 'cash', received: true }), cf0 = db.prepare('SELECT COUNT(*) n FROM conflicts WHERE store_id=?').get(store).n;
  const r3 = (await push(seller, [o3])).results[0]; assert.equal(r3.status, 'conflict'); assert.equal(r3.reason, 'ITEM_ALREADY_SOLD');
  const cf = db.prepare('SELECT * FROM conflicts WHERE store_id=? AND op_id=?').get(store, o3.op_id); assert.ok(cf); assert.equal(cf.reason, 'ITEM_ALREADY_SOLD'); assert.equal(cf.status, 'open');
  assert.equal(JSON.parse(cf.op).type, 'sale'); assert.equal(db.prepare('SELECT COUNT(*) n FROM conflicts WHERE store_id=?').get(store).n, cf0 + 1);
  au = aRows(s); assert.equal(au.length, 1); assert.deepEqual([au[0].type, au[0].det], ['تعارض مزامنة', 'sale · بيعت مسبقاً: قطعة مباعة سلفاً']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices WHERE id=?').get('inv-' + o3.op_id).n, 0);
  // الحالات الثلاث سُجّلت في جدول ops أيضاً
  for (const o of [o1, o2, o3]) assert.ok(db.prepare('SELECT 1 FROM ops WHERE store_id=? AND op_id=?').get(store, o.op_id));
  assert.equal(await chainIsSound(), n0 + (aMax() - sStart), 'every audit row since the start is accounted for');
});

test('توصيف إعادة تشغيل العملية (replay): نفس op_id مرتين يُرجع duplicate:true بنفس النتيجة بلا صفوف تدقيق أو تغيير أو فاتورة جديدة', async () => {
  const it = await addItem({ name: 'قطعة الإعادة' }), o = op('sale', { item_ids: [it.id], pay: 'cash', received: true });
  const r1 = (await push(seller, [o])).results[0]; assert.equal(r1.status, 'applied'); assert.equal(r1.duplicate, undefined);
  const s = aMax(), c = cMax(), inv = db.prepare('SELECT COUNT(*) n FROM invoices WHERE store_id=?').get(store).n, ops0 = db.prepare('SELECT COUNT(*) n FROM ops WHERE store_id=?').get(store).n, seq0 = db.prepare('SELECT seq FROM stores WHERE id=?').get(store).seq;
  const r2 = (await push(seller, [o])).results[0]; assert.equal(r2.duplicate, true);
  const { duplicate, ...same } = r2; assert.deepEqual(same, r1);
  assert.equal(aMax(), s); assert.equal(cMax(), c); assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices WHERE store_id=?').get(store).n, inv);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices WHERE id=?').get('inv-' + o.op_id).n, 1); assert.equal(db.prepare('SELECT COUNT(*) n FROM ops WHERE store_id=?').get(store).n, ops0);
  assert.equal(db.prepare('SELECT seq FROM stores WHERE id=?').get(store).seq, seq0, 'numbering counter not advanced');
  assert.equal(itemRow(it.id).status, 'مباع');
  // وفي دفعة واحدة: العملية نفسها مرتين
  const it2 = await addItem({ name: 'قطعة الإعادة ٢' }), o2 = op('sale', { item_ids: [it2.id], pay: 'cash', received: true }), batch = (await push(seller, [o2, o2])).results;
  assert.equal(batch[0].status, 'applied'); assert.equal(batch[1].duplicate, true); assert.equal(batch[1].invoice_no, batch[0].invoice_no);
  await chainIsSound();
});

test('توصيف حارس المنشأ في workorder.receive: منشأ مجهول أو معطَّل يُرفض كاملاً ولا يستهلك أمر الشغل', async () => {
  const org = 'منشأ توصيف ٥', MSG = 'منشأ غير معرَّف أو معطَّل';
  assert.equal((await one(owner, 'wage.set', { origin: org, k: 21, fee: 1000 })).status, 'applied'); // ينشئ المنشأ
  assert.equal((await one(owner, 'workshop.set', { id: 'ws-char-r1', name: 'ورشة التوصيف ١', phone: '07701112244' })).status, 'applied');
  const src = await addItem({ w: 5, k: 21, name: 'قطعة أمر التوصيف' });
  const oid = id(); assert.equal((await one(owner, 'workorder.create', { id: oid, workshop_id: 'ws-char-r1', due: '2030-01-01', w_expected: 4.5, item_ids: [src.id] })).status, 'applied');
  const woRow = () => db.prepare('SELECT * FROM work_orders WHERE id=?').get(oid);
  const woBefore = woRow(), srcBefore = itemRow(src.id);
  const mk = (origin) => ({ id: id(), name: 'قطعة مستلمة', w: 4, k: 21, origin, stamped: true });
  const rejected = async (origin) => {
    const it = mk(origin), c0 = cMax(), a0 = aMax();
    const r = await one(owner, 'workorder.receive', { id: oid, items: [it], fee: 1000 });
    assert.equal(r.status, 'rejected'); assert.equal(r.code, 'INVALID'); assert.equal(r.message, MSG);
    assert.deepEqual(woRow(), woBefore, 'order untouched'); assert.deepEqual(itemRow(src.id), srcBefore, 'sent item untouched');
    assert.equal(itemRow(it.id), undefined, 'no new item'); assert.equal(cMax(), c0, 'no change-feed rows');
    const rows = aRows(a0); assert.equal(rows.length, 1, 'only the rejection row'); assert.equal(rows[0].type, 'عملية مرفوضة'); assert.ok(rows[0].det.startsWith('workorder.receive · INVALID'));
  };
  await rejected('منشأ غير موجود ٥');
  assert.equal((await one(owner, 'origin.set', { name: org, active: false })).status, 'applied');
  try { await rejected(org); } finally { assert.equal((await one(owner, 'origin.set', { name: org, active: true })).status, 'applied'); }
  // بعد إعادة التفعيل ينجح الاستلام: الرفض لم يستهلك الأمر
  const ok = mk(org), r = await one(owner, 'workorder.receive', { id: oid, items: [ok], fee: 1000 });
  assert.equal(r.status, 'applied'); assert.equal(woRow().status, 'received'); assert.equal(itemRow(ok.id).origin, org);
  await chainIsSound();
});

test('توصيف حارس المنشأ في po.create: منشأ مجهول أو معطَّل في أي بند يُرفض الأمر كاملاً، والترقيم لا يتخطى رقماً', async () => {
  const org = 'منشأ توصيف ٦', MSG = 'منشأ غير معرَّف أو معطَّل', sid = 'sp-char-p2';
  assert.equal((await one(owner, 'wage.set', { origin: org, k: 21, fee: 1000 })).status, 'applied'); // ينشئ المنشأ
  assert.equal((await one(owner, 'supplier.set', { id: sid, name: 'مورد توصيف الأمر', phone: '97150123457' })).status, 'applied');
  const line = (origin) => ({ w: 20, k: 21, origin, price: 80000 });
  const poCount = () => db.prepare('SELECT COUNT(*) n FROM purchase_orders WHERE store_id=?').get(store).n;
  const num = (no) => Number(/(\d+)$/.exec(no)[1]);
  const create = (poid, lines) => one(owner, 'po.create', { id: poid, supplier_id: sid, currency: 'IQD', lines, due: '2030-01-01' });
  const first = await create(id(), [line('عراقي محلي')]); assert.equal(first.status, 'applied'); assert.match(first.po_no, /^P-/);
  const rejected = async (lines) => {
    const poid = id(), n0 = poCount(), c0 = cMax(), a0 = aMax();
    const r = await create(poid, lines);
    assert.equal(r.status, 'rejected'); assert.equal(r.code, 'INVALID'); assert.equal(r.message, MSG);
    assert.equal(db.prepare('SELECT 1 x FROM purchase_orders WHERE id=?').get(poid), undefined, 'no row for the id'); assert.equal(poCount(), n0);
    assert.equal(cMax(), c0); const rows = aRows(a0); assert.equal(rows.length, 1, 'only the rejection row'); assert.equal(rows[0].type, 'عملية مرفوضة'); assert.ok(rows[0].det.startsWith('po.create · INVALID'));
  };
  await rejected([line('منشأ غير موجود ٦')]); // (أ) بند واحد مجهول
  await rejected([line('عراقي محلي'), line('منشأ غير موجود ٦')]); // (ب) الأول صالح والثاني مجهول: لا أثر جزئي
  assert.equal((await one(owner, 'origin.set', { name: org, active: false })).status, 'applied');
  try { await rejected([line(org)]); } finally { assert.equal((await one(owner, 'origin.set', { name: org, active: true })).status, 'applied'); } // (ج) معطَّل
  // الترقيم: لا فجوة بعد ثلاثة رفضات (nextNo يُستدعى بعد الحراس، والرفض يتراجع على أي حال)
  const next = await create(id(), [line('عراقي محلي'), line(org)]); assert.equal(next.status, 'applied');
  assert.equal(num(next.po_no), num(first.po_no) + 1, 'consecutive numbering, no gap');
  await chainIsSound();
});

test('توصيف حارس الفرع في item.transfer: فرع مجهول أو معطَّل يُرفض، وحارس «نفس الفرع» يسبق فحص وجود الفرع', async () => {
  const MSG = 'الفرع غير موجود أو معطَّل', created = ['char-t-b1', 'char-t-b2', 'char-t-b3'];
  const it = await addItem({ name: 'قطعة نقل التوصيف' });
  const transfer = (to) => one(owner, 'item.transfer', { item_id: it.id, to });
  const untouched = async (to, code, message) => {
    const row = itemRow(it.id), c0 = cMax(), a0 = aMax();
    const r = await transfer(to); assert.equal(r.status, 'rejected'); assert.equal(r.code, code); assert.equal(r.message, message);
    assert.deepEqual(itemRow(it.id), row, 'branch_id, ver and updated_at unchanged'); assert.equal(cMax(), c0);
    const rows = aRows(a0); assert.equal(rows.length, 1, 'only the rejection row'); assert.equal(rows[0].type, 'عملية مرفوضة');
  };
  try {
    for (const b of created) assert.equal((await one(owner, 'branch.set', { id: b, name: 'فرع نقل ' + b })).status, 'applied');
    assert.equal((await one(owner, 'branch.set', { id: 'char-t-b1', name: 'فرع نقل char-t-b1', active: false })).status, 'applied', 'b1 deactivated');
    assert.equal(itemRow(it.id).branch_id, 'main');
    await untouched('char-t-no-such', 'INVALID', MSG); // فرع غير موجود
    await untouched('char-t-b1', 'INVALID', MSG); // فرع معطَّل
    // ترتيب الحراس: القطعة في فرع ثم يُعطَّل الفرع؛ النقل إلى الفرع نفسه يعطي «في هذا الفرع أصلاً» لا «غير موجود أو معطَّل»
    const v0 = itemRow(it.id).ver; assert.equal((await transfer('char-t-b2')).status, 'applied'); assert.equal(itemRow(it.id).branch_id, 'char-t-b2'); assert.equal(itemRow(it.id).ver, v0 + 1);
    assert.equal((await one(owner, 'branch.set', { id: 'char-t-b2', name: 'فرع نقل char-t-b2', active: false })).status, 'applied', 'b2 deactivated');
    await untouched('char-t-b2', 'INVALID', 'القطعة في هذا الفرع أصلاً');
    // نقل صالح إلى فرع فعّال
    const v1 = itemRow(it.id).ver, r = await transfer('char-t-b3'); assert.equal(r.status, 'applied');
    assert.equal(itemRow(it.id).branch_id, 'char-t-b3'); assert.equal(itemRow(it.id).ver, v1 + 1);
  } finally { for (const b of created) await one(owner, 'branch.set', { id: b, name: 'فرع نقل ' + b, active: false }); }
  await chainIsSound();
});

test('توصيف ربط الزبون في wa.queue: يُخزَّن cust_id إن وُجد في المتجر نفسه، وإلا NULL (مجهول أو من متجر آخر) والعملية تُطبَّق', async () => {
  const cid = id(); assert.equal((await one(seller, 'customer.set', { id: cid, name: 'زبون واتساب التوصيف', phone: '07701112255' })).status, 'applied');
  const s2 = (await call('POST', '/auth/register', null, { store_name: 'متجر توصيف الواتساب الآخر', name: 'مالك٣', password: 'owner3-pass-1' })).store_id;
  const o2 = (await call('POST', '/auth/login', null, { store_id: s2, name: 'مالك٣', password: 'owner3-pass-1' })).token; assert.ok(o2);
  const foreign = id(); assert.equal((await one(o2, 'customer.set', { id: foreign, name: 'زبون غريب ٣', phone: '07702223335' })).status, 'applied');
  const queue = async (extra) => {
    const qid = id(), a0 = aMax(), r = await one(seller, 'wa.queue', { id: qid, phone: '9647701234567', text: 'رسالة توصيف الربط', kind: 'custom', ...extra });
    assert.equal(r.status, 'applied'); assert.equal(aRows(a0).length, 1);
    return db.prepare('SELECT * FROM wa_queue WHERE id=?').get(qid);
  };
  const known = await queue({ cust_id: cid }); assert.equal(known.cust_id, cid);
  const unknown = await queue({ cust_id: 'char-no-such-cust-wa' });
  assert.equal(unknown.cust_id, null, 'unknown customer id is stored as NULL');
  assert.equal(unknown.store_id, store); assert.equal(unknown.phone, '9647701234567'); assert.equal(unknown.text, 'رسالة توصيف الربط'); assert.equal(unknown.kind, 'custom'); assert.equal(unknown.ref, ''); assert.equal(unknown.status, 'pending');
  assert.equal((await queue({ cust_id: foreign })).cust_id, null, 'other store');
  assert.equal((await queue({})).cust_id, null, 'no cust_id');
  assert.equal(db.prepare('SELECT store_id FROM customers WHERE id=?').get(foreign).store_id, s2, 'foreign customer untouched');
});
