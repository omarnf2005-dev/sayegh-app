// مصدر أسعار الذهب التلقائي: IQWealth (https://iraqsm.com/api/v1/gold) — طبقة محوّل قابلة لإضافة مصدر ثانٍ
// M1.4.6 (docs/migration-plan.md, M1.4): نُقل من prices.js بلا تغيير منطق ولا حذف سطر. prices.js غلاف من سطر للاختبارات و`golden/`،
// والإنتاج يستورد هذا الملف. الأنواع تصف ولا تغيّر: معاملات الدوال وصفوف القاعدة من النوع any.
import crypto from 'node:crypto';
import * as keys from '../auth/keys.ts';
import { applyOp, audit } from './ops.ts';
import { clientOf, withTx } from '../db/client-of.ts';
import { withStoreTx } from '../db/store-lock.ts';
import { cross } from '../db/cross-store.ts';
import { latestPrices } from './latest-price.ts';
import { srv } from '../i18n/srv.ts';

type Rec = Record<string, any>;

const BASE = () => process.env.IQW_BASE || 'https://iraqsm.com/api/v1';
const DAILY_LIMIT = 90; // الخطة المجانية = 100 طلب/يوم؛ نتوقف قبلها بهامش أمان
const secret = () => process.env.DATA_KEY || process.env.JWT_SECRET || '';
const kdf = () => crypto.createHash('sha256').update('dhahab-key|' + secret()).digest(); // v1، للقراءة فقط (بترتيبه القديم: DATA_KEY أولاً)
const jp = (s?: any, d?: any) => { try { return JSON.parse(s); } catch { return d; } };
const today = (t?: any) => new Date(t).toISOString().slice(0, 10);
// M1.2b-3b PR 8: حُذف withStoreLock (قفل JavaScript داخل العملية الواحدة، M1.2.11c). صار قفل صف المتجر في القاعدة (القرار 23) أول
// عبارة في كل معاملة هنا، فيسلسل الكتلتين وtestConnection وapplyPending بين العمليات والخوادم أيضاً، وapplyOp تعمل داخلها نقطة حفظ.

// ---- تشفير مفتاح API في قاعدة البيانات (AES-256-GCM) بمفتاح مشتق من JWT_SECRET أو DATA_KEY
// M1.5.7 (SEC-1): كل نص جديد v2:<kid>: بمفتاح IQWealth المشتق من الجذر JWT_SECRET ثم DATA_KEY (الترتيب نفسه لبقية الأغراض، إصلاح
// الملاحظة (أ) من M1.5.6). ومنذ P8a.4 لا يقرأ dec إلا v2، ونص v1: القائم تعيد مهمة rekeyV1 تشفيره عند الإقلاع (lib/domain/rekey.ts).
function enc(plain?: any) {
  if (!secret()) throw Object.assign(new Error('اضبط JWT_SECRET (أو DATA_KEY) قبل حفظ مفتاح API بأمان'), { code: 'NO_SECRET' });
  return keys.seal('iqwealth-key', plain);
}
function dec(s?: any) { return s && s.startsWith('v2:') && secret() ? keys.open('iqwealth-key', s) : ''; } // P8a.4: v2 وحده
/** P8a.4: يفكّ نص v1: القديم بالاشتقاق القديم، لمهمة rekeyV1 (lib/domain/rekey.ts) وحدها؛ '' إن لم يكن v1 أو فشل. */
function openV1(s?: any) {
  if (!s || !s.startsWith('v1:') || !secret()) return '';
  try { const b = Buffer.from(s.slice(3), 'base64'); if (b.length < 28) return ''; const d = crypto.createDecipheriv('aes-256-gcm', kdf(), b.subarray(0, 12), { authTagLength: 16 }); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); } catch { return ''; }
}

