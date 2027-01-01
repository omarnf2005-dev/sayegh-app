// M1.6.8 (docs/migration-plan.md «M1.6: PR plan»): جدول مسارات /admin/api ومعالجه من lib/domain/admin.ts بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. منطق اللوحة يبقى في lib/domain/admin.ts، وهذا الملف يستورده ولا عكس (قرار المدير الفني
// بتفويض المالك 2026-12-23: لا حلقة استيراد)؛ وadmin.js يعيد تصدير handler من هنا إلى جانب صادرات lib/domain/admin.ts.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as billing from '../domain/billing.ts';
import * as legal from '../domain/legal.ts';
import * as payments from '../domain/payments.ts';
import * as coupons from '../domain/coupons.ts'; // C.1
import { encode as encodeCursor } from '../domain/cursor.ts';
import * as msgs from '../domain/messages.ts';
import * as metrics from '../domain/metrics.ts';
import * as snapshots from '../domain/snapshots.ts';
import { dbSize } from '../db/size.ts';
import { healthScores, SIGNALS } from '../domain/health.ts';
import { actionLists, LISTS } from '../domain/actions.ts';
import { seedOk, sealSeed, isSealed, seedStep } from '../auth/totp.ts'; // FX.7 (SEC-6): البذرة مشفّرة في الراحة
import { makeToken, readToken, SESSION_MS } from '../auth/admin-token.ts';
import { sessionLive } from '../auth/token.ts'; // FX.6 (SEC-4)
import { clientOf } from '../db/client-of.ts';
import { clientIp } from './http.ts';
import { guardKeys, isLocked, recordFail, clearPair, acctKey, hitRate } from '../auth/guard.ts'; // FX.5b: لكل IP ولكل زوج في القاعدة، وFX.5c: ولكل حساب، وP8a.2: حدّ المعدل
import { backupsView, backupPath, checkBackup, restoreFrom, saveUpload, BackupError, UPLOAD_MAX, UPLOAD_MSG } from '../domain/backups.ts';
import { quiesce } from './maintenance.ts';
import { pipeline } from 'node:stream/promises';
import { withStoreTx, lockRows } from '../db/store-lock.ts';
import { withStore, withoutStore } from '../db/store-context.ts';
import { cross } from '../db/cross-store.ts';
import { dbErrorKind } from '../db/errors.ts';
import { AdminError, bad, need, jp, hashPw, pwOk, DUMMY_ADMIN, newTotpSecret, otpauth, createAdmin, paginate, csvCell, isoD, subscriberRows, filterSubs, validatePlan, writePrices, planView } from '../domain/admin.ts';
import { decodeCursor, tuple, pageOf, withNext, nextHeaders } from './page.ts'; // M1.6.12 (PERF-6)
import { srv, srvFields } from '../i18n/srv.ts';
import { SRV } from '../i18n/srv-ar.ts';

type Rec = Record<string, any>;


const { DAY, PERIODS, FEATURES } = billing;
const MAX_BODY = 1e6;

// ---------- جدول المسارات ----------
const ROUTES: any[] = [];
const R = (method?: any, pattern?: any, roles?: any, fn?: any) => ROUTES.push({ method, roles, fn, keys: [...pattern.matchAll(/:(\w+)/g)].map((m?: any) => m[1]), re: new RegExp('^' + pattern.replace(/:(\w+)/g, '([^/]+)') + '$') });
const ALL = ['owner', 'support', 'finance'], OWN = ['owner'];

R('GET', '/me', ALL, async (c?: any) => ({ admin: c.admin }));
R('GET', '/overview', ALL, async (c?: any) => {
  const rows = await subscriberRows(c.db, c.now), by: Rec = {}; for (const r of rows) by[r.status] = (by[r.status] || 0) + 1;
  const pick = (f?: any, sort?: any) => rows.filter(f).sort(sort).slice(0, 20).map((r?: any) => ({ store_id: r.store_id, name: r.name, plan_name: r.plan_name, status: r.status, days_left: r.days_left, access_ends_at: r.access_ends_at }));
  return { total: rows.length, by_status: by,
    expiring_paid: pick((r?: any) => r.kind === 'paid' && r.can_write && r.access_ends_at <= c.now + 7 * DAY, (a?: any, b?: any) => a.access_ends_at - b.access_ends_at),
    ending_trials: pick((r?: any) => r.kind === 'trial' && r.can_write && r.access_ends_at <= c.now + 3 * DAY, (a?: any, b?: any) => a.access_ends_at - b.access_ends_at),
    recently_lapsed: pick((r?: any) => ['readonly', 'grace'].includes(r.status) && r.access_ends_at && Math.abs(r.access_ends_at - c.now) <= 7 * DAY, (a?: any, b?: any) => a.access_ends_at - b.access_ends_at),
    pending_payments: (await cross(clientOf(c.db), 'one', 'dhahab_admin_submitted_orders', [], "SELECT COUNT(*) c FROM payment_orders WHERE status='submitted'", []))!.c, pending_refunds: (await cross(clientOf(c.db), 'one', 'dhahab_admin_new_refunds', [], "SELECT COUNT(*) c FROM refund_requests WHERE status='new'", []))!.c };
});
R('GET', '/subscribers', ALL, async (c?: any) => ({ ...paginate(filterSubs(await subscriberRows(c.db, c.now), c.query, c.now), c.query), plans: (await billing.listPlans(c.db)).map((p?: any) => ({ code: p.code, name: p.name })) }));
R('GET', '/subscribers.csv', ALL, async (c?: any) => {
  const head = ['store_id', 'name', 'plan', 'status', 'days_left', 'access_ends_at', 'branches', 'users', 'invoices_30d', 'last_activity', 'governorate', 'created_at'];
  const lines = [head.join(',')].concat(filterSubs(await subscriberRows(c.db, c.now), c.query, c.now).map((r?: any) => [r.store_id, r.name, r.plan_code, r.status, r.days_left, isoD(r.access_ends_at), r.branches, r.users, r.invoices_30d, isoD(r.last_activity), r.governorate, isoD(r.created_at)].map(csvCell).join(',')));
  return { __csv: '\ufeff' + lines.join('\r\n') + '\r\n' };
});
// ---------- P5-S2.4: التحليلات وقوائم الإجراءات (قراءة لكل أدوار المنصة) ----------
// الفترة الافتراضية آخر 30 يوماً بأيام بغداد حتى اليوم، والاحتفاظ آخر 12 شهراً حتى الشهر الحالي. والقيم من metrics.ts وhealth.ts وactions.ts كما هي.
const today = (c?: any) => snapshots.dayOf(c.now);
const span = (c?: any) => { const to = c.query.to || today(c), from = c.query.from || (Number.isFinite(metrics.dayStart(to)) ? new Date(metrics.dayStart(to) + 3 * 3600e3 - 29 * DAY).toISOString().slice(0, 10) : to); return [from, to]; };
const months = (c?: any) => { const to = c.query.to || today(c).slice(0, 7), from = c.query.from || (/^\d{4}-\d{2}$/.test(to) ? metrics.addMonthsDay(to + '-01', -11).slice(0, 7) : to); return [from, to]; };
const csvOut = (name: string, head: string[], rows: any[][]) => ({ __csv: '\ufeff' + [head.join(',')].concat(rows.map((r) => r.map(csvCell).join(','))).join('\r\n') + '\r\n', __csvName: name });
const ACTION_LIMIT = 200;
const ACTION_COLS: Rec = {
  at_risk: ['store_id', 'name', 'plan_code', 'status', 'score', 'reason', 'last_login_at', 'last_activity'],
  ending_trials: ['store_id', 'name', 'plan_code', 'status', 'access_ends_at', 'days_left', 'score'],
  grace: ['store_id', 'name', 'plan_code', 'status', 'access_ends_at', 'days_left', 'open_order'],
  upgrade: ['store_id', 'name', 'plan_code', 'status', 'branches', 'max_branches', 'users', 'max_users', 'over'],
  unpaid_orders: ['store_id', 'name', 'order_id', 'kind', 'plan_code', 'period', 'amount_iqd', 'created_at', 'expires_at'],
};
const TIMES = new Set(['last_login_at', 'last_activity', 'access_ends_at', 'created_at', 'expires_at']);
const cell = (k: string, v: any) => (TIMES.has(k) ? isoD(v) : Array.isArray(v) ? v.join(' ') : typeof v === 'boolean' ? (v ? 1 : 0) : v);
R('GET', '/analytics/day', ALL, async (c?: any) => metrics.dayMetrics(c.db, c.query.day || today(c)));
R('GET', '/analytics/flows', ALL, async (c?: any) => { const [from, to] = span(c); return metrics.flowMetrics(c.db, from, to); });
R('GET', '/analytics/funnel', ALL, async (c?: any) => { const [from, to] = span(c); return metrics.trialFunnel(c.db, from, to, c.now); });
R('GET', '/analytics/retention', ALL, async (c?: any) => { const [from, to] = months(c); return { from, to, cohorts: await metrics.retention(c.db, from, to, c.now) }; });
R('GET', '/analytics/retention.csv', ALL, async (c?: any) => {
  const [from, to] = months(c), rows = await metrics.retention(c.db, from, to, c.now), k = (x: any, f: string) => (x ? x[f] : '');
  return csvOut('retention.csv', ['month', 'size', 'm1_due', 'm1_retained', 'm1_rate', 'm3_due', 'm3_retained', 'm3_rate', 'm6_due', 'm6_retained', 'm6_rate'],
    rows.map((r: any) => [r.month, r.size, ...['m1', 'm3', 'm6'].flatMap((m) => [k(r[m], 'due'), k(r[m], 'retained'), k(r[m], 'rate') ?? ''])]));
});
const healthSorted = async (c?: any) => (await healthScores(c.db, c.now)).sort((a, b) => a.score - b.score || (a.store_id < b.store_id ? -1 : 1)); // الأضعف أولاً
R('GET', '/analytics/health', ALL, async (c?: any) => ({ weights: (await billing.getSettings(c.db)).health_weights, ...paginate(await healthSorted(c), c.query) })); // PERF-6: صفحات كقائمة المشتركين
R('GET', '/analytics/health.csv', ALL, async (c?: any) => csvOut('health.csv', ['store_id', 'name', 'plan', 'status', 'score', 'last_login_at', 'last_activity', ...SIGNALS],
  (await healthSorted(c)).map((r) => [r.store_id, r.name, r.plan_code, r.status, r.score, isoD(r.last_login_at), isoD(r.last_activity), ...r.components.map((x) => x.score)])));
