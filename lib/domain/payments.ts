// المدفوعات اليدوية: طرق الاستلام، طلبات الدفع، تأكيد الدفع بإيصال، الاعتماد الذري، الإيصالات المتسلسلة، والاسترداد
// + واجهة المزوّد (PaymentProvider) ليحل مزوّد بوابة عراقي محل الاعتماد اليدوي لاحقاً دون المساس بمنطق الاشتراك.
// M1.4.7 (docs/migration-plan.md, M1.4): نُقل من payments.js بلا تغيير منطق ولا حذف سطر. payments.js غلاف من سطر للاختبارات، والإنتاج
// يستورد هذا الملف. الأنواع تصف ولا تغيّر: معاملات الدوال وصفوف القاعدة من النوع any. استيراد ops الكسول يبقى كسولاً عبر createRequire.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as billing from './billing.ts';
import * as coupons from './coupons.ts'; // C.1: كوبونات الاشتراك
import { capabilities, assertCan } from './capabilities.ts'; // P3-S.1 (د8)
import * as keys from '../auth/keys.ts';
import * as legal from './legal.ts';
import { clientOf } from '../db/client-of.ts';
import { lockStore, withStoreTx } from '../db/store-lock.ts';
import { withStore } from '../db/store-context.ts';
import { cross, scopedOrCross } from '../db/cross-store.ts';
import { dbErrorKind } from '../db/errors.ts';
import { strictNum } from '../../validate.js';
import { pageOf } from './cursor.ts'; // M3.2.6: أداة المؤشّر المشتركة مع lib/api/page.ts
import { srv } from '../i18n/srv.ts';
const require = createRequire(import.meta.url);

type Rec = Record<string, any>;

const { DAY, PERIODS } = billing;
const HOUR = 36e5, MAX_PROOF = 2 * 1024 * 1024, MAX_OPEN = 3;
const METHOD_KINDS = ['zaincash', 'visa', 'mastercard', 'bank', 'other'];
const METHOD_LABEL: Rec = { zaincash: 'زين كاش', visa: 'فيزا', mastercard: 'ماستر كارد', bank: 'تحويل مصرفي', other: 'أخرى' };
const REFUND_REASONS = ['duplicate', 'wrong_amount', 'outage'];
const REFUND_ACTIONS = ['cancel_now', 'stop_renewal', 'none'];
class PayError extends billing.BillingError {}
const need = (c?: any, code?: any, msg?: any, status: any = 400, details?: any) => { if (!c) throw new PayError(code, msg, status, details); };
const jp = (s?: any, d?: any) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch { return d; } };

// ---------- تشفير مرجع الحساب (رقم البطاقة/المحفظة) ----------
// M1.5.7 (SEC-1): كل نص جديد v2:<kid>: بمفتاح طرق الاستلام المشتق (lib/auth/keys.ts). ومنذ P8a.4 لا يقرأ unseal إلا v2، ونص v1:
// القائم تعيد مهمة rekeyV1 تشفيره عند الإقلاع (lib/domain/rekey.ts)، فلا تُفقد بيانات.
const key = () => crypto.createHash('sha256').update('pm|' + billing.getSecret()).digest(); // v1، للقراءة فقط
function seal(text?: any) { if (!text) return ''; return keys.seal('payment-method', String(text)); }
function unseal(s?: any) { return s && s.startsWith('v2:') ? keys.open('payment-method', s) : ''; } // P8a.4: v2 وحده
/** P8a.4: يفكّ نص v1: القديم، لمهمة rekeyV1 (lib/domain/rekey.ts) وحدها؛ '' إن لم يكن v1 أو فشل. */
function openV1(s?: any) {
  if (!s || !s.startsWith('v1:')) return '';
  try { const b = Buffer.from(s.slice(3), 'base64'); if (b.length < 28) return ''; const d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12), { authTagLength: 16 }); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); } catch { return ''; }
}
const mask = (ref?: any) => (ref ? '•••• ' + String(ref).replace(/\s/g, '').slice(-4) : '');

