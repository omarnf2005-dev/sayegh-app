'use strict';
// مصدر أسعار الذهب التلقائي: IQWealth (https://iraqsm.com/api/v1/gold) — طبقة محوّل قابلة لإضافة مصدر ثانٍ
const crypto = require('node:crypto');
const { applyOp, audit } = require('./ops');
const { clientOf, withTx } = require('./lib/db/client-of.ts');

const BASE = () => process.env.IQW_BASE || 'https://iraqsm.com/api/v1';
const DAILY_LIMIT = 90; // الخطة المجانية = 100 طلب/يوم؛ نتوقف قبلها بهامش أمان
const secret = () => process.env.DATA_KEY || process.env.JWT_SECRET || '';
const kdf = () => crypto.createHash('sha256').update('dhahab-key|' + secret()).digest();
const jp = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
const today = (t) => new Date(t).toISOString().slice(0, 10);
// قفل مؤقت لكل متجر (M1.2.11c): طابور وعود لكل مقبض ثم لكل متجر. يُسلسل كتلة 2 في syncStore وجسم applyPending
// لأن await applyOp كسر ذرّيتهما. لا يُمسَك أثناء الجلب. يُحرَّر في finally ولا يغيّر الخطأ ولا القيمة المُعادة.
const storeLocks = new WeakMap();
async function withStoreLock(db, id, fn) {
  let m = storeLocks.get(db);
  if (!m) storeLocks.set(db, (m = new Map()));
  const prev = m.get(id);
  let release;
  const mine = new Promise((r) => { release = r; });
  m.set(id, mine);
  try { if (prev) await prev; return await fn(); } finally { release(); if (m.get(id) === mine) m.delete(id); }
}

// ---- تشفير مفتاح API في قاعدة البيانات (AES-256-GCM) بمفتاح مشتق من JWT_SECRET أو DATA_KEY
function enc(plain) {
  if (!secret()) throw Object.assign(new Error('اضبط JWT_SECRET (أو DATA_KEY) قبل حفظ مفتاح API بأمان'), { code: 'NO_SECRET' });
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', kdf(), iv), ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
function dec(s) {
  if (!s || !s.startsWith('v1:') || !secret()) return '';
  try { const b = Buffer.from(s.slice(3), 'base64'), d = crypto.createDecipheriv('aes-256-gcm', kdf(), b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); } catch { return ''; }
}

// ---- قارئ مرن: الصيغة الفعلية لـ IQWealth هي data.gramByCarat = [{karat,iqd,usd,mithqalIqd}] (+ previous/history/iraqi لا تُقرأ كأسعار حالية)
// ويقبل أيضاً صيغاً أخرى: karat_24:{gram,mithqal} أو 24:120000 أو مصفوفة على الجذر أو data.gold
const num = (...xs) => { for (const x of xs) { const n = parseFloat(String(x ?? '').replace(/,/g, '')); if (Number.isFinite(n) && n > 0) return n; } return NaN; };
const brief = (x) => (x == null ? null : (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 300));
function parseGold(json) {
  const data = json && typeof json.data === 'object' && json.data && !Array.isArray(json.data) ? json.data : json;
  const root = (data && (data.gold || data.prices)) || data, prices = {}, mithqal = {};
  let via = '';
  const take = (key, v) => {
    const m = /^(?:karat|gold|k|عيار)?[_\s-]*(\d{1,2})(?:k|kt|karat)?$/i.exec(String(key).trim()); if (!m) return;
    const c = +m[1]; if (![9, 14, 18, 21, 22, 24].includes(c)) return;
    let g = NaN, mi = NaN;
    if (typeof v === 'number' || typeof v === 'string') g = num(v);
    else if (v && typeof v === 'object') { g = num(v.iqd, v.gram, v.per_gram, v.price_gram, v.g, v.price, v.value); mi = num(v.mithqalIqd, v.mithqal, v.mithqal_price, v.per_mithqal); }
    if (Number.isFinite(g)) prices[c] = Math.round(g);
    if (Number.isFinite(mi)) mithqal[c] = Math.round(mi);
  };
  const arrName = root && !Array.isArray(root) ? ['gramByCarat', 'byCarat', 'karats', 'rows', 'items'].find((k) => Array.isArray(root[k])) : null;
  const arr = Array.isArray(root) ? root : arrName ? root[arrName] : null;
  if (arr) { via = (arrName ? 'data.' + arrName : 'array') + '[]'; arr.forEach((it) => { if (it && typeof it === 'object' && (it.karat !== undefined || it.carat !== undefined)) take(it.karat ?? it.carat, it); }); }
  else if (root && typeof root === 'object') { via = 'karat keys'; Object.entries(root).forEach(([k, v]) => take(k, v)); }
  return { prices, mithqal, ts: (json && (json.asOf || json.generatedAt || json.timestamp || json.updated_at)) || (data && data.timestamp) || null, via, license: brief(json && json.license), attribution: brief(json && json.attribution),
    keys: Object.keys(root && typeof root === 'object' && !Array.isArray(root) ? root : {}).slice(0, 25) };
}
// أسعار منطقية: الإلزامية موجودة وموجبة، والترتيب 24 > 22 > 21 > 18 > 14 > 9
function validate(p) {
  for (const k of [18, 21, 24]) if (!(p[k] > 0)) return `سعر عيار ${k} غير موجود في الاستجابة`;
  const order = [24, 22, 21, 18, 14, 9].filter((k) => p[k]);
  for (let i = 1; i < order.length; i++) if (!(p[order[i - 1]] > p[order[i]])) return `ترتيب الأسعار غير منطقي (عيار ${order[i - 1]} ≤ عيار ${order[i]})`;
  return null;
}
async function fetchGold(key, fetchImpl = fetch) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetchImpl(BASE() + '/gold', { headers: { authorization: 'Bearer ' + key, accept: 'application/json' }, signal: ctl.signal });
    if (r.status === 401 || r.status === 403) throw new Error('مفتاح API مرفوض (HTTP ' + r.status + ')');
    if (r.status === 429) throw new Error('تجاوزت الحد اليومي للطلبات لدى IQWealth (429)');
    if (!r.ok) throw new Error('رد غير متوقع من IQWealth (HTTP ' + r.status + ')');
    return await r.json();
  } catch (e) { throw e.name === 'AbortError' ? new Error('انتهت مهلة الاتصال بـ IQWealth') : e; } finally { clearTimeout(timer); }
}

