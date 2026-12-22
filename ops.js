'use strict';
const crypto = require('node:crypto');
const E = require('./lib/domain/engine.ts');
const { Reject } = E;
const { clientOf } = require('./lib/db/client-of.ts');
const { withStoreTx } = require('./lib/db/store-lock.ts');
const { withStore } = require('./lib/db/store-context.ts');
const { dbErrorKind } = require('./lib/db/errors.ts');
const { optInt } = require('./validate');

const ROLE_OPS = {
  owner: new Set(['item.add', 'item.stamp', 'price.set', 'wage.set', 'sale', 'scrap.buy', 'attempt.log', 'item.setstatus', 'amanah.add', 'amanah.return', 'settings.set', 'origin.set', 'review.mark']),
  seller: new Set(['item.add', 'item.stamp', 'sale', 'scrap.buy', 'attempt.log', 'item.setstatus', 'amanah.add', 'amanah.return']),
  accountant: new Set(),
};
const COMPLIANCE = new Set(['RIBA_DEFERRED', 'NOT_RECEIVED', 'CARD_REF', 'ITEM_UNAVAILABLE', 'SCRAP_IN_SALE', 'NETTING', 'AML_ID_REQUIRED', 'EXCHANGE_REF']);
const ID_RE = /^[\w-]{6,80}$/;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const bad = (m) => new Reject('INVALID', m);
const SOLD_RACE = Symbol('3b: حارس البيع'); // علامة داخلية لنطاق حارس البيع المتداخل (sale)، لا تخرج منه
// M1.2b-H3: the existence checks of the handlers are scoped by store_id, and the SQLite schema still has a global PRIMARY KEY(id).
// An id that another store already uses therefore passes the check and reaches the INSERT; a UNIQUE violation there is a clean
// rejection (stored in ops, HTTP 200) instead of an error that makes /sync/push answer 500 and the outbox retry forever.
// SQLite-only behaviour: on PostgreSQL the key is (store_id, id), the INSERT succeeds, and this can go when SQLite is removed.
// The error is classified by dbErrorKind and rethrown at once (a failed statement aborts a PostgreSQL transaction); anything
// that is not a UNIQUE violation is rethrown unchanged.
async function insertScoped(tx, sql, params, message = 'المعرّف مستخدم') {
  try { return await tx.run(sql, params); } catch (e) { throw dbErrorKind(e) === 'unique' ? bad(message) : e; }
}

// ---- سجل التدقيق: سلسلة هاش للإضافة فقط (كشف أي عبث حتى لو تجاوز مشغّلات القاعدة)
// M1.2.11-H1: الدوال المشتركة غير متزامنة وتقبل tx اختيارياً في آخرها (عميل المعاملة المفتوحة)؛ بدونه تُستعمل clientOf(db).
// داخل معاملة مفتوحة، من ينسى tx يتلقى خطأ المحوّل الصريح (rejectInsideTx)، وهذا مقصود.
// M1.2b-3b PR 3 (ح2-3): قراءة آخر hash ثم الإدراج يجب ألا يتخلّلهما تدقيق آخر للمتجر نفسه، وإلا يأخذ الاثنان prev نفسه فتنكسر
// السلسلة. بلا tx: معاملة يقفل أولها صف المتجر (withStoreTx، القرار 23). مع tx: يفترض قفل المعاملة الجذرية للمستدعي (L3).
async function audit(db, store, user, type, det, t = Date.now(), tx) {
  if (!tx) return withStoreTx(db, store, null, (x) => audit(db, store, user, type, det, t, x));
  const last = await tx.one('SELECT hash FROM audit WHERE store_id=? ORDER BY seq DESC LIMIT 1', [store]);
  const prev = last ? last.hash : 'GENESIS';
  await tx.run('INSERT INTO audit(store_id,t,type,user,det,prev,hash) VALUES(?,?,?,?,?,?,?)',
    [store, t, type, user, det, prev, sha([prev, t, type, user, det].join('|'))]);
}
async function verifyAudit(db, store) {
  let prev = 'GENESIS', n = 0;
  const rows = await withStore(store, () => clientOf(db).all('SELECT * FROM audit WHERE store_id=? ORDER BY seq', [store])); // 4.4: في سياق المتجر
  for (const r of rows) {
    n++;
    if (r.prev !== prev || r.hash !== sha([r.prev, r.t, r.type, r.user, r.det].join('|'))) return { ok: false, count: n, brokenAt: r.seq };
    prev = r.hash;
  }
  return { ok: true, count: n };
}
async function chg(db, store, entity, data, tx) {
  const x = tx || clientOf(db);
  return x.run('INSERT INTO changes(store_id,entity,data) VALUES(?,?,?)', [store, entity, JSON.stringify(data)]);
}

