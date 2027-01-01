// M1.6.7 (docs/migration-plan.md «M1.6: PR plan»): الواجهات العامة (OPENAPI وSANDBOX وpublicHandler بما فيه keyAuth) من routes.js بلا تغيير
// منطق ولا حذف سطر؛ الأنواع وحدها مضافة وتُمحى عند التجريد. routes.js يعيد تصدير publicHandler، فيستورده server.js والاختبارات كما كانوا.
// الاستيرادان الكسولان (billing في طلب المفتاح، وops في بوابة الورشة) يبقيان كسولين عبر createRequire.
import { PUBLIC_CORS, isPublicApi } from './headers.ts';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { sha, jp, esc, dayRange, clientIp, readText } from './http.ts';
import { itemOut } from '../domain/ops.ts';
import { optInt } from '../../validate.js';
import { clientOf } from '../db/client-of.ts';
import { withStoreTx } from '../db/store-lock.ts';
import { withStore } from '../db/store-context.ts';
import { cross } from '../db/cross-store.ts';
import { latestPrices } from '../domain/latest-price.ts';
import { decodeCursor, tuple, pageOf } from './page.ts'; // M1.6.12 (PERF-6): أمانات بوابة الزبون وأوامر بوابة الورشة بمؤشّر

import { pt, ptLines, pubLangOf, reasonOf, type PubLang } from '../i18n/pub.ts';

const require = createRequire(import.meta.url);

// M1.6.12 (PERF-6): صفحة في بوابة (HTML): after من عنوان الصفحة، وغير الصالح يُجاب بصفحة 400 (فيعيد null)، والتالي رابط «المزيد».
async function portalPage(url?: any, html?: any, check?: any, limit?: any, fetchRows?: any, keyOf?: any, l: PubLang = 'ar') {
  let c: any;
  try { c = decodeCursor(url.searchParams.get('after'), check); } catch { html(400, `<h1>${esc(pt(l, 'pub.invalid'))}</h1>`); return null; }
  return pageOf(await fetchRows(c), limit, keyOf);
}
const moreLink = (next?: any, l: PubLang = 'ar') => (next ? `<a class="b" href="?after=${esc(next)}">${esc(pt(l, 'pub.more'))}</a>` : '');
// L.13.2: نص الصفحة مرمّزاً، والسطر الثاني (الجملة باللغتين) سطراً جديداً
const eh = (s: string) => esc(s).replace(/\n/g, '<br>');

// ===== الواجهات العامة: API v1 بمفتاح، إشعار POS، بوابتا الزبون والورشة =====
const OPENAPI = { openapi: '3.0.3', info: { title: 'ذَهَب — API المفتوح', version: '1.0.0', description: 'قراءة المخزون والمبيعات والأسعار والتقارير. أرسل المفتاح في الترويسة x-api-key. مفاتيح dhs_test_ تعمل على بيانات تجريبية ثابتة (Sandbox).' },
  components: { securitySchemes: { key: { type: 'apiKey', in: 'header', name: 'x-api-key' } } }, security: [{ key: [] }],
  paths: { '/api/v1/prices': { get: { summary: 'أسعار الغرام الحالية لكل عيار', responses: { 200: { description: 'OK' } } } },
    '/api/v1/inventory': { get: { summary: 'المخزون (بلا تكاليف)', parameters: [{ name: 'status', in: 'query', schema: { type: 'string' } }], responses: { 200: { description: 'OK' } } } },
    '/api/v1/sales': { get: { summary: 'فواتير البيع', parameters: [{ name: 'from', in: 'query', schema: { type: 'integer' } }, { name: 'to', in: 'query', schema: { type: 'integer' } }], responses: { 200: { description: 'OK' } } } },
    '/api/v1/reports/daily': { get: { summary: 'ملخص يوم', parameters: [{ name: 'date', in: 'query', schema: { type: 'string', format: 'date' } }], responses: { 200: { description: 'OK' } } } },
    '/pos/webhook': { post: { summary: 'إشعار دفع من مزوّد POS (مفتاح بصلاحية pos)', requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['tx_id', 'amount'], properties: { tx_id: { type: 'string' }, amount: { type: 'integer' } } } } } }, responses: { 200: { description: 'OK' } } } } } };