// ---------- طرق الاستلام ----------
async function listMethods(db?: any, { reveal = false, onlyActive = false }: any = {}, tx?: any) { // tx اختياري (داخل معاملة مفتوحة يُمرَّر)
  return (await (tx || clientOf(db)).all('SELECT * FROM payment_methods ' + (onlyActive ? 'WHERE active=1 ' : '') + 'ORDER BY sort,created_at,id')).map((m?: any) => methodView(m, reveal)); // M1.6.12: المعرّف يكسر التعادل
}
const methodView = (m?: any, reveal?: any) => {
  const ref = unseal(m.account_ref);
  return { id: m.id, kind: m.kind, kind_label: METHOD_LABEL[m.kind], label: m.label, instructions: m.instructions, account_holder: m.account_holder, active: !!m.active, sort: m.sort,
    account_hint: mask(ref), has_account: !!ref, ...(reveal ? { account_ref: ref } : {}) };
};
// M1.6.12 (PERF-6): صفحة من 50 طريقة بترتيب listMethods نفسه، وafter قيم الترتيب والمعرّف لآخر طريقة في الصفحة السابقة [sort, created_at, id].
// تعيد الطرق ومؤشّر الصفحة التالية (null في آخر صفحة)، بلغة lib/api/page.ts.
async function listMethodsPage(db?: any, { reveal = false, onlyActive = false, after }: any = {}) {
  const w = [], args = [];
  if (onlyActive) w.push('active=1');
  if (after) { w.push('(sort>? OR (sort=? AND (created_at>? OR (created_at=? AND id>?))))'); args.push(after[0], after[0], after[1], after[1], after[2]); }
  const got = await clientOf(db).all('SELECT * FROM payment_methods ' + (w.length ? 'WHERE ' + w.join(' AND ') + ' ' : '') + 'ORDER BY sort,created_at,id LIMIT 51', args);
  const pg = pageOf(got, 50, (m?: any) => [m.sort, m.created_at, m.id]); // M3.2.6 (ملاحظة المنسّق على M1.6.12): أداة المؤشّر المشتركة بدل بنائه هنا
  return { methods: pg.rows.map((m?: any) => methodView(m, reveal)), next: pg.next };
}
async function saveMethod(db?: any, b?: any, id?: any, now: any = Date.now()) {
  // R5: القراءة (cur) ثم الكتابة ثم قراءة النتيجة معاملة واحدة (كانت كتلة متزامنة بلا await بينها)
  return clientOf(db).tx(async (t?: any) => {
    const cur = id ? await t.one('SELECT * FROM payment_methods WHERE id=?', [id]) : null; need(!id || cur, 'NOT_FOUND', srv('payments.method_missing'), 404);
    const kind = b.kind ?? (cur && cur.kind); need(METHOD_KINDS.includes(kind), 'BAD_KIND', srv('payments.method_kind_invalid'));
    const label = String(b.label ?? (cur && cur.label) ?? '').trim(); need(label.length >= 2 && label.length <= 60, 'BAD_LABEL', srv('payments.method_label_len'));
    const instr = String(b.instructions ?? (cur ? cur.instructions : '')).slice(0, 1000), holder = String(b.account_holder ?? (cur ? cur.account_holder : '')).trim().slice(0, 80);
    let ref = cur ? cur.account_ref : '';
    if (b.account_ref !== undefined && b.account_ref !== '') { const r = String(b.account_ref).trim(); need(/^[0-9A-Za-z \-_.@]{4,40}$/.test(r), 'BAD_ACCOUNT', srv('payments.account_ref_invalid')); ref = seal(r); }
    if (b.clear_account === true) ref = '';
    const active = 'active' in b ? !!b.active : cur ? !!cur.active : true;
    let sort = cur ? cur.sort : 0;
    if ('sort' in b) { // H1 (القرار 36): لا parseInt؛ غير الصحيح مرفوض، والفارغ/null يبقى 0 كما كان، والنطاق INT32 (عمود INTEGER)
      if (b.sort === null || b.sort === '') sort = 0;
      else { sort = strictNum(b.sort); need(Number.isInteger(sort) && sort >= -2147483648 && sort <= 2147483647, 'BAD_SORT', srv('payments.sort_invalid')); sort = sort || 0; }
    }
    if (cur) await t.run('UPDATE payment_methods SET kind=?,label=?,instructions=?,account_holder=?,account_ref=?,active=?,sort=? WHERE id=?', [kind, label, instr, holder, ref, active ? 1 : 0, sort, id]);
    else { id = crypto.randomUUID(); await t.run('INSERT INTO payment_methods(id,kind,label,instructions,account_holder,account_ref,active,sort,created_at) VALUES(?,?,?,?,?,?,?,?,?)', [id, kind, label, instr, holder, ref, active ? 1 : 0, sort, now]); }
    return (await listMethods(db, {}, t)).find((m?: any) => m.id === id);
  });
}

// ---------- طلبات الدفع ----------
const orderRow = (o?: any) => o && { ...o, price_snapshot: jp(o.price_snapshot, {}) };
// الدفعة 4 PR 4.8b ((س4)): في معاملة متجر أو سياقه العبارة العادية (تحت RLS)؛ وبلا سياق (لوحة المنصة) دالة DEFINER
const getOrder = async (db?: any, id?: any, tx?: any) => orderRow(await scopedOrCross(tx || clientOf(db), 'one', 'dhahab_order', [id], 'SELECT * FROM payment_orders WHERE id=?', [id]));
// M1.2b-3b PR 6 (القرار 23، L4): مع store يوسم طلبات ذلك المتجر وحده داخل معاملته المقفلة (createOrder). بلا store (المسح العام من
// ordersFor ولوحة الإدارة وtick): قراءة المتاجر التي لها طلبات منتهية، ثم معاملة مقفلة لكل متجر، فلا تحمل معاملة واحدة صفوف عدة متاجر
// ولا يقع deadlock مع createOrder لمتجر آخر. هذا بدل «عبارة واحدة بترتيب id وFOR UPDATE» في صف الخطة: لا SQL خاص بـ PostgreSQL،
// وكل كتابة على payment_orders تحت قفل متجرها، فلا يلزم استثناء L8-ب.
async function expireOrders(db?: any, now: any = Date.now(), tx?: any, store?: any) {
  if (store) { const n = Number((await tx.run("UPDATE payment_orders SET status='expired' WHERE store_id=? AND status='pending' AND expires_at<=?", [store, now])).changes) || 0; if (n) await coupons.release(tx, store, now); return n; } // C.1: يحرّر حجز الكوبون
  let n = 0;
  for (const { store_id } of await cross(tx || clientOf(db), 'all', 'dhahab_expired_order_stores', [now], "SELECT DISTINCT store_id FROM payment_orders WHERE status='pending' AND expires_at<=? ORDER BY store_id", [now]) as any[])
    n += await withStoreTx(db, store_id, null, (t?: any) => expireOrders(db, now, t, store_id));
  return n;
}
// 3b PR 6 (L2): لقرارات الإدارة التي تعرف الطلب لا المتجر: أول عبارة قراءة store_id الثابت، ثم قفل المتجر، ثم يعيد fn قراءة الصف
const STORE_OF: Rec = {
  payment_orders: (t?: any, id?: any) => cross(t, 'one', 'dhahab_order_store', [id], 'SELECT store_id FROM payment_orders WHERE id=?', [id]),
  refund_requests: (t?: any, id?: any) => cross(t, 'one', 'dhahab_refund_store', [id], 'SELECT store_id FROM refund_requests WHERE id=?', [id]),
};
async function byRow(db?: any, table?: any, id?: any, fn?: any) {
  return clientOf(db).tx(async (t0?: any) => {
    const r = await STORE_OF[table](t0, id);
    return fn(r ? (await lockStore(t0, r.store_id)).tx : t0);
  });
}
// 3b PR 6: معاملة مقفلة بلا tx، ونقطة حفظ في معاملة المستدعي معه (القفل مسؤوليته، L3)
const storeTx = (db?: any, store?: any, tx?: any, fn?: any) => (tx ? tx.tx(fn) : withStoreTx(db, store, null, fn));

