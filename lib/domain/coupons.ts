// C.1 (docs/migration-plan.md «9. P6»؛ /mnt/project-files/plans/coupons-plan.md): كوبونات الاشتراك. قرار المالك 2027-01-01 («ابنها الآن»
// و«موافق على اقتراحاتك»، كل الخيارات أ): نسبة أو مبلغ ثابت لكل كوبون، للدفعة الأولى فقط، أقصى عدد استعمالات ومرة لكل متجر، تاريخ
// انتهاء اختياري، وكل الباقات أو باقات محددة. والمستعمل لا يُحذف بل يُوقف. والافتراضات التي وافق عليها المنسّق:
//   D1 الخصم لا يتجاوز MAX_DISCOUNT_PCT من سعر الباقة (ثابت واحد)، فلا طلب بصفر دينار بلا تحويل يُراجع.
//   D2 «الدفعة الأولى»: لا طلب دفع مقبول للمتجر من أي نوع، والترقية لا تقبل كوبوناً.
//   D4 الطلب يحجز استعمالاً، والقبول يجعله مستعملاً، وانتهاء الطلب أو إلغاؤه أو رفضه يحرّره. والحدّ ومرة المتجر يعدّان الاثنين.
//   D5 الانتهاء يوم بغداد كاملاً، والطلب الذي حجز قبل الانتهاء أو الإيقاف يبقى بخصمه.
//   D6 لا حذف أبداً. D7 الشروط تُقفل بعد أول حجز. D8 الاسترداد يُبقي الاستعمال. D9 الرمز A-Z و0-9 من 4 إلى 20 بلا حساسية حالة.
//   D10 المجهول والموقوف رسالة واحدة، وعشر محاولات فاشلة لكل متجر في الساعة.
// والفترات (شهر، ربع، سنة) قائمة اختيارية، فارغة = كل الفترات (المنسّق 2027-01-01: الحدّ والفترات إعداد لا إعادة كتابة).
// المال أعداد صحيحة، والخصم بالنسبة يُقرَّب إلى أقرب دينار والنصف لأعلى (10.0 البند 5)، بلا تقريب 250.
import crypto from 'node:crypto';
import * as billing from './billing.ts';
import { clientOf } from '../db/client-of.ts';
import { cross, pgCall } from '../db/cross-store.ts';
import { dbErrorKind } from '../db/errors.ts';
import { hitRate } from '../auth/guard.ts';
import { srv } from '../i18n/srv.ts';

type Rec = Record<string, any>;

/** D1: أقصى خصم نسبةً من سعر الباقة، لكل الأنواع. */
const MAX_DISCOUNT_PCT = 90;
const CODE_RE = /^[A-Z0-9]{4,20}$/, DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_USES = 1_000_000, MAX_FIXED = 1_000_000_000, NOTE_MAX = 500;
const TRIES = { max: 10, win: 36e5 }; // D10
const KINDS = ['percent', 'fixed'];

class CouponError extends billing.BillingError {}
const need = (c?: any, code?: any, msg?: any, status: any = 400) => { if (!c) throw new CouponError(code, msg, status); };
const jarr = (s?: any) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };
const norm = (code?: any) => String(code ?? '').replace(/\s+/g, '').toUpperCase();
/** يوم بغداد (UTC+3 بلا توقيت صيفي) بصيغة YYYY-MM-DD. */
const baghdadDay = (now: number) => new Date(now + 3 * 36e5).toISOString().slice(0, 10);
const realDate = (d: string) => DATE_RE.test(d) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const row = (r?: any) => r ? { ...r, plan_ids: jarr(r.plan_ids), periods: jarr(r.periods), active: !!r.active } : null;
const held = (c: Rec) => Number(c.reserved) + Number(c.used) > 0;

/** الخصم بالدينار لسعر الباقة: النسبة بالنصف لأعلى، والثابت كما هو، ثم سقف D1 (بالتقريب للأسفل). */
function discountFor(c: Rec, list: number): number {
  const raw = c.kind === 'percent' ? Math.floor((2 * list * Number(c.value) + 100) / 200) : Number(c.value);
  return Math.max(0, Math.min(raw, Math.floor((list * MAX_DISCOUNT_PCT) / 100)));
}