R('GET', '/analytics/actions', ALL, async (c?: any) => { // PERF-6: أول ACTION_LIMIT صف من كل قائمة، وعددها كله في counts، والقائمة كاملة في CSV
  const L: Rec = await actionLists(c.db, c.now);
  return { at: L.at, counts: Object.fromEntries(LISTS.map((k) => [k, L[k].length])), ...Object.fromEntries(LISTS.map((k) => [k, L[k].slice(0, ACTION_LIMIT)])) };
});
R('GET', '/analytics/actions.csv', ALL, async (c?: any) => {
  const list = String(c.query.list || ''); need((LISTS as readonly string[]).includes(list), srv('console.list_invalid', { lists: LISTS.join(' أو ') }), 'BAD_LIST');
  const rows = (await actionLists(c.db, c.now) as Rec)[list] as Rec[], cols = ACTION_COLS[list];
  return csvOut(list + '.csv', cols, rows.map((r) => cols.map((k: string) => cell(k, r[k]))));
});
R('GET', '/analytics/snapshots', ALL, async (c?: any) => { const day = String(c.query.day || today(c)); need(Number.isFinite(metrics.dayStart(day)), srv('console.day_format'), 'BAD_PERIOD'); return { day, ...paginate(await snapshots.snapshotsFor(c.db, day), c.query) }; });
R('POST', '/snapshots/correct', OWN, async (c?: any) => { // تصحيح اللقطة (P5-S1.2): مراجعة جديدة لا تعديل، والتدقيق snapshot.correct في معاملتها
  const day = c.body.day, store = c.body.store_id;
  need(typeof day === 'string' && Number.isFinite(metrics.dayStart(day)), srv('console.day_format'), 'BAD_PERIOD');
  need(typeof store === 'string' && store.length >= 1 && store.length <= 80, srv('console.store_id_required'), 'BAD_STORE');
  return snapshots.correctSnapshot(c.db, { day, store_id: store, fields: c.body.fields, reason: c.body.reason, admin: c.admin, ip: c.ip }, c.now);
});
// الدفعة 4 PR 4.6: تفاصيل المشترك تُقرأ في سياق متجره؛ وصفّه في قائمة المشتركين (عابر للمتاجر، 4.8) يُحسب خارج السياق
R('GET', '/subscribers/:id', ALL, async (c?: any) => withStore(c.params.id, async () => {
  const id = c.params.id, store = await clientOf(c.db).one('SELECT id,name,created_at FROM stores WHERE id=?', [id]); if (!store) throw new AdminError(404, 'NOT_FOUND', srv('console.store_missing'));
  const sub = await billing.ensureSubscription(c.db, id, c.now), ent = await billing.entitlement(c.db, id, c.now), row = (await withoutStore(() => subscriberRows(c.db, c.now))).find((r?: any) => r.store_id === id)!, meta = (await clientOf(c.db).one('SELECT * FROM store_meta WHERE store_id=?', [id])) || {};
  const owner = (await clientOf(c.db).one("SELECT name,email FROM users WHERE store_id=? AND role='owner' AND active=1 ORDER BY rowid LIMIT 1", [id])) || {}, mw = (await clientOf(c.db).one('SELECT manager_wa FROM stores WHERE id=?', [id])) || {};
  return {
    store: { ...store, governorate: meta.governorate || '', tags: jp(meta.tags, []), notes: meta.notes || '' }, contact: { owner_name: owner.name || '', owner_email: owner.email || '', manager_wa: mw.manager_wa || '' },
    subscription: { ...sub, price_snapshot: sub.price_snapshot }, entitlement: { ...ent },
    // عدّادات استخدام فقط: لا قيم مالية ولا أسماء زبائن ولا مخزون (مبدأ الخصوصية)
    usage: { branches: row.branches, users: row.users, invoices_30d: row.invoices_30d, last_activity: row.last_activity, items: (await clientOf(c.db).one("SELECT COUNT(*) c FROM items WHERE store_id=? AND status NOT IN('مباع','مُسلَّمة')", [id]))!.c },
    events: (await clientOf(c.db).all('SELECT t,type,actor,reason,before,after FROM subscription_events WHERE store_id=? ORDER BY id DESC LIMIT 200', [id])).map((e?: any) => ({ ...e, before: jp(e.before, null), after: jp(e.after, null) })),
    legal: await clientOf(c.db).all('SELECT kind, MAX(version) version, MAX(accepted_at) accepted_at FROM legal_acceptances WHERE store_id=? GROUP BY kind ORDER BY kind', [id]),
  };
}));
R('POST', '/subscribers/:id/extend', ['owner', 'support'], async (c?: any) => {
  const b = c.body;
  const { before, after } = await withStoreTx(c.db, c.params.id, null, async (t?: any) => { // 3b PR 11: before وحدّ الدعم والتمديد معاملة مقفلة واحدة
    const before = await billing.getSubscription(c.db, c.params.id, t); if (!before) throw new AdminError(404, 'NOT_FOUND', srv('console.store_missing'));
    if (c.admin.role === 'support') { // الدعم: حتى 30 يوماً
      const cur = before.kind === 'trial' ? before.trial_ends_at : before.period_end;
      need(b.days != null ? Number(b.days) <= 30 : (b.until != null && cur != null && Number(b.until) <= Math.max(cur, c.now) + 30 * DAY), srv('console.support_limit'), 'SUPPORT_LIMIT');
    }
    return { before, after: await billing.extend(c.db, c.params.id, { days: b.days == null ? undefined : Number(b.days), until: b.until == null ? undefined : Number(b.until), reason: b.reason, actor: c.admin.name, now: c.now, tx: t }) };
  });
  await c.audit('subscription.extend', { store: c.params.id, before, after, reason: b.reason }); return { subscription: after };
});
// 3b PR 11: لكلٍّ من الثلاثة before والتغيير معاملة مقفلة واحدة (sub يمرّر tx إلى دالة billing، R3)
const sub = (c?: any, fn?: any) => withStoreTx(c.db, c.params.id, null, async (t?: any) => ({ before: await billing.getSubscription(c.db, c.params.id, t), after: await fn(t) }));
R('POST', '/subscribers/:id/trial', OWN, async (c?: any) => { const { before, after } = await sub(c, (tx?: any) => billing.setTrialDays(c.db, c.params.id, Number(c.body.days), { reason: c.body.reason, actor: c.admin.name, now: c.now, tx })); await c.audit('subscription.trial', { store: c.params.id, before, after, reason: c.body.reason }); return { subscription: after }; });
R('POST', '/subscribers/:id/plan', OWN, async (c?: any) => { const { before, after } = await sub(c, (tx?: any) => billing.changePlan(c.db, c.params.id, String(c.body.plan_id || ''), { reason: c.body.reason, actor: c.admin.name, now: c.now, force: c.body.force === true, tx })); await c.audit('subscription.plan', { store: c.params.id, before, after, reason: c.body.reason }); return { subscription: after }; });
R('POST', '/subscribers/:id/suspend', OWN, async (c?: any) => { const { before, after } = await sub(c, (tx?: any) => billing.setSuspended(c.db, c.params.id, c.body.on === true, { reason: c.body.reason, actor: c.admin.name, now: c.now, tx })); await c.audit(c.body.on === true ? 'subscription.suspend' : 'subscription.unsuspend', { store: c.params.id, before, after, reason: c.body.reason }); return { subscription: after }; });
R('POST', '/subscribers/:id/meta', ['owner', 'support'], async (c?: any) => {
  const b = c.body, id = c.params.id;
  // R5: فحص المتجر وقراءة الوسوم والملاحظات الحالية ثم الكتابة معاملة واحدة (كانت متزامنة بلا await بينها)، فلا يضيع حقل كتبه طلب متوازٍ؛
  // ومقفلة أولاً منذ 3b PR 11
  const { cur, tags, notes, gov } = await withStoreTx(c.db, id, null, async (tx?: any) => {
    if (!(await tx.one('SELECT 1 FROM stores WHERE id=?', [id]))) throw new AdminError(404, 'NOT_FOUND', srv('console.store_missing'));
    const cur = (await tx.one('SELECT * FROM store_meta WHERE store_id=?', [id])) || { tags: '[]', notes: '', governorate: '' };
    const tags = 'tags' in b ? [...new Set((Array.isArray(b.tags) ? b.tags : []).map((t?: any) => String(t).trim().slice(0, 24)).filter(Boolean))].slice(0, 10) : jp(cur.tags, []);
    const notes = 'notes' in b ? String(b.notes).slice(0, 2000) : cur.notes, gov = 'governorate' in b ? String(b.governorate).trim().slice(0, 40) : cur.governorate;
    await tx.run('INSERT INTO store_meta(store_id,tags,notes,governorate) VALUES(?,?,?,?) ON CONFLICT(store_id) DO UPDATE SET tags=excluded.tags,notes=excluded.notes,governorate=excluded.governorate', [id, JSON.stringify(tags), notes, gov]);
    return { cur, tags, notes, gov };
  });
  await c.audit('subscriber.meta', { store: id, before: { tags: jp(cur.tags, []), governorate: cur.governorate }, after: { tags, governorate: gov } }); return { ok: true, tags, notes, governorate: gov };
});
R('GET', '/plans', ALL, async (c?: any) => { // M1.6.12 (PERF-6): 100 باقة في الصفحة بترتيب listPlans نفسه (sort ثم created_at ثم المعرّف)
  const k = decodeCursor(c.query.after, tuple('number', 'number', 'string'), (m?: any) => bad(m, 'INVALID'));
  const after = (p?: any) => !k || p.sort > k[0] || (p.sort === k[0] && (p.created_at > k[1] || (p.created_at === k[1] && p.id > k[2])));
  const pg = pageOf((await billing.listPlans(c.db)).filter(after), 100, (p?: any) => [p.sort, p.created_at, p.id]);
  const plans = []; for (const p of pg.rows) plans.push(await planView(c.db, p));
  return withNext({ plans, features: FEATURES, periods: Object.keys(PERIODS) }, pg.next);
});
R('POST', '/plans', OWN, async (c?: any) => {
  const v = await validatePlan(c.db, c.body, null), now = c.now, id = crypto.randomUUID();
  try {
    await clientOf(c.db).tx(async (tx?: any) => {
      await tx.run('INSERT INTO plans(id,code,name,description,active,visible,internal,sort,trial_eligible,max_branches,max_users,features,created_at) VALUES(?,?,?,?,?,?,0,?,?,?,?,?,?)', [id, v.code, v.name, v.description, v.active, v.visible, v.sort, v.trial_eligible, v.max_branches, v.max_users, JSON.stringify(v.features), now]);
      await writePrices(c.db, tx, id, v.prices, now);
    });
  } catch (e) { // 3b PR 11 (ح2-2): باقة بالرمز نفسه أُنشئت بعد فحص validatePlan ⇒ الرفض نفسه للفحص (409)، لا 500؛ المعاملة تراجعت كلها
    if (dbErrorKind(e) === 'unique') throw new AdminError(409, 'EXISTS', srv('admin.plan_code_taken'));
    throw e;
  }
  const plan = await planView(c.db, await billing.getPlan(c.db, id)); await c.audit('plan.create', { target: v.code, after: plan }); return { plan };
});
R('POST', '/plans/:id', OWN, async (c?: any) => {
  const cur = await billing.getPlan(c.db, c.params.id); if (!cur) throw new AdminError(404, 'NOT_FOUND', srv('console.plan_missing'));
  const v = await validatePlan(c.db, c.body, cur), S = await billing.getSettings(c.db);
  if (!v.active && cur.code === S.trial_plan_code) throw bad(srv('console.trial_plan_locked'), 'TRIAL_PLAN');
  const before = await planView(c.db, cur);
  await clientOf(c.db).tx(async (tx?: any) => {
    await tx.run('UPDATE plans SET name=?,description=?,active=?,visible=?,sort=?,trial_eligible=?,max_branches=?,max_users=?,features=? WHERE id=?', [v.name, v.description, v.active, cur.internal ? 0 : v.visible, v.sort, v.trial_eligible, v.max_branches, v.max_users, JSON.stringify(v.features), cur.id]);
    await writePrices(c.db, tx, cur.id, v.prices, c.now);
  });
  const after = await planView(c.db, await billing.getPlan(c.db, cur.id)); await c.audit('plan.update', { target: cur.code, before, after }); return { plan: after };
});
// ---------- C.1: الكوبونات (يقرؤها الكل، ويُنشئها ويعدّلها المالك وحده؛ كل تغيير في التدقيق؛ لا مسار حذف، D6) ----------
R('GET', '/coupons', ALL, async (c?: any) => {
  const k = decodeCursor(c.query.after, tuple('number', 'string'), (m?: any) => bad(m, 'INVALID'));
  const r = await coupons.listCoupons(c.db, { after: k });
  return withNext({ coupons: r.coupons, max_discount_pct: coupons.MAX_DISCOUNT_PCT, periods: Object.keys(PERIODS) }, r.next ? encodeCursor(r.next) : null);
});
R('GET', '/coupons/:id', ALL, async (c?: any) => { const v = await coupons.couponView(c.db, c.params.id); if (!v) throw new AdminError(404, 'NOT_FOUND', srv('coupons.missing')); return { coupon: v }; });
R('POST', '/coupons', OWN, async (c?: any) => {
  const cp = coupons.view((await coupons.createCoupon(c.db, c.body, { actor: c.admin.name, now: c.now }))!);
  await c.audit('coupon.create', { target: cp.code, after: cp }); return { coupon: cp };
});
R('POST', '/coupons/:id', OWN, async (c?: any) => {
  const [b0, a0] = await coupons.updateCoupon(c.db, c.params.id, c.body, { now: c.now }), before = coupons.view(b0), after = coupons.view(a0);
  const act = before.active !== after.active ? (after.active ? 'coupon.activate' : 'coupon.deactivate') : 'coupon.update';
  await c.audit(act, { target: after.code, before, after, reason: String((c.body && c.body.reason) || '').slice(0, 300) }); return { coupon: after };
});
R('GET', '/settings', ALL, async (c?: any) => ({ settings: await billing.getSettings(c.db), plans: (await billing.listPlans(c.db)).map((p?: any) => ({ code: p.code, name: p.name, internal: p.internal })) }));
R('POST', '/settings', OWN, async (c?: any) => { const before = await billing.getSettings(c.db), after = await billing.setSettings(c.db, c.body.settings, c.now); await c.audit('settings.update', { before, after }); return { settings: after }; });

