'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { open } = require('./db');
const { dbErrorKind } = require('./lib/db/errors.ts');
const { clientOf } = require('./lib/db/client-of.ts');
const { withStoreTx } = require('./lib/db/store-lock.ts');
const { withStore } = require('./lib/db/store-context.ts');
const { applyOp, audit, verifyAudit, itemOut, itemFull } = require('./lib/domain/ops.ts');
const { CARATS } = require('./lib/domain/engine.ts');
const { latestPrices } = require('./lib/domain/latest-price.ts');
const routes = require('./routes');
const billing = require('./lib/domain/billing.ts');
const legal = require('./lib/domain/legal.ts');
const payments = require('./lib/domain/payments.ts');
const pricesMod = require('./lib/domain/prices.ts');
const users = require('./lib/domain/users.ts'); // M1.5.2: من users.js
const { optInt } = require('./validate');
const { b32enc, totp, verifyTotp } = users; // تُعاد تصديرها أدناه (تستوردها الاختبارات و admin.js من ./server)

const RANDOM_SECRET = crypto.randomBytes(32).toString('hex');
let cachedSecret = null; // (billing يستعمل المزوّد نفسه) // يُثبَّت عند أول استخدام كي لا تتغير توقيعات الجلسات أثناء التشغيل
const secretKey = () => cachedSecret || (cachedSecret = process.env.JWT_SECRET || process.env.DATA_KEY || RANDOM_SECRET);
// سر الجلسات يُحفظ في ملف بجانب قاعدة البيانات إن لم يُضبط JWT_SECRET، فلا تسقط الجلسات عند كل إعادة تشغيل
billing.setSecretProvider(() => secretKey());
function loadSecret(file) {
  try { const s = fs.readFileSync(file, 'utf8').trim(); if (s.length >= 32) return s; } catch { /* سيُنشأ */ }
  const s = crypto.randomBytes(48).toString('hex'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, s, { mode: 0o600 }); return s;
}
const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const sign = (d) => crypto.createHmac('sha256', secretKey()).update(d).digest('base64url');
function makeToken(u) { const h = b64({ alg: 'HS256' }) + '.' + b64({ sub: u.id, st: u.store_id, exp: Date.now() + 12 * 3600e3 }); return h + '.' + sign(h); }
function readToken(t) {
  const [h, p, s] = String(t || '').split('.');
  if (!s) return null;
  const a = Buffer.from(sign(h + '.' + p)), b = Buffer.from(s);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const d = JSON.parse(Buffer.from(p, 'base64url')); return d.exp > Date.now() ? d : null;
}
// عنوان IP للطلب، يُحفظ مع كل موافقة على الشروط دليلاً عليها (موافقة المالك الصريحة 2026-12-23). الافتراضي عنوان الاتصال نفسه،
// فلا يستطيع العميل تزويره. خلف وكيل موثوق (Caddy أو Cloudflare) يُضبط TRUST_PROXY=1 فيُؤخذ آخر عنوان في X-Forwarded-For، وهو
// العنوان الذي رآه الوكيل الأقرب (ما قبله يكتبه العميل ولا يُوثق به). بلا عنوان صالح: null كما كان قبل هذا التغيير.
function clientIp(req) {
  const xff = process.env.TRUST_PROXY === '1' ? String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean).pop() : '';
  const ip = xff || (req.socket && req.socket.remoteAddress) || '';
  return ip ? ip.slice(0, 64) : null;
}

