'use strict';
const crypto = require('node:crypto');
const E = require('./engine');
const { Reject } = E;
const { clientOf } = require('./lib/db/client-of.ts');

const ROLE_OPS = {
  owner: new Set(['item.add', 'item.stamp', 'price.set', 'wage.set', 'sale', 'scrap.buy', 'attempt.log', 'item.setstatus', 'amanah.add', 'amanah.return', 'settings.set', 'origin.set', 'review.mark']),
  seller: new Set(['item.add', 'item.stamp', 'sale', 'scrap.buy', 'attempt.log', 'item.setstatus', 'amanah.add', 'amanah.return']),
  accountant: new Set(),
};
const COMPLIANCE = new Set(['RIBA_DEFERRED', 'NOT_RECEIVED', 'CARD_REF', 'ITEM_UNAVAILABLE', 'SCRAP_IN_SALE', 'NETTING', 'AML_ID_REQUIRED', 'EXCHANGE_REF']);
const ID_RE = /^[\w-]{6,80}$/;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const bad = (m) => new Reject('INVALID', m);

// ---- سجل التدقيق: سلسلة هاش للإضافة فقط (كشف أي عبث حتى لو تجاوز مشغّلات القاعدة)
function audit(db, store, user, type, det, t = Date.now()) {
  const last = db.prepare('SELECT hash FROM audit WHERE store_id=? ORDER BY seq DESC LIMIT 1').get(store);
  const prev = last ? last.hash : 'GENESIS';
  db.prepare('INSERT INTO audit(store_id,t,type,user,det,prev,hash) VALUES(?,?,?,?,?,?,?)')
    .run(store, t, type, user, det, prev, sha([prev, t, type, user, det].join('|')));
}
async function verifyAudit(db, store) {
  let prev = 'GENESIS', n = 0;
  for (const r of db.prepare('SELECT * FROM audit WHERE store_id=? ORDER BY seq').all(store)) {
    n++;
    if (r.prev !== prev || r.hash !== sha([r.prev, r.t, r.type, r.user, r.det].join('|'))) return { ok: false, count: n, brokenAt: r.seq };
    prev = r.hash;
  }
  return { ok: true, count: n };
}
const chg = (db, store, entity, data) =>
  db.prepare('INSERT INTO changes(store_id,entity,data) VALUES(?,?,?)').run(store, entity, JSON.stringify(data));

const jparse = (x, d = null) => { try { return JSON.parse(x); } catch { return d; } };
const itemOut = (r) => ({ id: r.id, name: r.name, w: r.w, k: r.k, origin: r.origin, status: r.status,
  stamped: !!r.stamped, stamp_no: r.stamp_no, barcode: r.barcode, note: r.note, ver: r.ver,
  branch: r.branch_id || 'main', pub: !!r.pub, added_at: r.added_at || r.updated_at });
const itemFull = (r) => ({ ...itemOut(r), cost: jparse(r.cost) }); // التكلفة للمالك/المحاسب فقط
function pickBranch(c, p) {
  const want = p && p.branch;
  if (c.role === 'owner' && want && c.db.prepare('SELECT 1 FROM branches WHERE store_id=? AND id=? AND active=1').get(c.store, want)) return want;
  return c.branch;
}
const getItem = (db, store, id) => db.prepare('SELECT * FROM items WHERE id=? AND store_id=?').get(id, store);
function nextNo(db, store, prefix) {
  db.prepare('UPDATE stores SET seq=seq+1 WHERE id=?').run(store);
  return `${prefix}-${String(db.prepare('SELECT seq FROM stores WHERE id=?').get(store).seq).padStart(5, '0')}`;
}
function priceRow(db, store, k, t) {
  const q = (sql, ...a) => db.prepare(sql).get(store, k, ...a);
  return q('SELECT price,t FROM price_history WHERE store_id=? AND k=? AND t<=? ORDER BY t DESC,id DESC LIMIT 1', t)
    || q('SELECT price,t FROM price_history WHERE store_id=? AND k=? ORDER BY t DESC,id DESC LIMIT 1') || { price: 0, t: 0 };
}
const priceAt = (db, store, k, t) => priceRow(db, store, k, t).price;
const wageFee = (db, store, origin, k) =>
  (db.prepare('SELECT fee FROM wages WHERE store_id=? AND origin=? AND k=?').get(store, origin, k) || {}).fee || 0;