// ---- عدّاد الطلبات اليومي لحماية حصة الخطة المجانية
function budget(st, now) { const s = jp(st.iqw_status, {}), r = s.req && s.req.d === today(now) ? s.req : { d: today(now), n: 0 }; return { s, r }; }
async function save(db, id, s, tx) { await (tx || clientOf(db)).run('UPDATE stores SET iqw_status=? WHERE id=?', [JSON.stringify(s), id]); }
async function note(db, id, st, ok, msg, now, tx) { // سجّل في التدقيق عند تغيّر الحالة فقط (لا إغراق)؛ tx اختياري (داخل معاملة مفتوحة يُمرَّر)
  const prev = jp(st.iqw_status, {});
  if (ok) { if (prev.ok === false) await audit(db, id, 'IQWealth', 'مصدر الأسعار', 'عاد الجلب التلقائي للعمل', now, tx); }
  else if (prev.ok !== false || prev.msg !== msg) await audit(db, id, 'IQWealth', 'مصدر الأسعار', 'تعذّر الجلب: ' + msg, now, tx);
}
// fin: يدمج في الحالة الحيّة (iqw_status الآن) فلا يضيع req أو pending كتبهما غيرنا أثناء الجلب. القراءة والدمج والحفظ معاملة واحدة؛
// وإن مُرِّرت tx (المسار داخل كتلة 1) تصير نقطة حفظ متداخلة فيها.
async function fin(db, id, now, patch, tx) {
  return withTx(db, tx, async (t) => {
    const live = jp((await t.one('SELECT iqw_status FROM stores WHERE id=?', [id])).iqw_status, {});
    const { r: liveReq } = budget({ iqw_status: JSON.stringify(live) }, now), n = { ...live, ...patch, t: now, req: liveReq };
    await save(db, id, n, t); return n;
  });
}