// P4-S.2: رسائل المنصة إلى المتاجر. المالك يكتب ويجدول وينسخ ويلغي (10.0 البند 6)، والدعم والمالية يقرؤون القائمة والإحصاء
R('GET', '/messages', ALL, async (c?: any) => { // PERF-6: 100 في الصفحة، الأحدث أولاً
  const k = decodeCursor(c.query.after, tuple('number', 'string'), (m?: any) => bad(m, 'INVALID'));
  const r = await msgs.adminPage(c.db, k, c.now);
  return withNext({ messages: r.messages }, r.next);
});
R('GET', '/messages/:id', ALL, async (c?: any) => ({ message: await msgs.adminOne(c.db, c.params.id, c.now) }));
R('POST', '/messages/target-count', ALL, async (c?: any) => msgs.targetCount(c.db, c.body.target, c.now));
R('POST', '/messages', OWN, async (c?: any) => { const m = await msgs.create(c.db, c.body, c.admin.name, c.now); await c.audit(m.status === 'draft' ? 'message.draft' : 'message.publish', { target: m.id, after: m }); return { message: m }; });
R('POST', '/messages/:id', OWN, async (c?: any) => { const before = await msgs.adminOne(c.db, c.params.id, c.now), m = await msgs.update(c.db, c.params.id, c.body, c.now); await c.audit('message.update', { target: m.id, before, after: m }); return { message: m }; });
R('POST', '/messages/:id/publish', OWN, async (c?: any) => { const m = await msgs.publish(c.db, c.params.id, c.now); await c.audit('message.publish', { target: m.id, after: m }); return { message: m }; });
R('POST', '/messages/:id/cancel', OWN, async (c?: any) => { const m = await msgs.cancel(c.db, c.params.id, c.now); await c.audit('message.cancel', { target: m.id, reason: String(c.body.reason || '').slice(0, 500) }); return { message: m }; });
R('POST', '/messages/:id/duplicate', OWN, async (c?: any) => { const m = await msgs.duplicate(c.db, c.params.id, c.admin.name, c.now); await c.audit('message.draft', { target: m.id, after: m, reason: 'نسخة من ' + c.params.id }); return { message: m }; });