const jparse = (x, d = null) => { try { return JSON.parse(x); } catch { return d; } };
const itemOut = (r) => ({ id: r.id, name: r.name, w: r.w, k: r.k, origin: r.origin, status: r.status,
  stamped: !!r.stamped, stamp_no: r.stamp_no, barcode: r.barcode, note: r.note, ver: r.ver,
  branch: r.branch_id || 'main', pub: !!r.pub, added_at: r.added_at || r.updated_at });
const itemFull = (r) => ({ ...itemOut(r), cost: jparse(r.cost) }); // التكلفة للمالك/المحاسب فقط
async function pickBranch(c, p) { // c.tx: عميل المعالج (نقطة الحفظ المتداخلة)
  const want = p && p.branch;
  if (c.role === 'owner' && want && await c.tx.one('SELECT 1 FROM branches WHERE store_id=? AND id=? AND active=1', [c.store, want])) return want;
  return c.branch;
}
async function getItem(db, store, id, tx) {
  const x = tx || clientOf(db);
  return x.one('SELECT * FROM items WHERE id=? AND store_id=?', [id, store]);
}
async function nextNo(db, store, prefix, tx) {
  const x = tx || clientOf(db);
  await x.run('UPDATE stores SET seq=seq+1 WHERE id=?', [store]);
  return `${prefix}-${String((await x.one('SELECT seq FROM stores WHERE id=?', [store])).seq).padStart(5, '0')}`;
}
async function priceRow(db, store, k, t, tx) {
  const x = tx || clientOf(db);
  const q = (sql, ...a) => x.one(sql, [store, k, ...a]);
  return (await q('SELECT price,t FROM price_history WHERE store_id=? AND k=? AND t<=? ORDER BY t DESC,id DESC LIMIT 1', t))
    || (await q('SELECT price,t FROM price_history WHERE store_id=? AND k=? ORDER BY t DESC,id DESC LIMIT 1')) || { price: 0, t: 0 };
}
const priceAt = async (db, store, k, t, tx) => (await priceRow(db, store, k, t, tx)).price;
async function wageFee(db, store, origin, k, tx) {
  const x = tx || clientOf(db);
  return ((await x.one('SELECT fee FROM wages WHERE store_id=? AND origin=? AND k=?', [store, origin, k])) || {}).fee || 0;
}

// الدفعة 4 PR 4.1 (القرار 19، س5): صف لكل بند في invoice_lines داخل معاملة الفاتورة نفسها، بعد إدراج الفاتورة (المفتاح الأجنبي)، و`invoices.lines`
// يبقى المصدر للقراءة. الأعمدة الاختيارية (gp وgp_t وfee وcost) تأخذ القيمة إن كانت عدداً صحيحاً آمناً، وإلا NULL وتُحفظ القيمة الدقيقة في detail
// بالمفتاح نفسه، فلا تقريب (القرار 36) ولا رفض جديد: سعر الغرام الكسري في scrap.buy مقبول اليوم (N22 قرار مالك معلّق) ولا يقبله BIGINT على PostgreSQL.
// detail يحمل لقطة القطعة وقت البيع (الوزن والعيار والمنشأ)، كما في `invoices.lines`.
const LINE_SQL = 'INSERT INTO invoice_lines(invoice_id,line_no,store_id,item_id,gp,gp_t,wage_override,fee,cost,metal,wage,stamp,total,detail) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)';
async function writeLines(tx, store, invoiceId, lines) {
  for (const [i, l] of lines.entries()) {
    const detail = { item: l.item };
    const opt = (k) => { const v = l[k]; if (v === undefined || v === null) return null; if (Number.isSafeInteger(v)) return v; detail[k] = v; return null; };
    const row = [invoiceId, i + 1, store, l.item.id, opt('gp'), opt('gp_t'), l.wage_override === undefined ? null : (l.wage_override ? 1 : 0), opt('fee'), opt('cost'), l.metal, l.wage, l.stamp, l.total];
    await tx.run(LINE_SQL, [...row, JSON.stringify(detail)]);
  }
}
function needPos(v, name, max = 1e9) { if (!(typeof v === 'number' && v > 0 && v <= max)) throw bad(`${name} غير صالح`); return v; }
// M1.2b-H1b: عدد منتهٍ لكنه ليس عدداً صحيحاً آمناً. غير المنتهي (NaN/Infinity/نص من إعداد تالف) يبقى لـ checkAml (فشل مغلق، test11) فلا يُرفض هنا.
const unsafeNum = (v) => Number.isFinite(v) && !Number.isSafeInteger(v);
function needCarat(k) { if (!E.CARATS.includes(k)) throw bad('عيار غير صالح'); return k; }

