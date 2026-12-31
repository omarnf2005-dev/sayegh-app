// P4-S.2 (docs/migration-plan.md «P4: PR plan»؛ phase-4.md البنود 1 و2 و3 و5 و6): رسائل المنصة إلى المتاجر داخل التطبيق، بلا HTTP.
// تستدعيه مسارات /admin/api في lib/api/admin.ts (مالك المنصة يكتب، والدعم والمالية يقرؤون) ومسارات المتجر في
// lib/api/routes/messages.ts. الجداول في 0007_messages.sql وdb.js (P4-S.1).
//
// - النص عادي: عنوان ونص بالعربية، يُرفض فيهما ما يشبه وسم HTML ومحارف التحكم إلا سطراً جديداً في النص، وتعرضه الواجهة نصاً.
// - الحالة المخزّنة draft أو scheduled أو cancelled؛ وما يُعرض محسوب من الوقت: scheduled قبل starts_at، وactive بينهما، وexpired
//   بعد ends_at. والوقت UTC بالمللي ثانية، وتعرضه الواجهة بتوقيت بغداد.
// - الاستهداف JSON بمفتاح واحد: all، أو plans (رموز باقات)، أو states (حالات الاشتراك)، أو stores (معرّفات متاجر).
// - يرى المتجر الرسالة المنشورة النشطة التي تستهدفه (كل الأدوار)، ويُسجَّل تسليمها أول مرة. والترويجية بحد يومي لكل متجر
//   (promo_per_day في الإعدادات، الافتراض 1، بقرار المنسّق التقني إلى حين قرار المالك د2): ترويجية لم تُسلَّم بعد لا تُعرض إن سُلّم
//   في يوم بغداد نفسه (منذ P4-S.3) عدد الحد من الترويجيات. وغير الترويجية، والحرجة منها، خارج الحد.
// - القراءة عند العرض في القائمة (markRead) والإغلاق (dismiss، للرسالة القابلة للإغلاق)، مرة لكل مستخدم.
import crypto from 'node:crypto';
import * as billing from './billing.ts';
import { subscriberRows } from './admin.ts';
import { clientOf } from '../db/client-of.ts';
import { withStoreTx } from '../db/store-lock.ts';
import { cross } from '../db/cross-store.ts';
import { pageOf } from './cursor.ts';
import { srv, type SrvText } from '../i18n/srv.ts';
import { LIFE_TITLE_CKB, REFUND_DECISION_CKB } from '../i18n/life-ckb.ts';

type Rec = Record<string, any>;
const DAY = 86400e3;
export const KINDS = ['info', 'warning', 'promo', 'maintenance', 'critical'];
export const STATES = ['none', 'trial', 'active', 'cancelled_pending', 'grace', 'readonly', 'expired', 'suspended'];
export const TITLE_MAX = 120, BODY_MAX = 2000, TARGET_MAX = 500, READ_MAX = 100;
const ADMIN_PAGE = 100, STORE_MAX = 200;
const BANNER = new Set(['critical', 'warning']);

const err = (code: string, message: string | SrvText, status = 400) => new billing.BillingError(code, message, status); // L.11: نص srv() برمزه
const need = (c: unknown, code: string, message: string | SrvText, status = 400) => { if (!c) throw err(code, message, status); };
const jp = (s: unknown, d: any) => { try { return JSON.parse(String(s)); } catch { return d; } };
const safeInt = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
// ما يشبه وسم HTML (<a أو </ أو <! أو <?)، ومحارف التحكم إلا السطر الجديد (وحده في النص)
const MARKUP = /<\s*[a-zA-Z!/?]/;
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/; // eslint-disable-line no-control-regex

function checkText(v: unknown, label: string, max: number, lines: boolean): string {
  need(typeof v === 'string', 'BAD_TEXT', srv('messages.field_text', { label }));
  const s = (v as string).replace(/\r\n?/g, '\n').trim();
  need(s.length >= 1 && s.length <= max, 'BAD_TEXT', srv('messages.field_len', { label, max }));
  need(!MARKUP.test(s), 'MARKUP', srv('messages.field_markup', { label }));
  need(!CONTROL.test(s) && (lines || !s.includes('\n')), 'BAD_TEXT', srv('messages.field_chars', { label }));
  return s;
}