// المستندات القانونية
R('GET', '/legal', ALL, async (c?: any) => { // M1.6.12 (PERF-6): 200 مستند في الصفحة بالترتيب نفسه (النوع، ثم الإصدار الأحدث أولاً؛ والزوج فريد)
  const k = decodeCursor(c.query.after, tuple('string', 'number'), (m?: any) => bad(m, 'INVALID'));
  const got = await clientOf(c.db).all(`SELECT id,kind,version,title,status,requires_reacceptance,published_at,created_by,created_at FROM legal_documents${k ? ' WHERE (kind>? OR (kind=? AND version<?))' : ''} ORDER BY kind,version DESC LIMIT 201`, k ? [k[0], k[0], k[1]] : []);
  const pg = pageOf(got, 200, (r?: any) => [r.kind, r.version]);
  return withNext({ kinds: legal.KINDS.map((kk?: any) => ({ kind: kk, label: legal.KIND_LABEL[kk] })), docs: pg.rows }, pg.next);
});
R('GET', '/legal/:id', ALL, async (c?: any) => { const d = await clientOf(c.db).one('SELECT * FROM legal_documents WHERE id=?', [c.params.id]); if (!d) throw new AdminError(404, 'NOT_FOUND', srv('console.legal_missing')); return { doc: d, preview: await legal.render(c.db, d) }; });
R('POST', '/legal', OWN, async (c?: any) => {
  const b = c.body; need(legal.KINDS.includes(b.kind), srv('console.legal_kind_invalid'), 'BAD_KIND'); const title = String(b.title || '').trim(), body = String(b.body || '');
  need(title.length >= 2 && title.length <= 120, srv('console.legal_title_len'), 'BAD_TITLE'); need(body.trim().length >= 20 && body.length <= 200000, srv('console.legal_body_len'), 'BAD_BODY');
  const id = crypto.randomUUID();
  let ver;
  try {
    ver = await clientOf(c.db).tx(async (tx?: any) => { // R5: قراءة آخر إصدار للنوع ثم إدراج المسودة معاملة واحدة؛ وصفوف النوع مقفلة أولاً (3b PR 11)
      await lockRows(tx, 'SELECT id FROM legal_documents WHERE kind=? ORDER BY id', [b.kind]);
      const ver = ((await tx.one('SELECT MAX(version) v FROM legal_documents WHERE kind=?', [b.kind])).v || 0) + 1;
      await tx.run("INSERT INTO legal_documents(id,kind,version,title,body,status,requires_reacceptance,created_by,created_at) VALUES(?,?,?,?,?,'draft',?,?,?)", [id, b.kind, ver, title, body, b.requires_reacceptance ? 1 : 0, c.admin.name, c.now]);
      return ver;
    });
  } catch (e) { // نوع بلا صفوف لا يُقفل شيئاً: مسودتان أوليان متوازيتان تتصادمان على (kind, version) ⇒ 409 لا 500
    if (dbErrorKind(e) === 'unique') throw new AdminError(409, 'EXISTS', srv('console.legal_version_race'));
    throw e;
  }
  await c.audit('legal.draft', { target: b.kind + ' v' + ver }); return { id, version: ver };
});
R('POST', '/legal/:id', OWN, async (c?: any) => {
  const d = await clientOf(c.db).tx(async (tx?: any) => { // R5: القراءة وفحص «مسودة» ثم التحديث معاملة واحدة (كانت متزامنة بلا await بينها)
    const d = await tx.one('SELECT * FROM legal_documents WHERE id=?', [c.params.id]); if (!d) throw new AdminError(404, 'NOT_FOUND', srv('console.legal_missing'));
    need(d.status === 'draft', srv('console.legal_published_locked'), 'IMMUTABLE');
    const title = 'title' in c.body ? String(c.body.title).trim() : d.title, body = 'body' in c.body ? String(c.body.body) : d.body;
    need(title.length >= 2 && title.length <= 120, srv('console.legal_title_len'), 'BAD_TITLE'); need(body.trim().length >= 20 && body.length <= 200000, srv('console.legal_body_len'), 'BAD_BODY');
    await tx.run('UPDATE legal_documents SET title=?,body=?,requires_reacceptance=? WHERE id=?', [title, body, ('requires_reacceptance' in c.body ? c.body.requires_reacceptance : d.requires_reacceptance) ? 1 : 0, d.id]);
    return d;
  });
  await c.audit('legal.edit', { target: d.kind + ' v' + d.version }); return { ok: true };
});
R('POST', '/legal/:id/publish', OWN, async (c?: any) => {
  const d: any = await clientOf(c.db).one('SELECT * FROM legal_documents WHERE id=?', [c.params.id]); if (!d) throw new AdminError(404, 'NOT_FOUND', srv('console.legal_missing')); need(d.status === 'draft', srv('console.legal_already_published'), 'IMMUTABLE');
  const unknown = []; // for...of بدل filter: getSettings غير متزامنة، وتُستدعى لكل متغير بالترتيب نفسه كما كانت
  for (const k of [...String(d.body).matchAll(/\{([a-z_]+)\}/g)].map((m?: any) => m[1])) if (!(k in await billing.getSettings(c.db)) && k !== 'last_updated') unknown.push(k);
  need(!unknown.length, srv('console.legal_unknown_vars', { vars: [...new Set(unknown)].join('، ') }), 'UNKNOWN_VARS');
  await clientOf(c.db).tx(async (tx?: any) => { // 3b PR 11 (ح2-1): صفوف النوع مقفلة أولاً، والنشر محروس بـ status='draft'، فنشران متوازيان لمسودتين من النوع نفسه لا يتركان منشورَين
    await lockRows(tx, 'SELECT id FROM legal_documents WHERE kind=? ORDER BY id', [d.kind]);
    await tx.run("UPDATE legal_documents SET status='archived' WHERE kind=? AND status='published'", [d.kind]);
    const up = await tx.run("UPDATE legal_documents SET status='published',published_at=? WHERE id=? AND status='draft'", [c.now, d.id]);
    need(Number(up.changes) === 1, srv('console.legal_already_published'), 'IMMUTABLE'); // الحارس (L6): الرفض نفسه للفحص أعلاه، والمعاملة تتراجع كلها
  });
  await c.audit('legal.publish', { target: d.kind + ' v' + d.version, after: { requires_reacceptance: !!d.requires_reacceptance } }); return { ok: true, version: d.version };
});

