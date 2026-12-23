'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const A = require('./lib/domain/analytics.ts');
const P = require('./lib/domain/prices.ts');
const { itemOut } = require('./lib/domain/ops.ts');
const { optInt, strictNum } = require('./validate');
const { clientOf } = require('./lib/db/client-of.ts');
const { withStoreTx } = require('./lib/db/store-lock.ts');
const { withStore } = require('./lib/db/store-context.ts');
const { cross } = require('./lib/db/cross-store.ts');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const jp = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ===== الأرشفة الشهرية: ملف JSON لكل شهر مغلق مع بصمة SHA-256 للكشف عن أي تعديل =====
// «أخّر الأرشفة» (موافقة المالك الصريحة 2026-12-22؛ المدة اختيار المدير الفني بتفويض المالك، M1.2b-3b PR 9): لا يُؤرشف شهر حتى تمضي
// ARCHIVE_DELAY_DAYS بعد نهايته (UTC)، فبيع غير متصل بوقت داخل الشهر يصل في المهلة يدخل أرشيفه. والقراءات الثلاث معاملة مقفلة واحدة
// لكل متجر وشهر (ح2-4)، فالأرشيف لقطة متسقة؛ والملف يُكتب بعد المعاملة، ولا معاملة حول الحلقة (L4).
const ARCHIVE_DELAY_DAYS = 7;
// إصلاح بعد PR 4.4: only = متجر واحد (طلب «أرشف الآن» من مالك متجر يؤرشف متجره وحده: في سياقه يُرفض أي متجر آخر، وأرشفة المتاجر
// الأخرى ليست شأنه)؛ بلا only كل المتاجر، للمهمة الخلفية في server.js خارج أي سياق
async function archiveMonths(db, dir, now = Date.now(), only) {
  const c = clientOf(db), made = [];
  for (const { id } of only ? [{ id: only }] : await cross(c, 'all', 'dhahab_stores_all', [], 'SELECT id FROM stores ORDER BY created_at, id', [])) { // 4.8: عابرة
    const months = new Set((await withStore(id, () => c.all('SELECT t FROM invoices WHERE store_id=?', [id]))).map((r) => new Date(r.t).toISOString().slice(0, 7))); // 4.5: في سياق المتجر
    for (const m of months) {
      const from = Date.parse(m + '-01T00:00:00Z'), to = Date.UTC(+m.slice(0, 4), +m.slice(5), 1);
      if (now < to + ARCHIVE_DELAY_DAYS * 864e5) continue; // الشهر الجاري، والمنتهي قبل أقل من المهلة
      const f = path.join(dir, id, m + '.json'); if (fs.existsSync(f)) continue;
      const body = await withStoreTx(db, id, null, async (t) => JSON.stringify({ store: id, month: m, invoices: await t.all('SELECT * FROM invoices WHERE store_id=? AND t>=? AND t<? ORDER BY t, no', [id, from, to]),
        audit: await t.all('SELECT * FROM audit WHERE store_id=? AND t>=? AND t<? ORDER BY seq', [id, from, to]), prices: await t.all('SELECT * FROM price_history WHERE store_id=? AND t>=? AND t<? ORDER BY t, id', [id, from, to]) }));
      if (fs.existsSync(f)) continue; // فحص ثانٍ بلا await قبل الكتابة: تشغيلان متزامنان (المؤقّت و/archive/run) لا يكتبان الملف نفسه مرتين، كما كان حين كانت الدالة متزامنة
      fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); fs.writeFileSync(f + '.sha256', sha(body)); made.push(f);
    }
  }
  return made;
}
function listArchives(dir, store) {
  const d = path.join(dir, store); if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((x) => /^\d{4}-\d{2}\.json$/.test(x)).sort().map((x) => { const b = fs.readFileSync(path.join(d, x), 'utf8'), h = fs.readFileSync(path.join(d, x + '.sha256'), 'utf8').trim(); return { month: x.slice(0, 7), bytes: b.length, intact: sha(b) === h, sha: h }; });
}
function readArchive(dir, store, m) {
  if (!/^\d{4}-\d{2}$/.test(m)) return null; const f = path.join(dir, store, m + '.json'); if (!fs.existsSync(f)) return null;
  const b = fs.readFileSync(f, 'utf8'); return { intact: sha(b) === fs.readFileSync(f + '.sha256', 'utf8').trim(), data: JSON.parse(b) };
}