// ---- قارئ مرن: الصيغة الفعلية لـ IQWealth هي data.gramByCarat = [{karat,iqd,usd,mithqalIqd}] (+ previous/history/iraqi لا تُقرأ كأسعار حالية)
// ويقبل أيضاً صيغاً أخرى: karat_24:{gram,mithqal} أو 24:120000 أو مصفوفة على الجذر أو data.gold
const num = (...xs: any[]) => { for (const x of xs) { const n = parseFloat(String(x ?? '').replace(/,/g, '')); if (Number.isFinite(n) && n > 0) return n; } return NaN; };
const brief = (x?: any) => (x == null ? null : (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 300));
function parseGold(json?: any) {
  const data = json && typeof json.data === 'object' && json.data && !Array.isArray(json.data) ? json.data : json;
  const root = (data && (data.gold || data.prices)) || data, prices: Rec = {}, mithqal: Rec = {};
  let via = '';
  const take = (key?: any, v?: any) => {
    const m = /^(?:karat|gold|k|عيار)?[_\s-]*(\d{1,2})(?:k|kt|karat)?$/i.exec(String(key).trim()); if (!m) return;
    const c = +m[1]!; if (![9, 14, 18, 21, 22, 24].includes(c)) return;
    let g = NaN, mi = NaN;
    if (typeof v === 'number' || typeof v === 'string') g = num(v);
    else if (v && typeof v === 'object') { g = num(v.iqd, v.gram, v.per_gram, v.price_gram, v.g, v.price, v.value); mi = num(v.mithqalIqd, v.mithqal, v.mithqal_price, v.per_mithqal); }
    if (Number.isFinite(g)) prices[c] = Math.round(g);
    if (Number.isFinite(mi)) mithqal[c] = Math.round(mi);
  };
  const arrName = root && !Array.isArray(root) ? ['gramByCarat', 'byCarat', 'karats', 'rows', 'items'].find((k?: any) => Array.isArray(root[k])) : null;
  const arr = Array.isArray(root) ? root : arrName ? root[arrName] : null;
  if (arr) { via = (arrName ? 'data.' + arrName : 'array') + '[]'; arr.forEach((it?: any) => { if (it && typeof it === 'object' && (it.karat !== undefined || it.carat !== undefined)) take(it.karat ?? it.carat, it); }); }
  else if (root && typeof root === 'object') { via = 'karat keys'; Object.entries(root).forEach(([k, v]: any) => take(k, v)); }
  return { prices, mithqal, ts: (json && (json.asOf || json.generatedAt || json.timestamp || json.updated_at)) || (data && data.timestamp) || null, via, license: brief(json && json.license), attribution: brief(json && json.attribution),
    keys: Object.keys(root && typeof root === 'object' && !Array.isArray(root) ? root : {}).slice(0, 25) };
}
// أسعار منطقية: الإلزامية موجودة وموجبة، والترتيب 24 > 22 > 21 > 18 > 14 > 9
function validate(p?: any) {
  for (const k of [18, 21, 24]) if (!(p[k] > 0)) return `سعر عيار ${k} غير موجود في الاستجابة`;
  const order = [24, 22, 21, 18, 14, 9].filter((k?: any) => p[k]);
  for (let i = 1; i < order.length; i++) if (!(p[order[i - 1]!] > p[order[i]!])) return `ترتيب الأسعار غير منطقي (عيار ${order[i - 1]} ≤ عيار ${order[i]})`;
  return null;
}
async function fetchGold(key?: any, fetchImpl: any = fetch) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetchImpl(BASE() + '/gold', { headers: { authorization: 'Bearer ' + key, accept: 'application/json' }, signal: ctl.signal });
    if (r.status === 401 || r.status === 403) throw new Error('مفتاح API مرفوض (HTTP ' + r.status + ')');
    if (r.status === 429) throw new Error('تجاوزت الحد اليومي للطلبات لدى IQWealth (429)');
    if (!r.ok) throw new Error('رد غير متوقع من IQWealth (HTTP ' + r.status + ')');
    return await r.json();
  } catch (e: any) { throw e.name === 'AbortError' ? new Error('انتهت مهلة الاتصال بـ IQWealth') : e; } finally { clearTimeout(timer); }
}