const H = {
  async 'item.add'(c, p) {
    const it = p.item || p;
    if (!ID_RE.test(it.id || '')) throw bad('معرّف القطعة غير صالح');
    const name = String(it.name || '').trim(); if (!name || name.length > 80) throw bad('اسم القطعة مطلوب');
    needPos(it.w, 'الوزن', 100000); needCarat(it.k);
    if (it.origin === E.SCRAP || !(await c.tx.one('SELECT 1 FROM origins WHERE store_id=? AND name=? AND active=1', [c.store, it.origin]))) throw bad('منشأ غير معرَّف أو معطَّل');
    const status = it.status || 'جديد';
    if (!E.HOLD_STATUSES.includes(status)) throw bad('حالة غير صالحة عند الإضافة');
    const ex = await c.tx.one('SELECT store_id FROM items WHERE id=? AND store_id=?', [it.id, c.store]);
    if (ex) { if (ex.store_id !== c.store) throw bad('المعرّف مستخدم'); return { status: 'applied', note: 'exists' }; }
    await insertScoped(c.tx, 'INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,stamp_no,barcode,note,updated_at,added_at,branch_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [it.id, c.store, name, it.w, it.k, it.origin, status, it.stamped ? 1 : 0, it.stamp_no || null, it.barcode || 'GD' + it.id.slice(0, 8), String(it.note || '').slice(0, 120), c.t, c.t, await pickBranch(c, p)]);
    await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, it.id, c.tx)), c.tx);
    await audit(c.db, c.store, c.user, 'إضافة مخزون', `${name} ${it.w}غ عيار ${it.k} ${it.origin}${it.stamped ? '' : ' (غير موسوم)'}${status === 'جديد' ? '' : ' · ' + status}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'item.stamp'(c, p) {
    const it = await getItem(c.db, c.store, p.item_id, c.tx); if (!it) throw new Reject('NOT_FOUND', 'القطعة غير موجودة');
    if (!String(p.stamp_no || '').trim()) throw bad('رقم الوسمة مطلوب');
    await c.tx.run('UPDATE items SET stamped=1,stamp_no=?,ver=ver+1,updated_at=? WHERE id=? AND store_id=?', [String(p.stamp_no).trim(), c.t, it.id, c.store]);
    await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, it.id, c.tx)), c.tx);
    await audit(c.db, c.store, c.user, 'وسم قطعة', `${it.name} · وسمة ${p.stamp_no}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'price.set'(c, p) {
    const pr = p.prices || {}, ok = (v) => Number.isSafeInteger(v) && v > 0; // سقف تقني (H1): عدد صحيح آمن لعمود BIGINT
    for (const k of E.REQUIRED_CARATS) if (!ok(pr[k])) throw bad(`سعر عيار ${k} إلزامي`);
    const given = E.CARATS.filter((k) => pr[k] !== undefined && pr[k] !== null);
    for (const k of given) if (!ok(pr[k])) throw bad(`سعر عيار ${k} غير صالح`);
    for (const k of given) await c.tx.run('INSERT INTO price_history(store_id,t,k,price,by,source) VALUES(?,?,?,?,?,?)', [c.store, c.t, k, pr[k], c.user, p.source === 'api' ? 'api' : 'manual']);
    await chg(c.db, c.store, 'prices', { t: c.t, prices: Object.fromEntries(given.map((k) => [k, pr[k]])), by: c.user }, c.tx);
    if (p.source !== 'api') { // تعديل يدوي يوقف الجلب التلقائي مؤقتاً (Override) حتى لا يستبدله المصدر
      const st = await c.tx.one('SELECT price_source,iqw_override_h FROM stores WHERE id=?', [c.store]);
      if (st.price_source !== 'manual') {
        await c.tx.run('UPDATE stores SET iqw_pause_until=? WHERE id=?', [c.t + st.iqw_override_h * 3600e3, c.store]);
        await audit(c.db, c.store, c.user, 'مصدر الأسعار', `إيقاف الجلب التلقائي ${st.iqw_override_h} ساعات بعد تعديل يدوي`, c.t, c.tx);
      }
    }
    await audit(c.db, c.store, c.user, 'تحديث سعر', given.slice().sort((a, b) => b - a).map((k) => `${k}: ${pr[k]}`).join(' · '), c.t, c.tx);
    return { status: 'applied' };
  },
  async 'wage.set'(c, p) {
    needCarat(p.k);
    const origin = String(p.origin || '').trim();
    if (!origin || origin === E.SCRAP) throw bad('منشأ غير صالح');
    if (!(Number.isSafeInteger(p.fee) && p.fee >= 0)) throw bad('أجرة غير صالحة');
    const old = await c.tx.one('SELECT fee FROM wages WHERE store_id=? AND origin=? AND k=?', [c.store, origin, p.k]);
    await c.tx.run('INSERT INTO origins(store_id,name,active) VALUES(?,?,1) ON CONFLICT DO NOTHING', [c.store, origin]);
    await c.tx.run('INSERT INTO wages(store_id,origin,k,fee) VALUES(?,?,?,?) ON CONFLICT(store_id,origin,k) DO UPDATE SET fee=excluded.fee', [c.store, origin, p.k, p.fee]);
    await chg(c.db, c.store, 'wage', { origin, k: p.k, fee: p.fee }, c.tx);
    await audit(c.db, c.store, c.user, 'تعديل أجور', `${origin} عيار ${p.k}: ${old ? old.fee : '—'} ← ${p.fee}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'attempt.log'(c, p) {
    const L = { later: 'بيع آجل/تقسيط', blocked_item: 'قطعة غير متاحة', mixed: 'كسر مع جديد', abandoned: 'قبض غير مؤكد' };
    if (!L[p.kind]) throw bad('نوع المحاولة غير معروف');
    await audit(c.db, c.store, c.user, p.kind === 'abandoned' ? 'قبض غير مؤكد' : 'محاولة منع', `${L[p.kind]} · ${String(p.detail || '').slice(0, 200)}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'item.setstatus'(c, p) {
    const it = await getItem(c.db, c.store, p.item_id, c.tx); if (!it) throw new Reject('NOT_FOUND', 'القطعة غير موجودة');
    if (!E.HOLD_STATUSES.includes(p.status)) throw bad('حالة غير صالحة');
    if (!E.HOLD_STATUSES.includes(it.status)) throw new Reject('ITEM_UNAVAILABLE', 'لا يمكن تغيير حالة هذه القطعة');
    const note = p.status === 'جديد' ? '' : String(p.note || '').slice(0, 120);
    // 3b PR 3 (القرار 31-ب، L6): الحارس يكرّر الفحص السابق (الحالة الحالية من حالات الحجز)، والصفر يعطي الرفض نفسه
    const up = await c.tx.run('UPDATE items SET status=?,note=?,ver=ver+1,updated_at=? WHERE id=? AND store_id=? AND status IN (?,?,?)', [p.status, note, c.t, it.id, c.store, ...E.HOLD_STATUSES]);
    if (Number(up.changes) !== 1) throw new Reject('ITEM_UNAVAILABLE', 'لا يمكن تغيير حالة هذه القطعة');
    await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, it.id, c.tx)), c.tx);
    await audit(c.db, c.store, c.user, 'تغيير حالة', `${it.name}: ${it.status} ← ${p.status}${note ? ' · ' + note : ''}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'amanah.add'(c, p) {
    const customer = String(p.customer || '').trim(); if (!customer || customer.length > 80) throw bad('اسم الزبون مطلوب');
    needPos(p.w, 'الوزن', 100000); needCarat(p.k);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.due || '')) throw bad('تاريخ الاستحقاق مطلوب');
    if (!['فحص', 'إصلاح', 'ضمان', 'أخرى'].includes(p.reason)) throw bad('سبب الأمانة غير صالح');
    const sig = p.signature ? String(p.signature) : null;
    if (sig && (!sig.startsWith('data:image/') || sig.length > 150000)) throw bad('التوقيع غير صالح');
    const id = ID_RE.test(p.item_id || '') ? p.item_id : 'am-' + c.op.op_id;
    if (await c.tx.one('SELECT 1 FROM items WHERE id=? AND store_id=?', [id, c.store])) return { status: 'applied', note: 'exists' };
    await insertScoped(c.tx, "INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,barcode,note,updated_at,added_at,branch_id) VALUES(?,?,?,?,?,?,'أمانة',1,?,?,?,?,?)",
      [id, c.store, String(p.name || 'أمانة').trim().slice(0, 80), p.w, p.k, 'غير محدد', 'AM' + id.slice(-6), 'أمانة لدى الزبون ' + customer, c.t, c.t, await pickBranch(c, p)]);
    const cid = p.cust_id && (await c.tx.one('SELECT 1 FROM customers WHERE id=? AND store_id=?', [p.cust_id, c.store])) ? p.cust_id : null;
    await c.tx.run('INSERT INTO amanat(item_id,store_id,customer,phone,reason,due,signature,t,cust_id) VALUES(?,?,?,?,?,?,?,?,?)',
      [id, c.store, customer, String(p.phone || '').slice(0, 30) || null, p.reason, p.due, sig, c.t, cid]);
    await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, id, c.tx)), c.tx);
    await audit(c.db, c.store, c.user, 'استلام أمانة', `${customer} · ${p.w}غ عيار ${p.k} · ${p.reason} · استحقاق ${p.due}`, c.t, c.tx);
    return { status: 'applied', item_id: id };
  },
  async 'amanah.return'(c, p) {
    const a = await c.tx.one('SELECT * FROM amanat WHERE store_id=? AND item_id=? AND returned_at IS NULL', [c.store, p.item_id]);
    if (!a) throw new Reject('NOT_FOUND', 'الأمانة غير موجودة أو سُلِّمت سابقاً');
    const up = await c.tx.run('UPDATE amanat SET returned_at=?,returned_by=? WHERE item_id=? AND store_id=? AND returned_at IS NULL', [c.t, c.user, a.item_id, c.store]);
    if (Number(up.changes) !== 1) throw new Reject('NOT_FOUND', 'الأمانة غير موجودة أو سُلِّمت سابقاً'); // 3b PR 3 (L6): الرفض نفسه للفحص السابق
    await c.tx.run("UPDATE items SET status='مُسلَّمة',note=?,ver=ver+1,updated_at=? WHERE id=? AND store_id=?", ['سُلِّمت للزبون ' + a.customer, c.t, a.item_id, c.store]);
    await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, a.item_id, c.tx)), c.tx);
    await audit(c.db, c.store, c.user, 'تسليم أمانة', `${a.customer} · ${p.item_id}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'settings.set'(c, p) {
    const cur = await c.tx.one('SELECT stamp_fee,aml_usd,usd_rate,scrap_pct FROM stores WHERE id=?', [c.store]);
    const lim = { stamp_fee: [0, 1e7], aml_usd: [1, 1e7], usd_rate: [100, 1e5], scrap_pct: [50, 100] }, next = { ...cur }, diff = [];
    for (const k of Object.keys(lim)) if (p[k] !== undefined) {
      if (!Number.isInteger(p[k]) || p[k] < lim[k][0] || p[k] > lim[k][1]) throw bad(`قيمة ${k} غير صالحة`);
      if (p[k] !== cur[k]) diff.push(`${k}: ${cur[k]} ← ${p[k]}`); next[k] = p[k];
    }
    await c.tx.run('UPDATE stores SET stamp_fee=?,aml_usd=?,usd_rate=?,scrap_pct=? WHERE id=?', [next.stamp_fee, next.aml_usd, next.usd_rate, next.scrap_pct, c.store]);
    await chg(c.db, c.store, 'settings', next, c.tx);
    if (diff.length) await audit(c.db, c.store, c.user, 'تعديل إعدادات', diff.join(' · '), c.t, c.tx);
    return { status: 'applied' };
  },
  async 'origin.set'(c, p) {
    const row = await c.tx.one('SELECT active FROM origins WHERE store_id=? AND name=?', [c.store, String(p.name || '')]);
    if (!row) throw new Reject('NOT_FOUND', 'المنشأ غير موجود');
    if (typeof p.active !== 'boolean') throw bad('قيمة غير صالحة');
    await c.tx.run('UPDATE origins SET active=? WHERE store_id=? AND name=?', [p.active ? 1 : 0, c.store, p.name]);
    await chg(c.db, c.store, 'origin', { name: p.name, active: p.active }, c.tx);
    await audit(c.db, c.store, c.user, 'تعديل منشأ', `${p.name}: ${p.active ? 'تفعيل' : 'تعطيل'}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async 'review.mark'(c, p) {
    if (!Number.isSafeInteger(p.seq) || !(await c.tx.one('SELECT 1 FROM audit WHERE store_id=? AND seq=?', [c.store, p.seq]))) throw new Reject('NOT_FOUND', 'السجل غير موجود'); // H1: كسر seq يصل إلى BIGINT فيعطي 22P02
    await c.tx.run('INSERT INTO reviews(store_id,seq,by,t) VALUES(?,?,?,?) ON CONFLICT DO NOTHING', [c.store, p.seq, c.user, c.t]);
    await audit(c.db, c.store, c.user, 'مراجعة', `تمت مراجعة السجل #${p.seq}`, c.t, c.tx);
    return { status: 'applied' };
  },
  async sale(c, p) {
    E.checkNoNetting(p);
    const ids = p.item_ids || [p.item_id];
    if (!Array.isArray(ids) || !ids.length || ids.length > 20 || new Set(ids).size !== ids.length) throw bad('قائمة القطع غير صالحة');
    const rows = [];
    for (const id of ids) rows.push(await getItem(c.db, c.store, id, c.tx));
    if (rows.some((r) => !r)) throw new Reject('NOT_FOUND', 'قطعة غير موجودة');
    E.checkSaleItems(rows);
    E.checkPayment({ pay: p.pay, received: p.received, card: p.card_no });
    if (new Set(rows.map((r) => r.branch_id)).size > 1) throw new Reject('MIXED_BRANCH', 'لا يمكن جمع قطع من فروع مختلفة في فاتورة واحدة');
    const branch = rows[0].branch_id;
    if (c.role !== 'owner' && branch !== c.branch) throw new Reject('WRONG_BRANCH', 'هذه القطعة في فرع آخر');
    let exNo = null;
    if (p.ex_ref || p.ex_op) { // ex_op: معرّف عملية شراء الكسر (للعمل أوفلاين قبل ترقيم الفاتورة)
      exNo = p.ex_op
        ? await c.tx.one("SELECT no FROM invoices WHERE store_id=? AND id=? AND type='scrap'", [c.store, 'inv-' + p.ex_op])
        : await c.tx.one("SELECT no FROM invoices WHERE store_id=? AND no=? AND type='scrap'", [c.store, p.ex_ref]);
      if (!exNo) throw new Reject('EXCHANGE_REF', E.MSG.EXCHANGE_REF);
    }
    const sold = rows.filter((r) => r.status === 'مباع');
    if (sold.length) return { status: 'conflict', reason: 'ITEM_ALREADY_SOLD', message: `بيعت مسبقاً: ${sold.map((r) => r.name).join('، ')}` };
    const st = await c.tx.one('SELECT * FROM stores WHERE id=?', [c.store]), ov = p.wage_overrides || {};
    const lines = [];
    for (const r of rows) {
      const pr = await priceRow(c.db, c.store, r.k, c.t, c.tx), gp = pr.price;
      const o = ov[r.id] !== undefined;
      if (o && !(Number.isSafeInteger(ov[r.id]) && ov[r.id] >= 0)) throw bad('أجرة معدّلة غير صالحة');
      const fee = o ? ov[r.id] : await wageFee(c.db, c.store, r.origin, r.k, c.tx), cost = jparse(r.cost);
      lines.push({ item: itemOut(r), gp, gp_t: pr.t, wage_override: o, fee, cost: cost ? cost.total : null, ...E.priceItem(r, gp, fee, st.stamp_fee, st.mithqal_g) });
    }
    const total = lines.reduce((a, l) => a + l.total, 0);
    if (unsafeNum(total)) throw bad('الإجمالي يتجاوز الحد المسموح'); // M1.2b-H1b: سقف تقني على BIGINT. البنود غير سالبة فالمجموع ≥ أي بند، وهو يغطي البند الواحد غير الآمن (وزن×سعر) كما يغطي مجموع بنود آمنة منفردة؛ يتراجع كل شيء مع النطاق المتداخل
    const aml = E.checkAml(total, { amlUsd: st.aml_usd, usdRate: st.usd_rate, enforce: !!st.aml_enforce }, p.customer);
    const cid = p.cust_id && (await c.tx.one('SELECT 1 FROM customers WHERE id=? AND store_id=?', [p.cust_id, c.store])) ? p.cust_id : null;
    // 3b PR 3 (القرار 31-ب، L6): تعليم القطع مباعةً بحارس يكرّر فحص «بيعت مسبقاً» أعلاه، قبل الترقيم وإدراج الفاتورة. التحديثات في نطاق
    // متداخل: الصفر يرمي علامة خاصة فيتراجع النطاق (ومعه ما عُلّم قبلها)، ثم تُعاد نتيجة التعارض نفسها قبل أي كتابة. العلامة ليست خطأ
    // قاعدة بيانات، والتقاطها بعد تراجع نطاقها لا يخالف (ش).
    let lost = null;
    try {
      await c.tx.tx(async (g) => {
        for (const r of rows) {
          const up = await g.run("UPDATE items SET status='مباع',ver=ver+1,updated_at=? WHERE id=? AND store_id=? AND status!='مباع'", [c.t, r.id, c.store]);
          if (Number(up.changes) !== 1) { lost = r; throw SOLD_RACE; }
        }
      });
    } catch (e) { if (e !== SOLD_RACE) throw e; }
    if (lost) return { status: 'conflict', reason: 'ITEM_ALREADY_SOLD', message: `بيعت مسبقاً: ${lost.name}` };
    const no = await nextNo(c.db, c.store, 'S', c.tx);
    await c.tx.run('INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,card_no,received,customer,ex_ref,device,cust_id,branch_id,aml_flag) VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?)',
      ['inv-' + c.op.op_id, c.store, no, 'sale', c.t, c.user, JSON.stringify(lines), total, p.pay, p.card_no || null, p.customer ? JSON.stringify(p.customer) : null, exNo ? exNo.no : null, c.op.device || null, cid, branch, aml.reason]);
    await writeLines(c.tx, c.store, 'inv-' + c.op.op_id, lines);
    if (aml.flagged) await audit(c.db, c.store, c.user, 'تنبيه امتثال', `${no} · ${aml.reason} · ${total} ${st.currency} · بلا هوية الزبون (قاعدة الهوية معطّلة)`, c.t, c.tx);
    for (const r of rows) await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, r.id, c.tx)), c.tx);
    for (const l of lines.filter((l) => l.wage_override)) await audit(c.db, c.store, c.user, 'تعديل مصنعية', `${no} · ${l.item.name}: ← ${l.fee}`, c.t, c.tx);
    await chg(c.db, c.store, 'invoice', { no, type: 'sale', t: c.t, total, pay: p.pay, by: c.user }, c.tx);
    await audit(c.db, c.store, c.user, p.pay === 'cash' ? 'بيع نقدي' : 'بيع POS', `${no} · ${total} ${st.currency} · قبض مؤكد${exNo ? ' · استبدال ' + exNo.no : ''}`, c.t, c.tx);
    let posVerified = null; // التحقق من POS لا يمنع البيع (قد يصل إشعار المزوّد متأخراً) لكنه يُسجَّل للمراجعة
    if (p.pay === 'card' && st.pos_verify) {
      const tx = await c.tx.one('SELECT * FROM pos_tx WHERE store_id=? AND tx_id=?', [c.store, String(p.card_no)]); // tx هنا صف pos_tx، لا عميل المعاملة c.tx
      posVerified = !!(tx && !tx.used_by && tx.amount === total);
      // 3b PR 3 (L6): الحارس يكرّر شرط «غير مستعملة»؛ الصفر يعطي ما يعطيه الفحص السابق: غير مؤكد ويُسجَّل للمراجعة
      if (posVerified) posVerified = Number((await c.tx.run('UPDATE pos_tx SET used_by=? WHERE store_id=? AND tx_id=? AND used_by IS NULL', [no, c.store, String(p.card_no)])).changes) === 1;
      if (!posVerified) await audit(c.db, c.store, c.user, 'قبض غير مؤكد', `POS غير مؤكد من المزوّد · ${no} · عملية ${p.card_no} · ${total}`, c.t, c.tx);
    }
    return { status: 'applied', invoice_no: no, total, lines, pos_verified: posVerified };
  },
  async 'scrap.buy'(c, p) {
    E.checkNoNetting(p);
    needPos(p.w, 'الوزن', 100000); needCarat(p.k); needPos(p.price, 'سعر الغرام');
    if (p.pay && p.pay !== 'cash') throw new Reject('RIBA_DEFERRED', E.MSG.DEFERRED);
    E.checkPayment({ pay: 'cash', received: p.received });
    // M1.2b-H1b: total محدود دائماً بـ needPos (الوزن ≤ 1e5 والسعر ≤ 1e9 ⇒ ≤ 1e14 < 2^53) فلا حاجة لفحص سلامة إضافي؛ سعر الغرام الكسري (N22) قرار مالك معلّق
    const id = 'ks-' + c.op.op_id, total = Math.round(p.w * p.price), no = await nextNo(c.db, c.store, 'KS', c.tx);
    const sst = await c.tx.one('SELECT aml_usd,usd_rate,aml_enforce FROM stores WHERE id=?', [c.store]);
    const aml = E.checkAml(total, { amlUsd: sst.aml_usd, usdRate: sst.usd_rate, enforce: !!sst.aml_enforce }, p.customer);
    const cid = p.cust_id && (await c.tx.one('SELECT 1 FROM customers WHERE id=? AND store_id=?', [p.cust_id, c.store])) ? p.cust_id : null, br = await pickBranch(c, p);
    await c.tx.run("INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,barcode,updated_at,added_at,branch_id) VALUES(?,?,?,?,?,?,?,1,?,?,?,?)",
      [id, c.store, 'كسر', p.w, p.k, E.SCRAP, E.SCRAP, 'KS' + no.slice(3), c.t, c.t, br]);
    const line = { item: itemOut(await getItem(c.db, c.store, id, c.tx)), gp: p.price, metal: total, wage: 0, stamp: 0, total };
    await c.tx.run('INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received,customer,device,cust_id,branch_id,aml_flag) VALUES(?,?,?,?,?,?,?,?,?,1,?,?,?,?,?)',
      ['inv-' + c.op.op_id, c.store, no, 'scrap', c.t, c.user, JSON.stringify([line]), total, 'cash', p.customer ? JSON.stringify(p.customer) : null, c.op.device || null, cid, br, aml.reason]);
    await writeLines(c.tx, c.store, 'inv-' + c.op.op_id, [line]);
    if (aml.flagged) await audit(c.db, c.store, c.user, 'تنبيه امتثال', `${no} · ${aml.reason} · ${total} د.ع · بلا هوية الزبون (قاعدة الهوية معطّلة)`, c.t, c.tx);
    await chg(c.db, c.store, 'item', line.item, c.tx);
    await chg(c.db, c.store, 'invoice', { no, type: 'scrap', t: c.t, total, pay: 'cash', by: c.user }, c.tx);
    await audit(c.db, c.store, c.user, 'شراء كسر', `${no} · ${p.w}غ عيار ${p.k} · ${total} د.ع`, c.t, c.tx);
    return { status: 'applied', invoice_no: no, total, item_id: id };
  },
};