// ---------- المتجر: الفحص والحجز والتحرير والاستعمال (داخل معاملة المتجر المقفلة) ----------
/** يفحص الرمز لطلب اشتراك جديد ويعيد الكوبون والخصم، أو يرمي CouponError برمز D10. */
async function checkFor(tx: any, store: string, code: any, planId: string, period: string, listPrice: number, now: number) {
  const k = norm(code);
  const c: any = CODE_RE.test(k) ? row(await tx.one('SELECT * FROM coupons WHERE code=?', [k])) : null;
  need(c && c.active, 'COUPON_INVALID', srv('coupons.invalid'));
  need(!c.expires_on || baghdadDay(now) <= c.expires_on, 'COUPON_EXPIRED', srv('coupons.expired'));
  const mine: any = await tx.one("SELECT status FROM coupon_redemptions WHERE coupon_id=? AND store_id=? AND status IN ('reserved','used')", [c.id, store]);
  need(!mine || mine.status !== 'reserved', 'COUPON_HELD', srv('coupons.held_open'));
  need(!mine, 'COUPON_ALREADY_USED', srv('coupons.already_used'));
  need(!(await tx.one("SELECT 1 FROM payment_orders WHERE store_id=? AND status='approved'", [store])), 'COUPON_FIRST_ONLY', srv('coupons.first_only'));
  need(!c.plan_ids.length || c.plan_ids.includes(planId), 'COUPON_PLAN', srv('coupons.plan'));
  need(!c.periods.length || c.periods.includes(period), 'COUPON_PERIOD', srv('coupons.period'));
  need(Number(c.reserved) + Number(c.used) < Number(c.max_uses), 'COUPON_USED_UP', srv('coupons.used_up'));
  const discount = discountFor(c, listPrice);
  need(discount > 0, 'COUPON_PLAN', srv('coupons.plan'));
  return { coupon: c, discount_iqd: discount, list_price_iqd: listPrice };
}

// مراجعة المنسّق على #468: دور التطبيق يقرأ الكوبونات ولا يكتبها. على PostgreSQL كل كتابة دالة SECURITY DEFINER ضيقة في 0026: حركات
// المتجر الثلاث تأخذ المتجر من app.store_id لا من معامل وتتحقق أن الطلب طلبه، وحفظ اللوحة يرفض سياق المتجر. وعلى SQLite العبارات نفسها.
const pg = (tx: any) => tx.dialect === 'postgres';
const yes = (r: any) => r === true || r === 't' || r === 1;
/** PostgreSQL only (built like pgCall, so the parity scanner leaves it): marks the console's transaction for dhahab_admin_coupon_save. */
const CONSOLE_MARK = "set_config('app.console', 'coupons', true)";
const fnCall = (c: any, fn: string, args: any[]): Promise<any> => pgCall(c, fn, args); // lib/db/cross-store.ts

/** يحجز استعمالاً للطلب (بعد إدراجه بسعره وخصمه ورمزه): زيادة محروسة على صف الكوبون، فآخر استعمال لمتجر واحد. */
async function reserve(tx: any, store: string, couponId: string, orderId: string, listPrice: number, discount: number, now: number) {
  if (pg(tx)) { need(yes(await fnCall(tx, 'dhahab_coupon_reserve', [couponId, orderId, now])), 'COUPON_USED_UP', srv('coupons.used_up')); return; }
  const up = await tx.run('UPDATE coupons SET reserved=reserved+1,updated_at=? WHERE id=? AND active=1 AND reserved+used<max_uses', [now, couponId]);
  need(Number(up.changes) === 1, 'COUPON_USED_UP', srv('coupons.used_up'));
  await tx.run("INSERT INTO coupon_redemptions(coupon_id,store_id,order_id,status,list_price_iqd,discount_iqd,created_at) VALUES(?,?,?,'reserved',?,?,?)", [couponId, store, orderId, listPrice, discount, now]);
}