// سباق التزامن (M1.2.4): الجلب ينتظر الشبكة، وفي الأثناء قد يتغيّر المتجر (تعديل يدوي، اعتماد معلّق، تحويل المصدر، تغيير المفتاح، طلب آخر).
// لذلك: (1) الفحوص وحجز الحصة (قراءة الحالة الحيّة ثم الزيادة ثم الحفظ) معاملة client.tx واحدة قبل الجلب، ولا جلب داخلها،
// (2) بعد الجلب تُعاد القراءة وتُفحص وتُطبَّق وتُحفظ في كتلة 2 تحت withStoreLock (لـ applyOp معاملته الخاصة)،
// (3) تُحفظ الحالة بالدمج في الحالة الحيّة (fin: معاملة واحدة) لا في نسخة قديمة.
// قاعدتان تمنعان التشابك: لا يُستدعى العميل الجذري داخل جسم معاملة (يُمرَّر tx)، ولا يُنتظر withStoreLock داخل معاملة؛
// فصاحب القفل ينتظر طابور العميل، وصاحب المعاملة لا ينتظر القفل أبداً. القفل باقٍ لكتلة 2 وapplyPending حتى تقبل applyOp معاملة مفتوحة.
async function syncStore(db, id, opts = {}) {
  const now = opts.now || Date.now(), fetchImpl = opts.fetchImpl || fetch;
  // ---- كتلة 1 (معاملة واحدة على الحالة الحيّة): الفحوص وحجز الحصة. مسار «لا مفتاح» يدوّن ويدمج داخلها ثم يخرج دون حجز.
  const gate = await clientOf(db).tx(async (t) => {
    const st = await t.one('SELECT * FROM stores WHERE id=?', [id]);
    if (st.price_source !== 'iqwealth') return { out: { skipped: 'manual' } };
    if (!st.iqw_license) return { out: { skipped: 'ack' } };
    const { s, r } = budget(st, now);
    if (!opts.force) {
      if (now < st.iqw_pause_until) return { out: { skipped: 'override' } };
      if (s.t && now - s.t < st.iqw_interval * 60e3) return { out: { skipped: 'interval' } };
    }
    const key = dec(st.iqw_key);
    if (!key) { await note(db, id, st, false, 'لا يوجد مفتاح صالح', now, t); return { out: { ok: false, ...(await fin(db, id, now, { ok: false, msg: 'لا يوجد مفتاح صالح (أعد إدخاله)' }, t)) } }; }
    if (r.n >= DAILY_LIMIT) { return { out: { ok: false, ...(await fin(db, id, now, { ok: false, msg: `بلغنا ${r.n} طلباً اليوم — توقف حفاظاً على حصة الخطة المجانية (100)` }, t)) } }; }
    r.n++; await save(db, id, { ...s, req: r }, t); // حجز الحصة قبل الانتظار
    return { st, key };
  });
  if (gate.out) return gate.out;
  const { st, key } = gate;
  let json, err;
  try { json = await fetchGold(key, fetchImpl); } catch (e) { err = e; }
  // ---- كتلة 2 تحت قفل المتجر (M1.2.11c): إعادة القراءة ثم الفحص ثم التطبيق (await applyOp) ثم الحفظ، دون تداخل مع كتلة 2 أخرى أو applyPending
  return withStoreLock(db, id, async () => {
    const cur = await clientOf(db).one('SELECT * FROM stores WHERE id=?', [id]);
    if (cur.price_source !== 'iqwealth') return { skipped: 'manual' };
    if (!cur.iqw_license) return { skipped: 'ack' };
    if (cur.iqw_key !== st.iqw_key) return { skipped: 'key' }; // المفتاح تغيّر أثناء الجلب: لا تُطبَّق نتيجة المفتاح القديم
    if (!opts.force && now < cur.iqw_pause_until) return { skipped: 'override' };
    try {
      if (err) throw err;
      const p = parseGold(json), bad = validate(p.prices);
      if (bad) throw new Error(bad);
      const last = {}; for (const k of [18, 21, 24, 22]) { const x = await clientOf(db).one('SELECT price,t FROM price_history WHERE store_id=? AND k=? ORDER BY t DESC,id DESC LIMIT 1', [id, k]); if (x) last[k] = x; }
      const jump = [18, 21, 24].find((k) => last[k] && Math.abs(p.prices[k] - last[k].price) / last[k].price > 0.15);
      if (jump) { // قفزة مفاجئة >15%: لا تُطبَّق تلقائياً، ينتظر اعتماد المالك
        await note(db, id, cur, false, 'تغيّر مفاجئ في السعر', now);
        return { ok: false, ...(await fin(db, id, now, { ok: false, msg: `تغيّر مفاجئ >15% في عيار ${jump} (${last[jump].price} ← ${p.prices[jump]}) — لم يُطبَّق، راجعه واعتمده يدوياً`, pending: { prices: p.prices, ts: p.ts } })), pending: true };
      }
      const changed = Object.entries(p.prices).some(([k, v]) => !last[k] || last[k].price !== v), stale = !last[24] || now - Math.max(...Object.values(last).map((x) => x.t)) > 6 * 3600e3;
      let applied = false;
      if (changed || stale) {
        const res = await applyOp(db, { store: id, user: { name: 'IQWealth (تلقائي)', role: 'owner', branch_id: 'main' } }, { op_id: 'iqw-' + crypto.randomUUID(), type: 'price.set', payload: { prices: p.prices, source: 'api' }, t: opts.now || Date.now() }); // وقت التطبيق لا وقت بدء الجلب: تعديل يدوي حصل أثناء الجلب يجب ألا يتأخر عن السعر المفروض
        if (res.status !== 'applied') throw new Error('رفض النظام الأسعار: ' + (res.message || res.code));
        applied = true;
      }
      await note(db, id, cur, true, '', now);
      const liveAppliedT = jp((await clientOf(db).one('SELECT iqw_status FROM stores WHERE id=?', [id])).iqw_status, {}).applied_t;
      return { ok: true, applied, prices: p.prices, ...(await fin(db, id, now, { ok: true, msg: '', pending: null, last_ok_t: now, applied_t: applied ? now : liveAppliedT, attr: p.attribution || undefined })) };
    } catch (e) {
      await note(db, id, cur, false, e.message, now);
      return { ok: false, ...(await fin(db, id, now, { ok: false, msg: e.message })) };
    }
  });
}
async function syncAll(db, opts = {}) { const out = []; for (const { id } of await clientOf(db).all("SELECT id FROM stores WHERE price_source='iqwealth' ORDER BY created_at, id")) out.push([id, await syncStore(db, id, opts)]); return out; }