const PARTS = ['core.js', 'mods1.js', 'mods2.js', 'mods3.js', 'mods4.js', 'boot.js'];
// الصفحة الرئيسية = القالب + شيفرة الواجهة (نواة + وحدات) مدمجة في صفحة واحدة ليعمل التخزين المؤقت للأوفلاين
function assembleIndex() {
  const dir = path.join(__dirname, 'public'), shell = fs.readFileSync(path.join(dir, 'shell.html'), 'utf8');
  return shell.replace('<!--SCRIPTS-->', () => '<script>\n' + PARTS.map((p) => fs.readFileSync(path.join(dir, p), 'utf8')).join('\n') + '\n</script>');
}
const STATIC = {
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'], '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'], '/icon.svg': ['icon.svg', 'image/svg+xml'] };

// نسخة احتياطية متسقة من قاعدة البيانات (VACUUM INTO) مع الاحتفاظ بآخر N نسخة
// غير متزامنة (M1.2b-3a PR 8): VACUUM INTO على العميل الجذري خارج أي معاملة (داخلها يفشل)، والمسار وسيط مربوط بدل النص المُهرَّب
// تنفيذ واحد في الوقت نفسه لكل مجلد داخل العملية (3b PR 10، ح2-6): بين فحص وجود الملف وVACUUM INTO انتظار، فتشغيلان متزامنان (المؤقّت
// والطلب) كانا يكتبان الملف نفسه فيفشل الثاني؛ الآن يشارك المتأخر نتيجة الجاري. خاص بـ SQLite، ويُحذف معه.
const backupRuns = new Map();
function backup(db, dir, keep = 14) {
  const k = path.resolve(dir);
  if (!backupRuns.has(k)) backupRuns.set(k, backupOnce(db, dir, keep).finally(() => backupRuns.delete(k)));
  return backupRuns.get(k);
}
async function backupOnce(db, dir, keep) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'dhahab-' + new Date().toISOString().slice(0, 10) + '.db');
  if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs > 6 * 3600e3) fs.unlinkSync(f);
  if (!fs.existsSync(f)) await clientOf(db).run('VACUUM INTO ?', [f]);
  const all = fs.readdirSync(dir).filter((x) => /^dhahab-\d{4}-\d{2}-\d{2}\.db$/.test(x)).sort();
  for (const x of all.slice(0, Math.max(0, all.length - keep))) fs.unlinkSync(path.join(dir, x));
  return f;
}

class HttpErr extends Error { constructor(s, m, code) { super(m); this.s = s; this.code = code; } }
const need = (c, m) => { if (!c) throw new HttpErr(400, m, 'INVALID'); };
// الحالة HTTP لكل رمز Reject من users.js (هذا الجدول هو الوحيد الذي يعرف الحالات لتلك الرموز)
const REJECT_STATUS = { INVALID: 400, LEGAL_REQUIRED: 400, AUTH: 401, TOTP_REQUIRED: 401, FORBIDDEN: 403, NO_ACCOUNT: 404, NAME_TAKEN: 409, EXISTS: 409, LOCKED: 429 };
const dayRange = (d) => { const a = new Date(d || Date.now()); a.setHours(0, 0, 0, 0); return [a.getTime(), a.getTime() + 864e5]; }; // تاريخ غير صالح → [NaN, NaN]، والمستدعي يرفضه