// ---- عدّاد الطلبات اليومي لحماية حصة الخطة المجانية
function budget(st?: any, now?: any) { const s = jp(st.iqw_status, {}), r = s.req && s.req.d === today(now) ? s.req : { d: today(now), n: 0 }; return { s, r }; }
async function save(db?: any, id?: any, s?: any, tx?: any) { await (tx || clientOf(db)).run('UPDATE stores SET iqw_status=? WHERE id=?', [JSON.stringify(s), id]); }
async function note(db?: any, id?: any, st?: any, ok?: any, msg?: any, now?: any, tx?: any) { // سجّل في التدقيق عند تغيّر الحالة فقط (لا إغراق)؛ tx اختياري (داخل معاملة مفتوحة يُمرَّر)
  const prev = jp(st.iqw_status, {});
  if (ok) { if (prev.ok === false) await audit(db, id, 'IQWealth', 'مصدر الأسعار', 'عاد الجلب التلقائي للعمل', now, tx); }
  else if (prev.ok !== false || prev.msg !== msg) await audit(db, id, 'IQWealth', 'مصدر الأسعار', 'تعذّر الجلب: ' + msg, now, tx);
}
// fin: يدمج في الحالة الحيّة (iqw_status الآن) فلا يضيع req أو pending كتبهما غيرنا أثناء الجلب. القراءة والدمج والحفظ معاملة واحدة؛
// وإن مُرِّرت tx (المسار داخل كتلة 1) تصير نقطة حفظ متداخلة فيها.
async function fin(db?: any, id?: any, now?: any, patch?: any, tx?: any) {
  return withTx(db, tx, async (t?: any) => {
    const live = jp((await t.one('SELECT iqw_status FROM stores WHERE id=?', [id])).iqw_status, {});
    const { r: liveReq } = budget({ iqw_status: JSON.stringify(live) }, now), n = { ...live, ...patch, t: now, req: liveReq };
    await save(db, id, n, t); return n;
  });
}