// عرض سعر: نفس تحققات الإجراء الحقيقي ثم تراجع (حدود، أسعار، التجديد المبكر، احتساب الترقية)
async function quote(db?: any, store?: any, body?: any, now: any = Date.now(), tx?: any): Promise<any> {
  // 3b PR 6 (31-د): بلا tx (GET /payments/quote) معاملة مقفلة، فالمعاينة (preview) نقطة حفظ داخلها تكتب ثم تتراجع تحت القفل
  if (!tx) return withStoreTx(db, store, null, (t?: any) => quote(db, store, body, now, t));
  const { kind, plan_id, period } = body, code = body.coupon == null ? '' : String(body.coupon).trim(); // C.1: الكوبون اختياري
  const sub = await billing.ensureSubscription(db, store, now, tx);
  assertCan(capabilities(sub, billing.computeStatus(sub, await billing.getSettings(db, tx), now), now), 'pay', PayError); // P3-S.1، ود8
  // إصلاح: plan_id الغائب كان يُربط undefined فيرمي المشغّل (500)؛ يُرفض الآن كباقة غير متاحة (400)
  need(typeof plan_id === 'string' && plan_id !== '', 'BAD_PLAN', srv('payments.plan_unavailable'));
  const plan = await billing.getPlan(db, plan_id, tx); need(plan && plan.active && !plan.internal, 'BAD_PLAN', srv('payments.plan_unavailable'));
  if (kind === 'upgrade') {
    need(!code, 'COUPON_FIRST_ONLY', srv('coupons.first_only')); // D2: الترقية تتبع فترة مدفوعة
    const q = await billing.quoteUpgrade(db, store, plan.id, now, tx); await billing.preview(db, async (t?: any) => billing.applyUpgrade(db, store, plan.id, { now, actor: 'preview', tx: t }), tx);
    return { kind: 'upgrade', amount_iqd: q.amount_iqd, plan: { id: plan.id, code: plan.code, name: plan.name }, period: q.period, new_period_start: null, new_period_end: q.period_end, details: q };
  }
  need(PERIODS[period], 'BAD_PERIOD', srv('billing.period_invalid'));
  const real = sub.kind === 'paid' ? 'renew' : 'subscribe', price = await billing.getPrice(db, plan.id, period, tx); need(price, 'NO_PRICE', srv('billing.no_price'));
  const after = await billing.preview(db, async (t?: any) => { const s = await billing.activate(db, store, { planId: plan.id, period, now, actor: 'preview', tx: t }); return { period_start: s.period_start, period_end: s.period_end }; }, tx);
  const base = { kind: real, amount_iqd: price.price_iqd, plan: { id: plan.id, code: plan.code, name: plan.name }, period, new_period_start: after.period_start, new_period_end: after.period_end, details: { price_version: price.version } };
  if (!code) return base;
  // C.1: المبلغ بعد الخصم، وسعر الباقة والخصم والرمز. معرّف الكوبون خاصية غير معدودة لـ createOrder، فلا يصل إلى المتجر
  const c = await coupons.checkFor(tx, store, code, plan.id, period, price.price_iqd, now);
  const out = { ...base, amount_iqd: price.price_iqd - c.discount_iqd, list_price_iqd: price.price_iqd, discount_iqd: c.discount_iqd, coupon: { code: c.coupon.code, kind: c.coupon.kind, value: Number(c.coupon.value) } };
  Object.defineProperty(out, 'coupon_id', { value: c.coupon.id, enumerable: false });
  return out;
}
async function createOrder(db?: any, store?: any, userId?: any, body?: any, now: any = Date.now(), tx?: any) {
  return storeTx(db, store, tx, async (t?: any) => {
    await expireOrders(db, now, t, store);
    const idem = body.idempotency_key ? String(body.idempotency_key).slice(0, 64) : null;
    if (idem) { const ex = await t.one('SELECT id FROM payment_orders WHERE store_id=? AND idempotency_key=?', [store, idem]); if (ex) return getOrder(db, ex.id, t); }
    need((await listMethods(db, { onlyActive: true }, t)).length > 0, 'NO_METHOD', srv('payments.no_methods'), 503);
    if (body.coupon != null && String(body.coupon).trim() !== '') { // C.1: الطلب القائم بالكوبون نفسه يُعاد (فحص الكوبون يراه محجوزاً)
      const held = await t.one("SELECT id FROM payment_orders WHERE store_id=? AND status='pending' AND plan_id=? AND period=? AND expires_at>? AND coupon_code=?", [store, String(body.plan_id || ''), String(body.period || ''), now, coupons.norm(body.coupon)]);
      if (held) return getOrder(db, held.id, t);
    }
    const q = await quote(db, store, body, now, t), S = await billing.getSettings(db, t);
    const cc = q.coupon ? q.coupon.code : null; // C.1: الطلب القائم بلا كوبون لا يُعاد لطلب بكوبون، ولا العكس
    const same = await t.one("SELECT id FROM payment_orders WHERE store_id=? AND status='pending' AND kind=? AND plan_id=? AND period=? AND expires_at>? AND COALESCE(coupon_code,'')=?", [store, q.kind, q.plan.id, q.period, now, cc || '']);
    if (same) return getOrder(db, same.id, t);
    const open = (await t.one("SELECT COUNT(*) c FROM payment_orders WHERE store_id=? AND status IN ('pending','submitted')", [store])).c;
    need(open < MAX_OPEN, 'TOO_MANY_OPEN', srv('payments.too_many_open', { n: open }), 409);
    const id = crypto.randomUUID();
    await t.run("INSERT INTO payment_orders(id,store_id,kind,plan_id,period,amount_iqd,price_snapshot,status,provider,idempotency_key,created_by,created_at,expires_at,list_price_iqd,discount_iqd,coupon_code) VALUES(?,?,?,?,?,?,?,'pending','manual',?,?,?,?,?,?,?)",
      [id, store, q.kind, q.plan.id, q.period, q.amount_iqd, JSON.stringify({ plan_code: q.plan.code, plan_name: q.plan.name, new_period_start: q.new_period_start, new_period_end: q.new_period_end, details: q.details, ...(q.coupon ? { coupon: q.coupon } : {}) }), idem, userId || null, now, now + S.order_ttl_hours * HOUR,
        q.coupon ? q.list_price_iqd : null, q.coupon ? q.discount_iqd : 0, cc]);
    if (q.coupon) await coupons.reserve(t, store, q.coupon_id, id, q.list_price_iqd, q.discount_iqd, now); // D4: الحجز مع الطلب، في المعاملة المقفلة نفسها
    await billing.logEvent(db, store, 'payment.order_created', 'owner', `${q.kind} ${q.plan.code}/${q.period} ${q.amount_iqd}`, null, null, now, t);
    return getOrder(db, id, t);
  });
}
async function cancelOrder(db?: any, store?: any, id?: any, now: any = Date.now()) {
  return withStoreTx(db, store, null, async (t?: any) => { // R5: فحص الحالة ثم الإلغاء معاملة واحدة؛ 3b PR 6: مقفلة، والحارس يكرّر الفحص (L6)
    const o = await getOrder(db, id, t); need(o && o.store_id === store, 'NOT_FOUND', srv('payments.order_missing'), 404); need(o.status === 'pending', 'NOT_CANCELLABLE', srv('payments.not_cancellable'));
    const up = await t.run("UPDATE payment_orders SET status='cancelled',decided_at=? WHERE id=? AND status='pending'", [now, id]); need(Number(up.changes) === 1, 'NOT_CANCELLABLE', srv('payments.not_cancellable'));
    await coupons.release(t, store, now); // C.1: يحرّر حجز الكوبون
    return getOrder(db, id, t);
  });
}