function createApp(db, opts = {}) {
  const archiveDir = opts.archiveDir || process.env.ARCHIVE_DIR || './archives';
  const fails = new Map(); // حماية بسيطة من تخمين كلمات المرور
  const route = {};
  const R = (m, p, fn, roles) => (route[m + ' ' + p] = { fn, roles });

  const google = require('./lib/auth/google.ts'); // M1.5.1: من google.js، وما زال يُحمَّل هنا داخل createApp كما كان
  const issue = (u, storeName) => ({ token: makeToken(u), user: { name: u.name, role: u.role }, store_id: u.store_id, store_name: storeName });
  const gclient = () => (opts.googleClientId !== undefined ? opts.googleClientId : process.env.GOOGLE_CLIENT_ID || '');
  const gverify = async (cred) => {
    if (!gclient()) throw new HttpErr(503, 'تسجيل Google غير مُفعَّل على الخادم (اضبط GOOGLE_CLIENT_ID)', 'GOOGLE_OFF');
    try { return await google.verifyIdToken(cred, { clientId: gclient(), fetchImpl: opts.googleFetch || fetch }); }
    catch (e) { throw new HttpErr(401, 'تعذّر التحقق من حساب Google: ' + e.message, 'GOOGLE'); }
  };

  R('GET', '/legal/current', async (q) => { need(legal.KINDS.includes(q.kind), 'نوع المستند غير صالح'); const d = await legal.current(db, q.kind); if (!d) throw new HttpErr(404, 'لا يوجد مستند منشور', 'NOT_FOUND'); return legal.view(db, d); });
  R('GET', '/legal/status', async (q, b, a) => ({ pending: await legal.pendingFor(db, a.store_id), signup_kinds: legal.SIGNUP_KINDS }));
  R('POST', '/legal/accept', async (q, body, a, rq) => {
    const docs = []; for (const x of (Array.isArray(body.docs) ? body.docs : [])) { const d = await legal.current(db, String(x && x.kind)); need(d && d.version === Number(x.version), 'إصدار المستند غير حالي — حدّث الصفحة'); docs.push(d); }
    need(docs.length, 'لا مستندات للموافقة');
    await withStoreTx(db, a.store_id, null, async (t) => { // 3b PR 10: الموافقات وتدقيقها معاملة مقفلة واحدة
      const now = Date.now();
      await legal.record(db, a.store_id, a.id, docs, rq.ip, now, t); await audit(db, a.store_id, a.name, 'قانوني', 'موافقة على ' + docs.map((d) => `${legal.KIND_LABEL[d.kind]} v${d.version}`).join('، '), now, t);
    });
    return { ok: true };
  }, ['owner']);
  const uploadDir = opts.uploadDir || process.env.UPLOAD_DIR || path.join(path.dirname(path.resolve(process.env.DB_FILE || './dhahab.db')), 'uploads');
  // ----- المدفوعات (مالك المحل فقط؛ تعمل حتى في وضع القراءة فقط) -----
  R('GET', '/payments/methods', async (q, b, a) => ({ methods: await payments.listMethods(db, { reveal: true, onlyActive: true }) }), ['owner']);
  R('GET', '/payments/quote', async (q, b, a) => payments.quote(db, a.store_id, { kind: q.kind, plan_id: q.plan_id, period: q.period }), ['owner']);
  R('POST', '/payments/orders', async (q, body, a) => ({ order: await payments.orderView(db, await payments.createOrder(db, a.store_id, a.id, body)) }), ['owner']);
  R('GET', '/payments/orders', async (q, b, a) => ({ orders: await payments.ordersFor(db, a.store_id) }), ['owner']);
  R('GET', '/payments/order', async (q, b, a) => { const o = await payments.getOrder(db, String(q.id || '')); if (!o || o.store_id !== a.store_id) throw new HttpErr(404, 'الطلب غير موجود', 'NOT_FOUND'); return { order: await payments.orderView(db, o) }; }, ['owner']);
  R('POST', '/payments/orders/cancel', async (q, body, a) => ({ order: await payments.orderView(db, await payments.cancelOrder(db, a.store_id, String(body.id || ''))) }), ['owner']);
  R('POST', '/payments/orders/submit', async (q, body, a) => { const r = await payments.submitProof(db, a.store_id, a.id, body, { uploadDir, actor: a.name }); return { order: await payments.orderView(db, r.order) }; }, ['owner']);
  R('GET', '/payments/receipt', async (q, b, a) => { const r = await payments.receiptFor(db, String(q.no || ''), a.store_id); if (!r) throw new HttpErr(404, 'الإيصال غير موجود', 'NOT_FOUND'); return { receipt: r }; }, ['owner']);
  R('POST', '/refunds', async (q, body, a) => { const r = await payments.createRefund(db, a.store_id, a.id, body); return { refund: { id: r.id, status: r.status, reason: r.reason, created_at: r.created_at } }; }, ['owner']);
  R('GET', '/refunds', async (q, b, a) => { const refunds = await clientOf(db).all('SELECT id,order_id,reason,details,status,decision_reason,refund_amount,refunded_at,created_at FROM refund_requests WHERE store_id=? ORDER BY created_at DESC', [a.store_id]); return { refunds }; }, ['owner']);
  R('GET', '/health', async () => ({ ok: true, t: Date.now() }));
  R('GET', '/auth/config', async () => ({ google_client_id: gclient() || null }));
  R('POST', '/auth/register', async (q, body, a, rq) => users.register(db, body, rq.ip));
  R('POST', '/auth/login', async (q, body) => { const r = await users.login(db, fails, body); return 'choose' in r ? r : issue(r.user, r.storeName); });
  R('POST', '/auth/google/register', async (q, body, a, rq) => {
    const g = await gverify(body.credential), r = await users.googleRegister(db, g, body.store_name, body, rq.ip);
    return issue(r.user, r.storeName);
  });
  R('POST', '/auth/google/login', async (q, body) => {
    const g = await gverify(body.credential), r = await users.googleLogin(db, g.sub, String(body.store_id || ''));
    return 'choose' in r ? r : issue(r.user, r.storeName);
  });
  R('POST', '/auth/google/link', async (q, body, a) => users.googleLink(db, a, await gverify(body.credential)));

  R('GET', '/state', async (q, b, a) => {
    const s = a.store_id, priv = a.role !== 'seller';
    // قراءات اللقطة كلها في معاملة واحدة: كانت متزامنة بلا await بينها، فلا تتخلّلها كتابة (القطع والمؤشّر cursor من الحالة نفسها)
    const { items, wages, prices, prices_t, pt, cursor, st, origins, amanat, customers, branches, wa } = await clientOf(db).tx(async (tx) => {
      const rowsI = await tx.all(`SELECT * FROM items WHERE store_id=? AND status NOT IN('مباع','مُسلَّمة')${priv ? '' : ' AND branch_id=?'} ORDER BY added_at NULLS FIRST, id`, priv ? [s] : [s, a.branch_id]);
      const items = rowsI.map(priv ? itemFull : itemOut);
      const wages = {}; (await tx.all('SELECT origin,k,fee FROM wages WHERE store_id=? ORDER BY origin, k', [s])).forEach((r) => ((wages[r.origin] ||= {})[r.k] = r.fee));
      const prices = {}, prices_t = {}; let pt = 0;
      const latest = await latestPrices(tx, s); // PERF-3 (M1.4.10): عبارة واحدة لكل العيارات بدل عبارة لكل عيار، والاختيار عند التساوي نفسه
      for (const k of CARATS) { const r = latest[k]; if (r) { prices[k] = r.price; prices_t[k] = r.t; pt = Math.max(pt, r.t); } }
      const cursor = (await tx.one('SELECT COALESCE(MAX(cursor),0) c FROM changes WHERE store_id=?', [s])).c;
      const row = await tx.one('SELECT name,stamp_fee,aml_usd,usd_rate,scrap_pct,mithqal_g,currency,dial_code,manager_wa,waste_max_pct,po_tol_pct,lead_days,conc_pct,pos_verify,tpl,price_source,iqw_key,iqw_license,iqw_interval,iqw_status,iqw_pause_until,iqw_override_h,aml_enforce FROM stores WHERE id=?', [s]);
      const { iqw_key, iqw_status, ...rest } = row, st = { ...rest, iqw_has_key: !!iqw_key, iqw_status: JSON.parse(iqw_status || '{}') }; // المفتاح لا يغادر الخادم أبداً
      const origins = (await tx.all('SELECT name,active FROM origins WHERE store_id=? ORDER BY rowid', [s])).map((o) => ({ name: o.name, active: !!o.active }));
      const amanat = (await tx.all('SELECT item_id,customer,phone,reason,due,cust_id,(signature IS NOT NULL) AS has_sig,t FROM amanat WHERE store_id=? AND returned_at IS NULL ORDER BY due', [s])).map((r) => ({ ...r, has_sig: !!r.has_sig }));
      const customers = (await tx.all('SELECT id,name,phone,id_no,notes,active,created_at,(id_image IS NOT NULL) AS has_img' + (a.role === 'owner' ? ',token' : '') + ' FROM customers WHERE store_id=? ORDER BY name', [s])).map((r) => ({ ...r, has_img: !!r.has_img }));
      const branches = (await tx.all('SELECT id,name,active FROM branches WHERE store_id=? ORDER BY rowid', [s])).map((r) => ({ ...r, active: !!r.active }));
      const wa = a.role === 'owner' ? await tx.all("SELECT id,t,cust_id,phone,text,kind,ref,status,by FROM wa_queue WHERE store_id=? AND (status IN('pending','opened') OR updated_t>?) ORDER BY t DESC LIMIT 200", [s, Date.now() - 30 * 864e5]) : [];
      return { items, wages, prices, prices_t, pt, cursor, st, origins, amanat, customers, branches, wa };
    });
    const ent = await billing.entitlement(db, s);
    return { entitlement: { ...ent, token: billing.signEntitlement(ent) }, store: st, me: { name: a.name, email: a.email || '', google: !!a.google_sub, has_pw: !!a.has_pw }, totp: !!a.totp_on, branch: a.branch_id, role: a.role, branches, origins, amanat, customers, wa, items, wages, prices, prices_at: pt, prices_t, cursor, server_time: Date.now() };
  });

  // الكتابة الوحيدة: دفعة عمليات من طابور Outbox على الجهاز
  R('POST', '/sync/push', async (q, body, a) => {
    need(Array.isArray(body.ops) && body.ops.length <= 200, 'ops مطلوبة (حتى 200)');
    const results = []; // بالتسلسل وبالترتيب نفسه (لا Promise.all): كل عملية تكتمل قبل التالية
    for (const op of body.ops) results.push(await applyOp(db, { store: a.store_id, user: a }, { ...op, device: body.device }));
    return { results, cursor: (await clientOf(db).one('SELECT COALESCE(MAX(cursor),0) c FROM changes WHERE store_id=?', [a.store_id])).c };
  });
  R('GET', '/subscription/entitlement', async (q, b, a) => { const ent = await billing.entitlement(db, a.store_id); return { ...ent, token: billing.signEntitlement(ent) }; });
  R('GET', '/sync/pull', async (q, b, a) => {
    const sinceIn = optInt(q.since); need(!Number.isNaN(sinceIn), 'since يجب أن يكون عدداً صحيحاً'); // القاعدة R (H1): الغائب 0، والكسر/النص مرفوض
    const since = sinceIn || 0;
    const rows = await clientOf(db).all('SELECT cursor,entity,data FROM changes WHERE store_id=? AND cursor>? ORDER BY cursor LIMIT 500', [a.store_id, since]);
    return { changes: rows.map((r) => ({ cursor: r.cursor, entity: r.entity, data: JSON.parse(r.data) })), cursor: rows.length ? rows[rows.length - 1].cursor : since };
  });

  R('GET', '/audit', async (q, b, a) => {
    const w = ['a.store_id=?'], p = [a.store_id];
    if (q.type) { w.push('a.type=?'); p.push(q.type); }
    if (q.user) { w.push('a.user=?'); p.push(q.user); }
    const from = optInt(q.from), to = optInt(q.to); need(!Number.isNaN(from) && !Number.isNaN(to), 'from/to عدد صحيح'); // القاعدة R (H1)
    if (from !== undefined) { w.push('a.t>=?'); p.push(from); }
    if (to !== undefined) { w.push('a.t<?'); p.push(to); }
    const lim = optInt(q.limit); need(lim === undefined || lim >= 1, 'limit عدد صحيح من 1 إلى 500'); // NaN >= 1 خطأ فيُرفض؛ وLIMIT السالب كان يتجاوز السقف في SQLite
    const rows = await clientOf(db).all(`SELECT a.seq,a.t,a.type,a.user,a.det,(r.seq IS NOT NULL) AS reviewed FROM audit a LEFT JOIN reviews r ON r.store_id=a.store_id AND r.seq=a.seq WHERE ${w.join(' AND ')} ORDER BY a.seq DESC LIMIT ?`, [...p, Math.min(lim ?? 100, 500)]);
    return { rows: rows.map((r) => ({ ...r, reviewed: !!r.reviewed })) };
  }, ['owner', 'accountant']);
  R('GET', '/audit/verify', async (q, b, a) => verifyAudit(db, a.store_id), ['owner', 'accountant']);

  R('GET', '/reports/daily', async (q, b, a) => {
    const [from, to] = dayRange(q.date); need(Number.isFinite(from), 'تاريخ غير صالح');
    const inv = await clientOf(db).all('SELECT * FROM invoices WHERE store_id=? AND t>=? AND t<? ORDER BY t', [a.store_id, from, to]);
    const sales = inv.filter((i) => i.type === 'sale'), by = { k: {}, origin: {}, pay: { cash: 0, card: 0 } };
    for (const i of sales) { by.pay[i.pay] += i.total; for (const l of JSON.parse(i.lines)) for (const [key, v] of [['k', l.item.k], ['origin', l.item.origin]]) { const x = (by[key][v] ||= { grams: 0, total: 0 }); x.grams += l.item.w; x.total += l.total; } }
    const sc = inv.filter((i) => i.type === 'scrap');
    return { date: new Date(from).toISOString().slice(0, 10), invoices: sales.length, total: sales.reduce((s, i) => s + i.total, 0), grams: Object.values(by.k).reduce((s, x) => s + x.grams, 0), by_carat: by.k, by_origin: by.origin, by_payment: by.pay, scrap: { count: sc.length, paid: sc.reduce((s, i) => s + i.total, 0) } };
  }, ['owner', 'accountant']);
  R('GET', '/reports/unstamped', async (q, b, a) => { const rows = await clientOf(db).all("SELECT * FROM items WHERE store_id=? AND stamped=0 AND status NOT IN('مباع','مُسلَّمة') ORDER BY added_at NULLS FIRST, id", [a.store_id]); return { items: rows.map(itemOut) }; }, ['owner', 'accountant']);
  R('GET', '/reports/attempts', async (q, b, a) => { const rows = await clientOf(db).all("SELECT t,user,det FROM audit WHERE store_id=? AND type='محاولة منع' ORDER BY seq DESC LIMIT 200", [a.store_id]); return { rows }; }, ['owner', 'accountant']);

  R('GET', '/invoices', async (q, b, a) => {
    const fromIn = optInt(q.from), toIn = optInt(q.to); need(!Number.isNaN(fromIn) && !Number.isNaN(toIn), 'from/to عدد صحيح'); // القاعدة R (M1.2b-H1b، N4): قبل حساب Math.max
    const own = a.role === 'seller', to = toIn || Date.now() + 1, from = Math.max(fromIn || to - 7 * 864e5, to - (own ? 62 : 366) * 864e5);
    const rows = await clientOf(db).all(`SELECT no,type,t,by,lines,total,pay,card_no,customer,cust_id,branch_id,ex_ref FROM invoices WHERE store_id=? AND t>=? AND t<? ${own ? 'AND by=?' : ''} ORDER BY t DESC LIMIT 1000`, [a.store_id, from, to, ...(own ? [a.name] : [])]);
    return { rows: rows.map((r) => ({ ...r, lines: JSON.parse(r.lines).map((l) => (own ? (({ cost, ...x }) => x)(l) : l)), customer: r.customer ? JSON.parse(r.customer) : null })) };
  });
  R('GET', '/prices/history', async (q, b, a) => {
    const days = Number(q.days ?? ''); need(Number.isFinite(days), 'days يجب أن يكون رقماً'); // القاعدة R (H1): الكسر مسموح (0.5 قانوني)، لكن غير الرقم مرفوض
    const since = Math.floor(Date.now() - Math.min(Math.max(days, 0) || 30, 365) * 864e5), m = new Map(); // الحد صحيح دائماً (BIGINT)
    for (const r of await clientOf(db).all('SELECT t,k,price,by,source FROM price_history WHERE store_id=? AND t>=? ORDER BY t DESC,id DESC LIMIT 3000', [a.store_id, since])) {
      const key = r.t + '|' + r.by; if (!m.has(key)) m.set(key, { t: r.t, by: r.by, source: r.source, prices: {} }); m.get(key).prices[r.k] = r.price;
    }
    return { rows: [...m.values()] };
  });
  R('GET', '/conflicts', async (q, b, a) => { const rows = await clientOf(db).all("SELECT id,op_id,reason,op,t,status FROM conflicts WHERE store_id=? AND status='open' ORDER BY id", [a.store_id]); return { rows: rows.map((r) => ({ ...r, op: JSON.parse(r.op) })) }; }, ['owner']);
  R('POST', '/conflicts/resolve', async (q, body, a) => {
    need(typeof body.id === 'number' && Number.isSafeInteger(body.id), 'معرّف التعارض غير صالح'); // H1: الكسر يصل إلى عمود BIGINT فيعطي 22P02
    await withStoreTx(db, a.store_id, null, async (t) => { // 3b PR 10: التحديث المحروس وتدقيقه معاملة مقفلة واحدة
      const r = await t.run("UPDATE conflicts SET status='resolved',resolved_by=?,note=? WHERE id=? AND store_id=? AND status='open'", [a.name, String(body.note || ''), body.id, a.store_id]);
      need(r.changes, 'تعارض غير موجود'); await audit(db, a.store_id, a.name, 'حل تعارض', `#${body.id} ${body.note || ''}`, Date.now(), t);
    });
    return { ok: true };
  }, ['owner']);

  R('GET', '/users', async (q, b, a) => ({ users: await users.listUsers(db, a.store_id) }), ['owner']);
  R('POST', '/users', async (q, body, a) => {
    const br = await users.validateNewUser(db, a.store_id, body);
    try { return await users.insertUser(db, a, body, br); }
    catch (e) { if (dbErrorKind(e) === 'unique') throw new HttpErr(409, 'الاسم مستخدم', 'EXISTS'); throw e; }
  }, ['owner']);
  R('POST', '/users/update', async (q, body, a) => users.updateUser(db, a, body), ['owner']);
  R('POST', '/auth/totp/setup', async (q, body, a) => users.totpSetup(db, fails, a, body));
  R('POST', '/auth/totp/enable', async (q, body, a) => users.totpEnable(db, a, body));
  R('POST', '/auth/totp/disable', async (q, body, a) => users.totpDisable(db, a, body));
  R('POST', '/auth/password', async (q, body, a) => users.changePassword(db, fails, a, body));

  routes.register(R, { db, need, HttpErr, archiveDir });
  const pub = routes.publicHandler(db), adm = require('./lib/domain/admin.ts').handler(db, { uploadDir });
  const open_ = new Set(['/auth/register', '/auth/login', '/health', '/auth/config', '/auth/google/register', '/auth/google/login', '/legal/current']);
  return async (req, res) => {
    const send = (s, o) => { res.writeHead(s, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' }); res.end(JSON.stringify(o)); };
    if (req.method === 'OPTIONS') return send(204, {});
    try {
      const url = new URL(req.url, 'http://x');
      if (await adm(req, res, url)) return;
      if (await pub(req, res, url)) return;
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
        return res.end(assembleIndex());
      }
      const asset = req.method === 'GET' && STATIC[url.pathname];
      if (asset) {
        res.writeHead(200, { 'content-type': asset[1], 'cache-control': 'no-cache' });
        return res.end(fs.readFileSync(path.join(__dirname, 'public', asset[0])));
      }
      const r = route[req.method + ' ' + url.pathname];
      if (!r) throw new HttpErr(404, 'غير موجود', 'NOT_FOUND');
      let a = null;
      if (!open_.has(url.pathname)) {
        const t = readToken((req.headers.authorization || '').replace(/^Bearer /, ''));
        // الدفعة 4 PR 4.8 (ملاحظة مراجعة 4.4): makeToken يضع st دائماً، فرمز بلا st لا يُقبل في مسار الخادم (لا قراءة عابرة بالمعرّف)
        a = await users.resolveSession(db, t && typeof t.st === 'string' && t.st ? t : null); // يرمي Reject('AUTH') إن لم يوجد مستخدم نشط
        users.assertRole(r.roles, a.role); // يرمي Reject('FORBIDDEN') إن لم يكن الدور مسموحاً
      }
      // الدفعة 4 PR 4.4 ((س1)): بقية الطلب المصادَق (فحص الاشتراك والمعالج) في سياق متجر المستخدم
      const rest = async () => {
        if (a) {
          const gr = await billing.guardRoute(db, a.store_id, req.method, url.pathname);
          if (gr) throw new HttpErr(gr.status, gr.message, gr.code);
        }
        let body = {};
        if (req.method === 'POST') {
          let raw = ''; for await (const c of req) { raw += c; if (raw.length > (url.pathname === '/payments/orders/submit' ? 3.2e6 : 2e6)) throw new HttpErr(413, 'الطلب كبير', 'TOO_BIG'); }
          try { body = raw ? JSON.parse(raw) : {}; } catch { throw new HttpErr(400, 'JSON غير صالح', 'INVALID'); }
        }
        send(200, await r.fn(Object.fromEntries(url.searchParams), body, a, { ip: clientIp(req) }));
      };
      await (a ? withStore(a.store_id, rest) : rest());
    } catch (err) {
      // رموز Reject من users.js تُحوَّل هنا إلى الحالة نفسها التي كانت تُرسل قبل النقل
      const e = err instanceof users.Reject ? new HttpErr(REJECT_STATUS[err.code] || 500, err.message, err.code) : err;
      if (e instanceof HttpErr) return send(e.s, { error: e.code, message: e.message });
      if (e instanceof billing.BillingError) return send(e.status, { error: e.code, message: e.message, details: e.details });
      console.error(e); send(500, { error: 'SERVER', message: 'خطأ داخلي' });
    }
  };
}

if (require.main === module) {
  (async () => {
    if (!process.env.JWT_SECRET && !process.env.DATA_KEY) process.env.JWT_SECRET = loadSecret(path.join(path.dirname(path.resolve(process.env.DB_FILE || './dhahab.db')), '.dhahab-secret'));
    const db = await open(process.env.DB_FILE || './dhahab.db'), port = process.env.PORT || 8787;
    const bdir = process.env.BACKUP_DIR || './backups', bk = async () => { try { await backup(db, bdir); } catch (e) { console.error('[نسخ احتياطي] فشل:', e.message); } }; // backup غير متزامنة (M1.2b-3a PR 8)
    const mirror = process.env.BACKUP_MIRROR_DIR, adir = process.env.ARCHIVE_DIR || './archives';
    const bk2 = async () => { await bk(); try { const f = await backup(db, bdir); if (mirror) { fs.mkdirSync(mirror, { recursive: true }); fs.copyFileSync(f, path.join(mirror, path.basename(f))); } await routes.archiveMonths(db, adir); } catch (e) { console.error('[أرشفة] فشل:', e.message); } };
    await bk2(); setInterval(() => bk2().catch((e) => console.error('[أرشفة] فشل:', e.message)), 6 * 3600e3).unref(); // archiveMonths غير متزامنة (M1.2b-3a PR 7b): الأولى تُنتظر قبل الاستماع كما كانت، والمؤقّت بـ .catch
    const tk = () => billing.tick(db).then(() => payments.expireOrders(db)).catch((e) => console.error('[اشتراكات] tick:', e.message)); // تسجيل انتقالات حالة الاشتراك
    tk(); setInterval(tk, 10 * 60e3).unref();
    const ps = () => pricesMod.syncAll(db).catch((e) => console.error('[أسعار] فشل:', e.message)); // جلب أسعار IQWealth للمتاجر المفعَّلة (يحترم الفاصل والحد اليومي)
    setTimeout(ps, 5000).unref(); setInterval(ps, 5 * 60e3).unref();
    http.createServer(createApp(db)).listen(port, () => console.log('ذَهَب API → http://localhost:' + port));
  })().catch((e) => { console.error(e); process.exit(1); });
}
module.exports = { createApp, backup, totp, verifyTotp, b32enc, loadSecret };
