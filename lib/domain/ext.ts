// عمليات المرحلتين ٢ و٣: الزبائن وواتساب، الفروع، الإعدادات الموسّعة، الورشة، الموردون والمشتريات، GoAML
// M1.4.4 (docs/migration-plan.md, M1.4): نُقل من ext.js بلا تغيير منطق ولا حذف سطر. ext.js غلاف من سطر للاختبارات، وops.js يستورد هذا
// الملف ويستدعي دالة التسجيل (الصادر الافتراضي) في الموضع نفسه. الأنواع تصف ولا تغيّر: معاملات الدوال وصفوف القاعدة من النوع any.
import crypto from 'node:crypto';
import * as E from './engine.ts';
import { srv } from '../i18n/srv.ts'; // L.11: رسائل هذا الملف في lib/i18n/srv-ar.ts
const { Reject } = E;

type Rec = Record<string, any>;

export default (A?: any) => {
  const { H, ROLE_OPS, insertScoped, audit, chg, itemOut, getItem, nextNo, priceRow, bad, needPos, needCarat, ID_RE, jparse, pickBranch } = A;
  const tok = () => crypto.randomBytes(16).toString('hex');
  const isDate = (s?: any) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  const digits = (s?: any) => String(s || '').replace(/\D/g, '');
  const r3 = (x?: any) => Math.round(x * 1000) / 1000, r2 = (x?: any) => Math.round(x * 100) / 100;
  const phoneOk = (ph?: any) => ph === '' || (ph.length >= 8 && ph.length <= 15);
  const activeOrigin = async (c?: any, o?: any) => o !== E.SCRAP && !!(await c.tx.one('SELECT 1 FROM origins WHERE store_id=? AND name=? AND active=1', [c.store, o]));

  const OWNER_ONLY = ['branch.set', 'item.transfer', 'item.setpub', 'workshop.set', 'workorder.create', 'workorder.status', 'workorder.receive',
    'supplier.set', 'po.create', 'po.receive', 'supplier.pay', 'goaml.mark', 'rec.feedback', 'wa.mark'];
  for (const k of [...OWNER_ONLY, 'customer.set', 'wa.queue']) ROLE_OPS.owner.add(k);
  for (const k of ['customer.set', 'wa.queue']) { ROLE_OPS.seller.add(k); ROLE_OPS.manager.add(k); } // BM.3: المدير كالبائع

  // ---------- الإعدادات (تحلّ محل النسخة الأولى) ----------
  H['settings.set'] = async (c?: any, p?: any) => {
    const cur = await c.tx.one('SELECT stamp_fee,aml_usd,usd_rate,scrap_pct,mithqal_g,currency,dial_code,manager_wa,waste_max_pct,po_tol_pct,lead_days,conc_pct,pos_verify,tpl,aml_enforce FROM stores WHERE id=?', [c.store]);
    const next = { ...cur }, diff = [];
    const num: Record<string, [number, number, number]> = { stamp_fee: [0, 1e7, 1], aml_usd: [1, 1e7, 1], usd_rate: [100, 1e5, 1], scrap_pct: [50, 100, 1], lead_days: [1, 120, 1], conc_pct: [10, 100, 1],
      pos_verify: [0, 1, 1], aml_enforce: [0, 1, 1], mithqal_g: [1, 20, 0], waste_max_pct: [0.1, 50, 0], po_tol_pct: [0, 20, 0] };
    for (const [k, [lo, hi, int]] of Object.entries(num)) if (p[k] !== undefined) {
      const v = typeof p[k] === 'boolean' ? +p[k] : p[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi || (int && !Number.isInteger(v))) throw bad(srv('common.field_value_invalid', { k }));
      if (v !== cur[k]) diff.push(`${k}: ${cur[k]} ← ${v}`); next[k] = v;
    }
    if (p.currency !== undefined) { const v = String(p.currency).trim(); if (!v || v.length > 10) throw bad(srv('ext.currency_code_invalid')); next.currency = v; if (v !== cur.currency) diff.push(`currency: ${cur.currency} ← ${v}`); }
    if (p.dial_code !== undefined) { const v = digits(p.dial_code); if (!/^\d{1,4}$/.test(v)) throw bad(srv('ext.country_code_invalid')); next.dial_code = v; if (v !== cur.dial_code) diff.push(`dial_code: ${cur.dial_code} ← ${v}`); }
    if (p.manager_wa !== undefined) { const v = digits(p.manager_wa); if (!phoneOk(v)) throw bad(srv('ext.manager_wa_invalid')); next.manager_wa = v; if (v !== cur.manager_wa) diff.push(`manager_wa: ${cur.manager_wa || '—'} ← ${v || '—'}`); }
    if (p.tpl !== undefined) { const v = String(p.tpl); if (v.length > 6000) throw bad(srv('ext.templates_too_long')); if (v && (typeof jparse(v) !== 'object' || jparse(v) === null)) throw bad(srv('ext.templates_invalid')); next.tpl = v; if (v !== cur.tpl) diff.push('قوالب الرسائل'); }
    await c.tx.run('UPDATE stores SET stamp_fee=?,aml_usd=?,usd_rate=?,scrap_pct=?,mithqal_g=?,currency=?,dial_code=?,manager_wa=?,waste_max_pct=?,po_tol_pct=?,lead_days=?,conc_pct=?,pos_verify=?,tpl=?,aml_enforce=? WHERE id=?',
      [next.stamp_fee, next.aml_usd, next.usd_rate, next.scrap_pct, next.mithqal_g, next.currency, next.dial_code, next.manager_wa, next.waste_max_pct, next.po_tol_pct, next.lead_days, next.conc_pct, next.pos_verify, next.tpl, next.aml_enforce, c.store]);
    await chg(c.db, c.store, 'settings', next, c.tx);
    if (diff.length) await audit(c.db, c.store, c.user, 'تعديل إعدادات', diff.join(' · '), c.t, c.tx);
    return { status: 'applied' };
  };

  // ---------- الزبائن وواتساب ----------
  H['customer.set'] = async (c?: any, p?: any) => {
    if (!ID_RE.test(p.id || '')) throw bad(srv('ext.customer_id_invalid'));
    const name = String(p.name || '').trim(); if (!name || name.length > 80) throw bad(srv('common.customer_name_required'));
    const phone = digits(p.phone); if (!phoneOk(phone)) throw bad(srv('ext.wa_invalid_digits'));
    const idn = String(p.id_no || '').trim().slice(0, 40), notes = String(p.notes || '').slice(0, 300);
    const img = p.id_image ? String(p.id_image) : null;
    if (img && (!img.startsWith('data:image/') || img.length > 250000)) throw bad(srv('ext.id_image_invalid'));
    const ex = await c.tx.one('SELECT * FROM customers WHERE id=? AND store_id=?', [p.id, c.store]);
    if (!ex) await insertScoped(c.tx, 'INSERT INTO customers(id,store_id,name,phone,id_no,notes,token,id_image,created_at,active) VALUES(?,?,?,?,?,?,?,?,?,1)', [p.id, c.store, name, phone, idn, notes, tok(), img, c.t]);
    else await c.tx.run('UPDATE customers SET name=?,phone=?,id_no=?,notes=?,id_image=COALESCE(?,id_image),active=? WHERE id=? AND store_id=?', [name, phone, idn, notes, img, p.active === false ? 0 : 1, p.id, c.store]);
    await chg(c.db, c.store, 'customer', { id: p.id, name, phone }, c.tx);
    await audit(c.db, c.store, c.user, 'زبون', `${ex ? 'تعديل' : 'إضافة'} ${name}${phone ? ' · واتساب ' + phone : ''}`, c.t, c.tx);
    return { status: 'applied' };
  };
  // P4-S.4 (د3، موافقة المالك الصريحة 2026-12-25): أمر الشراء إلى المورد وأمر الشغل إلى الورشة، وتذكير بتأخّر الاستلام لكلٍّ منهما.
  // للمالك وحده (المشتريات والورشة شاشتاه)، والمرجع أمر المتجر نفسه، والطرف والرقم منه لا من العميل، فلا تذهب الرسالة إلى رقم آخر.
  const PO = { supplier: true, label: 'أمر الشراء', noPhone: 'لا رقم واتساب صالح للمورد' }, WO = { supplier: false, label: 'أمر الشغل', noPhone: 'لا رقم واتساب صالح للورشة' };
  const PARTNER: Record<string, typeof PO> = { po_order: PO, po_late: PO, wo_order: WO, wo_late: WO };
  const KINDS = ['amanat_before', 'amanat_due', 'amanat_late', 'thanks', 'offer', 'custom', 'report', ...Object.keys(PARTNER)];
  H['wa.queue'] = async (c?: any, p?: any) => {
    if (!ID_RE.test(p.id || '')) throw bad(srv('ext.message_id_invalid'));
    const pk = PARTNER[p.kind];
    let phone = digits(p.phone);
    if (!pk && (phone.length < 8 || phone.length > 15)) throw bad(srv('ext.wa_invalid'));
    const text = String(p.text || '').trim(); if (!text || text.length > 1500) throw bad(srv('ext.message_text_required'));
    if (!KINDS.includes(p.kind)) throw bad(srv('ext.message_kind_invalid'));
    const ref = String(p.ref || '').slice(0, 120);
    if (await c.tx.one('SELECT 1 FROM wa_queue WHERE id=? AND store_id=?', [p.id, c.store])) return { status: 'applied', note: 'exists' };
    let sid = null, wid = null;
    if (pk) {
      if (c.role !== 'owner') throw new Reject('FORBIDDEN', srv('ext.messages_owner_only'));
      // عبارات ثابتة لكل طرف (لا اسم جدول من متغيّر، فتفحصها حراس التكافؤ والترتيب على القاعدتين)
      const o = !ref ? null : pk.supplier ? await c.tx.one('SELECT supplier_id party, status FROM purchase_orders WHERE id=? AND store_id=?', [ref, c.store])
        : await c.tx.one('SELECT workshop_id party, status FROM work_orders WHERE id=? AND store_id=?', [ref, c.store]);
      if (!o) throw new Reject('NOT_FOUND', pk.label + ' غير موجود');
      if (p.kind.endsWith('_late') && o.status === 'received') throw bad(pk.label + ' مستلَم، فلا تذكير بتأخّره');
      const party = pk.supplier ? await c.tx.one('SELECT phone FROM suppliers WHERE id=? AND store_id=?', [o.party, c.store])
        : await c.tx.one('SELECT phone FROM workshops WHERE id=? AND store_id=?', [o.party, c.store]);
      phone = digits(party && party.phone);
      if (phone.length < 8 || phone.length > 15) throw bad(pk.noPhone);
      if (pk.supplier) sid = o.party; else wid = o.party;
    }
    if (ref && (p.kind.startsWith('amanat_') || pk) && (await c.tx.one("SELECT 1 FROM wa_queue WHERE store_id=? AND ref=? AND kind=? AND status!='dismissed'", [c.store, ref, p.kind]))) return { status: 'applied', note: 'exists' };
    const cid = !pk && p.cust_id && (await c.tx.one('SELECT 1 FROM customers WHERE id=? AND store_id=?', [p.cust_id, c.store])) ? p.cust_id : null;
    await insertScoped(c.tx, "INSERT INTO wa_queue(id,store_id,t,cust_id,supplier_id,workshop_id,phone,text,kind,ref,status,by,updated_t) VALUES(?,?,?,?,?,?,?,?,?,?,'pending',?,?)", [p.id, c.store, c.t, cid, sid, wid, phone, text, p.kind, ref, c.user, c.t]);
    await audit(c.db, c.store, c.user, 'رسالة واتساب', `جُهِّزت (${p.kind}) إلى ${phone}`, c.t, c.tx);
    return { status: 'applied' };
  };
  H['wa.mark'] = async (c?: any, p?: any) => {
    if (!['opened', 'sent', 'dismissed'].includes(p.status)) throw bad(srv('common.status_invalid'));
    const r = await c.tx.one('SELECT * FROM wa_queue WHERE id=? AND store_id=?', [String(p.id || ''), c.store]);
    if (!r) throw new Reject('NOT_FOUND', srv('ext.message_missing'));
    await c.tx.run('UPDATE wa_queue SET status=?,updated_t=? WHERE id=? AND store_id=?', [p.status, c.t, r.id, c.store]);
    // @ts-expect-error TS7053: فهرسة جدول النصوص بحالة الرسالة كما في ext.js، بلا تغيير في النص المنفَّذ
    await audit(c.db, c.store, c.user, 'رسالة واتساب', `${{ opened: 'فُتح واتساب', sent: 'تم الإرسال', dismissed: 'أُهملت' }[p.status]} · ${r.phone}`, c.t, c.tx);
    return { status: 'applied' };
  };

  // ---------- الفروع والنقل والعرض للزبائن ----------
  H['branch.set'] = async (c?: any, p?: any) => {
    const id = String(p.id || '').trim();
    if (!/^[A-Za-z0-9_-]{2,30}$/.test(id)) throw bad(srv('ext.branch_code_invalid'));
    const name = String(p.name || '').trim(); if (!name || name.length > 60) throw bad(srv('ext.branch_name_required'));
    const active = p.active === false ? 0 : 1;
    if (id === 'main' && !active) throw bad(srv('ext.main_branch_locked'));
    // INV.2: فرع جديد يأخذ رقمه في رقم الفاتورة الآن (بعد أكبر رقم، والرئيسي 1)، والقائم يبقى برقمه لأن ON CONFLICT لا يمسّ no
    const no = id === 'main' ? null : await A.nextBranchNo(c.tx, c.store);
    await c.tx.run('INSERT INTO branches(id,store_id,name,active,no) VALUES(?,?,?,?,?) ON CONFLICT(store_id,id) DO UPDATE SET name=excluded.name,active=excluded.active', [id, c.store, name, active, no]);
    await chg(c.db, c.store, 'branch', { id, name, active: !!active }, c.tx);
    await audit(c.db, c.store, c.user, 'فرع', `${name} (${id}) ${active ? 'فعّال' : 'معطَّل'}`, c.t, c.tx);
    return { status: 'applied' };
  };
  H['item.transfer'] = async (c?: any, p?: any) => {
    const it = await getItem(c.db, c.store, p.item_id, c.tx); if (!it) throw new Reject('NOT_FOUND', srv('common.item_not_found'));
    if (!['جديد', 'كسر'].includes(it.status)) throw new Reject('ITEM_UNAVAILABLE', srv('ext.move_new_scrap_only'));
    const to = String(p.to || ''); if (to === it.branch_id) throw bad(srv('ext.item_same_branch'));
    if (!(await c.tx.one('SELECT 1 FROM branches WHERE store_id=? AND id=? AND active=1', [c.store, to]))) throw bad(srv('ext.branch_missing'));
    // 3b PR 4 (القرار 31-ب، L6): الحارس يكرّر فحص الحالة أعلاه، والصفر يرمي الرفض نفسه
    const up = await c.tx.run("UPDATE items SET branch_id=?,ver=ver+1,updated_at=? WHERE id=? AND store_id=? AND status IN ('جديد','كسر')", [to, c.t, it.id, c.store]);
    if (Number(up.changes) !== 1) throw new Reject('ITEM_UNAVAILABLE', srv('ext.move_new_scrap_only'));
    await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, it.id, c.tx)), c.tx);
    await audit(c.db, c.store, c.user, 'نقل مخزون', `${it.name} ${it.w}غ: ${it.branch_id} ← ${to}`, c.t, c.tx);
    return { status: 'applied' };
  };
  H['item.setpub'] = async (c?: any, p?: any) => {
    const it = await getItem(c.db, c.store, p.item_id, c.tx); if (!it) throw new Reject('NOT_FOUND', srv('common.item_not_found'));
    if (typeof p.pub !== 'boolean') throw bad(srv('common.value_invalid'));
    await c.tx.run('UPDATE items SET pub=?,ver=ver+1 WHERE id=? AND store_id=?', [p.pub ? 1 : 0, it.id, c.store]);
    await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, it.id, c.tx)), c.tx);
    await audit(c.db, c.store, c.user, 'عرض للزبائن', `${it.name}: ${p.pub ? 'معروضة' : 'مخفية'}`, c.t, c.tx);
    return { status: 'applied' };
  };

  // ---------- الورشة (US-701..705) ----------
  H['workshop.set'] = async (c?: any, p?: any) => {
    if (!ID_RE.test(p.id || '')) throw bad(srv('ext.workshop_id_invalid'));
    const name = String(p.name || '').trim(); if (!name || name.length > 80) throw bad(srv('ext.workshop_name_required'));
    const phone = digits(p.phone); if (!phoneOk(phone)) throw bad(srv('ext.phone_invalid'));
    const ex = await c.tx.one('SELECT * FROM workshops WHERE id=? AND store_id=?', [p.id, c.store]);
    if (!ex) await insertScoped(c.tx, 'INSERT INTO workshops(id,store_id,name,phone,token,active) VALUES(?,?,?,?,?,1)', [p.id, c.store, name, phone, tok()]);
    else await c.tx.run('UPDATE workshops SET name=?,phone=?,active=? WHERE id=? AND store_id=?', [name, phone, p.active === false ? 0 : 1, p.id, c.store]);
    await chg(c.db, c.store, 'workshop', { id: p.id, name }, c.tx);
    await audit(c.db, c.store, c.user, 'ورشة', `${ex ? 'تعديل' : 'إضافة'} ${name}`, c.t, c.tx);
    return { status: 'applied' };
  };
  H['workorder.create'] = async (c?: any, p?: any) => {
    if (!ID_RE.test(p.id || '')) throw bad(srv('ext.wo_id_invalid'));
    if (await c.tx.one('SELECT 1 FROM work_orders WHERE id=? AND store_id=?', [p.id, c.store])) return { status: 'applied', note: 'exists' };
    const ws = await c.tx.one('SELECT * FROM workshops WHERE id=? AND store_id=? AND active=1', [String(p.workshop_id || ''), c.store]);
    if (!ws) throw new Reject('NOT_FOUND', srv('ext.workshop_missing'));
    if (!isDate(p.due)) throw bad(srv('ext.expected_date_required'));
    const ids = Array.isArray(p.item_ids) ? p.item_ids : [];
    if (new Set(ids).size !== ids.length || ids.length > 100) throw bad(srv('common.items_invalid'));
    const items = [];
    for (const id of ids) items.push(await getItem(c.db, c.store, id, c.tx));
    if (items.some((i?: any) => !i)) throw new Reject('NOT_FOUND', srv('common.item_missing'));
    if (items.some((i?: any) => !['جديد', 'كسر'].includes(i.status))) throw new Reject('ITEM_UNAVAILABLE', srv('ext.send_new_scrap_only'));
    let k = p.k, w_in = p.w_in;
    if (items.length) { k = items[0].k; if (items.some((i?: any) => i.k !== k)) throw bad(srv('ext.mixed_carats')); w_in = r3(items.reduce((a?: any, i?: any) => a + i.w, 0)); }
    needCarat(k); needPos(w_in, 'الوزن الداخل', 1e6); needPos(p.w_expected, 'الوزن المتوقع', 1e6);
    if (p.w_expected > w_in * 1.001) throw bad(srv('ext.weight_expected_over_in'));
    const gp = (await priceRow(c.db, c.store, k, c.t, c.tx)).price; if (!gp) throw new Reject('PRICE_NOT_SET', srv('engine.price_not_set'));
    const no = await nextNo(c.db, c.store, 'W', c.tx);
    await insertScoped(c.tx, 'INSERT INTO work_orders(id,store_id,no,workshop_id,t_sent,due,w_in,k,descr,w_expected,item_ids,gp_in,by,branch_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [p.id, c.store, no, ws.id, c.t, p.due, w_in, k, String(p.descr || '').slice(0, 200), p.w_expected, JSON.stringify(ids), gp, c.user, await pickBranch(c, p)]);
    for (const i of items) { // 3b PR 4 (L6): الحارس يكرّر فحص الحالة؛ الصفر يرمي الرفض نفسه فيتراجع نطاق المعالج كله (الترقيم والأمر والقطع قبلها)
      const up = await c.tx.run("UPDATE items SET status='عند الورشة',note=?,ver=ver+1,updated_at=? WHERE id=? AND store_id=? AND status IN ('جديد','كسر')", [no, c.t, i.id, c.store]);
      if (Number(up.changes) !== 1) throw new Reject('ITEM_UNAVAILABLE', srv('ext.send_new_scrap_only'));
      await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, i.id, c.tx)), c.tx);
    }
    await audit(c.db, c.store, c.user, 'أمر شغل', `${no} · ${ws.name} · ${w_in}غ عيار ${k} · تسليم ${p.due}`, c.t, c.tx);
    return { status: 'applied', order_no: no };
  };
  H['workorder.status'] = async (c?: any, p?: any) => {
    if (!['in_production', 'ready'].includes(p.status)) throw bad(srv('common.status_invalid'));
    const o = await c.tx.one("SELECT * FROM work_orders WHERE id=? AND store_id=? AND status!='received'", [String(p.id || ''), c.store]);
    if (!o) throw new Reject('NOT_FOUND', srv('ext.wo_missing'));
    const up = await c.tx.run("UPDATE work_orders SET status=? WHERE id=? AND store_id=? AND status!='received'", [p.status, o.id, c.store]);
    if (Number(up.changes) !== 1) throw new Reject('NOT_FOUND', srv('ext.wo_missing')); // 3b PR 4 (L6): الرفض نفسه للفحص السابق
    await audit(c.db, c.store, c.user, 'أمر شغل', `${o.no}: ${p.status === 'ready' ? 'جاهز للاستلام' : 'قيد التصنيع'}`, c.t, c.tx);
    return { status: 'applied' };
  };
  H['workorder.receive'] = async (c?: any, p?: any) => {
    const o = await c.tx.one('SELECT * FROM work_orders WHERE id=? AND store_id=?', [String(p.id || ''), c.store]);
    if (!o || o.status === 'received') throw new Reject('NOT_FOUND', srv('ext.wo_missing_received_before'));
    const items = Array.isArray(p.items) ? p.items : [];
    if (!items.length || items.length > 200) throw bad(srv('ext.receive_items_200'));
    const seen = new Set();
    for (const it of items) {
      if (!ID_RE.test(it.id || '') || seen.has(it.id) || await c.tx.one('SELECT 1 FROM items WHERE id=? AND store_id=?', [it.id, c.store])) throw bad(srv('ext.item_id_dup'));
      seen.add(it.id);
      if (!String(it.name || '').trim()) throw bad(srv('common.item_name_required')); needPos(it.w, 'وزن القطعة', 1e5);
      if (it.k !== o.k) throw bad(srv('ext.receive_carat_mismatch', { k: o.k }));
      if (!(await activeOrigin(c, it.origin))) throw bad(srv('common.origin_unknown'));
    }
    const fee = p.fee === undefined ? 0 : p.fee; if (!Number.isSafeInteger(fee) || fee < 0) throw bad(srv('ext.workshop_fee_invalid'));
    const w_out = r3(items.reduce((a?: any, i?: any) => a + i.w, 0));
    if (w_out > o.w_in * 1.001) throw new Reject('OUTPUT_EXCEEDS_INPUT', srv('ext.weight_out_over_in'));
    const loss_g = r3(Math.max(0, o.w_in - w_out)), loss_pct = r2(loss_g / o.w_in * 100);
    const st = await c.tx.one('SELECT stamp_fee,waste_max_pct,currency FROM stores WHERE id=?', [c.store]);
    const insSql = "INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,stamp_no,barcode,note,updated_at,cost,added_at,branch_id) VALUES(?,?,?,?,?,?,'جديد',?,?,?,?,?,?,?,?)";
    let total_cost = Math.round(o.w_in * o.gp_in) + fee + st.stamp_fee * items.length;
    if (!Number.isSafeInteger(total_cost)) throw bad(srv('common.total_over_limit')); // M1.2b-H1b: سقف تقني على BIGINT (الوزن×سعر الخام والأجرة وجمع الأختام كلها آمنة منفردة)
    for (const it of items) {
      const share = it.w / w_out;
      const cost: Rec = { metal: Math.round(it.w * o.gp_in), loss: Math.round(loss_g * o.gp_in * share), workshop: Math.round(fee * share), stamp: st.stamp_fee, src: 'workshop', ref: o.no };
      cost.total = cost.metal + cost.loss + cost.workshop + cost.stamp;
      await insertScoped(c.tx, insSql, [it.id, c.store, String(it.name).trim().slice(0, 80), it.w, it.k, it.origin, it.stamped ? 1 : 0, it.stamp_no || null, it.barcode || 'GD' + it.id.slice(0, 8), 'من ' + o.no, c.t, JSON.stringify(cost), c.t, o.branch_id], 'معرّف قطعة غير صالح أو مكرر');
      await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, it.id, c.tx)), c.tx);
    }
    // M14: تُستهلك القطعة ما دامت عند الورشة وحدها؛ غير ذلك (بيعت أو أُعيدت) يتراجع الاستلام كله بالرفض القائم
    for (const id of jparse(o.item_ids, [])) { const was = await getItem(c.db, c.store, id, c.tx); if (!was || was.status !== 'عند الورشة') throw new Reject('ITEM_UNAVAILABLE', srv('ops.status_locked')); await c.tx.run("UPDATE items SET status='مُسلَّمة',note=?,ver=ver+1,updated_at=? WHERE id=? AND store_id=?", ['استُهلكت في ' + o.no, c.t, id, c.store]); await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, id, c.tx)), c.tx); }
    const dueEnd = Date.parse(o.due + 'T23:59:59'), late = c.t > dueEnd ? Math.ceil((c.t - dueEnd) / 864e5) : 0;
    // 3b PR 4 (L6): الحارس يكرّر فحص «مُستلَم سابقاً»؛ الصفر يرمي الرفض نفسه فيتراجع نطاق المعالج كله (القطع المُدرجة والمستهلكة)
    const up = await c.tx.run("UPDATE work_orders SET status='received',received_t=?,w_out=?,loss_g=?,loss_pct=?,fee=?,total_cost=?,late_days=?,note=? WHERE id=? AND store_id=? AND status!='received'",
      [c.t, w_out, loss_g, loss_pct, fee, total_cost, late, String(p.note || '').slice(0, 200), o.id, c.store]);
    if (Number(up.changes) !== 1) throw new Reject('NOT_FOUND', srv('ext.wo_missing_received_before'));
    await audit(c.db, c.store, c.user, 'استلام من الورشة', `${o.no} · داخل ${o.w_in}غ خارج ${w_out}غ · هدر ${loss_pct}%${late ? ' · تأخير ' + late + ' يوم' : ''}`, c.t, c.tx);
    const warning = loss_pct > st.waste_max_pct;
    if (warning) await audit(c.db, c.store, c.user, 'هدر مرتفع', `${o.no} · ${loss_pct}% (الحد ${st.waste_max_pct}%)`, c.t, c.tx);
    return { status: 'applied', loss_pct, loss_g, warning, total_cost, late_days: late };
  };

  // ---------- الموردون والمشتريات (US-801..805) ----------
  H['supplier.set'] = async (c?: any, p?: any) => {
    if (!ID_RE.test(p.id || '')) throw bad(srv('ext.supplier_id_invalid'));
    const name = String(p.name || '').trim(); if (!name || name.length > 80) throw bad(srv('ext.supplier_name_required'));
    const phone = digits(p.phone); if (!phoneOk(phone)) throw bad(srv('ext.phone_invalid'));
    const ex = await c.tx.one('SELECT * FROM suppliers WHERE id=? AND store_id=?', [p.id, c.store]);
    if (!ex) await insertScoped(c.tx, 'INSERT INTO suppliers(id,store_id,name,phone,notes,active) VALUES(?,?,?,?,?,1)', [p.id, c.store, name, phone, String(p.notes || '').slice(0, 300)]);
    else await c.tx.run('UPDATE suppliers SET name=?,phone=?,notes=?,active=? WHERE id=? AND store_id=?', [name, phone, String(p.notes || '').slice(0, 300), p.active === false ? 0 : 1, p.id, c.store]);
    await audit(c.db, c.store, c.user, 'مورد', `${ex ? 'تعديل' : 'إضافة'} ${name}`, c.t, c.tx);
    return { status: 'applied' };
  };
  const CUR = ['IQD', 'USD', 'AED', 'SAR', 'EUR'];
  H['po.create'] = async (c?: any, p?: any) => {
    if (!ID_RE.test(p.id || '')) throw bad(srv('ext.po_id_invalid'));
    if (await c.tx.one('SELECT 1 FROM purchase_orders WHERE id=? AND store_id=?', [p.id, c.store])) return { status: 'applied', note: 'exists' };
    const sp = await c.tx.one('SELECT * FROM suppliers WHERE id=? AND store_id=? AND active=1', [String(p.supplier_id || ''), c.store]);
    if (!sp) throw new Reject('NOT_FOUND', srv('ext.supplier_inactive'));
    if (!CUR.includes(p.currency)) throw bad(srv('ext.currency_unsupported'));
    const fx = p.currency === 'IQD' ? 1 : needPos(p.fx_rate, 'سعر الصرف', 1e6);
    const lines = Array.isArray(p.lines) ? p.lines : [];
    if (!lines.length || lines.length > 30) throw bad(srv('ext.order_lines_30'));
    const L = [];
    for (const l of lines) { needPos(l.w, 'وزن البند', 1e6); needCarat(l.k); needPos(l.price, 'سعر الغرام'); if (!(await activeOrigin(c, l.origin))) throw bad(srv('common.origin_unknown')); L.push({ w: l.w, k: l.k, origin: l.origin, price: l.price }); }
    const ship = p.shipping === undefined ? 0 : p.shipping, fees = p.fees === undefined ? 0 : p.fees;
    if (!Number.isSafeInteger(ship) || ship < 0 || !Number.isSafeInteger(fees) || fees < 0) throw bad(srv('ext.shipping_invalid'));
    if (!isDate(p.due)) throw bad(srv('ext.delivery_date_required'));
    const no = await nextNo(c.db, c.store, 'P', c.tx);
    await insertScoped(c.tx, 'INSERT INTO purchase_orders(id,store_id,no,supplier_id,currency,fx_rate,lines,shipping,fees,due,created_t,by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      [p.id, c.store, no, sp.id, p.currency, fx, JSON.stringify(L), ship, fees, p.due, c.t, c.user]);
    await audit(c.db, c.store, c.user, 'أمر شراء', `${no} · ${sp.name} · ${r3(L.reduce((a, l) => a + l.w, 0))}غ · ${p.currency}`, c.t, c.tx);
    return { status: 'applied', po_no: no };
  };
  H['po.receive'] = async (c?: any, p?: any) => {
    const po = await c.tx.one('SELECT * FROM purchase_orders WHERE id=? AND store_id=?', [String(p.po_id || ''), c.store]);
    if (!po || po.status === 'received') throw new Reject('NOT_FOUND', srv('ext.po_missing'));
    const lines = jparse(po.lines, []), items = Array.isArray(p.items) ? p.items : [];
    if (!items.length || items.length > 300) throw bad(srv('ext.receive_items_300'));
    const seen = new Set(), got: Rec = {};
    for (const it of items) {
      if (!ID_RE.test(it.id || '') || seen.has(it.id) || await c.tx.one('SELECT 1 FROM items WHERE id=? AND store_id=?', [it.id, c.store])) throw bad(srv('ext.item_id_dup'));
      seen.add(it.id);
      const L = lines[it.line]; if (!L) throw bad(srv('ext.line_invalid'));
      if (!String(it.name || '').trim()) throw bad(srv('common.item_name_required')); needPos(it.w, 'وزن القطعة', 1e5);
      if (it.k !== L.k || it.origin !== L.origin) throw bad(srv('ext.item_line_mismatch'));
      got[it.line] = (got[it.line] || 0) + it.w;
    }
    const prev: Rec = {}; for (const r of await c.tx.all('SELECT detail FROM po_receipts WHERE po_id=? AND store_id=? ORDER BY t, id', [po.id, c.store])) for (const [i, w] of Object.entries(jparse(r.detail, {}).lines || {})) prev[i] = (prev[i] || 0) + w;
    const cum = lines.map((_?: any, i?: any) => r3((prev[i] || 0) + (got[i] || 0)));
    const closing = p.close === true, st = await c.tx.one('SELECT po_tol_pct FROM stores WHERE id=?', [c.store]);
    const over: any[] = [];
    if (closing) lines.forEach((L?: any, i?: any) => { const diff = r3(cum[i] - L.w), pct = r2(Math.abs(diff) / L.w * 100); if (pct > st.po_tol_pct) over.push({ line: i, ordered: L.w, received: cum[i], diff, pct }); });
    if (over.length && !(p.confirm === true && String(p.note || '').trim()))
      throw new Reject('VARIANCE_UNCONFIRMED', srv('ext.variance_unconfirmed', { pct: st.po_tol_pct, n: over.length, lines: over.map((o) => String(srv('ext.variance_line', { n: o.line + 1, diff: `${o.diff > 0 ? '+' : ''}${o.diff}` }))).join('، ') }));
    const totalOrdered = lines.reduce((a?: any, l?: any) => a + l.w, 0), extra = po.shipping + po.fees;
    const insSql = "INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,stamp_no,barcode,note,updated_at,cost,added_at,branch_id) VALUES(?,?,?,?,?,?,'جديد',?,?,?,?,?,?,?,?)";
    let value = 0, extraSum = 0, w_total = 0, unstamped = 0;
    const branch = await pickBranch(c, p);
    for (const it of items) {
      const L = lines[it.line], metal = Math.round(it.w * L.price * po.fx_rate), ex = Math.round(extra * it.w / totalOrdered);
      value += metal; extraSum += ex; w_total += it.w;
      if (!Number.isSafeInteger(metal) || !Number.isSafeInteger(ex) || !Number.isSafeInteger(value) || !Number.isSafeInteger(extraSum)) throw bad(srv('ext.receive_over_limit')); // H1: سقف تقني (حدود needPos وحدها تسمح بـ 1e20)
      if (!it.stamped) unstamped++;
      await insertScoped(c.tx, insSql, [it.id, c.store, String(it.name).trim().slice(0, 80), it.w, it.k, it.origin, it.stamped ? 1 : 0, it.stamp_no || null, it.barcode || 'GD' + it.id.slice(0, 8), 'من ' + po.no, c.t, JSON.stringify({ metal, extra: ex, total: metal + ex, src: 'po', ref: po.no }), c.t, branch], 'معرّف قطعة غير صالح أو مكرر');
      await chg(c.db, c.store, 'item', itemOut(await getItem(c.db, c.store, it.id, c.tx)), c.tx);
    }
    // L12: وكذلك معرّف سند الاستلام على SQLite
    await insertScoped(c.tx, 'INSERT INTO po_receipts(id,store_id,po_id,t,by,w_total,value_iqd,extra_iqd,unstamped,pieces,closing,detail,note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ['rc-' + c.op.op_id, c.store, po.id, c.t, c.user, r3(w_total), value, extraSum, unstamped, items.length, closing ? 1 : 0, JSON.stringify({ lines: got, over }), String(p.note || '').slice(0, 200)], srv('ops.id_used'));
    // 3b PR 4 (L6): الحارس يكرّر فحص «مُغلَق»؛ الصفر يرمي الرفض نفسه فيتراجع نطاق المعالج كله (القطع وصف الاستلام)
    const up = await c.tx.run("UPDATE purchase_orders SET status=?,received_t=? WHERE id=? AND store_id=? AND status!='received'", [closing ? 'received' : 'partial', closing ? c.t : null, po.id, c.store]);
    if (Number(up.changes) !== 1) throw new Reject('NOT_FOUND', srv('ext.po_missing'));
    await audit(c.db, c.store, c.user, 'استلام مشتريات', `${po.no} · ${r3(w_total)}غ · ${items.length} قطعة${closing ? ' · إغلاق' : ''}${unstamped ? ' · غير موسومة ' + unstamped : ''}`, c.t, c.tx);
    if (over.length) await audit(c.db, c.store, c.user, 'فرق وزن مورد', `${po.no} · ${over.map((o) => `بند ${o.line + 1}: ${o.diff}غ (${o.pct}%)`).join(' · ')}`, c.t, c.tx);
    return { status: 'applied', closed: closing, variance: over, value_iqd: value, extra_iqd: extraSum };
  };
  H['supplier.pay'] = async (c?: any, p?: any) => {
    if (!ID_RE.test(p.id || '')) throw bad(srv('ext.payment_id_invalid'));
    if (await c.tx.one('SELECT 1 FROM supplier_payments WHERE id=? AND store_id=?', [p.id, c.store])) return { status: 'applied', note: 'exists' };
    const sp = await c.tx.one('SELECT * FROM suppliers WHERE id=? AND store_id=?', [String(p.supplier_id || ''), c.store]);
    if (!sp) throw new Reject('NOT_FOUND', srv('ext.supplier_missing'));
    if (!Number.isSafeInteger(p.amount) || p.amount <= 0) throw bad(srv('ext.amount_invalid'));
    await insertScoped(c.tx, 'INSERT INTO supplier_payments(id,store_id,supplier_id,t,amount,note,by) VALUES(?,?,?,?,?,?,?)', [p.id, c.store, sp.id, c.t, p.amount, String(p.note || '').slice(0, 200), c.user]);
    await audit(c.db, c.store, c.user, 'دفعة مورد', `${sp.name} · ${p.amount}`, c.t, c.tx);
    return { status: 'applied' };
  };

  // ---------- الامتثال: GoAML وتغذية راجعة للتوصيات ----------
  H['goaml.mark'] = async (c?: any, p?: any) => {
    if (!['exported', 'reported'].includes(p.status)) throw bad(srv('common.status_invalid'));
    if (!(await c.tx.one('SELECT 1 FROM invoices WHERE store_id=? AND no=?', [c.store, String(p.invoice_no || '')]))) throw new Reject('NOT_FOUND', srv('ext.invoice_missing'));
    await c.tx.run('INSERT INTO goaml(store_id,invoice_no,status,ref,t,by) VALUES(?,?,?,?,?,?) ON CONFLICT(store_id,invoice_no) DO UPDATE SET status=excluded.status,ref=excluded.ref,t=excluded.t,by=excluded.by',
      [c.store, p.invoice_no, p.status, String(p.ref || '').slice(0, 60), c.t, c.user]);
    await audit(c.db, c.store, c.user, 'GoAML', `${p.invoice_no} · ${p.status === 'reported' ? 'سُجِّل في المنصة' : 'صُدِّرت بياناته'}${p.ref ? ' · مرجع ' + p.ref : ''}`, c.t, c.tx);
    return { status: 'applied' };
  };
  H['rec.feedback'] = async (c?: any, p?: any) => {
    if (!/^[^|]{1,40}\|\d{1,2}$/.test(String(p.cat || '')) || typeof p.accepted !== 'boolean') throw bad(srv('ext.data_invalid'));
    await c.tx.run('INSERT INTO rec_feedback(store_id,cat,accepted,t) VALUES(?,?,?,?)', [c.store, p.cat, p.accepted ? 1 : 0, c.t]);
    return { status: 'applied' };
  };
};