// ---------- تأكيد الدفع مع إيصال ----------
function sniff(buf?: any) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return ['image/jpeg', 'jpg'];
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return ['image/png', 'png'];
  if (buf.length >= 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return ['image/webp', 'webp'];
  if (buf.length >= 5 && buf.subarray(0, 5).toString() === '%PDF-') return ['application/pdf', 'pdf'];
  return null;
}
async function submitProof(db?: any, store?: any, userId?: any, body?: any, { uploadDir, now = Date.now(), actor }: any = {}) { // actor (3b PR 10): يُكتب تدقيق المتجر داخل معاملة الإرسال
  need(uploadDir, 'NO_UPLOAD_DIR', srv('payments.no_upload_dir'), 500);
  // R5: القراءة ثم وسم الطلب منتهياً معاملة واحدة؛ ORDER_EXPIRED يُرمى بعد التثبيت فيبقى الوسم كما كان
  const { o, expired } = await withStoreTx(db, store, null, async (t?: any) => { // 3b PR 6: المعاملتان مقفلتان، والتحديثان محروسان (L6)
    const o = await getOrder(db, String(body.order_id || ''), t); need(o && o.store_id === store, 'NOT_FOUND', srv('payments.order_missing'), 404);
    if (o.status === 'pending' && o.expires_at <= now) {
      const up = await t.run("UPDATE payment_orders SET status='expired' WHERE id=? AND status='pending'", [o.id]);
      need(Number(up.changes) === 1, 'BAD_STATE', srv('payments.bad_state'), 409);
      return { o, expired: true };
    }
    return { o, expired: false };
  });
  if (expired) throw new PayError('ORDER_EXPIRED', srv('payments.order_expired'), 409);
  need(o.status === 'pending', 'BAD_STATE', srv('payments.bad_state'), 409);
  { // د8 (موافقة المالك الصريحة 2026-12-25): لا تأكيد دفع لطلب فُتح قبل إيقاف المتجر
    const sub = await billing.getSubscription(db, store);
    assertCan(capabilities(sub, billing.computeStatus(sub, await billing.getSettings(db), now), now), 'pay', PayError);
  }
  need(body.ack_refund_policy === true, 'ACK_REQUIRED', srv('payments.ack_refund_policy'));
  const method: any = await clientOf(db).one('SELECT * FROM payment_methods WHERE id=? AND active=1', [String(body.method_id || '')]); need(method, 'BAD_METHOD', srv('payments.pick_method'));
  const ref = String(body.reference_no || '').trim().toUpperCase(); need(/^[A-Z0-9][A-Z0-9\-_\/]{3,39}$/.test(ref), 'BAD_REFERENCE', srv('payments.reference_invalid'));
  const paidAt = body.paid_at; need(typeof paidAt === 'number' && Number.isSafeInteger(paidAt) && paidAt >= o.created_at - DAY && paidAt <= now + 5 * 6e4, 'BAD_DATE', srv('payments.paid_at_invalid'));
  const claimed = body.amount; need(Number.isInteger(claimed) && claimed >= 0 && claimed <= 1e10, 'BAD_AMOUNT', srv('payments.amount_integer'));
  const pr = body.proof; need(pr && typeof pr.data === 'string' && pr.data.length > 0, 'PROOF_REQUIRED', srv('payments.proof_required'));
  const buf = Buffer.from(pr.data.replace(/^data:[^,]*,/, ''), 'base64'); need(buf.length > 0, 'BAD_PROOF', srv('payments.proof_broken')); need(buf.length <= MAX_PROOF, 'PROOF_TOO_LARGE', srv('payments.proof_too_large'));
  const type: any = sniff(buf); need(type, 'BAD_PROOF_TYPE', srv('payments.proof_type'));
  const hash = crypto.createHash('sha256').update(buf).digest('hex'), flags: any[] = [];
  if (o.amount_iqd === 0 ? claimed > 0 : Math.abs(claimed - o.amount_iqd) / o.amount_iqd >= 0.01) flags.push('amount_mismatch');
  // 4.8b: الإيصال نفسه من أي متجر (نعم أو لا فقط؛ الدالة الوحيدة المسموحة في سياق متجر)
  if (await cross(clientOf(db), 'one', 'dhahab_proof_hash_seen', [hash], 'SELECT 1 FROM payment_submissions WHERE proof_hash=?', [hash])) flags.push('duplicate_proof');
  const dir = path.join(uploadDir, 'payments'); fs.mkdirSync(dir, { recursive: true }); const file = path.join(dir, crypto.randomUUID() + '.' + type[1]); fs.writeFileSync(file, buf, { mode: 0o600 });
  const policy = await legal.current(db, 'refund');
  try {
    await withStoreTx(db, store, null, async (t?: any) => {
      { // د8 داخل معاملة الإرسال المقفلة (ملاحظة المنسّق على #310): إيقاف بين الفحص الأول وهنا يُرفض بالرسالة نفسها، ويُحذف الملف
        const sub = await billing.getSubscription(db, store, t);
        assertCan(capabilities(sub, billing.computeStatus(sub, await billing.getSettings(db, t), now), now), 'pay', PayError);
      }
      try { await t.run('INSERT INTO payment_submissions(order_id,method,reference_no,paid_at,amount_claimed,proof_path,proof_mime,proof_hash,policy_version,submitted_by,submitted_at,flags) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
        [o.id, method.kind, ref, paidAt, claimed, path.relative(uploadDir, file), type[0], hash, policy ? policy.version : null, userId || null, now, JSON.stringify(flags)]); }
      catch (e) { if (dbErrorKind(e) === 'unique') throw new PayError('DUPLICATE_REFERENCE', srv('payments.duplicate_reference'), 409); throw e; }
      // الحارس كان هنا؛ 3b PR 6 يفحص changes: طلب أُلغي أو انتهى بين المعاملتين (الملف يُكتب بينهما) يُرفض بالرفض نفسه للفحص ويتراجع الإدراج
      const up = await t.run("UPDATE payment_orders SET status='submitted',submitted_at=? WHERE id=? AND status='pending'", [now, o.id]);
      need(Number(up.changes) === 1, 'BAD_STATE', srv('payments.bad_state'), 409);
      await billing.logEvent(db, store, 'payment.submitted', 'owner', `${method.kind} ${ref}`, null, null, now, t);
      if (actor) await require('./ops.ts').audit(db, store, actor, 'اشتراك', 'تأكيد دفع بانتظار المراجعة', now, t);
    });
  } catch (e) { try { fs.unlinkSync(file); } catch { /* */ } throw e; }
  return { order: await getOrder(db, o.id), flags };
}