// المديرون
R('GET', '/admins', OWN, async (c?: any) => { // M1.6.12 (PERF-6): 200 في الصفحة بالترتيب نفسه (created_at ثم المعرّف)
  const k = decodeCursor(c.query.after, tuple('number', 'string'), (m?: any) => bad(m, 'INVALID'));
  const got = await clientOf(c.db).all(`SELECT id,name,role,active,last_login,created_at FROM platform_admins${k ? ' WHERE (created_at>? OR (created_at=? AND id>?))' : ''} ORDER BY created_at, id LIMIT 201`, k ? [k[0], k[0], k[1]] : []);
  const pg = pageOf(got, 200, (r?: any) => [r.created_at, r.id]);
  return withNext({ admins: pg.rows }, pg.next);
});
R('POST', '/admins', OWN, async (c?: any) => { const a = await createAdmin(c.db, c.body, c.now); await c.audit('admin.create', { target: a.name, after: { role: a.role } }); return { admin: { id: a.id, name: a.name, role: a.role }, totp_secret: a.totp_secret, otpauth: a.otpauth, note: 'احتفظ بسر التحقق الثنائي الآن — لن يُعرض مرة أخرى.' }; });
R('POST', '/admins/:id', OWN, async (c?: any) => {
  // R5: القراءة وفحص «مالك فعّال واحد على الأقل» والتحديثات معاملة واحدة (كانت متزامنة بلا await بينها)؛
  // WEAK_PASSWORD يُرمى بعد التثبيت فيبقى إعادة تعيين TOTP المكتوبة قبله كما كانت
  const { a, role, active, out, weak, nm } = await clientOf(c.db).tx(async (tx?: any) => {
    const a = await tx.one('SELECT * FROM platform_admins WHERE id=?', [c.params.id]); if (!a) throw new AdminError(404, 'NOT_FOUND', srv('console.admin_missing'));
    const role = 'role' in c.body ? c.body.role : a.role, active = 'active' in c.body ? !!c.body.active : !!a.active; need(['owner', 'support', 'finance'].includes(role), srv('admin.role_invalid'), 'BAD_ROLE');
    const others = (await tx.one("SELECT COUNT(*) c FROM platform_admins WHERE role='owner' AND active=1 AND id!=?", [a.id])).c;
    need(others > 0 || (role === 'owner' && active), srv('console.last_owner'), 'LAST_OWNER');
    // BM.5 (موافقة المالك الصريحة 2026-12-29): مالك المنصة وحده (OWN) يغيّر اسم مدير، بقواعد الاسم عند الإنشاء، فريداً بين المديرين
    let nm = a.name;
    if ('name' in c.body) {
      const n = String(c.body.name || '').trim(); need(n.length >= 3 && n.length <= 40, srv('admin.admin_name_len'), 'BAD_NAME');
      need(n !== a.name, srv('users.name_same'), 'SAME_NAME');
      if (await tx.one('SELECT 1 FROM platform_admins WHERE name=? AND id!=?', [n, a.id])) throw new AdminError(409, 'EXISTS', srv('console.admin_name_taken'));
      await tx.run('UPDATE platform_admins SET name=? WHERE id=?', [n, a.id]); nm = n;
    }
    let out: Rec = {};
    if (c.body.reset_totp === true) { const s = newTotpSecret(); await tx.run('UPDATE platform_admins SET totp_secret=?,totp_step=0 WHERE id=?', [sealSeed(s), a.id]); out = { totp_secret: s, otpauth: otpauth(nm, s) }; }
    // FX.6 (SEC-4): تغيير الاسم أو التحقق الثنائي أو كلمة المرور أو الدور، أو التعطيل، يرفع إصدار جلسة المدير فتنتهي جلساته الأخرى،
    // ومن عدّل نفسه يبقى جهازه داخلاً. الاسم والتحقق الثنائي قبل فحص كلمة المرور الضعيفة لأنهما يبقيان مكتوبين بعده
    let bumped = false;
    const bump = async () => { bumped = true; await tx.run('UPDATE platform_admins SET sess_ver=sess_ver+1, sess_keep=? WHERE id=?', [a.id === c.admin.id ? c.sid : null, a.id]); };
    if (nm !== a.name || c.body.reset_totp === true) await bump();
    if (c.body.new_password) { if (!(String(c.body.new_password).length >= 10)) return { weak: true }; const salt = crypto.randomBytes(16).toString('hex'); await tx.run('UPDATE platform_admins SET salt=?,hash=? WHERE id=?', [salt, await hashPw(c.body.new_password, salt), a.id]); }
    await tx.run('UPDATE platform_admins SET role=?,active=? WHERE id=?', [role, active ? 1 : 0, a.id]);
    if (!bumped && (c.body.new_password || role !== a.role || (!active && !!a.active))) await bump();
    return { a, role, active, out, weak: false, nm };
  });
  if (weak) throw bad(srv('admin.weak_password'), 'WEAK_PASSWORD');
  await c.audit('admin.update', { target: a.name, before: { role: a.role, active: !!a.active }, after: { role, active, reset_totp: c.body.reset_totp === true, password_changed: !!c.body.new_password, ...(nm !== a.name ? { name: nm } : {}) } }); return { ok: true, ...out };
});
R('GET', '/audit', ['owner', 'finance'], async (c?: any) => {
  const q = c.query, where = [], args = [];
  if (q.action) { where.push('lower(action) LIKE lower(?)'); args.push(q.action + '%'); } if (q.admin) { where.push('admin_name=?'); args.push(q.admin); } if (q.store) { where.push('store_id=?'); args.push(q.store); }
  const rows = (await clientOf(c.db).all(`SELECT id,t,admin_name,role,action,store_id,target,before,after,reason,ip FROM platform_audit ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 2000`, args)).map((r?: any) => ({ ...r, before: jp(r.before, null), after: jp(r.after, null) }));
  return paginate(rows, q);
});