/** L.12.18: العنوان والنص بالكردية، اختياريان معاً: كلاهما أو لا شيء (الفارغ غائب)، وبفحص العربي نفسه. لا شيء = {}، فيبقى الجواب كما كان. */
function ckbPair(b: Rec): Rec {
  const has = (v: unknown) => v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');
  const ht = has(b.title_ckb), hb = has(b.body_ckb);
  need(ht === hb, 'BAD_TEXT', srv('messages.ckb_pair'));
  if (!ht) return {};
  return { title_ckb: checkText(b.title_ckb, String(srv('messages.label_title_ckb')), TITLE_MAX, false), body_ckb: checkText(b.body_ckb, String(srv('messages.label_body_ckb')), BODY_MAX, true) };
}
const ckbOf = (m: Rec): Rec => (m.title_ckb != null && m.body_ckb != null ? { title_ckb: m.title_ckb, body_ckb: m.body_ckb } : {});

/** الاستهداف المخزّن: مفتاح واحد بقائمة غير فارغة، أو all. */
export function parseTarget(v: unknown): Rec {
  need(v && typeof v === 'object' && !Array.isArray(v), 'BAD_TARGET', srv('messages.target_invalid'));
  const keys = Object.keys(v as Rec);
  need(keys.length === 1, 'BAD_TARGET', srv('messages.target_one_kind'));
  const [k] = keys, x = (v as Rec)[k as string];
  if (k === 'all') { need(x === true, 'BAD_TARGET', srv('messages.target_invalid')); return { all: true }; }
  need(['plans', 'states', 'stores'].includes(k as string), 'BAD_TARGET', srv('messages.target_invalid'));
  need(Array.isArray(x) && x.length >= 1 && x.length <= TARGET_MAX, 'BAD_TARGET', srv('messages.target_count', { max: TARGET_MAX }));
  need((x as unknown[]).every((s) => typeof s === 'string' && s.length >= 1 && s.length <= 100), 'BAD_TARGET', srv('messages.target_invalid'));
  if (k === 'states') need((x as string[]).every((s) => STATES.includes(s)), 'BAD_TARGET', srv('messages.target_state_unknown'));
  return { [k as string]: [...new Set(x as string[])].sort() };
}

/** هل تستهدف الرسالة هذا المتجر (معرّفه ورمز باقته وحالة اشتراكه الآن). */
export function matches(target: Rec, store: { id: string; plan_code: string | null; status: string }): boolean {
  if (target.all === true) return true;
  if (Array.isArray(target.plans)) return store.plan_code != null && target.plans.includes(store.plan_code);
  if (Array.isArray(target.states)) return target.states.includes(store.status);
  if (Array.isArray(target.stores)) return target.stores.includes(store.id);
  return false;
}

/** ما تُعرض به الرسالة الآن من حالتها المخزّنة ووقتها. */
export function effectiveStatus(m: Rec, now: number): string {
  if (m.status === 'cancelled' || m.status === 'draft') return m.status;
  if (now < m.starts_at) return 'scheduled';
  if (m.ends_at != null && now >= m.ends_at) return 'expired';
  return 'active';
}