// ---------- الاعتماد (مستقل عن المزوّد) ----------
// 3b PR 6r: ترقيم إيصالات الاشتراك تسلسل سنوي بلا فجوات (SUB-السنة-الرقم، يبدأ من 1 كل سنة)، قرار المدير الفني بتفويض
// صريح من المالك 2026-12-22. الزيادة والقراءة داخل معاملة approveOrder نفسها، فتراجعها يُرجع الزيادة ولا يترك رقماً بلا إيصال؛ وصف السنة
// في receipt_counters آخر قفل يُنتظر في المعاملة بعد قفل المتجر وصف الطلب (L4)، فتتسلسل الاعتمادات على مستوى المنصة عند هذا الصف.
// tx إلزامي: بلا معاملة الاعتماد لا يُضمن غياب الفجوة، فالاستدعاء بدونه خطأ برمجي (فشل مغلق).
// 3b PR 12: السنة تقويمية بتوقيت بغداد (Asia/Baghdad، UTC+3 بلا توقيت صيفي)، لأن الإيصال يُقرأ في العراق: اعتماد بين منتصف
// الليل والثالثة فجراً في 1 يناير بتوقيت بغداد يأخذ السنة الجديدة. الوقت المرجعي المخزَّن يبقى UTC (now)، والسنة تُشتق منه فقط.
const BAGHDAD_YEAR = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Baghdad', year: 'numeric' });
const receiptYear = (now?: any) => Number(BAGHDAD_YEAR.format(now));
async function receiptNo(now?: any, tx?: any) {
  if (!tx) throw new Error('receiptNo: يُستدعى داخل معاملة الاعتماد فقط (tx إلزامي)');
  const c = tx, y = receiptYear(now);
  await c.run('INSERT INTO receipt_counters(year,last) VALUES(?,1) ON CONFLICT(year) DO UPDATE SET last=receipt_counters.last+1', [y]);
  return `SUB-${y}-${String((await c.one('SELECT last FROM receipt_counters WHERE year=?', [y])).last).padStart(4, '0')}`;
}
const notApprovable = (st?: any) => new PayError('ALREADY_DECIDED', st === 'approved' ? srv('payments.already_approved') : srv('payments.not_awaiting_approval', { status: st }), 409);
// 3b PR 6: بلا tx: قراءة store_id ثم قفل المتجر ثم إعادة قراءة الطلب (L2)؛ مع tx نقطة حفظ والقفل مسؤولية المستدعي (L3). قفل صف السنة
// في receipt_counters (receiptNo) يأتي آخراً بعد قفل المتجر وصف الطلب (L4)
async function approveOrder(db?: any, id?: any, { actor = 'admin', via = 'manual', now = Date.now(), reason = '', tx }: any = {}) {
  const run = async (t?: any) => {
    const o = await getOrder(db, id, t); need(o, 'NOT_FOUND', srv('payments.order_missing'), 404);
    if (!(o.status === 'submitted' || (via !== 'manual' && o.status === 'pending'))) throw notApprovable(o.status);
    const store = o.store_id, tag = 'payment#' + o.id.slice(0, 8);
    const up = await t.run("UPDATE payment_orders SET status='approved',decided_at=?,decided_by=?,decision_reason=? WHERE id=? AND status=?", [now, actor, reason, o.id, o.status]);
    if (Number(up.changes) !== 1) throw notApprovable((await getOrder(db, id, t)).status); // الحارس (L6): الرفض نفسه بالحالة الحالية
    const sub = o.kind === 'upgrade' ? (await billing.applyUpgrade(db, store, o.plan_id, { now, actor, via: tag, tx: t })).subscription : await billing.activate(db, store, { planId: o.plan_id, period: o.period, now, actor, via: tag, reason: tag, tx: t });
    await coupons.markUsed(t, o.id, now); // C.1: قبل receiptNo، فقفل صف السنة يبقى آخراً (L4)
    const sb = (await t.one('SELECT * FROM payment_submissions WHERE order_id=?', [o.id])) || {}, st = (await t.one('SELECT name FROM stores WHERE id=?', [store])) || {}, no = await receiptNo(now, t);
    const snap = { store_name: st.name, plan_name: o.price_snapshot.plan_name, plan_code: o.price_snapshot.plan_code, period: o.period, kind: o.kind, amount_iqd: o.amount_iqd, method: sb.method || via, reference_no: sb.reference_no || null, paid_at: sb.paid_at || null, period_start: sub.period_start, period_end: sub.period_end, approved_by: actor, via,
      ...(Number(o.discount_iqd) > 0 ? { list_price_iqd: Number(o.list_price_iqd), discount_iqd: Number(o.discount_iqd), coupon_code: o.coupon_code } : {}) }; // C.1: السعر والخصم والرمز على الإيصال
    await t.run('INSERT INTO receipts(no,store_id,order_id,issued_at,amount_iqd,snapshot) VALUES(?,?,?,?,?,?)', [no, store, o.id, now, o.amount_iqd, JSON.stringify(snap)]);
    await t.run('UPDATE payment_orders SET receipt_no=? WHERE id=?', [no, o.id]);
    await billing.logEvent(db, store, 'payment.approved', actor, `${no} ${o.amount_iqd} IQD`, null, { period_end: sub.period_end }, now, t);
    return { order: await getOrder(db, o.id, t), receipt_no: no, subscription: sub };
  };
  return tx ? tx.tx(run) : byRow(db, 'payment_orders', id, run);
}
async function rejectOrder(db?: any, id?: any, { actor = 'admin', reason, now = Date.now() }: any = {}) {
  need(String(reason || '').trim().length >= 3, 'REASON_REQUIRED', srv('payments.reject_reason_shown'));
  return byRow(db, 'payment_orders', id, async (t?: any) => { // 3b PR 6: L2، والحارس يكرّر الفحص (L6)
    const o = await getOrder(db, id, t); need(o, 'NOT_FOUND', srv('payments.order_missing'), 404); need(o.status === 'submitted', 'ALREADY_DECIDED', srv('payments.not_awaiting_decision', { status: o.status }), 409);
    const up = await t.run("UPDATE payment_orders SET status='rejected',decided_at=?,decided_by=?,decision_reason=? WHERE id=? AND status='submitted'", [now, actor, String(reason).trim().slice(0, 300), id]);
    if (Number(up.changes) !== 1) { const cur = await getOrder(db, id, t); throw new PayError('ALREADY_DECIDED', srv('payments.not_awaiting_decision', { status: cur.status }), 409); }
    await coupons.release(t, o.store_id, now); // C.1: الرفض يحرّر حجز الكوبون، فللمتجر أن يعيد المحاولة
    await billing.logEvent(db, o.store_id, 'payment.rejected', actor, String(reason).slice(0, 120), null, null, now, t); return getOrder(db, id, t);
  });
}