/** يحرّر حجوزات المتجر التي انتهى طلبها أو أُلغي أو رُفض، بترتيب الكوبون ثابتاً. يعيد عددها. */
async function release(tx: any, store: string, now: number): Promise<number> {
  if (pg(tx)) return Number(await fnCall(tx, 'dhahab_coupon_release', [now])) || 0;
  const rows: any[] = await tx.all("SELECT r.id, r.coupon_id FROM coupon_redemptions r JOIN payment_orders o ON o.id=r.order_id WHERE r.store_id=? AND r.status='reserved' AND o.status IN ('expired','cancelled','rejected') ORDER BY r.coupon_id, r.id", [store]);
  for (const r of rows) {
    await tx.run("UPDATE coupon_redemptions SET status='released',decided_at=? WHERE id=? AND status='reserved'", [now, r.id]);
    await tx.run('UPDATE coupons SET reserved=reserved-1,updated_at=? WHERE id=?', [now, r.coupon_id]);
  }
  return rows.length;
}

/** قبول الطلب: الحجز يصير استعمالاً (لا شيء إن لم يكن للطلب كوبون). */
async function markUsed(tx: any, orderId: string, now: number) {
  if (pg(tx)) { await fnCall(tx, 'dhahab_coupon_use', [orderId, now]); return; }
  const r: any = await tx.one("SELECT id, coupon_id FROM coupon_redemptions WHERE order_id=? AND status='reserved'", [orderId]);
  if (!r) return;
  await tx.run("UPDATE coupon_redemptions SET status='used',decided_at=? WHERE id=? AND status='reserved'", [now, r.id]);
  await tx.run('UPDATE coupons SET reserved=reserved-1,used=used+1,updated_at=? WHERE id=?', [now, r.coupon_id]);
}

/** D10: هل بلغ المتجر حدّ المحاولات الفاشلة في الساعة؟ قراءة فقط. */
async function triesBlocked(db: any, store: string, now: number) {
  const r: any = await clientOf(db).one('SELECT fails,t FROM login_guard WHERE k=?', ['rl:coupon|' + store]);
  return !!r && Number(r.t) > now - TRIES.win && Number(r.fails) >= TRIES.max;
}
/** يعدّ محاولة فاشلة للمتجر (رموز الرفض بالكوبون وحدها، لا الحدّ نفسه). */
const countFail = (db: any, store: string, now: number) => hitRate(db, 'coupon|' + store, TRIES, now);
/** غلاف المسار: يرفض بعد الحدّ، ويعدّ رفض الكوبون. fn يجري الفحص الحقيقي. */
async function guarded<T>(db: any, store: string, now: number, hasCode: boolean, fn: () => Promise<T>): Promise<T> {
  if (!hasCode) return fn();
  need(!(await triesBlocked(db, store, now)), 'COUPON_TRIES', srv('coupons.tries'), 429);
  try { return await fn(); } catch (e) { if (e instanceof CouponError && e.code !== 'COUPON_TRIES') await countFail(db, store, now); throw e; }
}