const SANDBOX = { prices: { 24: 108000, 21: 94500, 18: 81000 }, inventory: [{ id: 'sandbox-1', name: 'خاتم (تجريبي)', w: 5.3, k: 21, origin: 'عراقي محلي', status: 'جديد', stamped: true }], sales: [{ no: 'S-00001', type: 'sale', t: 1700000000000, total: 489500, pay: 'cash', lines: [{ item: { name: 'خاتم (تجريبي)', w: 5, k: 21 }, total: 489500 }] }] };

// L.13.3 (docs/migration-plan.md «17. L»، 0024_verify_token.sql): صفحة التحقق من الإيصال. 30 طلباً في الدقيقة لكل عنوان، في خريطة محدودة
// تُفرغ إن امتلأت، ورمز من 128 بتاً لا يُخمَّن، وجواب «لم يُعثر» واحد لرمز مجهول أو مشوّه أو لم يصل بعد. ولا تُعرض بيانات الزبون ولا البائع
// ولا الدفع. والصفحة تبقى للمتجر المتأخر أو المغلق لأن الإيصال وثيقة تُحفظ سبع سنوات (قرار المنسّق 2026-12-31).
const VERIFY_LIMIT = 30, VERIFY_MAP_MAX = 10000;
const BG = 'Asia/Baghdad';
const bdDate = (t: number) => new Date(t).toLocaleDateString('en-GB', { timeZone: BG });
const bdTime = (t: number) => new Date(t).toLocaleTimeString('en-GB', { timeZone: BG, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const money = (n: any, cur: any) => Number(n).toLocaleString('en-US') + ' ' + cur;

// L6 (المراجعة الهندسية 2027-01-01): صفحات /r/ والبوابتين بسياسة محتوى صارمة: لا سكربت ولا تنسيق إلا ما يحمل رمز الجواب (nonce)، ولا اتصال
// إلا بالأصل نفسه، ولا إطار ولا نموذج. وكانت بلا script-src، وأزرار البوابة onclick داخل HTML، فنص يفلت من التهريب يوماً يصير سكربتاً
const PUB_NONCE = () => crypto.randomBytes(16).toString('base64');
const pubCsp = (n: string) => `default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
function publicHandler(db?: any) {
  const rate = new Map();
  const vrate = new Map<string, { n: number; reset: number }>();
  const vpage = (res?: any, s?: any, h?: any, l: PubLang = 'ar') => {
    const n = PUB_NONCE();
    res.writeHead(s, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'content-security-policy': pubCsp(n) });
    res.end(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(pt(l, 'pub.r.title'))}</title><style nonce="${n}">body{font:16px/1.7 Tahoma${l === 'ckb_ar' ? ',"Noto Sans Arabic","Noto Naskh Arabic"' : ''},sans-serif;background:#0d0c09;color:#f4edda;margin:0;padding:18px}.c{max-width:560px;margin:auto}h1{color:#d8b440;font-size:22px}h2{color:#d8b440;font-size:16px}.card{background:#17140d;border:1px solid #2d2719;border-radius:14px;padding:14px;margin:12px 0}.k{color:#a89f87;font-size:13px}.ok{color:#5fc48a}.warn{color:#e0a23a}</style></head><body><div class="c">${h}</div></body></html>`);
  };
  const readBody = async (req?: any) => { const raw = await readText(req, 1e5, () => new Error('big')); return raw ? JSON.parse(raw) : {}; }; // M8: بايتات ثم فكّ ترميز واحد
  const json = (res?: any, s?: any, o?: any) => { res.writeHead(s, { 'content-type': 'application/json; charset=utf-8', ...(res.__cors ? PUBLIC_CORS : {}) }); res.end(JSON.stringify(o)); }; // P8a.3: CORS على /api/v1/* وحدها
  const html = (res?: any, s?: any, h?: any, l: PubLang = 'ar') => { const n = PUB_NONCE(); res.writeHead(s, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': pubCsp(n) }); res.end(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(pt(l, 'pub.brand'))}</title><style nonce="${n}">body{font:16px/1.7 Tahoma,sans-serif;background:#0d0c09;color:#f4edda;margin:0;padding:18px}.c{max-width:560px;margin:auto}h1{color:#d8b440;font-size:22px}h2{color:#d8b440;font-size:16px}.card{background:#17140d;border:1px solid #2d2719;border-radius:14px;padding:14px;margin:12px 0}.k{color:#a89f87;font-size:13px}a.b,button{display:inline-block;background:#d8b440;color:#1c1912;border:0;border-radius:10px;padding:8px 14px;font:700 14px Tahoma;text-decoration:none;cursor:pointer}.t{border:1px solid #d8b440;color:#d8b440;border-radius:99px;padding:0 8px;font-size:12px}${l === 'ckb_ar' ? 'body,a.b,button{font-family:Tahoma,"Noto Sans Arabic","Noto Naskh Arabic",sans-serif}' : ''}</style></head><body><div class="c">${String(h).replace(/<script>/g, `<script nonce="${n}">`)}</div></body></html>`); };
  const keyAuth = async (req?: any) => {
    const k = String(req.headers['x-api-key'] || ''); if (!k) return null;
    // 3b PR 9 (L8-أ): قراءة ثم عبارة UPDATE واحدة بلا معاملة ولا قفل؛ last_used ختم وقت يكتبه كل طلب، وآخر كاتب يفوز ولا يُقرأ ليُبنى عليه،
    // وقفل المتجر لكل طلب API يسلسل قراءات المتجر كلها بلا فائدة
    const row: any = await cross(clientOf(db), 'one', 'dhahab_api_key', [sha(k)], 'SELECT * FROM api_keys WHERE key_hash=? AND active=1', [sha(k)]); if (!row) return null; // 4.8: المفتاح ببصمته، عابر
    const now = Date.now(), r = rate.get(row.id) || { n: 0, reset: now + 60e3 }; if (now > r.reset) { r.n = 0; r.reset = now + 60e3; } r.n++; rate.set(row.id, r);
    await withStore(row.store_id, () => clientOf(db).run('UPDATE api_keys SET last_used=? WHERE id=?', [now, row.id])); // 4.8: الختم في سياق متجر المفتاح
    return { ...row, limited: r.n > 120 };
  };
  return async (req?: any, res?: any, url?: any) => {
    const p = url.pathname;
    if (isPublicApi(p)) res.__cors = true; // P8a.3: البوابتان وإشعار POS بلا CORS، فلا يقرأ جوابها موقع آخر
    if (req.method === 'GET' && p === '/api/v1/openapi.json') { json(res, 200, OPENAPI); return true; }
    if (p.startsWith('/api/v1/') || p === '/pos/webhook') {
      const k = await keyAuth(req);
      if (!k) { json(res, 401, { error: 'AUTH', message: 'مفتاح API غير صالح' }); return true; }
      if (k.limited) { json(res, 429, { error: 'RATE', message: 'تجاوزت 120 طلباً في الدقيقة' }); return true; }
      // الدفعة 4 PR 4.5 ((س1)): بقية طلب المفتاح في سياق متجره
      return withStore(k.store_id, async () => {
      { const en = await require('../domain/billing.ts').entitlement(db, k.store_id);
        if (!en.features.api) { json(res, 403, { error: 'FEATURE_LOCKED', message: 'واجهة API غير متاحة في باقة المتجر' }); return true; }
        if (req.method !== 'GET' && !en.can_write) { json(res, 402, { error: 'SUBSCRIPTION_READONLY', message: 'اشتراك المتجر في وضع القراءة فقط' }); return true; } }
      const scopes = k.scopes.split(',');
      if (p === '/pos/webhook') {
        if (req.method !== 'POST' || !scopes.includes('pos') || k.sandbox) { json(res, 403, { error: 'FORBIDDEN', message: 'المفتاح لا يملك صلاحية pos' }); return true; }
        let b; try { b = await readBody(req); } catch { json(res, 400, { error: 'INVALID' }); return true; }
        if (!/^[\w-]{4,60}$/.test(String(b.tx_id || '')) || !Number.isSafeInteger(b.amount) || b.amount <= 0) { json(res, 400, { error: 'INVALID', message: 'tx_id وamount (عدد صحيح) مطلوبان' }); return true; }
        const inv = await withStoreTx(db, k.store_id, null, async (tx?: any) => { // 3b PR 9: معاملة مقفلة أولاً فيها الإدراج ثم قراءة الفاتورة ثم الربط
          await tx.run('INSERT INTO pos_tx(store_id,tx_id,amount,t) VALUES(?,?,?,?) ON CONFLICT DO NOTHING', [k.store_id, String(b.tx_id), b.amount, Date.now()]);
          const inv = await tx.one('SELECT no FROM invoices WHERE store_id=? AND card_no=? AND total=?', [k.store_id, String(b.tx_id), b.amount]);
          if (inv) await tx.run('UPDATE pos_tx SET used_by=? WHERE store_id=? AND tx_id=? AND used_by IS NULL', [inv.no, k.store_id, String(b.tx_id)]);
          return inv;
        });
        json(res, 200, { ok: true, matched_invoice: inv ? inv.no : null }); return true;
      }
      if (req.method !== 'GET' || !scopes.includes('read')) { json(res, 403, { error: 'FORBIDDEN', message: 'المفتاح لا يملك صلاحية read' }); return true; }
      const q = Object.fromEntries(url.searchParams), s = k.store_id;
      // @ts-expect-error TS7053: فهرسة جدول الاستجابات التجريبية بالمسار كما في routes.js، بلا تغيير في النص المنفَّذ
      if (k.sandbox) { const m: any = { '/api/v1/prices': { prices: SANDBOX.prices }, '/api/v1/inventory': { items: SANDBOX.inventory }, '/api/v1/sales': { sales: SANDBOX.sales }, '/api/v1/reports/daily': { date: '2023-11-14', invoices: 1, total: 489500, grams: 5 } }[p]; if (!m) { json(res, 404, { error: 'NOT_FOUND' }); return true; } json(res, 200, { sandbox: true, ...m }); return true; }
      if (p === '/api/v1/prices') { const prices: any = {}, latest: any = await latestPrices(clientOf(db), s); for (const kk of [9, 14, 18, 21, 22, 24]) { const r = latest[kk]; if (r) prices[kk] = { price: r.price, updated: r.t }; } json(res, 200, { currency: (await clientOf(db).one('SELECT currency FROM stores WHERE id=?', [s]) as any).currency, prices }); return true; }
      if (p === '/api/v1/inventory') { const rows = await clientOf(db).all(`SELECT * FROM items WHERE store_id=? AND status ${q.status ? '=?' : "NOT IN('مباع','مُسلَّمة')"} ORDER BY id LIMIT 2000`, [s, ...(q.status ? [q.status] : [])]); json(res, 200, { items: rows.map(itemOut) }); return true; }
      if (p === '/api/v1/sales') { const fi = optInt(q.from), ti = optInt(q.to); if (Number.isNaN(fi) || Number.isNaN(ti)) { json(res, 400, { error: 'INVALID', message: 'from/to عدد صحيح' }); return true; } const to = ti || Date.now() + 1, from = fi || to - 30 * 864e5; json(res, 200, { sales: (await clientOf(db).all("SELECT no,type,t,by,total,pay,lines FROM invoices WHERE store_id=? AND t>=? AND t<? ORDER BY t DESC LIMIT 500", [s, from, to])).map((r?: any) => ({ ...r, lines: jp(r.lines, []).map(({ cost, ...l }: any) => l) })) }); return true; }
      if (p === '/api/v1/reports/daily') { const [from, to, day] = dayRange(q.date); if (!Number.isFinite(from)) { json(res, 400, { error: 'INVALID', message: 'تاريخ غير صالح' }); return true; } const rows = await clientOf(db).all("SELECT total,lines FROM invoices WHERE store_id=? AND type='sale' AND t>=? AND t<?", [s, from, to]); json(res, 200, { date: day, invoices: rows.length, total: rows.reduce((a?: any, r?: any) => a + r.total, 0), grams: Math.round(rows.reduce((a?: any, r?: any) => a + jp(r.lines, []).reduce((b?: any, l?: any) => b + l.item.w, 0), 0) * 100) / 100 }); return true; }
      json(res, 404, { error: 'NOT_FOUND' }); return true;
      });
    }
    // بوابة الزبون: أماناته المفتوحة والقطع المعروضة، وطلب حجز عبر واتساب المتجر
    let m: any = /^\/c\/([0-9a-f]{32})$/.exec(p);
    if (m && req.method === 'GET') {
      const c: any = await cross(clientOf(db), 'one', 'dhahab_customer_by_token', [m[1]], 'SELECT * FROM customers WHERE token=? AND active=1', [m[1]]); if (!c) { html(res, 404, `<h1>${esc(pt('ar', 'pub.invalid'))}</h1>`); return true; }
      return withStore(c.store_id, async () => { // 4.5: الرمز يجد الزبون (عابر حتى 4.8)، وبقية الصفحة في سياق متجره
      const st: any = await clientOf(db).one('SELECT * FROM stores WHERE id=?', [c.store_id]), L = pubLangOf(st), amPage = await portalPage(url, (s?: any, b?: any) => html(res, s, b, L), tuple('string', 'string'), 200, (ac?: any) => clientOf(db).all(`SELECT a.item_id,a.reason,a.due,i.name,i.w,i.k FROM amanat a JOIN items i ON i.id=a.item_id AND i.store_id=a.store_id WHERE a.store_id=? AND a.cust_id=? AND a.returned_at IS NULL${ac ? ' AND (a.due>? OR (a.due=? AND a.item_id>?))' : ''} ORDER BY a.due, a.item_id LIMIT 201`, ac ? [c.store_id, c.id, ac[0], ac[0], ac[1]] : [c.store_id, c.id]), (r?: any) => [r.due, r.item_id], L);
      if (!amPage) return true; // after غير صالح: أُجيب بـ 400
      const am = amPage.rows; // M1.6.12 (PERF-6): 200 أمانة في الصفحة بالترتيب نفسه (الموعد ثم المعرّف)، ورابط «المزيد» للتالية
      const pub: any[] = await clientOf(db).all("SELECT * FROM items WHERE store_id=? AND pub=1 AND status='جديد' ORDER BY added_at DESC NULLS LAST LIMIT 40", [c.store_id]);
      const gpk = new Map(); // سعر الغرام لكل عيار في القطع المعروضة، محسوب مسبقاً لأن القالب أدناه متزامن (الاستعلام نفسه لكل عيار، بترتيب أول ظهور)
      const latest: any = pub.length ? await latestPrices(clientOf(db), c.store_id) : {}; // PERF-3 (M1.4.10): عبارة واحدة بدل عبارة لكل عيار
      for (const i of pub) if (!gpk.has(i.k)) gpk.set(i.k, (latest[i.k] || {}).price || 0);
      const gp = (k?: any) => gpk.get(k);
      const wa = (txt?: any) => st.manager_wa ? `<a class="b" href="https://wa.me/${esc(st.manager_wa)}?text=${encodeURIComponent(txt)}">${eh(pt(L, 'pub.c.wa'))}</a>` : '';
      html(res, 200, `<h1>${esc(st.name)}</h1><div class="k">${eh(pt(L, 'pub.c.hello', { name: c.name }))}</div><h2>${eh(pt(L, 'pub.c.amanat'))}</h2>${am.map((a?: any) => `<div class="card"><b>${esc(a.name)}</b> ${eh(pt(L, 'pub.c.wk', { w: a.w, k: a.k }))}<div class="k">${eh(reasonOf(L, a.reason))} · ${eh(pt(L, 'pub.c.due', { due: a.due }))}</div></div>`).join('') || `<div class="card k">${eh(pt(L, 'pub.c.none'))}</div>`}${moreLink(amPage.next, L)}<h2>${eh(pt(L, 'pub.c.shown'))}</h2>${pub.map((i?: any) => { const est = Math.round(i.w * gp(i.k)); return `<div class="card"><b>${esc(i.name)}</b> <span class="t">${eh(pt(L, 'pub.c.karat', { k: i.k }))}</span><div class="k">${eh(pt(L, 'pub.c.gram', { w: i.w }))} · ${esc(i.origin)}${est ? ' · ' + eh(pt(L, 'pub.c.from', { v: est.toLocaleString('en-US') + ' ' + st.currency })) : ''}</div>${wa(ptLines(L, 'pub.c.book', { name: i.name, w: i.w, k: i.k, barcode: i.barcode }))}</div>`; }).join('') || `<div class="card k">${eh(pt(L, 'pub.c.none_shown'))}</div>`}`, L);
      return true;
      });
    }
    // بوابة الورشة: أوامر الشغل المفتوحة (بلا أسعار) وتحديث الحالة
    m = /^\/w\/([0-9a-f]{32})(\/status)?$/.exec(p);
    if (m) {
      const w: any = await cross(clientOf(db), 'one', 'dhahab_workshop_by_token', [m[1]], 'SELECT * FROM workshops WHERE token=? AND active=1', [m[1]]); if (!w) { html(res, 404, `<h1>${esc(pt('ar', 'pub.invalid'))}</h1>`); return true; }
      return withStore(w.store_id, async () => { // 4.5: الرمز يجد الورشة (عابر حتى 4.8)، وبقية الطلب في سياق متجرها
      if (m[2] && req.method === 'POST') {
        let b; try { b = await readBody(req); } catch { json(res, 400, { error: 'INVALID' }); return true; }
        if (!['in_production', 'ready'].includes(b.status)) { json(res, 400, { error: 'INVALID' }); return true; }
        const o = await withStoreTx(db, w.store_id, null, async (tx?: any) => { // 3b PR 9: معاملة مقفلة أولاً فيها القراءة والتحديث المحروس والتدقيق
          const o = await tx.one("SELECT * FROM work_orders WHERE id=? AND store_id=? AND workshop_id=? AND status!='received'", [String(b.id || ''), w.store_id, w.id]); if (!o) return null;
          const u = await tx.run("UPDATE work_orders SET status=? WHERE id=? AND store_id=? AND status!='received'", [b.status, o.id, w.store_id]);
          if (!u.changes) return null; // الحارس (L6): أمر استُلم بعد القراءة يُرفض كأنه غير موجود، كما يرفضه الفحص
          const { audit } = require('../domain/ops.ts'); await audit(db, w.store_id, 'ورشة ' + w.name, 'أمر شغل', `${o.no}: ${b.status === 'ready' ? 'جاهز للاستلام' : 'قيد التصنيع'} (من بوابة الورشة)`, Date.now(), tx);
          return o;
        });
        if (!o) { json(res, 404, { error: 'NOT_FOUND' }); return true; }
        json(res, 200, { ok: true }); return true;
      }
      const st: any = await clientOf(db).one('SELECT name,inv_kurdistan FROM stores WHERE id=?', [w.store_id]), L = pubLangOf(st), osPage = await portalPage(url, (s?: any, b?: any) => html(res, s, b, L), tuple('string', 'string'), 500, (oc?: any) => clientOf(db).all(`SELECT * FROM work_orders WHERE store_id=? AND workshop_id=? AND status!='received'${oc ? ' AND (due>? OR (due=? AND id>?))' : ''} ORDER BY due, id LIMIT 501`, oc ? [w.store_id, w.id, oc[0], oc[0], oc[1]] : [w.store_id, w.id]), (r?: any) => [r.due, r.id], L), STATUS: any = { open: 'pub.w.open', in_production: 'pub.w.in_production', ready: 'pub.w.ready' };
      if (!osPage) return true; // after غير صالح: أُجيب بـ 400
      const os = osPage.rows; // M1.6.12 (PERF-6): 500 أمر في الصفحة بالترتيب نفسه (موعد التسليم ثم المعرّف)، ورابط «المزيد» للتالية
      html(res, 200, `<h1>${esc(w.name)}</h1><div class="k">${eh(pt(L, 'pub.w.from', { store: st.name }))}</div>${os.map((o?: any) => `<div class="card"><b>${esc(o.no)}</b> <span class="t">${STATUS[o.status] ? eh(pt(L, STATUS[o.status])) : 'undefined'}</span><div class="k">${eh(pt(L, 'pub.w.line', { w_in: o.w_in, k: o.k, w_exp: o.w_expected, due: o.due }))}</div><div>${esc(o.descr)}</div><button data-id="${esc(o.id)}" data-st="in_production">${eh(pt(L, 'pub.w.b_production'))}</button> <button data-id="${esc(o.id)}" data-st="ready">${eh(pt(L, 'pub.w.b_ready'))}</button></div>`).join('') || `<div class="card k">${eh(pt(L, 'pub.w.none'))}</div>`}${moreLink(osPage.next, L)}<script>function s(id,st){fetch(location.pathname+'/status',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:id,status:st})}).then(function(r){if(r.ok)location.reload()})}document.querySelectorAll('button[data-st]').forEach(function(b){b.addEventListener('click',function(){s(b.getAttribute('data-id'),b.getAttribute('data-st'))})})</script>`, L);
      return true;
      });
    }
    // L.13.3: صفحة التحقق من الإيصال
    m = /^\/r\/([^/]{1,64})$/.exec(p);
    if (m && req.method === 'GET') {
      const ip = clientIp(req) || '', now = Date.now();
      if (vrate.size > VERIFY_MAP_MAX) vrate.clear();
      const vr = vrate.get(ip) || { n: 0, reset: now + 60e3 }; if (now > vr.reset) { vr.n = 0; vr.reset = now + 60e3; } vr.n++; vrate.set(ip, vr);
      if (vr.n > VERIFY_LIMIT) { vpage(res, 429, `<h1>${eh(pt('ar', 'pub.r.busy'))}</h1>`); return true; }
      const none = () => { vpage(res, 404, `<h1>${eh(pt('ar', 'pub.r.title'))}</h1><div class="card">${eh(pt('ar', 'pub.r.none'))}</div>`); return true; };
      if (!/^[0-9a-f]{32}$/.test(m[1])) return none();
      const tok = m[1];
      const doc: any = await cross(clientOf(db), 'one', 'dhahab_receipt_by_token', [tok],
        "SELECT 'invoice' AS kind, store_id, id FROM invoices WHERE verify_token=? UNION ALL SELECT 'return' AS kind, store_id, id FROM sale_returns WHERE verify_token=?", [tok, tok]);
      if (!doc) return none();
      return withStore(doc.store_id, async () => { // الرمز يجد المستند (عابر)، وبقية الصفحة في سياق متجره
        const q = clientOf(db);
        const st: any = await q.one('SELECT name,currency,inv_kurdistan FROM stores WHERE id=?', [doc.store_id]), L = pubLangOf(st);
        const brs: any[] = await q.all('SELECT id,name FROM branches WHERE store_id=? ORDER BY id', [doc.store_id]);
        const head = (kind: string, no: any, t: any, br: any) => `<h1>${esc(st.name)}</h1>${brs.length > 1 && br ? `<div class="k">${eh(pt(L, 'pub.r.branch', { name: (brs.find((b) => b.id === br) || { name: br }).name }))}</div>` : ''}<h2>${eh(pt(L, kind as any))}</h2><div>${eh(pt(L, 'pub.r.no', { no }))}</div><div class="k">${eh(pt(L, 'pub.r.date', { d: bdDate(Number(t)), h: bdTime(Number(t)) }))}</div>`;
        const item = (it: any) => `<div class="card">${eh(pt(L, 'pub.r.line', { name: it.name, w: it.w, k: it.k, origin: it.origin }))}</div>`;
        const state = (ok: boolean, text: string) => `<div class="card ${ok ? 'ok' : 'warn'}">${eh(text)}</div>`;
        if (doc.kind === 'invoice') {
          const inv: any = await q.one('SELECT no,type,t,lines,total,branch_id FROM invoices WHERE store_id=? AND id=?', [doc.store_id, doc.id]);
          const lines: any[] = jp(inv.lines, []);
          if (inv.type === 'scrap') {
            const ex: any = await q.one("SELECT no FROM invoices WHERE store_id=? AND type='sale' AND ex_ref=? ORDER BY t LIMIT 1", [doc.store_id, inv.no]);
            const body = lines.map((l?: any) => `<div class="card">${eh(pt(L, 'pub.r.scrap_line', { w: l.item.w, k: l.item.k }))}</div>`).join('');
            vpage(res, 200, head('pub.r.scrap', inv.no, inv.t, inv.branch_id) + body + `<div class="card"><b>${eh(pt(L, 'pub.r.paid', { v: money(inv.total, st.currency) }))}</b></div>` + (ex ? state(true, pt(L, 'pub.r.exchanged', { no: ex.no })) : state(true, pt(L, 'pub.r.valid'))), L);
            return true;
          }
          const rets: any[] = await q.all('SELECT r.no, COUNT(l.item_id) AS n FROM sale_returns r JOIN sale_return_lines l ON l.store_id=r.store_id AND l.return_id=r.id WHERE r.store_id=? AND r.invoice_id=? GROUP BY r.no ORDER BY r.no', [doc.store_id, doc.id]);
          const back = rets.reduce((a: number, r: any) => a + Number(r.n), 0), nos = rets.map((r: any) => r.no).join('\u060c ') // فاصلة عربية;
          const stat = !rets.length ? state(true, pt(L, 'pub.r.valid')) : state(false, pt(L, back >= lines.length ? 'pub.r.full' : 'pub.r.part', { nos }));
          vpage(res, 200, head('pub.r.sale', inv.no, inv.t, inv.branch_id) + lines.map((l?: any) => item(l.item)).join('') + `<div class="card"><b>${eh(pt(L, 'pub.r.total', { v: money(inv.total, st.currency) }))}</b></div>` + stat, L);
          return true;
        }
        const ret: any = await q.one('SELECT r.no,r.t,r.total,r.branch_id,i.no AS inv_no,i.lines FROM sale_returns r JOIN invoices i ON i.store_id=r.store_id AND i.id=r.invoice_id WHERE r.store_id=? AND r.id=?', [doc.store_id, doc.id]);
        const ids = new Set((await q.all('SELECT item_id FROM sale_return_lines WHERE store_id=? AND return_id=? ORDER BY line_no', [doc.store_id, doc.id])).map((x: any) => String(x.item_id)));
        const back = (jp(ret.lines, []) as any[]).filter((l?: any) => ids.has(String(l.item && l.item.id)));
        vpage(res, 200, head('pub.r.return', ret.no, ret.t, ret.branch_id) + `<div>${eh(pt(L, 'pub.r.for', { no: ret.inv_no }))}</div>` + back.map((l?: any) => item(l.item)).join('') + `<div class="card"><b>${eh(pt(L, 'pub.r.refund', { v: money(ret.total, st.currency) }))}</b></div>` + state(true, pt(L, 'pub.r.valid')), L);
        return true;
      });
    }
    return false;
  };
}


export { publicHandler, OPENAPI, SANDBOX };