function needPos(v, name, max = 1e9) { if (!(typeof v === 'number' && v > 0 && v <= max)) throw bad(`${name} غير صالح`); return v; }
function needCarat(k) { if (!E.CARATS.includes(k)) throw bad('عيار غير صالح'); return k; }

const H = {
  'item.add'(c, p) {
    const it = p.item || p;
    if (!ID_RE.test(it.id || '')) throw bad('معرّف القطعة غير صالح');
    const name = String(it.name || '').trim(); if (!name || name.length > 80) throw bad('اسم القطعة مطلوب');
    needPos(it.w, 'الوزن', 100000); needCarat(it.k);
    if (it.origin === E.SCRAP || !c.db.prepare('SELECT 1 FROM origins WHERE store_id=? AND name=? AND active=1').get(c.store, it.origin)) throw bad('منشأ غير معرَّف أو معطَّل');
    const status = it.status || 'جديد';
    if (!E.HOLD_STATUSES.includes(status)) throw bad('حالة غير صالحة عند الإضافة');
    const ex = c.db.prepare('SELECT store_id FROM items WHERE id=?').get(it.id);
    if (ex) { if (ex.store_id !== c.store) throw bad('المعرّف مستخدم'); return { status: 'applied', note: 'exists' }; }
    c.db.prepare('INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,stamp_no,barcode,note,updated_at,added_at,branch_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(it.id, c.store, name, it.w, it.k, it.origin, status, it.stamped ? 1 : 0, it.stamp_no || null, it.barcode || 'GD' + it.id.slice(0, 8), String(it.note || '').slice(0, 120), c.t, c.t, pickBranch(c, p));
    chg(c.db, c.store, 'item', itemOut(getItem(c.db, c.store, it.id)));
    audit(c.db, c.store, c.user, 'إضافة مخزون', `${name} ${it.w}غ عيار ${it.k} ${it.origin}${it.stamped ? '' : ' (غير موسوم)'}${status === 'جديد' ? '' : ' · ' + status}`, c.t);
    return { status: 'applied' };
  },
  'item.stamp'(c, p) {
    const it = getItem(c.db, c.store, p.item_id); if (!it) throw new Reject('NOT_FOUND', 'القطعة غير موجودة');
    if (!String(p.stamp_no || '').trim()) throw bad('رقم الوسمة مطلوب');
    c.db.prepare('UPDATE items SET stamped=1,stamp_no=?,ver=ver+1,updated_at=? WHERE id=?').run(String(p.stamp_no).trim(), c.t, it.id);
    chg(c.db, c.store, 'item', itemOut(getItem(c.db, c.store, it.id)));
    audit(c.db, c.store, c.user, 'وسم قطعة', `${it.name} · وسمة ${p.stamp_no}`, c.t);
    return { status: 'applied' };
  },
  'price.set'(c, p) {
    const pr = p.prices || {}, ok = (v) => Number.isInteger(v) && v > 0;
    for (const k of E.REQUIRED_CARATS) if (!ok(pr[k])) throw bad(`سعر عيار ${k} إلزامي`);
    const given = E.CARATS.filter((k) => pr[k] !== undefined && pr[k] !== null);
    for (const k of given) if (!ok(pr[k])) throw bad(`سعر عيار ${k} غير صالح`);
    const ins = c.db.prepare('INSERT INTO price_history(store_id,t,k,price,by,source) VALUES(?,?,?,?,?,?)');
    for (const k of given) ins.run(c.store, c.t, k, pr[k], c.user, p.source === 'api' ? 'api' : 'manual');
    chg(c.db, c.store, 'prices', { t: c.t, prices: Object.fromEntries(given.map((k) => [k, pr[k]])), by: c.user });
    if (p.source !== 'api') { // تعديل يدوي يوقف الجلب التلقائي مؤقتاً (Override) حتى لا يستبدله المصدر
      const st = c.db.prepare('SELECT price_source,iqw_override_h FROM stores WHERE id=?').get(c.store);
      if (st.price_source !== 'manual') {
        c.db.prepare('UPDATE stores SET iqw_pause_until=? WHERE id=?').run(c.t + st.iqw_override_h * 3600e3, c.store);
        audit(c.db, c.store, c.user, 'مصدر الأسعار', `إيقاف الجلب التلقائي ${st.iqw_override_h} ساعات بعد تعديل يدوي`, c.t);
      }
    }
    audit(c.db, c.store, c.user, 'تحديث سعر', given.slice().sort((a, b) => b - a).map((k) => `${k}: ${pr[k]}`).join(' · '), c.t);
    return { status: 'applied' };
  },
  'wage.set'(c, p) {
    needCarat(p.k);
    const origin = String(p.origin || '').trim();
    if (!origin || origin === E.SCRAP) throw bad('منشأ غير صالح');
    if (!(Number.isInteger(p.fee) && p.fee >= 0)) throw bad('أجرة غير صالحة');
    const old = c.db.prepare('SELECT fee FROM wages WHERE store_id=? AND origin=? AND k=?').get(c.store, origin, p.k);
    c.db.prepare('INSERT OR IGNORE INTO origins(store_id,name,active) VALUES(?,?,1)').run(c.store, origin);
    c.db.prepare('INSERT INTO wages(store_id,origin,k,fee) VALUES(?,?,?,?) ON CONFLICT(store_id,origin,k) DO UPDATE SET fee=excluded.fee').run(c.store, origin, p.k, p.fee);
    chg(c.db, c.store, 'wage', { origin, k: p.k, fee: p.fee });
    audit(c.db, c.store, c.user, 'تعديل أجور', `${origin} عيار ${p.k}: ${old ? old.fee : '—'} ← ${p.fee}`, c.t);
    return { status: 'applied' };
  },
  'attempt.log'(c, p) {
    const L = { later: 'بيع آجل/تقسيط', blocked_item: 'قطعة غير متاحة', mixed: 'كسر مع جديد', abandoned: 'قبض غير مؤكد' };
    if (!L[p.kind]) throw bad('نوع المحاولة غير معروف');
    audit(c.db, c.store, c.user, p.kind === 'abandoned' ? 'قبض غير مؤكد' : 'محاولة منع', `${L[p.kind]} · ${String(p.detail || '').slice(0, 200)}`, c.t);
    return { status: 'applied' };
  },
  'item.setstatus'(c, p) {
    const it = getItem(c.db, c.store, p.item_id); if (!it) throw new Reject('NOT_FOUND', 'القطعة غير موجودة');
    if (!E.HOLD_STATUSES.includes(p.status)) throw bad('حالة غير صالحة');
    if (!E.HOLD_STATUSES.includes(it.status)) throw new Reject('ITEM_UNAVAILABLE', 'لا يمكن تغيير حالة هذه القطعة');
    const note = p.status === 'جديد' ? '' : String(p.note || '').slice(0, 120);
    c.db.prepare('UPDATE items SET status=?,note=?,ver=ver+1,updated_at=? WHERE id=?').run(p.status, note, c.t, it.id);
    chg(c.db, c.store, 'item', itemOut(getItem(c.db, c.store, it.id)));
    audit(c.db, c.store, c.user, 'تغيير حالة', `${it.name}: ${it.status} ← ${p.status}${note ? ' · ' + note : ''}`, c.t);
    return { status: 'applied' };
  },
  'amanah.add'(c, p) {
    const customer = String(p.customer || '').trim(); if (!customer || customer.length > 80) throw bad('اسم الزبون مطلوب');
    needPos(p.w, 'الوزن', 100000); needCarat(p.k);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.due || '')) throw bad('تاريخ الاستحقاق مطلوب');
    if (!['فحص', 'إصلاح', 'ضمان', 'أخرى'].includes(p.reason)) throw bad('سبب الأمانة غير صالح');
    const sig = p.signature ? String(p.signature) : null;
    if (sig && (!sig.startsWith('data:image/') || sig.length > 150000)) throw bad('التوقيع غير صالح');
    const id = ID_RE.test(p.item_id || '') ? p.item_id : 'am-' + c.op.op_id;
    if (c.db.prepare('SELECT 1 FROM items WHERE id=?').get(id)) return { status: 'applied', note: 'exists' };
    c.db.prepare("INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,barcode,note,updated_at,added_at,branch_id) VALUES(?,?,?,?,?,?,'أمانة',1,?,?,?,?,?)")
      .run(id, c.store, String(p.name || 'أمانة').trim().slice(0, 80), p.w, p.k, 'غير محدد', 'AM' + id.slice(-6), 'أمانة لدى الزبون ' + customer, c.t, c.t, pickBranch(c, p));
    const cid = p.cust_id && c.db.prepare('SELECT 1 FROM customers WHERE id=? AND store_id=?').get(p.cust_id, c.store) ? p.cust_id : null;
    c.db.prepare('INSERT INTO amanat(item_id,store_id,customer,phone,reason,due,signature,t,cust_id) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, c.store, customer, String(p.phone || '').slice(0, 30) || null, p.reason, p.due, sig, c.t, cid);
    chg(c.db, c.store, 'item', itemOut(getItem(c.db, c.store, id)));
    audit(c.db, c.store, c.user, 'استلام أمانة', `${customer} · ${p.w}غ عيار ${p.k} · ${p.reason} · استحقاق ${p.due}`, c.t);
    return { status: 'applied', item_id: id };
  },
  'amanah.return'(c, p) {
    const a = c.db.prepare('SELECT * FROM amanat WHERE store_id=? AND item_id=? AND returned_at IS NULL').get(c.store, p.item_id);
    if (!a) throw new Reject('NOT_FOUND', 'الأمانة غير موجودة أو سُلِّمت سابقاً');
    c.db.prepare('UPDATE amanat SET returned_at=?,returned_by=? WHERE item_id=?').run(c.t, c.user, a.item_id);
    c.db.prepare("UPDATE items SET status='مُسلَّمة',note=?,ver=ver+1,updated_at=? WHERE id=?").run('سُلِّمت للزبون ' + a.customer, c.t, a.item_id);
    chg(c.db, c.store, 'item', itemOut(getItem(c.db, c.store, a.item_id)));
    audit(c.db, c.store, c.user, 'تسليم أمانة', `${a.customer} · ${p.item_id}`, c.t);
    return { status: 'applied' };
  },
  'settings.set'(c, p) {
    const cur = c.db.prepare('SELECT stamp_fee,aml_usd,usd_rate,scrap_pct FROM stores WHERE id=?').get(c.store);
    const lim = { stamp_fee: [0, 1e7], aml_usd: [1, 1e7], usd_rate: [100, 1e5], scrap_pct: [50, 100] }, next = { ...cur }, diff = [];
    for (const k of Object.keys(lim)) if (p[k] !== undefined) {
      if (!Number.isInteger(p[k]) || p[k] < lim[k][0] || p[k] > lim[k][1]) throw bad(`قيمة ${k} غير صالحة`);
      if (p[k] !== cur[k]) diff.push(`${k}: ${cur[k]} ← ${p[k]}`); next[k] = p[k];
    }
    c.db.prepare('UPDATE stores SET stamp_fee=?,aml_usd=?,usd_rate=?,scrap_pct=? WHERE id=?').run(next.stamp_fee, next.aml_usd, next.usd_rate, next.scrap_pct, c.store);
    chg(c.db, c.store, 'settings', next);
    if (diff.length) audit(c.db, c.store, c.user, 'تعديل إعدادات', diff.join(' · '), c.t);
    return { status: 'applied' };
  },
  'origin.set'(c, p) {
    const row = c.db.prepare('SELECT active FROM origins WHERE store_id=? AND name=?').get(c.store, String(p.name || ''));
    if (!row) throw new Reject('NOT_FOUND', 'المنشأ غير موجود');
    if (typeof p.active !== 'boolean') throw bad('قيمة غير صالحة');
    c.db.prepare('UPDATE origins SET active=? WHERE store_id=? AND name=?').run(p.active ? 1 : 0, c.store, p.name);
    chg(c.db, c.store, 'origin', { name: p.name, active: p.active });
    audit(c.db, c.store, c.user, 'تعديل منشأ', `${p.name}: ${p.active ? 'تفعيل' : 'تعطيل'}`, c.t);
    return { status: 'applied' };
  },
  'review.mark'(c, p) {
    if (!c.db.prepare('SELECT 1 FROM audit WHERE store_id=? AND seq=?').get(c.store, p.seq)) throw new Reject('NOT_FOUND', 'السجل غير موجود');
    c.db.prepare('INSERT OR IGNORE INTO reviews(store_id,seq,by,t) VALUES(?,?,?,?)').run(c.store, p.seq, c.user, c.t);
    audit(c.db, c.store, c.user, 'مراجعة', `تمت مراجعة السجل #${p.seq}`, c.t);
    return { status: 'applied' };
  },
  sale(c, p) {
    E.checkNoNetting(p);
    const ids = p.item_ids || [p.item_id];
    if (!Array.isArray(ids) || !ids.length || ids.length > 20 || new Set(ids).size !== ids.length) throw bad('قائمة القطع غير صالحة');
    const rows = ids.map((id) => getItem(c.db, c.store, id));
    if (rows.some((r) => !r)) throw new Reject('NOT_FOUND', 'قطعة غير موجودة');
    E.checkSaleItems(rows);
    E.checkPayment({ pay: p.pay, received: p.received, card: p.card_no });
    if (new Set(rows.map((r) => r.branch_id)).size > 1) throw new Reject('MIXED_BRANCH', 'لا يمكن جمع قطع من فروع مختلفة في فاتورة واحدة');
    const branch = rows[0].branch_id;
    if (c.role !== 'owner' && branch !== c.branch) throw new Reject('WRONG_BRANCH', 'هذه القطعة في فرع آخر');
    let exNo = null;
    if (p.ex_ref || p.ex_op) { // ex_op: معرّف عملية شراء الكسر (للعمل أوفلاين قبل ترقيم الفاتورة)
      exNo = p.ex_op
        ? c.db.prepare("SELECT no FROM invoices WHERE store_id=? AND id=? AND type='scrap'").get(c.store, 'inv-' + p.ex_op)
        : c.db.prepare("SELECT no FROM invoices WHERE store_id=? AND no=? AND type='scrap'").get(c.store, p.ex_ref);
      if (!exNo) throw new Reject('EXCHANGE_REF', E.MSG.EXCHANGE_REF);
    }
    const sold = rows.filter((r) => r.status === 'مباع');
    if (sold.length) return { status: 'conflict', reason: 'ITEM_ALREADY_SOLD', message: `بيعت مسبقاً: ${sold.map((r) => r.name).join('، ')}` };
    const st = c.db.prepare('SELECT * FROM stores WHERE id=?').get(c.store), ov = p.wage_overrides || {};
    const lines = rows.map((r) => {
      const pr = priceRow(c.db, c.store, r.k, c.t), gp = pr.price;
      const o = ov[r.id] !== undefined;
      if (o && !(Number.isInteger(ov[r.id]) && ov[r.id] >= 0)) throw bad('أجرة معدّلة غير صالحة');
      const fee = o ? ov[r.id] : wageFee(c.db, c.store, r.origin, r.k), cost = jparse(r.cost);
      return { item: itemOut(r), gp, gp_t: pr.t, wage_override: o, fee, cost: cost ? cost.total : null, ...E.priceItem(r, gp, fee, st.stamp_fee, st.mithqal_g) };
    });
    const total = lines.reduce((a, l) => a + l.total, 0);
    const aml = E.checkAml(total, { amlUsd: st.aml_usd, usdRate: st.usd_rate, enforce: !!st.aml_enforce }, p.customer);
    const cid = p.cust_id && c.db.prepare('SELECT 1 FROM customers WHERE id=? AND store_id=?').get(p.cust_id, c.store) ? p.cust_id : null;
    const no = nextNo(c.db, c.store, 'S');
    c.db.prepare('INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,card_no,received,customer,ex_ref,device,cust_id,branch_id,aml_flag) VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?)')
      .run('inv-' + c.op.op_id, c.store, no, 'sale', c.t, c.user, JSON.stringify(lines), total, p.pay, p.card_no || null, p.customer ? JSON.stringify(p.customer) : null, exNo ? exNo.no : null, c.op.device || null, cid, branch, aml.reason);
    if (aml.flagged) audit(c.db, c.store, c.user, 'تنبيه امتثال', `${no} · ${aml.reason} · ${total} ${st.currency} · بلا هوية الزبون (قاعدة الهوية معطّلة)`, c.t);
    for (const r of rows) {
      c.db.prepare("UPDATE items SET status='مباع',ver=ver+1,updated_at=? WHERE id=?").run(c.t, r.id);
      chg(c.db, c.store, 'item', itemOut(getItem(c.db, c.store, r.id)));
    }
    lines.filter((l) => l.wage_override).forEach((l) => audit(c.db, c.store, c.user, 'تعديل مصنعية', `${no} · ${l.item.name}: ← ${l.fee}`, c.t));
    chg(c.db, c.store, 'invoice', { no, type: 'sale', t: c.t, total, pay: p.pay, by: c.user });
    audit(c.db, c.store, c.user, p.pay === 'cash' ? 'بيع نقدي' : 'بيع POS', `${no} · ${total} ${st.currency} · قبض مؤكد${exNo ? ' · استبدال ' + exNo.no : ''}`, c.t);
    let posVerified = null; // التحقق من POS لا يمنع البيع (قد يصل إشعار المزوّد متأخراً) لكنه يُسجَّل للمراجعة
    if (p.pay === 'card' && st.pos_verify) {
      const tx = c.db.prepare('SELECT * FROM pos_tx WHERE store_id=? AND tx_id=?').get(c.store, String(p.card_no));
      posVerified = !!(tx && !tx.used_by && tx.amount === total);
      if (posVerified) c.db.prepare('UPDATE pos_tx SET used_by=? WHERE store_id=? AND tx_id=?').run(no, c.store, String(p.card_no));
      else audit(c.db, c.store, c.user, 'قبض غير مؤكد', `POS غير مؤكد من المزوّد · ${no} · عملية ${p.card_no} · ${total}`, c.t);
    }
    return { status: 'applied', invoice_no: no, total, lines, pos_verified: posVerified };
  },
  'scrap.buy'(c, p) {
    E.checkNoNetting(p);
    needPos(p.w, 'الوزن', 100000); needCarat(p.k); needPos(p.price, 'سعر الغرام');
    if (p.pay && p.pay !== 'cash') throw new Reject('RIBA_DEFERRED', E.MSG.DEFERRED);
    E.checkPayment({ pay: 'cash', received: p.received });
    const id = 'ks-' + c.op.op_id, total = Math.round(p.w * p.price), no = nextNo(c.db, c.store, 'KS');
    const sst = c.db.prepare('SELECT aml_usd,usd_rate,aml_enforce FROM stores WHERE id=?').get(c.store);
    const aml = E.checkAml(total, { amlUsd: sst.aml_usd, usdRate: sst.usd_rate, enforce: !!sst.aml_enforce }, p.customer);
    const cid = p.cust_id && c.db.prepare('SELECT 1 FROM customers WHERE id=? AND store_id=?').get(p.cust_id, c.store) ? p.cust_id : null, br = pickBranch(c, p);
    c.db.prepare("INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,barcode,updated_at,added_at,branch_id) VALUES(?,?,?,?,?,?,?,1,?,?,?,?)")
      .run(id, c.store, 'كسر', p.w, p.k, E.SCRAP, E.SCRAP, 'KS' + no.slice(3), c.t, c.t, br);
    const line = { item: itemOut(getItem(c.db, c.store, id)), gp: p.price, metal: total, wage: 0, stamp: 0, total };
    c.db.prepare('INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received,customer,device,cust_id,branch_id,aml_flag) VALUES(?,?,?,?,?,?,?,?,?,1,?,?,?,?,?)')
      .run('inv-' + c.op.op_id, c.store, no, 'scrap', c.t, c.user, JSON.stringify([line]), total, 'cash', p.customer ? JSON.stringify(p.customer) : null, c.op.device || null, cid, br, aml.reason);
    if (aml.flagged) audit(c.db, c.store, c.user, 'تنبيه امتثال', `${no} · ${aml.reason} · ${total} د.ع · بلا هوية الزبون (قاعدة الهوية معطّلة)`, c.t);
    chg(c.db, c.store, 'item', line.item);
    chg(c.db, c.store, 'invoice', { no, type: 'scrap', t: c.t, total, pay: 'cash', by: c.user });
    audit(c.db, c.store, c.user, 'شراء كسر', `${no} · ${p.w}غ عيار ${p.k} · ${total} د.ع`, c.t);
    return { status: 'applied', invoice_no: no, total, item_id: id };
  },
};