/** مدخل الإنشاء والتعديل، بعد التحقق. البداية الغائبة الآن، والنهاية الغائبة بلا نهاية. */
export function validate(b: Rec, now: number): Rec {
  need(b && typeof b === 'object', 'BAD_REQUEST', srv('messages.request_invalid'));
  const title = checkText(b.title, 'العنوان', TITLE_MAX, false), body = checkText(b.body, 'النص', BODY_MAX, true);
  const ckb = ckbPair(b);
  need(KINDS.includes(b.kind), 'BAD_KIND', srv('ext.message_kind_invalid'));
  const target = parseTarget(b.target === undefined ? { all: true } : b.target);
  const starts_at = b.starts_at === undefined || b.starts_at === null ? now : b.starts_at;
  need(safeInt(starts_at), 'BAD_TIME', srv('messages.start_invalid'));
  const ends_at = b.ends_at === undefined || b.ends_at === null ? null : b.ends_at;
  need(ends_at === null || (safeInt(ends_at) && ends_at > starts_at), 'BAD_TIME', srv('messages.end_after_start'));
  need(b.dismissible === undefined || typeof b.dismissible === 'boolean', 'BAD_REQUEST', srv('messages.dismissible_yes_no'));
  const dismissible = b.dismissible !== false; // يختارها مالك المنصة؛ والافتراض قابلة للإغلاق
  return { title, body, ...ckb, kind: b.kind, target, starts_at, ends_at, dismissible };
}

const out = (m: Rec, now: number, stats?: Rec) => ({
  id: m.id, title: m.title, body: m.body, ...ckbOf(m), kind: m.kind, target: jp(m.target, {}), starts_at: m.starts_at, ends_at: m.ends_at,
  dismissible: !!m.dismissible, status: effectiveStatus(m, now), source: m.source, created_by: m.created_by, created_at: m.created_at, updated_at: m.updated_at,
  ...(stats ? { stats } : {}),
});

async function getRow(db: any, id: unknown, tx?: any) {
  const m = await (tx || clientOf(db)).one('SELECT * FROM platform_messages WHERE id=?', [String(id ?? '')]);
  need(m, 'NOT_FOUND', srv('ext.message_missing'), 404);
  return m;
}