// ---------- لوحة المنصة: الإنشاء والتعديل والقائمة ----------
async function validate(db: any, b: Rec, cur: any, tx?: any) {
  const code = norm(b.code ?? cur?.code);
  need(CODE_RE.test(code), 'BAD_CODE', srv('coupons.bad_code'));
  const kind = b.kind ?? cur?.kind; need(KINDS.includes(kind), 'BAD_KIND', srv('coupons.bad_kind'));
  const value = Number(b.value ?? cur?.value);
  if (kind === 'percent') need(Number.isInteger(value) && value >= 1 && value <= MAX_DISCOUNT_PCT, 'BAD_VALUE', srv('coupons.bad_percent', { max: MAX_DISCOUNT_PCT }));
  else need(Number.isInteger(value) && value >= 1 && value <= MAX_FIXED, 'BAD_VALUE', srv('coupons.bad_fixed'));
  const max_uses = Number(b.max_uses ?? cur?.max_uses); need(Number.isInteger(max_uses) && max_uses >= 1 && max_uses <= MAX_USES, 'BAD_MAX_USES', srv('coupons.bad_max_uses'));
  const plans = 'plan_ids' in b ? b.plan_ids : cur?.plan_ids ?? [];
  need(Array.isArray(plans) && plans.length <= 50 && plans.every((x?: any) => typeof x === 'string'), 'BAD_PLANS', srv('coupons.bad_plans'));
  const plan_ids = [...new Set(plans as string[])].sort();
  for (const id of plan_ids) { const p = await billing.getPlan(db, id, tx); need(p && !p.internal, 'BAD_PLANS', srv('coupons.bad_plans')); }
  const pers = 'periods' in b ? b.periods : cur?.periods ?? [];
  need(Array.isArray(pers) && pers.every((x?: any) => Object.hasOwn(billing.PERIODS, x)), 'BAD_PERIODS', srv('coupons.bad_periods'));
  const periods = [...new Set(pers as string[])].sort();
  const exp = 'expires_on' in b ? b.expires_on : cur?.expires_on ?? null;
  const expires_on = exp == null || exp === '' ? null : String(exp);
  need(expires_on === null || realDate(expires_on), 'BAD_DATE', srv('coupons.bad_date'));
  const active = 'active' in b ? !!b.active : cur ? !!cur.active : true;
  const note = String(b.note ?? cur?.note ?? '').trim().slice(0, NOTE_MAX);
  const v = { code, kind, value, max_uses, plan_ids, periods, expires_on, active, note };
  if (cur && held(cur)) { // D7: الشروط مقفلة بعد أول حجز، وأقصى العدد يرتفع فقط
    need(code === cur.code && kind === cur.kind && value === Number(cur.value) && JSON.stringify(plan_ids) === JSON.stringify([...cur.plan_ids].sort()) && JSON.stringify(periods) === JSON.stringify([...cur.periods].sort()), 'COUPON_LOCKED', srv('coupons.locked'), 409);
    need(max_uses >= Number(cur.max_uses), 'COUPON_MAX_DOWN', srv('coupons.max_down'), 409);
  }
  if (cur) need(max_uses >= Number(cur.reserved) + Number(cur.used), 'COUPON_MAX_DOWN', srv('coupons.max_down'), 409);
  return v;
}

/** حفظ اللوحة: على PostgreSQL dhahab_admin_coupon_save (يرفض سياق المتجر)، وعلى SQLite العبارة نفسها. */
async function save(c: any, create: boolean, id: string, v: Rec, by: any, now: number) {
  const args = [v.code, v.kind, v.value, v.max_uses, JSON.stringify(v.plan_ids), JSON.stringify(v.periods), v.expires_on, v.active ? 1 : 0, v.note];
  if (pg(c)) { // app.console marks the console's own transaction (0026): the function refuses any other caller
    const run = async (t: any) => { await t.one(`SELECT ${CONSOLE_MARK} AS s`, []); await fnCall(t, 'dhahab_admin_coupon_save', [create ? 1 : 0, id, ...args, by, now]); };
    await (c.tx ? c.tx(run) : run(c)); return;
  }
  if (create) await c.run('INSERT INTO coupons(id,code,kind,value,max_uses,plan_ids,periods,expires_on,active,note,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', [id, ...args, by, now, now]);
  else await c.run('UPDATE coupons SET code=?,kind=?,value=?,max_uses=?,plan_ids=?,periods=?,expires_on=?,active=?,note=?,updated_at=? WHERE id=?', [...args, now, id]);
}

async function getCoupon(db: any, id: string, tx?: any) { return row(await (tx || clientOf(db)).one('SELECT * FROM coupons WHERE id=?', [id])); }