// اعتماد أسعار معلّقة بعد قفزة مفاجئة (يدوياً من المالك)
async function applyPending(db, id, user, now = Date.now()) {
  return withStoreLock(db, id, async () => { // القفل نفسه: كانت ذرّية (بلا await) قبل M1.2.11c
    const st = await clientOf(db).one('SELECT iqw_status FROM stores WHERE id=?', [id]), s = jp(st.iqw_status, {});
    if (!s.pending) return { ok: false, message: 'لا أسعار معلّقة' };
    const res = await applyOp(db, { store: id, user: { name: user, role: 'owner', branch_id: 'main' } }, { op_id: 'iqw-' + crypto.randomUUID(), type: 'price.set', payload: { prices: s.pending.prices, source: 'api' }, t: now });
    if (res.status !== 'applied') return { ok: false, message: res.message || res.code };
    await clientOf(db).tx(async (t) => { // الدمج في الحالة الحيّة لا في s: حجز حصة حدث أثناء applyOp لا يضيع
      const live = jp((await t.one('SELECT iqw_status FROM stores WHERE id=?', [id])).iqw_status, {});
      await save(db, id, { ...live, ok: true, msg: '', pending: null, last_ok_t: now, applied_t: now, t: now }, t);
    });
    await audit(db, id, user, 'مصدر الأسعار', 'اعتماد أسعار معلّقة بعد تغيّر مفاجئ', now);
    return { ok: true };
  });
}
// اختبار الاتصال: يعرض للمالك ما استلمه النظام فعلاً وكيف فُسّر (يستهلك طلباً واحداً من الحصة)
async function testConnection(db, id, key, opts = {}) {
  // الحجز من الحالة الحيّة: القراءة والفحص والزيادة والحفظ معاملة واحدة، والجلب بعدها خارجها؛ لا كتابة بعد الجلب
  const gate = await clientOf(db).tx(async (t) => {
    const st = await t.one('SELECT * FROM stores WHERE id=?', [id]), { s, r } = budget(st, opts.now || Date.now()), k = key || dec(st.iqw_key);
    if (!k) return { out: { ok: false, message: 'أدخل مفتاح API أولاً' } };
    if (r.n >= DAILY_LIMIT) return { out: { ok: false, message: 'بلغتَ حدّ الطلبات اليومي الآمن' } };
    r.n++; await save(db, id, { ...s, req: r }, t);
    return { k, r };
  });
  if (gate.out) return gate.out;
  const { k, r } = gate;
  try {
    const j = await fetchGold(k, opts.fetchImpl || fetch), p = parseGold(j), bad = validate(p.prices);
    const inner = j && j.data && typeof j.data === 'object' ? j.data : j;
    return { ok: !bad, message: bad || 'تم التفسير بنجاح', parsed: { prices: p.prices, mithqal: p.mithqal, timestamp: p.ts }, via: p.via, license: p.license, attribution: p.attribution,
      top_level_keys: Object.keys(j || {}).slice(0, 20), data_keys: Object.keys(inner || {}).slice(0, 20), matched_keys: p.keys, iraqi_preview: inner && inner.iraqi !== undefined ? JSON.stringify(inner.iraqi).slice(0, 900) : null,
      preview: JSON.stringify(j).slice(0, 700), requests_today: r.n };
  } catch (e) { return { ok: false, message: e.message, requests_today: r.n }; }
}
module.exports = { enc, dec, parseGold, validate, syncStore, syncAll, applyPending, testConnection, DAILY_LIMIT };