// ===== لوحة المنصة =====
/** رسالة جديدة: مسودة، أو منشورة (scheduled) إن طُلب النشر. */
export async function create(db: any, b: Rec, admin: string, now: number) {
  const v = validate(b, now), id = crypto.randomUUID(), status = b.publish === true ? 'scheduled' : 'draft';
  await clientOf(db).run('INSERT INTO platform_messages(id,title,body,title_ckb,body_ckb,kind,target,starts_at,ends_at,dismissible,status,source,lifecycle_key,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [id, v.title, v.body, v.title_ckb ?? null, v.body_ckb ?? null, v.kind, JSON.stringify(v.target), v.starts_at, v.ends_at, v.dismissible ? 1 : 0, status, 'admin', null, admin, now, now]);
  return out(await getRow(db, id), now);
}

/** تعديل المسودة وحدها؛ المنشورة تُلغى وتُنسخ. */
export async function update(db: any, id: unknown, b: Rec, now: number) {
  const v = validate(b, now);
  const r = await clientOf(db).run("UPDATE platform_messages SET title=?,body=?,title_ckb=?,body_ckb=?,kind=?,target=?,starts_at=?,ends_at=?,dismissible=?,updated_at=? WHERE id=? AND status='draft' AND source='admin'",
    [v.title, v.body, v.title_ckb ?? null, v.body_ckb ?? null, v.kind, JSON.stringify(v.target), v.starts_at, v.ends_at, v.dismissible ? 1 : 0, now, String(id ?? '')]);
  if (Number(r.changes) !== 1) { await getRow(db, id); throw err('NOT_DRAFT', srv('messages.edit_draft_only')); }
  return out(await getRow(db, id), now);
}

/** نشر المسودة: تظهر للمتاجر من starts_at. */
export async function publish(db: any, id: unknown, now: number) {
  const r = await clientOf(db).run("UPDATE platform_messages SET status='scheduled',updated_at=? WHERE id=? AND status='draft'", [now, String(id ?? '')]);
  if (Number(r.changes) !== 1) { await getRow(db, id); throw err('NOT_DRAFT', srv('messages.publish_draft_only')); }
  return out(await getRow(db, id), now);
}

/** إلغاء: تختفي من المتاجر فوراً، ويبقى سجلّها وإحصاؤها. */
export async function cancel(db: any, id: unknown, now: number) {
  const r = await clientOf(db).run("UPDATE platform_messages SET status='cancelled',updated_at=? WHERE id=? AND status!='cancelled'", [now, String(id ?? '')]);
  if (Number(r.changes) !== 1) { await getRow(db, id); throw err('CANCELLED', srv('messages.cancelled')); }
  return out(await getRow(db, id), now);
}

/** نسخة مسودة من رسالة (لمالك المنصة، ولو كانت رسالة دورة). */
export async function duplicate(db: any, id: unknown, admin: string, now: number) {
  const m = await getRow(db, id);
  return create(db, { title: m.title, body: m.body, ...ckbOf(m), kind: m.kind, target: jp(m.target, { all: true }), starts_at: Math.max(now, m.starts_at), ends_at: m.ends_at != null && m.ends_at > Math.max(now, m.starts_at) ? m.ends_at : null, dismissible: !!m.dismissible }, admin, now);
}

/** عدد المتاجر التي يطابقها الاستهداف الآن (لعدّ اللوحة الحي). */
export async function targetCount(db: any, target: unknown, now: number) {
  const t = parseTarget(target);
  const rows = await subscriberRows(db, now);
  return { matched: rows.filter((r: Rec) => matches(t, { id: r.store_id, plan_code: r.plan_code ?? null, status: r.status })).length, stores: rows.length };
}


/** قائمة اللوحة، الأحدث أولاً، بإحصاء كل رسالة: المستهدف الآن والمسلَّم والمقروء والمغلق. */
export async function adminPage(db: any, after: [number, string] | null, now: number) {
  const got = await clientOf(db).all(`SELECT * FROM platform_messages${after ? ' WHERE (created_at<? OR (created_at=? AND id<?))' : ''} ORDER BY created_at DESC, id DESC LIMIT ${ADMIN_PAGE + 1}`,
    after ? [after[0], after[0], after[1]] : []);
  const pg = pageOf(got, ADMIN_PAGE, (r: Rec) => [r.created_at, r.id]);
  const stats = new Map((await cross(clientOf(db), 'all', 'dhahab_msg_stats', [], "SELECT m.id message_id, (SELECT COUNT(*) FROM message_deliveries d WHERE d.message_id=m.id) delivered, (SELECT COUNT(*) FROM message_reads r WHERE r.message_id=m.id AND r.action='read') readers, (SELECT COUNT(*) FROM message_reads r WHERE r.message_id=m.id AND r.action='dismissed') dismissed FROM platform_messages m ORDER BY m.id", [])).map((r: Rec) => [r.message_id, r]));
  const rows = await subscriberRows(db, now);
  const stores = rows.map((r: Rec) => ({ id: r.store_id, plan_code: r.plan_code ?? null, status: r.status }));
  return {
    messages: pg.rows.map((m: Rec) => {
      const s = stats.get(m.id) || {}, t = jp(m.target, {});
      return out(m, now, { targeted: stores.filter((st) => matches(t, st)).length, delivered: Number(s.delivered || 0), read: Number(s.readers || 0), dismissed: Number(s.dismissed || 0) });
    }),
    next: pg.next,
  };
}

export async function adminOne(db: any, id: unknown, now: number) { return out(await getRow(db, id), now); }

// ===== المتجر =====
// P4-S.3 (قرار المنسّق التقني): يوم الترويجية يوم بغداد (UTC+3 بلا توقيت صيفي)، لا يوم UTC
const BAGHDAD = 3 * 3600e3;
export const dayStart = (now: number) => Math.floor((now + BAGHDAD) / DAY) * DAY - BAGHDAD;

/** رسائل المتجر الآن للمستخدم: المنشورة النشطة التي تستهدفه، ويُسجَّل تسليم الجديد منها، والترويجية بحدها اليومي. */
export async function storeMessages(db: any, store: string, userId: string, now: number) {
  const ent: Rec = await billing.entitlement(db, store, now), S: Rec = await billing.getSettings(db);
  const me = { id: store, plan_code: ent.plan ? ent.plan.code : null, status: ent.status };
  const live = (await clientOf(db).all(`SELECT * FROM platform_messages WHERE status='scheduled' AND starts_at<=? AND (ends_at IS NULL OR ends_at>?) ORDER BY starts_at, id LIMIT ${STORE_MAX}`, [now, now]))
    .filter((m: Rec) => matches(jp(m.target, {}), me));
  return withStoreTx(db, store, null, async (tx: any) => { // القرار والتسليم معاً تحت قفل المتجر: طلبان معاً لا يتجاوزان الحد
    const delivered = new Map((await tx.all('SELECT message_id, delivered_at FROM message_deliveries WHERE store_id=? ORDER BY message_id', [store])).map((r: Rec) => [r.message_id, r.delivered_at]));
    const kindOf = new Map((await tx.all("SELECT d.message_id, m.kind FROM message_deliveries d JOIN platform_messages m ON m.id=d.message_id WHERE d.store_id=? AND d.delivered_at>=? ORDER BY d.message_id", [store, dayStart(now)])).map((r: Rec) => [r.message_id, r.kind]));
    let promos = [...kindOf.values()].filter((k) => k === 'promo').length;
    const shown: Rec[] = [];
    for (const m of live) {
      if (!delivered.has(m.id)) {
        if (m.kind === 'promo') { if (promos >= Number(S.promo_per_day)) continue; promos++; }
        await tx.run("INSERT INTO message_deliveries(store_id,message_id,channel,delivered_at) VALUES(?,?,'in_app',?) ON CONFLICT DO NOTHING", [store, m.id, now]);
        delivered.set(m.id, now);
      }
      shown.push(m);
    }
    const acts = new Map<string, Set<string>>();
    for (const r of await tx.all('SELECT message_id, action FROM message_reads WHERE store_id=? AND user_id=? ORDER BY message_id, action', [store, userId])) {
      if (!acts.has(r.message_id)) acts.set(r.message_id, new Set());
      acts.get(r.message_id)!.add(r.action);
    }
    const list = shown.map((m) => {
      const a = acts.get(m.id) || new Set();
      return { id: m.id, title: m.title, body: m.body, ...ckbOf(m), kind: m.kind, starts_at: m.starts_at, ends_at: m.ends_at, dismissible: !!m.dismissible,
        delivered_at: delivered.get(m.id), read: a.has('read') || a.has('dismissed'), dismissed: a.has('dismissed'), banner: BANNER.has(m.kind) && !a.has('dismissed') };
    }).reverse(); // الأحدث أولاً
    return { messages: list, unread: list.filter((m) => !m.read).length };
  });
}

/** ما عُرض في قائمة المستخدم: قراءة لكل رسالة سُلّمت إلى متجره. */
export async function markRead(db: any, store: string, userId: string, ids: unknown, now: number) {
  need(Array.isArray(ids) && ids.length >= 1 && ids.length <= READ_MAX && ids.every((x) => typeof x === 'string' && x.length <= 100), 'BAD_REQUEST', srv('messages.read_count', { max: READ_MAX }));
  return withStoreTx(db, store, null, async (tx: any) => {
    let n = 0;
    for (const id of new Set(ids as string[])) {
      if (!(await tx.one('SELECT 1 FROM message_deliveries WHERE store_id=? AND message_id=?', [store, id]))) continue; // ما لم يصل المتجر لا يُقرأ
      n += Number((await tx.run("INSERT INTO message_reads(store_id,message_id,user_id,action,t) VALUES(?,?,?,'read',?) ON CONFLICT DO NOTHING", [store, id, userId, now])).changes);
    }
    return { ok: true, marked: n };
  });
}

/** إغلاق رسالة قابلة للإغلاق وصلت المتجر: تختفي من الشريط لهذا المستخدم، وتُعدّ مقروءة. */
export async function dismiss(db: any, store: string, userId: string, id: unknown, now: number) {
  need(typeof id === 'string' && id.length >= 1 && id.length <= 100, 'BAD_REQUEST', srv('messages.message_invalid'));
  return withStoreTx(db, store, null, async (tx: any) => {
    need(await tx.one('SELECT 1 FROM message_deliveries WHERE store_id=? AND message_id=?', [store, id]), 'NOT_FOUND', srv('ext.message_missing'), 404);
    const m = await tx.one('SELECT dismissible FROM platform_messages WHERE id=?', [id]);
    need(m && m.dismissible, 'NOT_DISMISSIBLE', srv('messages.not_dismissible'));
    for (const action of ['read', 'dismissed']) await tx.run('INSERT INTO message_reads(store_id,message_id,user_id,action,t) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING', [store, id, userId, action, now]);
    return { ok: true };
  });
}

// ===== رسائل دورة الاشتراك (P4-S.3، phase-4.md البند 4) =====
// تكتبها lifecycleTick وحدها، من مهمة tick في boot.ts (كل 10 دقائق)، لا معالج طلب. لكل حدث مفتاح lifecycle_key فريد = المتجر والحدث
// والفترة، فتُكتب الرسالة مرة واحدة لكل فترة مهما تكررت المهمة أو تعددت نسخها (ON CONFLICT DO NOTHING). والنصوص من الإعداد
// lifecycle_texts. وحين يزول سبب رسالة حالة (اشترك في التجربة، أو جدّد، أو خرج من السماح أو القراءة فقط) تُلغى رسالته.
const LIFE_WINDOW = 7 * DAY; // قرارات الدفع والاسترداد في آخر 7 أيام؛ الأقدم منها لا يُكتب له شيء عند أول تشغيل
const LIFE_KIND: Rec = { trial_3d: 'warning', trial_1d: 'warning', renew_3d: 'warning', grace: 'warning', readonly: 'critical', pay_ok: 'info', pay_no: 'warning', refund: 'info' };
const LIFE_TITLE: Rec = { trial_3d: 'تجربتك تنتهي قريباً', trial_1d: 'تجربتك تنتهي غداً', renew_3d: 'تجديد الاشتراك', grace: 'مهلة السماح', readonly: 'وضع القراءة فقط',
  pay_ok: 'قُبل الدفع', pay_no: 'لم يُقبل الدفع', refund: 'قرار الاسترداد' };
const STATE_EVENTS = new Set(['trial_3d', 'trial_1d', 'renew_3d', 'grace', 'readonly']);
export const lifeKey = (store: string, event: string, period: string | number) => `${store}|${event}|${period}`;
const plainArg = (s: unknown) => String(s ?? '').replace(/<[^>]*>/g, '').replace(/[<>\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) || '—'; // ما يدخل النص من خارجه: بلا وسم ولا محارف تحكم
const fill = (t: string, vars: Rec) => t.replace(/\{([^{}]+)\}/g, (all, k) => (k in vars ? plainArg(vars[k]) : all));

/** أحداث الحالة التي تصح الآن لاشتراك: [الحدث، الفترة، نهاية الرسالة]. */
export function stateEvents(sub: Rec, st: Rec, now: number): [string, number, number | null][] {
  const out: [string, number, number | null][] = [];
  if (st.status === 'trial') {
    const left = sub.trial_ends_at - now;
    if (left > DAY && left <= 3 * DAY) out.push(['trial_3d', sub.trial_ends_at, sub.trial_ends_at]);
    if (left > 0 && left <= DAY) out.push(['trial_1d', sub.trial_ends_at, sub.trial_ends_at]);
  } else if (st.status === 'active' && sub.kind === 'paid') {
    const left = sub.period_end - now;
    if (left > 0 && left <= 3 * DAY) out.push(['renew_3d', sub.period_end, sub.period_end]);
  } else if (st.status === 'grace') out.push(['grace', sub.period_end, sub.grace_ends_at]);
  else if (st.status === 'readonly') out.push(['readonly', st.readonly_since, null]);
  return out;
}

// L.12.19: والعنوان والنص بالكوردية معاً في title_ckb وbody_ckb (0023)، فيراهما المتجر الذي يستعمل الكوردية
async function putLife(db: any, store: string, event: string, period: string | number, text: string, textCkb: string, ends: number | null, now: number) {
  const r = await clientOf(db).run('INSERT INTO platform_messages(id,title,body,kind,target,starts_at,ends_at,dismissible,status,source,lifecycle_key,created_by,created_at,updated_at,title_ckb,body_ckb) VALUES(?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?) ON CONFLICT(lifecycle_key) DO NOTHING',
    [crypto.randomUUID(), LIFE_TITLE[event], text, LIFE_KIND[event], JSON.stringify({ stores: [store] }), now, ends != null && ends > now ? ends : null, 'scheduled', 'lifecycle', lifeKey(store, event, period), 'system', now, now, LIFE_TITLE_CKB[event], textCkb]);
  return Number(r.changes);
}

/** مهمة رسائل الدورة: تكتب الجديد، وتلغي رسالة حالة زال سببها. تعيد عدد ما كتبت وما ألغت. */
export async function lifecycleTick(db: any, now: number = Date.now()) {
  const S: Rec = await billing.getSettings(db), T: Rec = S.lifecycle_texts, K: Rec = S.lifecycle_texts_ckb, c = clientOf(db);
  let wrote = 0, cancelled = 0;
  const valid = new Set<string>();
  for (const sub of (await cross(c, 'all', 'dhahab_subscriptions_all', [], 'SELECT * FROM subscriptions', [])) as Rec[]) {
    const st = billing.computeStatus({ ...sub, suspended: !!sub.suspended, cancel_at_period_end: !!sub.cancel_at_period_end }, S, now);
    for (const [ev, period, ends] of stateEvents(sub, st, now)) {
      valid.add(lifeKey(sub.store_id, ev, period));
      wrote += await putLife(db, sub.store_id, ev, period, T[ev], K[ev], ends, now);
    }
  }
  for (const m of (await c.all("SELECT id, lifecycle_key FROM platform_messages WHERE source='lifecycle' AND status='scheduled' ORDER BY id")) as Rec[]) {
    const ev = String(m.lifecycle_key).split('|')[1] as string;
    if (STATE_EVENTS.has(ev) && !valid.has(m.lifecycle_key)) {
      cancelled += Number((await c.run("UPDATE platform_messages SET status='cancelled',updated_at=? WHERE id=? AND status='scheduled'", [now, m.id])).changes);
    }
  }
  const since = now - LIFE_WINDOW;
  for (const o of (await cross(c, 'all', 'dhahab_life_orders', [since], "SELECT id, store_id, status, decision_reason, decided_at FROM payment_orders WHERE status IN ('approved','rejected') AND decided_at>=? ORDER BY decided_at NULLS FIRST, id", [since])) as Rec[]) {
    const ev = o.status === 'approved' ? 'pay_ok' : 'pay_no';
    wrote += await putLife(db, o.store_id, ev, o.id, fill(T[ev], { 'السبب': o.decision_reason }), fill(K[ev], { 'السبب': o.decision_reason }), o.decided_at + LIFE_WINDOW, now);
  }
  for (const r of (await cross(c, 'all', 'dhahab_life_refunds', [since], "SELECT id, store_id, status, decision_reason, updated_at FROM refund_requests WHERE status IN ('approved','rejected') AND updated_at>=? ORDER BY updated_at, id", [since])) as Rec[]) {
    const decision = r.status === 'approved' ? 'قُبل' + (r.decision_reason ? '، ' + r.decision_reason : '') : 'رُفض' + (r.decision_reason ? '، ' + r.decision_reason : '');
    const decisionCkb = REFUND_DECISION_CKB[r.status === 'approved' ? 'approved' : 'rejected'] + (r.decision_reason ? '\u060c ' + r.decision_reason : ''); // فاصلة عربية
    wrote += await putLife(db, r.store_id, 'refund', r.id + ':' + r.status, fill(T.refund, { 'القرار': decision }), fill(K.refund, { 'القرار': decisionCkb }), r.updated_at + LIFE_WINDOW, now);
  }
  return { wrote, cancelled };
}