// سباق التزامن (M1.2.4): الجلب ينتظر الشبكة، وفي الأثناء قد يتغيّر المتجر (تعديل يدوي، اعتماد معلّق، تحويل المصدر، تغيير المفتاح، طلب آخر).
// لذلك: (1) الفحوص وحجز الحصة (قراءة الحالة الحيّة ثم الزيادة ثم الحفظ) معاملة مقفلة واحدة قبل الجلب، ولا جلب داخلها (L5)،
// (2) بعد الجلب معاملة مقفلة ثانية: إعادة القراءة ثم الفحص ثم applyOp (نقطة حفظ فيها، 3b PR 8) ثم التدقيق ثم الحفظ، فإما كلها أو لا شيء،
// (3) تُحفظ الحالة بالدمج في الحالة الحيّة (fin) لا في نسخة قديمة.
// (ش): جسم الكتلة 2 في نطاق متداخل؛ إن رمى (خطأ عمل أو خطأ قاعدة) يتراجع النطاق وحده، ثم يُكتب الفشل (note وfin) على المعاملة الخارجية السليمة.
async function syncStore(db?: any, id?: any, opts: any = {}) {
  const now = opts.now || Date.now(), fetchImpl = opts.fetchImpl || fetch;
  // ---- كتلة 1 (معاملة واحدة على الحالة الحيّة): الفحوص وحجز الحصة. مسار «لا مفتاح» يدوّن ويدمج داخلها ثم يخرج دون حجز.
  const gate = await withStoreTx(db, id, null, async (t?: any) => {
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
  let json: any, err: any;
  try { json = await fetchGold(key, fetchImpl); } catch (e: any) { err = e; }
  // ---- كتلة 2 (3b PR 8): معاملة مقفلة واحدة: إعادة القراءة ثم الفحص ثم التطبيق ثم التدقيق ثم الحفظ
  return withStoreTx(db, id, null, async (t?: any) => {
    const cur = await t.one('SELECT * FROM stores WHERE id=?', [id]);
    if (cur.price_source !== 'iqwealth') return { skipped: 'manual' };
    if (!cur.iqw_license) return { skipped: 'ack' };
    if (cur.iqw_key !== st.iqw_key) return { skipped: 'key' }; // المفتاح تغيّر أثناء الجلب: لا تُطبَّق نتيجة المفتاح القديم
    if (!opts.force && now < cur.iqw_pause_until) return { skipped: 'override' };
    try {
      return await t.tx(async (b?: any) => {
        if (err) throw err;
        const p = parseGold(json), bad = validate(p.prices);
        if (bad) throw new Error(bad);
        const last: Rec = {}, latest = await latestPrices(b, id); for (const k of new Set([18, 21, 24, 22, ...Object.keys(p.prices).map(Number)])) { const x = latest[k]; if (x) last[k] = x; } // PERF-3 (M1.4.10)؛ وFX.2: كل عيار في الجواب (9 و14 أيضاً)، وإلا بدا جديداً فكُتبت الأسعار كلها في كل مزامنة
        const changed = Object.entries(p.prices).some(([k, v]: any) => !last[k] || last[k].price !== v), stale = !last[24] || now - Math.max(...Object.values(last).map((x?: any) => x.t)) > 6 * 3600e3;
        // «مراجعة قبل الاعتماد» (قرار المالك 2027-01-01، الافتراضي): كل سعر تغيّر ينتظر اعتماده بجانب الحالي، والبيع بالأسعار الحالية حتى يعتمد.
        // والجلب الذي لا يغيّر شيئاً يمرّ كما كان (تحديث وقت الأسعار نفسها، لا تغيير في البيع) ويمحو أي معلّق سابق صار مطابقاً
        if (Number(cur.iqw_review) && changed) {
          await note(db, id, cur, true, '', now, b);
          const liveAppliedT = jp((await b.one('SELECT iqw_status FROM stores WHERE id=?', [id])).iqw_status, {}).applied_t;
          return { ok: true, applied: false, prices: p.prices, ...(await fin(db, id, now, { ok: true, msg: '', pending: { prices: p.prices, ts: p.ts, review: true, fetched_t: now }, last_ok_t: now, applied_t: liveAppliedT, attr: p.attribution || undefined }, b)), pending: true };
        }
        const jump = [18, 21, 24].find((k?: any) => last[k] && Math.abs(p.prices[k] - last[k].price) / last[k].price > 0.15);
        if (jump) { // قفزة مفاجئة >15%: لا تُطبَّق تلقائياً، ينتظر اعتماد المالك
          await note(db, id, cur, false, 'تغيّر مفاجئ في السعر', now, b);
          return { ok: false, ...(await fin(db, id, now, { ok: false, msg: `تغيّر مفاجئ >15% في عيار ${jump} (${last[jump].price} ← ${p.prices[jump]}) — لم يُطبَّق، راجعه واعتمده يدوياً`, pending: { prices: p.prices, ts: p.ts } }, b)), pending: true };
        }
        let applied = false;
        if (changed || stale) {
          const res = await applyOp(db, { store: id, user: { name: 'IQWealth (تلقائي)', role: 'owner', branch_id: 'main' } }, { op_id: 'iqw-' + crypto.randomUUID(), type: 'price.set', payload: { prices: p.prices, source: 'api' }, t: opts.now || Date.now() }, b); // وقت التطبيق لا وقت بدء الجلب: تعديل يدوي حصل أثناء الجلب يجب ألا يتأخر عن السعر المفروض
          if (res.status !== 'applied') throw new Error('رفض النظام الأسعار: ' + (res.message || res.code));
          applied = true;
        }
        await note(db, id, cur, true, '', now, b);
        const liveAppliedT = jp((await b.one('SELECT iqw_status FROM stores WHERE id=?', [id])).iqw_status, {}).applied_t;
        return { ok: true, applied, prices: p.prices, ...(await fin(db, id, now, { ok: true, msg: '', pending: null, last_ok_t: now, applied_t: applied ? now : liveAppliedT, attr: p.attribution || undefined }, b)) };
      });
    } catch (e: any) {
      await note(db, id, cur, false, e.message, now, t);
      return { ok: false, ...(await fin(db, id, now, { ok: false, msg: e.message }, t)) };
    }
  });
}
async function syncAll(db?: any, opts: any = {}) { const out = []; for (const { id } of await cross(clientOf(db), 'all', 'dhahab_stores_iqwealth', [], "SELECT id FROM stores WHERE price_source='iqwealth' ORDER BY created_at, id", [])) out.push([id, await syncStore(db, id, opts)]); return out; }

// اعتماد أسعار معلّقة بعد قفزة مفاجئة (يدوياً من المالك). 3b PR 8 (ح2-7): معاملة مقفلة واحدة؛ applyOp نقطة حفظ فيها، والحفظ يدمج في
// الحالة الحيّة بعد applyOp لا في النسخة المقروءة أولاً (إصلاح PR #101)، فلا يضيع حجز حصة أو حالة كتبها غيرها
// edit (مراجعة قبل الاعتماد): أسعار عدّلها المالك قبل الاعتماد، للعيارات المجلوبة نفسها وحدها؛ تُفحص بـ validate كالمجلوبة، وتُسجَّل
// تعديلاً يدوياً (source manual في سجل الأسعار، وإيقاف الجلب المؤقت كأي تعديل يدوي) لأنها سعر المالك لا سعر المصدر
async function applyPending(db?: any, id?: any, user?: any, now: any = Date.now(), edit: any = null) {
  return withStoreTx(db, id, null, async (t?: any) => {
    const st = await t.one('SELECT iqw_status FROM stores WHERE id=?', [id]), s = jp(st.iqw_status, {});
    if (!s.pending) return { ok: false, message: 'لا أسعار معلّقة' };
    let prices = s.pending.prices, edited = false;
    if (edit !== null && edit !== undefined) {
      const ks = Object.keys(prices), ok = edit && typeof edit === 'object' && !Array.isArray(edit) && Object.keys(edit).every((k) => ks.includes(k)) && ks.every((k) => Object.hasOwn(edit, k));
      const next = ok ? Object.fromEntries(ks.map((k) => [k, edit[k]])) : null, bad = next ? validate(next) : 'x';
      if (bad) return { ok: false, message: next ? bad : String(srv('admin.prices_invalid')) };
      edited = ks.some((k) => next![k] !== prices[k]); prices = next;
    }
    const res = await applyOp(db, { store: id, user: { name: user, role: 'owner', branch_id: 'main' } }, { op_id: 'iqw-' + crypto.randomUUID(), type: 'price.set', payload: { prices, source: edited ? 'manual' : 'api' }, t: now }, t);
    if (res.status !== 'applied') return { ok: false, message: res.message || res.code };
    const live = jp((await t.one('SELECT iqw_status FROM stores WHERE id=?', [id])).iqw_status, {});
    await save(db, id, { ...live, ok: true, msg: '', pending: null, last_ok_t: now, applied_t: now, t: now }, t);
    await audit(db, id, user, 'مصدر الأسعار', s.pending.review ? String(edited ? srv('prices.approved_edited') : srv('prices.approved_fetched')) + ' · IQWealth' : 'اعتماد أسعار معلّقة بعد تغيّر مفاجئ', now, t);
    return { ok: true };
  });
}
// اختبار الاتصال: يعرض للمالك ما استلمه النظام فعلاً وكيف فُسّر (يستهلك طلباً واحداً من الحصة)
async function testConnection(db?: any, id?: any, key?: any, opts: any = {}) {
  // الحجز من الحالة الحيّة: القراءة والفحص والزيادة والحفظ معاملة واحدة، والجلب بعدها خارجها؛ لا كتابة بعد الجلب
  const gate = await withStoreTx(db, id, null, async (t?: any) => {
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
  } catch (e: any) { return { ok: false, message: e.message, requests_today: r.n }; }
}
export { enc, dec, openV1, parseGold, validate, syncStore, syncAll, applyPending, testConnection, DAILY_LIMIT };