async function createCoupon(db: any, b: Rec, { actor = null, now = Date.now() }: Rec = {}) {
  const v = await validate(db, b || {}, null), id = crypto.randomUUID();
  try { await save(clientOf(db), true, id, v, actor, now); } catch (e) { if (dbErrorKind(e) === 'unique') throw new CouponError('COUPON_CODE_TAKEN', srv('coupons.code_taken'), 409); throw e; }
  return getCoupon(db, id);
}

/** التعديل: الحقول المرسلة وحدها، وبعد أول حجز التفعيل والانتهاء ورفع الحدّ والملاحظة فقط (D7). يعيد [قبل، بعد]. */
async function updateCoupon(db: any, id: string, b: Rec, { now = Date.now() }: Rec = {}) {
  return clientOf(db).tx(async (tx?: any) => {
    const cur = await getCoupon(db, id, tx); need(cur, 'NOT_FOUND', srv('coupons.missing'), 404);
    const v = await validate(db, b || {}, cur, tx);
    try {
      // الحارس: الحجز بين القراءة والكتابة يُرى هنا (reserved+used) ويرفضه المشغّل cpn_terms إن تغيّرت الشروط
      await save(tx, false, id, v, null, now);
    } catch (e) {
      if (dbErrorKind(e) === 'unique') throw new CouponError('COUPON_CODE_TAKEN', srv('coupons.code_taken'), 409);
      if (/locked after first use/.test(String((e as any)?.message))) throw new CouponError('COUPON_LOCKED', srv('coupons.locked'), 409);
      throw e;
    }
    return [cur, await getCoupon(db, id, tx)];
  });
}

const view = (c: Rec) => ({ id: c.id, code: c.code, kind: c.kind, value: Number(c.value), max_uses: Number(c.max_uses), reserved: Number(c.reserved), used: Number(c.used),
  plan_ids: c.plan_ids, periods: c.periods, expires_on: c.expires_on, active: c.active, note: c.note, locked: held(c), created_at: Number(c.created_at), updated_at: Number(c.updated_at) });

/** الكوبونات الأحدث أولاً (المعرّف يكسر التعادل)، مع after = [created_at, id] للصفحة التالية. */
async function listCoupons(db: any, { after = null, limit = 100 }: Rec = {}) {
  const rows: any[] = after
    ? await clientOf(db).all('SELECT * FROM coupons WHERE (created_at<? OR (created_at=? AND id<?)) ORDER BY created_at DESC, id DESC LIMIT ?', [after[0], after[0], after[1], limit + 1])
    : await clientOf(db).all('SELECT * FROM coupons ORDER BY created_at DESC, id DESC LIMIT ?', [limit + 1]);
  const page = rows.slice(0, limit).map((r) => view(row(r)!));
  const last = page[page.length - 1];
  return { coupons: page, next: rows.length > limit && last ? [last.created_at, last.id] : null };
}

/** الكوبون وسجل استعماله عبر المتاجر (لوحة المنصة، بلا سياق متجر). */
async function couponView(db: any, id: string) {
  const c = await getCoupon(db, id); if (!c) return null;
  const uses = await cross(clientOf(db), 'all', 'dhahab_admin_coupon_uses', [id],
    'SELECT r.store_id, s.name store_name, r.order_id, r.status, r.list_price_iqd, r.discount_iqd, r.created_at, r.decided_at FROM coupon_redemptions r JOIN stores s ON s.id=r.store_id WHERE r.coupon_id=? ORDER BY r.created_at DESC, r.id DESC LIMIT 200', [id]);
  return { ...view(c), uses: uses.map((u: any) => ({ store_id: u.store_id, store_name: u.store_name, order_id: u.order_id, status: u.status, list_price_iqd: Number(u.list_price_iqd), discount_iqd: Number(u.discount_iqd), created_at: Number(u.created_at), decided_at: u.decided_at == null ? null : Number(u.decided_at) })) };
}

export { MAX_DISCOUNT_PCT, CouponError, norm, baghdadDay, discountFor, checkFor, reserve, release, markUsed, guarded, triesBlocked, createCoupon, updateCoupon, getCoupon, listCoupons, couponView, view };