// ---------- المدفوعات والاسترداد وطرق الاستلام ----------
const PAY = ['owner', 'finance'];
const payRow = (r?: any) => ({ id: r.id, store_id: r.store_id, store_name: r.store_name, kind: r.kind, plan_code: r.plan_code, plan_name: jp(r.price_snapshot, {}).plan_name, period: r.period, amount_iqd: r.amount_iqd, status: r.status, created_at: r.created_at, expires_at: r.expires_at, submitted_at: r.submitted_at,
  decided_at: r.decided_at, decided_by: r.decided_by, decision_reason: r.decision_reason, receipt_no: r.receipt_no, method: r.method || null, reference_no: r.reference_no || null, paid_at: r.paid_at || null, amount_claimed: r.amount_claimed ?? null, flags: jp(r.flags, []), ...(Number(r.discount_iqd) > 0 ? { list_price_iqd: Number(r.list_price_iqd), discount_iqd: Number(r.discount_iqd), coupon_code: r.coupon_code } : {}), // C.2: the coupon
});
const PAY_SQL = `SELECT o.*, s.name store_name, p.code plan_code, sb.method, sb.reference_no, sb.paid_at, sb.amount_claimed, sb.flags FROM payment_orders o JOIN stores s ON s.id=o.store_id LEFT JOIN plans p ON p.id=o.plan_id LEFT JOIN payment_submissions sb ON sb.order_id=o.id`;
R('GET', '/payments', PAY, async (c?: any) => {
  await payments.expireOrders(c.db, c.now); const q = c.query, text = String(q.q || '').trim().toLowerCase();
  const st = q.status && q.status !== 'all' ? String(q.status) : null; // 4.8b: null = كل الحالات
  let rows = (await cross(clientOf(c.db), 'all', 'dhahab_admin_payments', [st], PAY_SQL + (st ? ' WHERE o.status=?' : '') + " ORDER BY (o.status='submitted') DESC, o.created_at DESC", st ? [st] : [])).map(payRow);
  if (text) rows = rows.filter((r?: any) => r.store_name.toLowerCase().includes(text) || (r.reference_no || '').toLowerCase().includes(text) || (r.receipt_no || '').toLowerCase().includes(text));
  if (q.flag) rows = rows.filter((r?: any) => r.flags.includes(q.flag));
  const counts = Object.fromEntries((await cross(clientOf(c.db), 'all', 'dhahab_admin_payment_counts', [], 'SELECT status, COUNT(*) c FROM payment_orders GROUP BY status', [])).map((x?: any) => [x.status, x.c]));
  return { ...paginate(rows, q), counts };
});
R('GET', '/payments/:id', PAY, async (c?: any) => {
  const r: any = await cross(clientOf(c.db), 'one', 'dhahab_admin_payment', [c.params.id], PAY_SQL + ' WHERE o.id=?', [c.params.id]); if (!r) throw new AdminError(404, 'NOT_FOUND', srv('payments.order_missing')); // بالمعرّف عابر للمتاجر (4.8b)
  return withStore(r.store_id, async () => { // الدفعة 4 PR 4.6: بقية التفاصيل في سياق متجر الطلب
    const ent = await billing.entitlement(c.db, r.store_id, c.now), sb: any = await clientOf(c.db).one('SELECT proof_mime,proof_hash,policy_version,submitted_at FROM payment_submissions WHERE order_id=?', [r.id]);
    return { order: payRow(r), submission: sb || null, expected: { amount_iqd: r.amount_iqd, new_period_end: jp(r.price_snapshot, {}).new_period_end }, store: { id: r.store_id, name: r.store_name, status: ent.status, plan: ent.plan, period_end: ent.period_end, trial_ends_at: ent.trial_ends_at, usage: await billing.usage(c.db, r.store_id) },
      other_orders: await clientOf(c.db).all('SELECT id,kind,status,amount_iqd,created_at,receipt_no FROM payment_orders WHERE store_id=? AND id!=? ORDER BY created_at DESC LIMIT 5', [r.store_id, r.id]), refunds: await clientOf(c.db).all('SELECT id,reason,status,created_at FROM refund_requests WHERE order_id=? ORDER BY created_at, id', [r.id]) };
  });
});
R('GET', '/payments/:id/proof', PAY, async (c?: any) => {
  // الدفعة 4 PR 4.6: متجر الطلب أولاً (قراءة بالمعرّف عابرة للمتاجر، 4.8)، ثم الإيصال في سياقه
  const o = await payments.getOrder(c.db, c.params.id); if (!o) throw new AdminError(404, 'NOT_FOUND', srv('console.proof_none'));
  const sb: any = await withStore(o.store_id, () => clientOf(c.db).one('SELECT proof_path,proof_mime FROM payment_submissions WHERE order_id=?', [c.params.id])); if (!sb) throw new AdminError(404, 'NOT_FOUND', srv('console.proof_none'));
  const root = path.resolve(c.opts.uploadDir), file = path.resolve(root, sb.proof_path); if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) throw new AdminError(404, 'NOT_FOUND', srv('console.proof_file_missing'));
  return { __file: { path: file, mime: sb.proof_mime } };
});
R('POST', '/payments/:id/approve', PAY, async (c?: any) => {
  const r = await payments.approveOrder(c.db, c.params.id, { actor: c.admin.name, reason: String(c.body.note || '').slice(0, 300), now: c.now });
  await c.audit('payment.approve', { store: r.order.store_id, target: r.receipt_no, after: { amount_iqd: r.order.amount_iqd, kind: r.order.kind, receipt_no: r.receipt_no, period_end: r.subscription.period_end }, reason: c.body.note }); return { order: await payments.orderView(c.db, r.order, { admin: true }), receipt_no: r.receipt_no };
});
R('POST', '/payments/:id/reject', PAY, async (c?: any) => { const o = await payments.rejectOrder(c.db, c.params.id, { actor: c.admin.name, reason: c.body.reason, now: c.now }); await c.audit('payment.reject', { store: o.store_id, target: o.id.slice(0, 8), reason: c.body.reason }); return { order: await payments.orderView(c.db, o, { admin: true }) }; });
R('GET', '/refunds', PAY, async (c?: any) => {
  const st = c.query.status ? String(c.query.status) : null; // 4.8b: null = كل الحالات
  const rows = await cross(clientOf(c.db), 'all', 'dhahab_admin_refunds', [st], "SELECT r.id,r.store_id,r.order_id,r.reason,r.status,r.created_at,r.refund_amount,s.name store_name,o.amount_iqd order_amount,o.receipt_no FROM refund_requests r JOIN stores s ON s.id=r.store_id JOIN payment_orders o ON o.id=r.order_id" + (st ? ' WHERE r.status=?' : '') + " ORDER BY (r.status='new') DESC, r.created_at DESC", st ? [st] : []);
  return paginate(rows, c.query);
});
R('GET', '/refunds/:id', PAY, async (c?: any) => { const r = await payments.refundView(c.db, c.params.id); if (!r) throw new AdminError(404, 'NOT_FOUND', srv('payments.order_missing')); return { refund: r }; });
R('POST', '/refunds/:id/decide', PAY, async (c?: any) => {
  const r = await payments.decideRefund(c.db, c.params.id, { actor: c.admin.name, decision: c.body.decision, reason: c.body.reason, amount: c.body.amount, method: c.body.method, ref: c.body.ref, action: c.body.action || 'stop_renewal', now: c.now });
  await c.audit('refund.decide', { store: r.store_id, target: r.id.slice(0, 8), after: { status: r.status, refund_amount: r.refund_amount, subscription_action: r.subscription_action }, reason: c.body.reason }); return { refund: r };
});
R('GET', '/payment-methods', PAY, async (c?: any) => { // M1.6.12 (PERF-6): 50 في الصفحة بترتيب listMethods نفسه
  const r = await payments.listMethodsPage(c.db, { after: decodeCursor(c.query.after, tuple('number', 'number', 'string'), (m?: any) => bad(m, 'INVALID')) });
  return withNext({ methods: r.methods, kinds: payments.METHOD_KINDS.map((k?: any) => ({ kind: k, label: payments.METHOD_LABEL[k] })) }, r.next);
});
R('POST', '/payment-methods', OWN, async (c?: any) => { const m = await payments.saveMethod(c.db, c.body, null, c.now); await c.audit('method.create', { target: m.label, after: { kind: m.kind, hint: m.account_hint } }); return { method: m }; });
R('POST', '/payment-methods/:id', OWN, async (c?: any) => { const m = await payments.saveMethod(c.db, c.body, c.params.id, c.now); await c.audit('method.update', { target: m.label, after: { kind: m.kind, active: m.active, hint: m.account_hint, account_changed: c.body.account_ref !== undefined && c.body.account_ref !== '' } }); return { method: m }; });