function register(R, { db, need, HttpErr, archiveDir }) {
  const PRIV = ['owner', 'accountant'], dt = (d) => new Date(d || Date.now());

  // ----- الزبائن -----
  R('GET', '/customers/stats', async (q, b, a) => ({ stats: await A.customerStats(db, a.store_id) }));
  R('GET', '/customers/profile', async (q, b, a) => {
    const c = await clientOf(db).one('SELECT id,name,phone,id_no,notes,created_at,(id_image IS NOT NULL) AS has_img FROM customers WHERE id=? AND store_id=?', [String(q.id || ''), a.store_id]); need(c, 'زبون غير موجود');
    const inv = (await clientOf(db).all("SELECT no,type,t,total,pay,lines FROM invoices WHERE store_id=? AND cust_id=? ORDER BY t DESC LIMIT 30", [a.store_id, c.id])).map((r) => ({ ...r, lines: jp(r.lines, []).map((l) => ({ item: l.item, total: l.total })) }));
    const am = await clientOf(db).all('SELECT item_id,reason,due FROM amanat WHERE store_id=? AND cust_id=? AND returned_at IS NULL ORDER BY due, item_id', [a.store_id, c.id]);
    return { customer: { ...c, has_img: !!c.has_img }, stats: (await A.customerStats(db, a.store_id))[c.id] || null, invoices: inv, amanat: am };
  });
  R('GET', '/customers/image', async (q, b, a) => { const r = await clientOf(db).one('SELECT id_image FROM customers WHERE id=? AND store_id=?', [String(q.id || ''), a.store_id]); need(r && r.id_image, 'لا توجد صورة'); return { image: r.id_image }; }, ['owner']);
  R('GET', '/customers/match', async (q, b, a) => {
    const it = await clientOf(db).one('SELECT * FROM items WHERE id=? AND store_id=?', [String(q.item_id || ''), a.store_id]); need(it, 'قطعة غير موجودة');
    const stats = await A.customerStats(db, a.store_id), ids = Object.entries(stats).filter(([, s]) => s.pref_origin === it.origin && s.pref_k === it.k).map(([id]) => id);
    const rows = ids.length ? await clientOf(db).all(`SELECT id,name,phone FROM customers WHERE store_id=? AND active=1 AND id IN(${ids.map(() => '?').join(',')}) ORDER BY name, id`, [a.store_id, ...ids]) : [];
    return { count: rows.length, customers: rows };
  });

  // ----- نظرة التشغيل: الورش والموردون والمشتريات -----
  R('GET', '/ops/overview', async (q, b, a) => {
    const s = a.store_id; let ev = { suppliers: [], workshops: [] }, evalError = null;
    try { ev = await A.evaluations(db, s); } catch (e) { evalError = e.message; console.error('[ops/overview] evaluation failed:', e.message); } // التقييم لا يمنع عرض القوائم
    const workshops = (await clientOf(db).all('SELECT id,name,phone,active' + (a.role === 'owner' ? ',token' : '') + ' FROM workshops WHERE store_id=? ORDER BY name, id', [s])).map((w) => ({ ...w, active: !!w.active }));
    const orders = (await clientOf(db).all('SELECT * FROM work_orders WHERE store_id=? ORDER BY t_sent DESC LIMIT 300', [s])).map((o) => ({ ...o, item_ids: jp(o.item_ids, []) }));
    const suppliers = (await clientOf(db).all('SELECT id,name,phone,notes,active FROM suppliers WHERE store_id=? ORDER BY name, id', [s])).map((x) => ({ ...x, active: !!x.active }));
    const pos = (await clientOf(db).all('SELECT * FROM purchase_orders WHERE store_id=? ORDER BY created_t DESC LIMIT 300', [s])).map((p) => ({ ...p, lines: jp(p.lines, []) }));
    const receipts = (await clientOf(db).all('SELECT id,po_id,t,by,w_total,value_iqd,extra_iqd,unstamped,pieces,closing,detail,note FROM po_receipts WHERE store_id=? ORDER BY t DESC LIMIT 500', [s])).map((r) => ({ ...r, detail: jp(r.detail, {}) }));
    const payments = await clientOf(db).all('SELECT * FROM supplier_payments WHERE store_id=? ORDER BY t DESC LIMIT 300', [s]);
    return { workshops, orders, suppliers, pos, receipts, payments, eval: { suppliers: ev.suppliers, workshops: ev.workshops }, eval_error: evalError, server_time: Date.now() };
  }, PRIV);

  // ----- التحليلات والتنبؤ والمساعد -----
  R('GET', '/analytics', async (q, b, a) => A.compute(db, a.store_id, { branch: q.branch || null }), PRIV);
  R('POST', '/assistant', async (q, body, a) => { need(typeof body.q === 'string' && body.q.trim() && body.q.length < 300, 'اكتب سؤالاً قصيراً'); return A.answer(db, a.store_id, body.q); }, PRIV);

  // ----- الامتثال: سجل العمليات الكبيرة وGoAML والأرشيف -----
  R('GET', '/reports/large', async (q, b, a) => {
    const fromIn = optInt(q.from), toIn = optInt(q.to); need(!Number.isNaN(fromIn) && !Number.isNaN(toIn), 'from/to عدد صحيح'); // القاعدة R (M1.2b-H1b، N7): قبل حساب Math.max
    const to = toIn || Date.now() + 1, from = Math.max(fromIn || to - 90 * 864e5, to - 366 * 864e5);
    const st = await clientOf(db).one('SELECT aml_usd,usd_rate,currency FROM stores WHERE id=?', [a.store_id]), lim = st.aml_usd * st.usd_rate;
    const gm = Object.fromEntries((await clientOf(db).all('SELECT invoice_no,status,ref FROM goaml WHERE store_id=?', [a.store_id])).map((g) => [g.invoice_no, g]));
    const rows = (await clientOf(db).all('SELECT no,type,t,by,total,pay,customer,cust_id,aml_flag FROM invoices WHERE store_id=? AND t>=? AND t<? AND (total>=? OR customer IS NOT NULL OR aml_flag IS NOT NULL) ORDER BY t DESC LIMIT 1000', [a.store_id, from, to, lim]))
      .map((r) => ({ ...r, customer: jp(r.customer, null), over: r.total >= lim, goaml: gm[r.no] || null }));
    return { limit: lim, currency: st.currency, rows };
  }, PRIV);
  R('GET', '/goaml/export', async (q, b, a) => {
    const r = await clientOf(db).one('SELECT * FROM invoices WHERE store_id=? AND no=?', [a.store_id, String(q.no || '')]); need(r, 'فاتورة غير موجودة');
    const st = await clientOf(db).one('SELECT name,currency,usd_rate FROM stores WHERE id=?', [a.store_id]), c = jp(r.customer, null) || {}, cust = r.cust_id ? await clientOf(db).one('SELECT name,phone,id_no FROM customers WHERE id=? AND store_id=?', [r.cust_id, a.store_id]) : null;
    return { format: 'dhahab-goaml-entry-v1', note: 'قالب مساعد لإدخال البيانات في منصة GoAML يدوياً؛ ليس ملف XML رسمياً.', reporting_entity: st.name, transaction: { reference: r.no, date: new Date(r.t).toISOString(), type: r.type === 'sale' ? 'بيع معادن ثمينة' : 'شراء ذهب/كسر', amount: r.total, currency: st.currency, amount_usd_est: Math.round(r.total / st.usd_rate), payment: r.pay === 'cash' ? 'نقد' : 'بطاقة/POS', staff: r.by }, party: { name: c.name || (cust && cust.name) || '', id_number: c.id_no || (cust && cust.id_no) || '', phone: cust ? cust.phone : '' }, items: jp(r.lines, []).map((l) => ({ description: l.item.name, weight_g: l.item.w, karat: l.item.k, value: l.total })) };
  }, PRIV);
  R('GET', '/goaml', async (q, b, a) => ({ rows: await clientOf(db).all('SELECT * FROM goaml WHERE store_id=? ORDER BY t DESC LIMIT 500', [a.store_id]) }), PRIV);
  R('GET', '/archive/list', async (q, b, a) => ({ rows: listArchives(archiveDir, a.store_id) }), PRIV);
  R('GET', '/archive/get', async (q, b, a) => { const r = readArchive(archiveDir, a.store_id, String(q.m || '')); need(r, 'الأرشيف غير موجود'); return r; }, PRIV);
  R('POST', '/archive/run', async (q, body, a) => ({ created: (await archiveMonths(db, archiveDir, Date.now(), a.store_id)).length }), ['owner']); // متجر المالك وحده
  R('GET', '/pos/tx', async (q, b, a) => ({ rows: await clientOf(db).all('SELECT * FROM pos_tx WHERE store_id=? ORDER BY t DESC LIMIT 200', [a.store_id]) }), PRIV);

  // ----- مصدر أسعار الذهب التلقائي (IQWealth) -----
  R('POST', '/prices/source', async (q, body, a) => {
    await withStoreTx(db, a.store_id, null, async (tx) => { // 3b PR 9: معاملة مقفلة أولاً فيها القراءة والتحديث والتدقيق
      const st = await tx.one('SELECT * FROM stores WHERE id=?', [a.store_id]);
      need(['manual', 'iqwealth'].includes(body.source), 'مصدر غير صالح');
      let key = st.iqw_key;
      if (typeof body.api_key === 'string' && body.api_key.trim()) {
        need(/^[\w.-]{8,200}$/.test(body.api_key.trim()), 'صيغة المفتاح غير صالحة');
        try { key = P.enc(body.api_key.trim()); } catch (e) { throw new HttpErr(400, e.message, 'NO_SECRET'); }
      }
      if (body.clear_key === true) key = '';
      const ack = body.license === true ? 1 : body.license === false ? 0 : st.iqw_license;
      const iv = strictNum(body.interval ?? st.iqw_interval), oh = strictNum(body.override_h ?? st.iqw_override_h); // H1 (القرار 36): لا تقريب؛ الكسر والمنطقي والمصفوفة مرفوض
      need(Number.isInteger(iv) && iv >= 20 && iv <= 720, 'الفترة بين 20 و720 دقيقة (حصة الخطة المجانية 100 طلب/يوم)'); need(Number.isInteger(oh) && oh >= 1 && oh <= 48, 'مدة إيقاف الجلب بين 1 و48 ساعة');
      if (body.source === 'iqwealth') { need(key, 'أدخل مفتاح API أولاً'); need(ack, 'يجب الإقرار بشروط الاستخدام أولاً'); }
      await tx.run('UPDATE stores SET price_source=?,iqw_key=?,iqw_license=?,iqw_interval=?,iqw_override_h=?,iqw_pause_until=0 WHERE id=?', [body.source, key, ack, iv, oh, a.store_id]);
      await require('./lib/domain/ops.ts').audit(db, a.store_id, a.name, 'مصدر الأسعار', `المصدر: ${body.source === 'iqwealth' ? 'IQWealth تلقائي' : 'يدوي'} · كل ${iv} دقيقة${typeof body.api_key === 'string' && body.api_key.trim() ? ' · تم تحديث المفتاح' : ''}`, Date.now(), tx);
    });
    return { ok: true };
  }, ['owner']);
  R('POST', '/prices/test', async (q, body, a) => P.testConnection(db, a.store_id, typeof body.api_key === 'string' && body.api_key.trim() ? body.api_key.trim() : null), ['owner']);
  R('POST', '/prices/sync-now', async (q, body, a) => {
    const st = await clientOf(db).one('SELECT price_source FROM stores WHERE id=?', [a.store_id]); need(st.price_source === 'iqwealth', 'المصدر الحالي يدوي');
    return P.syncStore(db, a.store_id, { force: true });
  }, ['owner']);
  R('POST', '/prices/apply-pending', async (q, body, a) => { const r = await P.applyPending(db, a.store_id, a.name); need(r.ok, r.message); return r; }, ['owner']);

  // ----- مفاتيح API المفتوح -----
  R('GET', '/apikeys', async (q, b, a) => ({ rows: (await clientOf(db).all('SELECT id,name,prefix,sandbox,scopes,created_at,last_used,active FROM api_keys WHERE store_id=? ORDER BY created_at DESC', [a.store_id])).map((r) => ({ ...r, sandbox: !!r.sandbox, active: !!r.active })) }), ['owner']);
  R('POST', '/apikeys', async (q, body, a) => {
    const name = String(body.name || '').trim(); need(name && name.length <= 60, 'اسم المفتاح مطلوب');
    const scopes = ['read', 'pos', 'read,pos'].includes(body.scopes) ? body.scopes : 'read', sandbox = body.sandbox === true ? 1 : 0;
    const key = `dhs_${sandbox ? 'test' : 'live'}_${crypto.randomBytes(20).toString('hex')}`, id = crypto.randomUUID();
    await withStoreTx(db, a.store_id, null, (tx) => tx.run('INSERT INTO api_keys(id,store_id,name,prefix,key_hash,sandbox,scopes,created_at) VALUES(?,?,?,?,?,?,?,?)', [id, a.store_id, name, key.slice(0, 13), sha(key), sandbox, scopes, Date.now()]));
    return { id, key, note: 'احتفظ بالمفتاح الآن — لن يُعرض مرة أخرى.' };
  }, ['owner']);
  R('POST', '/apikeys/revoke', async (q, body, a) => { const r = await withStoreTx(db, a.store_id, null, (tx) => tx.run('UPDATE api_keys SET active=0 WHERE id=? AND store_id=?', [String(body.id || ''), a.store_id])); need(r.changes, 'مفتاح غير موجود'); return { ok: true }; }, ['owner']);
}