// ---------- عرض الطلبات والإيصالات ----------
async function orderView(db?: any, o?: any, { admin = false }: any = {}) {
  const sb = await withStore(o.store_id, () => clientOf(db).one('SELECT method,reference_no,paid_at,amount_claimed,proof_mime,flags,submitted_at,policy_version FROM payment_submissions WHERE order_id=?', [o.id])); // 4.6: في سياق متجر الطلب
  return { id: o.id, kind: o.kind, plan_id: o.plan_id, plan_name: o.price_snapshot.plan_name, period: o.period, amount_iqd: o.amount_iqd, status: o.status, created_at: o.created_at, expires_at: o.expires_at, submitted_at: o.submitted_at,
    decided_at: o.decided_at, decision_reason: o.decision_reason, receipt_no: o.receipt_no, new_period_end: o.price_snapshot.new_period_end,
    ...(Number(o.discount_iqd) > 0 ? { list_price_iqd: Number(o.list_price_iqd), discount_iqd: Number(o.discount_iqd), coupon_code: o.coupon_code } : {}), // C.1
    submission: sb ? { ...sb, flags: admin ? jp(sb.flags, []) : undefined } : null };
}
// إصلاح بعد PR 4.4: تنتهي طلبات هذا المتجر وحده (معاملة مقفلة عليه)؛ كانت تنهي طلبات كل المتاجر، وفي سياق متجر الطلب (منذ 4.4) يرفض
// withStoreTx أي متجر آخر فتصير 500. الكنس العام لكل المتاجر يبقى للمهمة الخلفية في server.js ولقائمة لوحة المالك
async function ordersFor(db?: any, store?: any, now: any = Date.now()) { await withStoreTx(db, store, null, (t?: any) => expireOrders(db, now, t, store)); const out = []; for (const o of (await clientOf(db).all('SELECT * FROM payment_orders WHERE store_id=? ORDER BY created_at DESC LIMIT 100', [store])).map(orderRow)) out.push(await orderView(db, o)); return out; }
async function receiptFor(db?: any, no?: any, store?: any) {
  // 4.8b: لمتجر معروف قراءة في سياقه (تحت RLS)، وبلا متجر دالة DEFINER
  const r = store ? await withStore(store, () => clientOf(db).one('SELECT * FROM receipts WHERE no=?', [no])) : await cross(clientOf(db), 'one', 'dhahab_receipt', [no], 'SELECT * FROM receipts WHERE no=?', [no]); if (!r || (store && r.store_id !== store)) return null;
  const snap = jp(r.snapshot, {});
  // اسم مدير المنصة الذي اعتمد الدفع (approved_by في اللقطة) لا يصل إلى المتجر (ملاحظة المنسّق على #312)، ويبقى في القراءة بلا متجر
  if (store && snap && typeof snap === 'object') delete snap.approved_by;
  return { no: r.no, issued_at: r.issued_at, amount_iqd: r.amount_iqd, ...snap };
}