// ---------- النسخ الاحتياطي (BK.2، docs/migration-plan.md «15. BK»، موافقة المالك الصريحة 2026-12-30): للمالك وحده ----------
// القائمة من BACKUP_DIR، والتنزيل مجرىً. والاستعادة على SQLite وحدها (restore)، وعلى PostgreSQL قائمة وتنزيل بلا استعادة.
const bdirOf = (c?: any) => c.opts.backupDir || process.env.BACKUP_DIR || './backups';
// M1 (المراجعة الهندسية 2027-01-01): حجم القاعدة مقابل حدّ الباقة (DB_SIZE_LIMIT_MB)، لمالك المنصة
R('GET', '/db-size', OWN, async (c?: any) => dbSize(c.db));
R('GET', '/backups', OWN, async (c?: any) => backupsView(bdirOf(c), clientOf(c.db).dialect));
// L3: رمز التحقق الثنائي الحالي للمدير قبل تنزيل نسخة أو استعادتها؛ وخمسة رموز خاطئة تقفل الاثنين لهذا المدير (60 ثانية تتضاعف حتى ساعة)،
// فلا يُخمَّن الرمز بطلبات كثيرة برمز جلسة مسروق
async function backupCode(c?: any, code?: any) {
  const gk = ['pair:backup|' + c.admin.id];
  if (await isLocked(c.db, gk, c.now)) throw new AdminError(429, 'LOCKED', srv('auth.locked'));
  const me = await clientOf(c.db).one('SELECT totp_secret FROM platform_admins WHERE id=?', [c.admin.id]);
  if (!me || !seedOk(me.totp_secret, code)) { await recordFail(c.db, gk, c.now); throw new AdminError(400, 'BAD_TOTP', srv('auth.totp_wrong')); }
}
// L3 (المراجعة الهندسية 2027-01-01): التنزيل برمز التحقق الثنائي الحالي كالاستعادة، في ترويسة x-totp لا في الرابط، فرمز جلسة مسروق وحده لا ينزّل القاعدة
R('GET', '/backups/:name', OWN, async (c?: any) => {
  const f = backupPath(bdirOf(c), c.params.name);
  if (!f) throw new AdminError(404, 'NOT_FOUND', srv('console.backup_missing'));
  await backupCode(c, c.req.headers['x-totp']);
  await c.audit('backup.download', { target: c.params.name });
  return { __download: { path: f, name: c.params.name } };
});
// BK.5: رفع نسخة من خارج الخادم، للمالك وحده، على SQLite وحدها. الجسم ملف خام (لا JSON) مجرىً إلى ملف مؤقت بحد BACKUP_UPLOAD_MAX_MB
// (1024 افتراضياً)، ثم الفحص نفسه قبل الاستعادة، ثم يظهر في القائمة «مرفوعة». والرفع لا يغيّر القاعدة؛ الاستعادة منه بعده بتأكيدها ورمزها.
const upMaxOf = (c?: any) => c.opts.uploadMax || (Number(process.env.BACKUP_UPLOAD_MAX_MB) > 0 ? Math.floor(Number(process.env.BACKUP_UPLOAD_MAX_MB) * 1024 * 1024) : UPLOAD_MAX);
R('POST', '/backups/upload', OWN, async (c?: any) => {
  if (clientOf(c.db).dialect !== 'sqlite') throw new AdminError(409, 'NOT_SQLITE', UPLOAD_MSG.NOT_SQLITE);
  const max = upMaxOf(c), len = Number(c.req.headers['content-length']);
  if (Number.isFinite(len) && len > max) throw new AdminError(413, 'TOO_LARGE', UPLOAD_MSG.TOO_LARGE(max));
  let out: { name: string; size: number };
  try { out = await saveUpload(c.db, c.req, bdirOf(c), c.now, max); } catch (e) { if (e instanceof BackupError) throw new AdminError(e.status, e.code, e.message); throw e; }
  await c.audit('backup.upload', { target: out.name, after: { size: out.size } });
  return { ok: true, name: out.name, size: out.size };
});
// BK.3: الاستعادة للمالك وحده، على SQLite وحدها، بكتابة «استعادة» ورمز التحقق الثنائي الحالي، ثم الفحص، ثم وضع الصيانة (ينتظر حتى لا يبقى
// إلا هذا الطلب)، ثم النسخة من الحالة الحالية والاستعادة، ثم التدقيق في القاعدة المستعادة. والمدير وجلسته قد لا يكونان في النسخة.
R('POST', '/backups/:name/restore', OWN, async (c?: any) => {
  if (clientOf(c.db).dialect !== 'sqlite') throw new AdminError(409, 'NOT_SQLITE', srv('console.not_sqlite'));
  const f = backupPath(bdirOf(c), c.params.name);
  if (!f) throw new AdminError(404, 'NOT_FOUND', srv('console.backup_missing'));
  need(c.body.confirm === 'استعادة', srv('console.restore_confirm'), 'CONFIRM');
  await backupCode(c, c.body.code);
  try { await checkBackup(f, c.db); } catch (e) { if (e instanceof BackupError) throw new AdminError(e.status, e.code, e.message); throw e; }
  let release: (() => void) | null = null;
  try { release = await quiesce({ keep: 1, timeout: c.opts.quiesceMs || 30e3 }); } catch (e: any) {
    if (e.code === 'MAINTENANCE_BUSY') throw new AdminError(409, 'BUSY', srv('console.restore_running'));
    throw new AdminError(503, 'BUSY', srv('console.server_busy'));
  }
  let out: { safety: string };
  try { out = await restoreFrom(c.db, f, bdirOf(c), c.now); } catch (e) { if (e instanceof BackupError) throw new AdminError(e.status, e.code, e.message); throw e; } finally { release(); }
  await c.audit('backup.restore', { target: c.params.name, after: { safety: out.safety } });
  return { ok: true, restored: c.params.name, safety: out.safety };
});