// ===== الواجهات العامة: API v1 بمفتاح، إشعار POS، بوابتا الزبون والورشة =====
const OPENAPI = { openapi: '3.0.3', info: { title: 'ذَهَب — API المفتوح', version: '1.0.0', description: 'قراءة المخزون والمبيعات والأسعار والتقارير. أرسل المفتاح في الترويسة x-api-key. مفاتيح dhs_test_ تعمل على بيانات تجريبية ثابتة (Sandbox).' },
  components: { securitySchemes: { key: { type: 'apiKey', in: 'header', name: 'x-api-key' } } }, security: [{ key: [] }],
  paths: { '/api/v1/prices': { get: { summary: 'أسعار الغرام الحالية لكل عيار', responses: { 200: { description: 'OK' } } } },
    '/api/v1/inventory': { get: { summary: 'المخزون (بلا تكاليف)', parameters: [{ name: 'status', in: 'query', schema: { type: 'string' } }], responses: { 200: { description: 'OK' } } } },
    '/api/v1/sales': { get: { summary: 'فواتير البيع', parameters: [{ name: 'from', in: 'query', schema: { type: 'integer' } }, { name: 'to', in: 'query', schema: { type: 'integer' } }], responses: { 200: { description: 'OK' } } } },
    '/api/v1/reports/daily': { get: { summary: 'ملخص يوم', parameters: [{ name: 'date', in: 'query', schema: { type: 'string', format: 'date' } }], responses: { 200: { description: 'OK' } } } },
    '/pos/webhook': { post: { summary: 'إشعار دفع من مزوّد POS (مفتاح بصلاحية pos)', requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['tx_id', 'amount'], properties: { tx_id: { type: 'string' }, amount: { type: 'integer' } } } } } }, responses: { 200: { description: 'OK' } } } } } };