// ---------- الاسترداد ----------
async function createRefund(db?: any, store?: any, userId?: any, b?: any, now: any = Date.now()) {
  // R5: فحص «لا طلب قائم» ثم الإدراج معاملة واحدة (كانا كتلة متزامنة)؛ logEvent بعد التثبيت خارجها كما كان
  const id = await withStoreTx(db, store, null, async (t?: any) => { // 3b PR 6: مقفلة، فطلبا استرداد متوازيان للدفعة نفسها يعطيان REFUND_EXISTS لا خطأ تفرّد
    const o = await getOrder(db, String(b.order_id || ''), t); need(o && o.store_id === store, 'NOT_FOUND', srv('payments.payment_missing'), 404); need(o.status === 'approved', 'NOT_REFUNDABLE', srv('payments.not_refundable'));
    need(REFUND_REASONS.includes(b.reason), 'BAD_REASON', srv('payments.refund_reason')); const details = String(b.details || '').trim(); need(details.length >= 5 && details.length <= 1000, 'BAD_DETAILS', srv('payments.details_required'));
    if (await t.one("SELECT 1 FROM refund_requests WHERE order_id=? AND status IN ('new','approved')", [o.id])) throw new PayError('REFUND_EXISTS', srv('payments.refund_exists'), 409);
    const flags = [], twins = (await t.all("SELECT id FROM payment_orders WHERE store_id=? AND id!=? AND status='approved' AND plan_id=? AND period=? AND ABS(decided_at-?)<=? ORDER BY id", [store, o.id, o.plan_id, o.period, o.decided_at, 7 * DAY])).map((x?: any) => x.id);
    if (twins.length) flags.push({ flag: 'duplicate_candidate', orders: twins });
    const sb = await t.one('SELECT amount_claimed FROM payment_submissions WHERE order_id=?', [o.id]); if (sb && sb.amount_claimed !== o.amount_iqd) flags.push({ flag: 'claimed_differs', claimed: sb.amount_claimed, expected: o.amount_iqd });
    const id = crypto.randomUUID();
    await t.run("INSERT INTO refund_requests(id,store_id,order_id,reason,details,status,flags,created_by,created_at,updated_at) VALUES(?,?,?,?,?,'new',?,?,?,?)", [id, store, o.id, b.reason, details, JSON.stringify(flags), userId || null, now, now]);
    return id;
  });
  await billing.logEvent(db, store, 'refund.requested', 'owner', b.reason, null, null, now); return refundView(db, id);
}
async function refundView(db?: any, id?: any, tx?: any) {
  const r: any = await scopedOrCross(tx || clientOf(db), 'one', 'dhahab_refund_view', [id], 'SELECT r.*, o.amount_iqd order_amount, o.receipt_no, s.name store_name FROM refund_requests r JOIN payment_orders o ON o.id=r.order_id JOIN stores s ON s.id=r.store_id WHERE r.id=?', [id]); return r && { ...r, flags: jp(r.flags, []) };
}
async function decideRefund(db?: any, id?: any, { actor = 'admin', decision, reason = '', amount, method, ref, action = 'stop_renewal', now = Date.now() }: any = {}) {
  const decided = () => new PayError('ALREADY_DECIDED', srv('payments.already_decided'), 409);
  return byRow(db, 'refund_requests', id, async (t?: any) => { // 3b PR 6: L2، والحارسان يكرّران الفحص (L6)
    const r = await refundView(db, id, t); need(r, 'NOT_FOUND', srv('payments.order_missing'), 404); if (r.status !== 'new') throw decided();
    if (decision === 'reject') {
      need(String(reason).trim().length >= 3, 'REASON_REQUIRED', srv('payments.reject_reason'));
      const up = await t.run("UPDATE refund_requests SET status='rejected',decided_by=?,decision_reason=?,updated_at=? WHERE id=? AND status='new'", [actor, String(reason).trim().slice(0, 300), now, id]);
      if (Number(up.changes) !== 1) throw decided();
      await billing.logEvent(db, r.store_id, 'refund.rejected', actor, String(reason).slice(0, 120), null, null, now, t); return refundView(db, id, t);
    }
    need(decision === 'approve', 'BAD_DECISION', srv('payments.decision_invalid'));
    const amt = Number(amount); need(Number.isInteger(amt) && amt >= 1 && amt <= r.order_amount, 'BAD_AMOUNT', srv('payments.refund_amount_range', { max: r.order_amount }));
    need(String(method || '').trim().length >= 2, 'BAD_METHOD', srv('payments.transfer_method')); need(String(ref || '').trim().length >= 2, 'BAD_REFERENCE', srv('payments.transfer_reference')); need(REFUND_ACTIONS.includes(action), 'BAD_ACTION', srv('payments.action_invalid'));
    if (action === 'cancel_now') await billing.cancelNow(db, r.store_id, { reason: 'استرداد ' + id.slice(0, 8), actor, now, tx: t });
    else if (action === 'stop_renewal') { try { await billing.requestCancel(db, r.store_id, { reason: 'استرداد', actor, now, tx: t }); } catch (e) { if (!(e instanceof billing.BillingError)) throw e; } }
    const up = await t.run("UPDATE refund_requests SET status='approved',decided_by=?,decision_reason=?,refund_amount=?,refund_method=?,refund_ref=?,refunded_at=?,subscription_action=?,updated_at=? WHERE id=? AND status='new'", [actor, String(reason).slice(0, 300), amt, String(method).trim().slice(0, 40), String(ref).trim().slice(0, 80), now, action, now, id]);
    if (Number(up.changes) !== 1) throw decided(); // يتراجع معه إجراء الاشتراك أعلاه
    await billing.logEvent(db, r.store_id, 'refund.approved', actor, `${amt} IQD / ${action}`, null, null, now, t); return refundView(db, id, t);
  });
}