// نقطة الدخول الوحيدة لأي كتابة. idempotent بمعرّف العملية، وكل رفض يُسجَّل في التدقيق.
// M1.2.11c: معاملة خارجية عبر clientOf(db).tx، والمعالج داخل نقطة حفظ متداخلة tx.tx (الرفض يتراجع عن كتابات المعالج
// فقط، ويبقى سجل التدقيق وصف ops في المعاملة الخارجية). المسار R: المعالجات والدوال المشتركة تبقى متزامنة على c.db حتى M1.2.11-H.
async function applyOp(db, ctx, op) {
  return clientOf(db).tx(async (tx) => {
    const done = db.prepare('SELECT result FROM ops WHERE store_id=? AND op_id=?').get(ctx.store, op.op_id);
    if (done) return { ...JSON.parse(done.result), duplicate: true };
    const now = Date.now(), t = Math.min(Number(op.t) || now, now);
    const c = { db, store: ctx.store, user: ctx.user.name, role: ctx.user.role, branch: ctx.user.branch_id || 'main', t, op };
    let res;
    try {
      if (!ID_RE.test(op.op_id || '')) throw bad('معرّف العملية غير صالح');
      if (!ROLE_OPS[ctx.user.role] || !ROLE_OPS[ctx.user.role].has(op.type)) throw new Reject('FORBIDDEN', 'لا تملك صلاحية هذه العملية');
      if (!H[op.type]) throw bad('نوع عملية غير معروف');
      const gd = require('./billing').guardOp(db, ctx.store, op, t, now); // الاشتراك: قراءة فقط/ميزة/حد الفروع
      if (gd) throw new Reject(gd.code, gd.message);
      res = await tx.tx(async () => H[op.type](c, op.payload || {}));
    } catch (e) {
      if (!(e instanceof Reject)) throw e;
      res = { status: 'rejected', code: e.code, message: e.message };
      audit(db, ctx.store, c.user, COMPLIANCE.has(e.code) ? 'محاولة منع' : 'عملية مرفوضة', `${op.type} · ${e.code}: ${e.message}`, t);
    }
    if (res.status === 'conflict') {
      db.prepare('INSERT INTO conflicts(store_id,op_id,reason,op,t) VALUES(?,?,?,?,?)').run(ctx.store, op.op_id, res.reason, JSON.stringify(op), now);
      audit(db, ctx.store, c.user, 'تعارض مزامنة', `${op.type} · ${res.message}`, t);
    }
    res = { op_id: op.op_id, ...res };
    if (res.lines) res.lines = res.lines.map(({ cost, ...l }) => l); // لا تُعاد التكلفة في نتيجة العملية
    if (ID_RE.test(op.op_id || '')) db.prepare('INSERT INTO ops(store_id,op_id,result) VALUES(?,?,?)').run(ctx.store, op.op_id, JSON.stringify(res));
    return res;
  });
}

const api = { applyOp, audit, verifyAudit, chg, itemOut, itemFull, priceAt, priceRow, wageFee, ROLE_OPS, H, getItem, nextNo, bad, needPos, needCarat, ID_RE, jparse, pickBranch, COMPLIANCE };
module.exports = api;
require('./ext')(api);