const SANDBOX = { prices: { 24: 108000, 21: 94500, 18: 81000 }, inventory: [{ id: 'sandbox-1', name: 'خاتم (تجريبي)', w: 5.3, k: 21, origin: 'عراقي محلي', status: 'جديد', stamped: true }], sales: [{ no: 'S-00001', type: 'sale', t: 1700000000000, total: 489500, pay: 'cash', lines: [{ item: { name: 'خاتم (تجريبي)', w: 5, k: 21 }, total: 489500 }] }] };

function publicHandler(db) {
  const rate = new Map();
  const readBody = async (req) => { let raw = ''; for await (const c of req) { raw += c; if (raw.length > 1e5) throw new Error('big'); } return raw ? JSON.parse(raw) : {}; };
  const json = (res, s, o) => { res.writeHead(s, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(o)); };
  const html = (res, s, h) => { res.writeHead(s, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ذَهَب</title><style>body{font:16px/1.7 Tahoma,sans-serif;background:#0d0c09;color:#f4edda;margin:0;padding:18px}.c{max-width:560px;margin:auto}h1{color:#d8b440;font-size:22px}h2{color:#d8b440;font-size:16px}.card{background:#17140d;border:1px solid #2d2719;border-radius:14px;padding:14px;margin:12px 0}.k{color:#a89f87;font-size:13px}a.b,button{display:inline-block;background:#d8b440;color:#1c1912;border:0;border-radius:10px;padding:8px 14px;font:700 14px Tahoma;text-decoration:none;cursor:pointer}.t{border:1px solid #d8b440;color:#d8b440;border-radius:99px;padding:0 8px;font-size:12px}</style></head><body><div class="c">${h}</div></body></html>`); };
  const keyAuth = async (req) => {
    const k = String(req.headers['x-api-key'] || ''); if (!k) return null;
    // 3b PR 9 (L8-أ): قراءة ثم عبارة UPDATE واحدة بلا معاملة ولا قفل؛ last_used ختم وقت يكتبه كل طلب، وآخر كاتب يفوز ولا يُقرأ ليُبنى عليه،
    // وقفل المتجر لكل طلب API يسلسل قراءات المتجر كلها بلا فائدة
    const row = await cross(clientOf(db), 'one', 'dhahab_api_key', [sha(k)], 'SELECT * FROM api_keys WHERE key_hash=? AND active=1', [sha(k)]); if (!row) return null; // 4.8: المفتاح ببصمته، عابر
    const now = Date.now(), r = rate.get(row.id) || { n: 0, reset: now + 60e3 }; if (now > r.reset) { r.n = 0; r.reset = now + 60e3; } r.n++; rate.set(row.id, r);
    await withStore(row.store_id, () => clientOf(db).run('UPDATE api_keys SET last_used=? WHERE id=?', [now, row.id])); // 4.8: الختم في سياق متجر المفتاح
    return { ...row, limited: r.n > 120 };
  };
  return async (req, res, url) => {
    const p = url.pathname;
    if (req.method === 'GET' && p === '/api/v1/openapi.json') { json(res, 200, OPENAPI); return true; }
    if (p.startsWith('/api/v1/') || p === '/pos/webhook') {
      const k = await keyAuth(req);
      if (!k) { json(res, 401, { error: 'AUTH', message: 'مفتاح API غير صالح' }); return true; }
      if (k.limited) { json(res, 429, { error: 'RATE', message: 'تجاوزت 120 طلباً في الدقيقة' }); return true; }
      // الدفعة 4 PR 4.5 ((س1)): بقية طلب المفتاح في سياق متجره
      return withStore(k.store_id, async () => {
      { const en = await require('./lib/domain/billing.ts').entitlement(db, k.store_id);
        if (!en.features.api) { json(res, 403, { error: 'FEATURE_LOCKED', message: 'واجهة API غير متاحة في باقة المتجر' }); return true; }
        if (req.method !== 'GET' && !en.can_write) { json(res, 402, { error: 'SUBSCRIPTION_READONLY', message: 'اشتراك المتجر في وضع القراءة فقط' }); return true; } }
      const scopes = k.scopes.split(',');
      if (p === '/pos/webhook') {
        if (req.method !== 'POST' || !scopes.includes('pos') || k.sandbox) { json(res, 403, { error: 'FORBIDDEN', message: 'المفتاح لا يملك صلاحية pos' }); return true; }
        let b; try { b = await readBody(req); } catch { json(res, 400, { error: 'INVALID' }); return true; }
        if (!/^[\w-]{4,60}$/.test(String(b.tx_id || '')) || !Number.isSafeInteger(b.amount) || b.amount <= 0) { json(res, 400, { error: 'INVALID', message: 'tx_id وamount (عدد صحيح) مطلوبان' }); return true; }
        const inv = await withStoreTx(db, k.store_id, null, async (tx) => { // 3b PR 9: معاملة مقفلة أولاً فيها الإدراج ثم قراءة الفاتورة ثم الربط
          await tx.run('INSERT INTO pos_tx(store_id,tx_id,amount,t) VALUES(?,?,?,?) ON CONFLICT DO NOTHING', [k.store_id, String(b.tx_id), b.amount, Date.now()]);
          const inv = await tx.one('SELECT no FROM invoices WHERE store_id=? AND card_no=? AND total=?', [k.store_id, String(b.tx_id), b.amount]);
          if (inv) await tx.run('UPDATE pos_tx SET used_by=? WHERE store_id=? AND tx_id=? AND used_by IS NULL', [inv.no, k.store_id, String(b.tx_id)]);
          return inv;
        });
        json(res, 200, { ok: true, matched_invoice: inv ? inv.no : null }); return true;
      }
      if (req.method !== 'GET' || !scopes.includes('read')) { json(res, 403, { error: 'FORBIDDEN', message: 'المفتاح لا يملك صلاحية read' }); return true; }
      const q = Object.fromEntries(url.searchParams), s = k.store_id;
      if (k.sandbox) { const m = { '/api/v1/prices': { prices: SANDBOX.prices }, '/api/v1/inventory': { items: SANDBOX.inventory }, '/api/v1/sales': { sales: SANDBOX.sales }, '/api/v1/reports/daily': { date: '2023-11-14', invoices: 1, total: 489500, grams: 5 } }[p]; if (!m) { json(res, 404, { error: 'NOT_FOUND' }); return true; } json(res, 200, { sandbox: true, ...m }); return true; }
      if (p === '/api/v1/prices') { const prices = {}; for (const kk of [9, 14, 18, 21, 22, 24]) { const r = await clientOf(db).one('SELECT price,t FROM price_history WHERE store_id=? AND k=? ORDER BY t DESC,id DESC LIMIT 1', [s, kk]); if (r) prices[kk] = { price: r.price, updated: r.t }; } json(res, 200, { currency: (await clientOf(db).one('SELECT currency FROM stores WHERE id=?', [s])).currency, prices }); return true; }
      if (p === '/api/v1/inventory') { const rows = await clientOf(db).all(`SELECT * FROM items WHERE store_id=? AND status ${q.status ? '=?' : "NOT IN('مباع','مُسلَّمة')"} ORDER BY id LIMIT 2000`, [s, ...(q.status ? [q.status] : [])]); json(res, 200, { items: rows.map(itemOut) }); return true; }
      if (p === '/api/v1/sales') { const fi = optInt(q.from), ti = optInt(q.to); if (Number.isNaN(fi) || Number.isNaN(ti)) { json(res, 400, { error: 'INVALID', message: 'from/to عدد صحيح' }); return true; } const to = ti || Date.now() + 1, from = fi || to - 30 * 864e5; json(res, 200, { sales: (await clientOf(db).all("SELECT no,type,t,by,total,pay,lines FROM invoices WHERE store_id=? AND t>=? AND t<? ORDER BY t DESC LIMIT 500", [s, from, to])).map((r) => ({ ...r, lines: jp(r.lines, []).map(({ cost, ...l }) => l) })) }); return true; }
      if (p === '/api/v1/reports/daily') { const d = new Date(q.date ? q.date + 'T00:00:00' : Date.now()); d.setHours(0, 0, 0, 0); if (Number.isNaN(d.getTime())) { json(res, 400, { error: 'INVALID', message: 'تاريخ غير صالح' }); return true; } const rows = await clientOf(db).all("SELECT total,lines FROM invoices WHERE store_id=? AND type='sale' AND t>=? AND t<?", [s, d.getTime(), d.getTime() + 864e5]); json(res, 200, { date: d.toISOString().slice(0, 10), invoices: rows.length, total: rows.reduce((a, r) => a + r.total, 0), grams: Math.round(rows.reduce((a, r) => a + jp(r.lines, []).reduce((b, l) => b + l.item.w, 0), 0) * 100) / 100 }); return true; }
      json(res, 404, { error: 'NOT_FOUND' }); return true;
      });
    }
    // بوابة الزبون: أماناته المفتوحة والقطع المعروضة، وطلب حجز عبر واتساب المتجر
    let m = /^\/c\/([0-9a-f]{32})$/.exec(p);
    if (m && req.method === 'GET') {
      const c = await cross(clientOf(db), 'one', 'dhahab_customer_by_token', [m[1]], 'SELECT * FROM customers WHERE token=? AND active=1', [m[1]]); if (!c) { html(res, 404, '<h1>الرابط غير صالح</h1>'); return true; }
      return withStore(c.store_id, async () => { // 4.5: الرمز يجد الزبون (عابر حتى 4.8)، وبقية الصفحة في سياق متجره
      const st = await clientOf(db).one('SELECT * FROM stores WHERE id=?', [c.store_id]), am = await clientOf(db).all('SELECT a.reason,a.due,i.name,i.w,i.k FROM amanat a JOIN items i ON i.id=a.item_id AND i.store_id=a.store_id WHERE a.store_id=? AND a.cust_id=? AND a.returned_at IS NULL ORDER BY a.due', [c.store_id, c.id]);
      const pub = await clientOf(db).all("SELECT * FROM items WHERE store_id=? AND pub=1 AND status='جديد' ORDER BY added_at DESC NULLS LAST LIMIT 40", [c.store_id]);
      const gpk = new Map(); // سعر الغرام لكل عيار في القطع المعروضة، محسوب مسبقاً لأن القالب أدناه متزامن (الاستعلام نفسه لكل عيار، بترتيب أول ظهور)
      for (const i of pub) if (!gpk.has(i.k)) gpk.set(i.k, ((await clientOf(db).one('SELECT price FROM price_history WHERE store_id=? AND k=? ORDER BY t DESC,id DESC LIMIT 1', [c.store_id, i.k])) || {}).price || 0);
      const gp = (k) => gpk.get(k);
      const wa = (txt) => st.manager_wa ? `<a class="b" href="https://wa.me/${esc(st.manager_wa)}?text=${encodeURIComponent(txt)}">تواصل عبر واتساب</a>` : '';
      html(res, 200, `<h1>${esc(st.name)}</h1><div class="k">أهلاً ${esc(c.name)}</div><h2>أماناتكم لدينا</h2>${am.map((a) => `<div class="card"><b>${esc(a.name)}</b> ${a.w}غ · عيار ${a.k}<div class="k">${esc(a.reason)} · موعد الاستلام ${esc(a.due)}</div></div>`).join('') || '<div class="card k">لا أمانات مفتوحة.</div>'}<h2>قطع معروضة</h2>${pub.map((i) => { const est = Math.round(i.w * gp(i.k)); return `<div class="card"><b>${esc(i.name)}</b> <span class="t">عيار ${i.k}</span><div class="k">${i.w} غرام · ${esc(i.origin)}${est ? ' · يبدأ من ' + est.toLocaleString('en-US') + ' ' + esc(st.currency) : ''}</div>${wa(`السلام عليكم، أرغب بحجز: ${i.name} ${i.w}غ عيار ${i.k} (${i.barcode})`)}</div>`; }).join('') || '<div class="card k">لا قطع معروضة حالياً.</div>'}`);
      return true;
      });
    }
    // بوابة الورشة: أوامر الشغل المفتوحة (بلا أسعار) وتحديث الحالة
    m = /^\/w\/([0-9a-f]{32})(\/status)?$/.exec(p);
    if (m) {
      const w = await cross(clientOf(db), 'one', 'dhahab_workshop_by_token', [m[1]], 'SELECT * FROM workshops WHERE token=? AND active=1', [m[1]]); if (!w) { html(res, 404, '<h1>الرابط غير صالح</h1>'); return true; }
      return withStore(w.store_id, async () => { // 4.5: الرمز يجد الورشة (عابر حتى 4.8)، وبقية الطلب في سياق متجرها
      if (m[2] && req.method === 'POST') {
        let b; try { b = await readBody(req); } catch { json(res, 400, { error: 'INVALID' }); return true; }
        if (!['in_production', 'ready'].includes(b.status)) { json(res, 400, { error: 'INVALID' }); return true; }
        const o = await withStoreTx(db, w.store_id, null, async (tx) => { // 3b PR 9: معاملة مقفلة أولاً فيها القراءة والتحديث المحروس والتدقيق
          const o = await tx.one("SELECT * FROM work_orders WHERE id=? AND store_id=? AND workshop_id=? AND status!='received'", [String(b.id || ''), w.store_id, w.id]); if (!o) return null;
          const u = await tx.run("UPDATE work_orders SET status=? WHERE id=? AND store_id=? AND status!='received'", [b.status, o.id, w.store_id]);
          if (!u.changes) return null; // الحارس (L6): أمر استُلم بعد القراءة يُرفض كأنه غير موجود، كما يرفضه الفحص
          const { audit } = require('./lib/domain/ops.ts'); await audit(db, w.store_id, 'ورشة ' + w.name, 'أمر شغل', `${o.no}: ${b.status === 'ready' ? 'جاهز للاستلام' : 'قيد التصنيع'} (من بوابة الورشة)`, Date.now(), tx);
          return o;
        });
        if (!o) { json(res, 404, { error: 'NOT_FOUND' }); return true; }
        json(res, 200, { ok: true }); return true;
      }
      const st = await clientOf(db).one('SELECT name FROM stores WHERE id=?', [w.store_id]), os = await clientOf(db).all("SELECT * FROM work_orders WHERE store_id=? AND workshop_id=? AND status!='received' ORDER BY due", [w.store_id, w.id]), L = { open: 'جديد', in_production: 'قيد التصنيع', ready: 'جاهز' };
      html(res, 200, `<h1>${esc(w.name)}</h1><div class="k">أوامر الشغل من ${esc(st.name)}</div>${os.map((o) => `<div class="card"><b>${esc(o.no)}</b> <span class="t">${L[o.status]}</span><div class="k">داخل ${o.w_in}غ عيار ${o.k} · متوقع ${o.w_expected}غ · تسليم ${esc(o.due)}</div><div>${esc(o.descr)}</div><button onclick="s('${esc(o.id)}','in_production')">قيد التصنيع</button> <button onclick="s('${esc(o.id)}','ready')">جاهز للاستلام</button></div>`).join('') || '<div class="card k">لا أوامر مفتوحة.</div>'}<script>function s(id,st){fetch(location.pathname+'/status',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:id,status:st})}).then(function(r){if(r.ok)location.reload()})}</script>`);
      return true;
      });
    }
    return false;
  };
}

module.exports = { register, publicHandler, archiveMonths, listArchives, readArchive };