// ---------- واجهة المزوّد ----------
const providers = new Map();
const registerProvider = (name?: any, impl?: any) => { for (const f of ['createOrder', 'verify', 'inquiry', 'refund']) if (typeof impl[f] !== 'function') throw new Error(`provider ${name} must implement ${f}`); providers.set(name, { name, ...impl }); };
const getProvider = (name?: any) => { const p = providers.get(name); if (!p) throw new PayError('NO_PROVIDER', srv('payments.no_provider', { name }), 500); return p; };
registerProvider('manual', {
  async createOrder() { return { mode: 'manual' }; },
  verify() { throw new PayError('NO_CALLBACK', srv('payments.no_callback'), 400); },
  async inquiry(order?: any) { return { status: order.status === 'approved' ? 'paid' : 'pending' }; },
  async refund() { return { status: 'manual_required' }; },
});
// تسوية طلب من مزوّد آلي: تتحقق من المبلغ ثم تستعمل دالة الاعتماد نفسها
async function settleFromProvider(db: any, orderId: any, { provider, ref, paid_iqd, now = Date.now() }: any) {
  await byRow(db, 'payment_orders', orderId, async (t?: any) => { // R5: فحص المزوّد والمبلغ ثم كتابة المرجع معاملة واحدة؛ الاعتماد بعدها في معاملته الخاصة كما كان؛ 3b PR 6: L2
    const o = await getOrder(db, orderId, t); need(o && o.provider === provider, 'BAD_PROVIDER', srv('payments.provider_mismatch'), 400);
    need(Number(paid_iqd) === o.amount_iqd, 'AMOUNT_MISMATCH', srv('payments.amount_mismatch'), 409);
    await t.run('UPDATE payment_orders SET provider_ref=? WHERE id=?', [String(ref || '').slice(0, 80), orderId]);
  });
  return await approveOrder(db, orderId, { actor: 'provider:' + provider, via: 'provider:' + provider, now, reason: String(ref || '') });
}

export { receiptYear, PayError, METHOD_KINDS, METHOD_LABEL, REFUND_REASONS, MAX_PROOF, seal, unseal, openV1, mask, listMethods, listMethodsPage, saveMethod, getOrder, expireOrders, quote, createOrder, cancelOrder, submitProof, approveOrder, rejectOrder,
  orderView, ordersFor, receiptFor, createRefund, refundView, decideRefund, registerProvider, getProvider, settleFromProvider, sniff };