// نقطة الدخول الوحيدة لأي كتابة. idempotent بمعرّف العملية، وكل رفض يُسجَّل في التدقيق.
// M1.2.11c: معاملة خارجية عبر clientOf(db).tx، والمعالج داخل نقطة حفظ متداخلة tx.tx (الرفض يتراجع عن كتابات المعالج
// فقط، ويبقى سجل التدقيق وصف ops في المعاملة الخارجية).
// M1.2.11-H1: المعالج يتلقى c.tx = عميل نقطة الحفظ المتداخلة (h)، وكل عبارة داخله تمرّ عليه. العميل الخارجي tx لا يُستعمل
// إلا بعد انتهاء النطاق المتداخل (سجل الرفض، والتعارض، وصف ops)، فلا تتداخل عبارات نطاقين. guardOp (منذ H3) غير متزامن ويأخذ tx الخارجية، فتمرّ عبارته على المعاملة نفسها قبل فتح النطاق المتداخل.
// M1.2b-3b PR 3 (القرار 23، L2): أول عبارة قفل صف المتجر، قبل قراءة ops، فتتسلسل عمليات المتجر الواحد على PostgreSQL (op_id
// المكرّر متوازياً، والقطعة نفسها، وسلسلة التدقيق، وترتيب changes.cursor: ح2-5). parent (R3): معاملة المستدعي وقد قفلت المتجر نفسه،
// فتعمل العملية نقطة حفظ داخلها (لـ prices.js في PR 8)؛ وإلا يرمي withStoreTx قبل أي عبارة. خطأ القفل (55P03، 40P01) تقني يصل
// كما هو ولا يُخزَّن في ops (القرار 18، L7).
async function applyOp(db, ctx, op, parent) {
  return withStoreTx(db, ctx.store, parent || null, async (tx) => {
    const done = await tx.one('SELECT result FROM ops WHERE store_id=? AND op_id=?', [ctx.store, op.op_id]);
    if (done) return { ...JSON.parse(done.result), duplicate: true };
    // H1 (القاعدة R): op.t الغائب يبقى `|| now`؛ الحاضر وغير الصحيح (كسر/NaN/نص/ضخم) يُرفض كنتيجة عملية عادية بدل أن يصل إلى BIGINT
    // فيفشل الطلب بـ 500 وتعيد الـ outbox العملية نفسها إلى الأبد. سجل الرفض يستعمل وقت الخادم لا op.t غير الصالح.
    const now = Date.now(), tIn = optInt(op.t), badT = Number.isNaN(tIn), t = badT ? now : Math.min(tIn || now, now);
    const c = { db, store: ctx.store, user: ctx.user.name, role: ctx.user.role, branch: ctx.user.branch_id || 'main', t, op };
    let res;
    try {
      if (!ID_RE.test(op.op_id || '')) throw bad('معرّف العملية غير صالح');
      if (!ROLE_OPS[ctx.user.role] || !ROLE_OPS[ctx.user.role].has(op.type)) throw new Reject('FORBIDDEN', 'لا تملك صلاحية هذه العملية');
      if (!H[op.type]) throw bad('نوع عملية غير معروف');
      if (badT) throw bad('وقت العملية غير صالح'); // M1.2b-H1b: بعد فحص الصلاحية ونوع العملية (غير المخوَّل يتلقى FORBIDDEN لا رسالة الوقت) وقبل guardOp
      const gd = await require('./lib/domain/billing.ts').guardOp(db, ctx.store, op, t, now, tx); // الاشتراك: قراءة فقط/ميزة/حد الفروع
      if (gd) throw new Reject(gd.code, gd.message);
      res = await tx.tx(async (h) => H[op.type]({ ...c, tx: h }, op.payload || {}));
    } catch (e) {
      if (!(e instanceof Reject)) throw e;
      res = { status: 'rejected', code: e.code, message: e.message };
      await audit(db, ctx.store, c.user, COMPLIANCE.has(e.code) ? 'محاولة منع' : 'عملية مرفوضة', `${op.type} · ${e.code}: ${e.message}`, t, tx);
    }
    if (res.status === 'conflict') {
      await tx.run('INSERT INTO conflicts(store_id,op_id,reason,op,t) VALUES(?,?,?,?,?)', [ctx.store, op.op_id, res.reason, JSON.stringify(op), now]);
      await audit(db, ctx.store, c.user, 'تعارض مزامنة', `${op.type} · ${res.message}`, t, tx);
    }
    res = { op_id: op.op_id, ...res };
    if (res.lines) res.lines = res.lines.map(({ cost, ...l }) => l); // لا تُعاد التكلفة في نتيجة العملية
    if (ID_RE.test(op.op_id || '')) await tx.run('INSERT INTO ops(store_id,op_id,result) VALUES(?,?,?)', [ctx.store, op.op_id, JSON.stringify(res)]);
    return res;
  });
}

const api = { applyOp, insertScoped, audit, verifyAudit, chg, itemOut, itemFull, priceAt, priceRow, wageFee, ROLE_OPS, H, getItem, nextNo, bad, needPos, needCarat, ID_RE, jparse, pickBranch, COMPLIANCE };
module.exports = api;
require('./lib/domain/ext.ts').default(api); // M1.4.4: ext.ts (ESM): its registration function is the default export