// ---------- المعالج ----------
// FX.5c: عدّاد دخول كل مدير في القاعدة (login_guard)، لا في ذاكرة العملية
const RAW_BODY = new Set(['/backups/upload']); // BK.5: جسمه ملف خام يقرؤه المسار مجرىً بعد التحقق من الجلسة والدور
const ADMIN_NAME_MAX = 40; // L7: حدّ الاسم في createAdmin (lib/domain/admin.ts)
function handler(db?: any, opts: any = {}) {
  return async (req?: any, res?: any, url?: any) => {
    const p = url.pathname;
    // M4.1.1 (docs/migration-plan.md «M4.1: PR plan»، القرار 1، موافقة المالك الصريحة 2026-12-25): /admin و/admin/ يحوّلان (302، لا دائماً)
    // إلى لوحة المنصة الجديدة /app/admin. والقديمة (/old/admin) حُذفت في M4.1.2.
    if (p === '/admin' || p === '/admin/') { res.writeHead(302, { location: '/app/admin', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' }); res.end(); return true; }
    if (!p.startsWith('/admin/api/')) return false;
    const send = (s?: any, o?: any, extra: any = {}) => { res.writeHead(s, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', ...extra }); res.end(JSON.stringify(o)); };
    try {
      const sub = p.slice('/admin/api'.length), now = Date.now(), ip = req.socket.remoteAddress || '';
      let body: Rec = {};
      if (req.method === 'POST' && !RAW_BODY.has(sub)) {
        const chunks = []; let n = 0; for await (const ch of req) { n += ch.length; if (n > MAX_BODY) throw new AdminError(413, 'TOO_LARGE', srv('console.too_large')); chunks.push(ch); }
        try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { throw bad(srv('console.bad_json'), 'BAD_JSON'); } if (body === null || typeof body !== 'object') body = {};
      }
      if (sub === '/login' && req.method === 'POST') {
        const ipr = clientIp(req); // P8a.2: 300 محاولة دخول من العنوان في 10 دقائق، كدخول المتجر، قبل أي قراءة
        const wait = ipr ? await hitRate(db, '/admin/api/login|ip:' + ipr, { max: 300, win: 10 * 60e3 }, now) : 0;
        if (wait) { send(429, { error: 'RATE_LIMITED', message: SRV['http.rate'], key: 'http.rate' }, { 'retry-after': String(Math.ceil(wait / 1000)) }); return true; }
        const name = String(body.name || '').trim(), key = name.toLowerCase();
        // L7 (المراجعة الهندسية 2027-01-01): لا اسم مدير أطول من 40 (createAdmin)، فاسم أطول يُرفض فوراً قبل أي مفتاح في login_guard،
        // كدخول المتجر (#497)، فلا يكتب أحد مفاتيح بطول الطلب كله. والوقت لا يكشف شيئاً: لا حساب كهذا أصلاً
        if (name.length > ADMIN_NAME_MAX) { // والمحاولة في سجل المنصة كغيرها، بأول 80 حرفاً
          await clientOf(db).run("INSERT INTO platform_audit(t,admin_id,admin_name,role,action,reason) VALUES(?,NULL,?,'','admin.login_failed','')", [now, name.slice(0, 80)]);
          throw new AdminError(401, 'AUTH', srv('console.auth'));
        }
        const ak = [acctKey('admin:' + key)]; // FX.5c: عدّاد الحساب في القاعدة (كان في الـ Map)، بعنوان أو بلا عنوان
        if (await isLocked(db, ak, now)) throw new AdminError(429, 'LOCKED', srv('console.locked')); // قبل كلفة scrypt
        const gk = guardKeys(clientIp(req), 'admin:' + key); // FX.5b: العنوان من clientIp (خلف الوسيط)، لا عنوان المقبس وحده
        if (await isLocked(db, gk, now)) throw new AdminError(429, 'LOCKED', srv('auth.locked'));
        const a: any = await clientOf(db).one('SELECT * FROM platform_admins WHERE name=? AND active=1', [name]);
        const pwGood = await pwOk(a || DUMMY_ADMIN, body.password); // FX.5a: scrypt غير المتزامن مع القراءات، قبل المقطع المتزامن
        // FX.5c: العدّ زيادة ذرّية في القاعدة، ويُفحص قفل الحساب ثانيةً بعد المطابقة، كما في users.login
        if (await isLocked(db, ak, now)) throw new AdminError(429, 'LOCKED', srv('console.locked'));
        const codeGood = seedOk(a ? a.totp_secret : 'JBSWY3DPEHPK3PXP', String(body.code || '')); // بلا short-circuit: نفس العمل لكل محاولة
        // L4: the code is good once: its time step must be later than the last one accepted for this admin, stored in the same statement
        const step = a && pwGood && codeGood ? seedStep(a.totp_secret, String(body.code || '')) : 0;
        const good = !!a && pwGood && codeGood && !!step && Number((await clientOf(db).run('UPDATE platform_admins SET totp_step=? WHERE id=? AND totp_step<?', [step, a.id, step])).changes) === 1;
        if (!good) {
          await recordFail(db, [...ak, ...gk], now);
          await clientOf(db).run("INSERT INTO platform_audit(t,admin_id,admin_name,role,action,reason) VALUES(?,NULL,?,'','admin.login_failed','')", [now, name.slice(0, 80)]); // الاسم المُدخَل فقط، بلا كلمة مرور أو رمز
          throw new AdminError(401, 'AUTH', srv('console.auth')); }
        await clearPair(db, [...ak, ...gk]); await clientOf(db).run('UPDATE platform_admins SET last_login=? WHERE id=?', [now, a.id]);
        if (!isSealed(a.totp_secret)) await clientOf(db).run('UPDATE platform_admins SET totp_secret=? WHERE id=? AND totp_secret=?', [sealSeed(a.totp_secret), a.id, a.totp_secret]); // FX.7: البذرة الصريحة القديمة تُشفَّر عند أول دخول ناجح
        await clientOf(db).run("INSERT INTO platform_audit(t,admin_id,admin_name,role,action,reason,ip) VALUES(?,?,?,?,'admin.login','',?)", [now, a.id, a.name, a.role, ip]);
        return send(200, { token: makeToken(a, now), admin: { id: a.id, name: a.name, role: a.role }, expires_at: now + SESSION_MS }), true;
      }
      const tok = readToken((req.headers.authorization || '').replace(/^Bearer /, ''), now), row = tok && await clientOf(db).one('SELECT id,name,role,sess_ver,sess_keep FROM platform_admins WHERE id=? AND active=1', [tok.sub]);
      const adm = row && sessionLive(row, tok) ? { id: row.id, name: row.name, role: row.role } : null; // FX.6 (SEC-4): رمز أقدم من إصدار جلسة المدير مرفوض
      const sid = tok && typeof tok.sid === 'string' ? tok.sid : null;
      if (!adm) throw new AdminError(401, 'UNAUTHENTICATED', srv('console.unauthenticated'));
      const q = Object.fromEntries(url.searchParams); let m = null, route = null;
      for (const r of ROUTES) { if (r.method !== req.method) continue; const mm = r.re.exec(sub); if (mm) { m = mm; route = r; break; } }
      if (!route) throw new AdminError(404, 'NOT_FOUND', srv('http.not_found'));
      if (!route.roles.includes(adm.role)) throw new AdminError(403, 'FORBIDDEN', srv('console.forbidden'));
      const audit = async (action?: any, o: any = {}) => clientOf(db).run('INSERT INTO platform_audit(t,admin_id,admin_name,role,action,store_id,target,before,after,reason,ip) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        [now, adm.id, adm.name, adm.role, action, o.store || null, o.target || null, o.before ? JSON.stringify(o.before) : null, o.after ? JSON.stringify(o.after) : null, String(o.reason || ''), ip]); // غير متزامن: كل مستدعٍ يكتب await c.audit
      const out = await route.fn({ db, opts, req, admin: adm, sid, body, query: q, params: Object.fromEntries(route.keys.map((k?: any, i?: any) => [k, decodeURIComponent(m[i + 1])])), now, ip, audit });
      if (out && out.__csv) { res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${out.__csvName || 'subscribers.csv'}"`, 'cache-control': 'no-store' }); res.end(out.__csv); return true; }
      if (out && out.__download) { // BK.2: الملف مجرىً، والطلب معدود حتى ينتهي (وضع الصيانة)
        const st = fs.statSync(out.__download.path);
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': st.size, 'content-disposition': `attachment; filename="${out.__download.name}"`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
        await pipeline(fs.createReadStream(out.__download.path), res); return true;
      }
      if (out && out.__file) { res.writeHead(200, { 'content-type': out.__file.mime, 'content-disposition': 'inline', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; sandbox" }); res.end(fs.readFileSync(out.__file.path)); return true; }
      send(200, out, nextHeaders(out)); return true; // M1.6.12 (PERF-6): مؤشّر الصفحة التالية في x-next-cursor
    } catch (e) {
      if (e instanceof AdminError || e instanceof billing.BillingError) { send(e.status || 400, { error: e.code, message: e.message, details: e.details, ...srvFields(e) }); return true; } // L.11: رمز الرسالة
      console.error('[admin]', e); send(500, { error: 'SERVER', message: 'خطأ داخلي' }); return true;
    }
  };
}
export { handler };
