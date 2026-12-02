'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { open } = require('./db');
const { applyOp, audit, verifyAudit, itemOut, itemFull } = require('./ops');
const { CARATS } = require('./engine');
const routes = require('./routes');
const billing = require('./billing');
const legal = require('./legal');
const payments = require('./payments');
const pricesMod = require('./prices');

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
// ===== التحقق الثنائي (TOTP — RFC 6238) متوافق مع Google/Microsoft Authenticator =====
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32enc = (buf) => { let bits = 0, val = 0, out = ''; for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) out += B32[(val << (5 - bits)) & 31]; return out; };
const b32dec = (s) => { let bits = 0, val = 0; const out = []; for (const c of String(s).replace(/=+$/, '').toUpperCase()) { const i = B32.indexOf(c); if (i < 0) continue; val = (val << 5) | i; bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
function totp(secret, t = Date.now()) {
  const ctr = Buffer.alloc(8); ctr.writeBigUInt64BE(BigInt(Math.floor(t / 30000)));
  const h = crypto.createHmac('sha1', b32dec(secret)).update(ctr).digest(), o = h[19] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}
const verifyTotp = (secret, code, t = Date.now()) => /^\d{6}$/.test(String(code).trim()) && [-1, 0, 1].some((d) => totp(secret, t + d * 30000) === String(code).trim());
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
function mkUser(db, store, name, role, pw, extra = {}) { // pw=null لحساب Google بلا كلمة مرور (يمكن تعيينها لاحقاً)
  const salt = crypto.randomBytes(16).toString('hex'), id = crypto.randomUUID();
  db.prepare('INSERT INTO users(id,store_id,name,role,salt,hash,email,google_sub,has_pw) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(id, store, name, role, salt, hashPw(pw === null ? crypto.randomBytes(24).toString('hex') : pw, salt), extra.email || null, extra.google_sub || null, pw === null ? 0 : 1);
  return { id, name, role };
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
function backup(db, dir, keep = 14) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'dhahab-' + new Date().toISOString().slice(0, 10) + '.db');
  if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs > 6 * 3600e3) fs.unlinkSync(f);
  if (!fs.existsSync(f)) db.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`);
  const all = fs.readdirSync(dir).filter((x) => /^dhahab-\d{4}-\d{2}-\d{2}\.db$/.test(x)).sort();
  for (const x of all.slice(0, Math.max(0, all.length - keep))) fs.unlinkSync(path.join(dir, x));
  return f;
}

class HttpErr extends Error { constructor(s, m, code) { super(m); this.s = s; this.code = code; } }
const need = (c, m) => { if (!c) throw new HttpErr(400, m, 'INVALID'); };
const dayRange = (d) => { const a = new Date(d || Date.now()); a.setHours(0, 0, 0, 0); return [a.getTime(), a.getTime() + 864e5]; };

function createApp(db, opts = {}) {
  const archiveDir = opts.archiveDir || process.env.ARCHIVE_DIR || './archives';
  const fails = new Map(); // حماية بسيطة من تخمين كلمات المرور
  const route = {};
  const R = (m, p, fn, roles) => (route[m + ' ' + p] = { fn, roles });

  const google = require('./google');
  const normName = (x) => String(x || '').trim().replace(/\s+/g, ' ');
  const nameTaken = (n) => !!db.prepare('SELECT 1 FROM stores WHERE lower(name)=lower(?)').get(n);
  const pwOk = (u, pw) => crypto.timingSafeEqual(Buffer.from(hashPw(String(pw || ''), u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
  const issue = (u, storeName) => ({ token: makeToken(u), user: { name: u.name, role: u.role }, store_id: u.store_id, store_name: storeName });
  const createStore = (storeName, ownerName, pw, extra = {}) => {
    const sid = crypto.randomUUID();
    db.transaction(() => {
      db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)').run(sid, storeName, Date.now());
      mkUser(db, sid, ownerName, 'owner', pw, extra);
      billing.startTrial(db, sid, { actor: ownerName }); // 14 يوماً بميزات كاملة
      const w = db.prepare('INSERT INTO wages(store_id,origin,k,fee) VALUES(?,?,?,0)'), og = db.prepare('INSERT INTO origins(store_id,name,active) VALUES(?,?,1)');
      for (const o of ['عراقي محلي', 'إماراتي', 'تركي', 'إيطالي', 'هندي']) { og.run(sid, o); for (const k of CARATS) w.run(sid, o, k); }
      db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('main',?,'الفرع الرئيسي',1)").run(sid);
      audit(db, sid, ownerName, 'نظام', 'إنشاء المتجر');
    })();
    return sid;
  };
  const gclient = () => (opts.googleClientId !== undefined ? opts.googleClientId : process.env.GOOGLE_CLIENT_ID || '');
  const gverify = async (cred) => {
    if (!gclient()) throw new HttpErr(503, 'تسجيل Google غير مُفعَّل على الخادم (اضبط GOOGLE_CLIENT_ID)', 'GOOGLE_OFF');
    try { return await google.verifyIdToken(cred, { clientId: gclient(), fetchImpl: opts.googleFetch || fetch }); }
    catch (e) { throw new HttpErr(401, 'تعذّر التحقق من حساب Google: ' + e.message, 'GOOGLE'); }
  };

  const legalRequired = (body) => { // الموافقة على الشروط والخصوصية عند التسجيل إن كانت منشورة
    const docs = legal.signupDocs(db);
    if (docs.length && body.accept_legal !== true) throw new HttpErr(400, 'يجب الموافقة على ' + docs.map((d) => legal.KIND_LABEL[d.kind]).join(' و'), 'LEGAL_REQUIRED');
    return docs;
  };
  const recordLegal = (sid, docs) => { if (docs.length) legal.record(db, sid, (db.prepare("SELECT id FROM users WHERE store_id=? AND role='owner'").get(sid) || {}).id, docs); };
  R('GET', '/legal/current', (q) => { need(legal.KINDS.includes(q.kind), 'نوع المستند غير صالح'); const d = legal.current(db, q.kind); if (!d) throw new HttpErr(404, 'لا يوجد مستند منشور', 'NOT_FOUND'); return legal.view(db, d); });
  R('GET', '/legal/status', (q, b, a) => ({ pending: legal.pendingFor(db, a.store_id), signup_kinds: legal.SIGNUP_KINDS }));
  R('POST', '/legal/accept', (q, body, a) => {
    const docs = (Array.isArray(body.docs) ? body.docs : []).map((x) => { const d = legal.current(db, String(x && x.kind)); need(d && d.version === Number(x.version), 'إصدار المستند غير حالي — حدّث الصفحة'); return d; });
    need(docs.length, 'لا مستندات للموافقة'); legal.record(db, a.store_id, a.id, docs); audit(db, a.store_id, a.name, 'قانوني', 'موافقة على ' + docs.map((d) => `${legal.KIND_LABEL[d.kind]} v${d.version}`).join('، ')); return { ok: true };
  }, ['owner']);
  const uploadDir = opts.uploadDir || process.env.UPLOAD_DIR || path.join(path.dirname(path.resolve(process.env.DB_FILE || './dhahab.db')), 'uploads');
  // ----- المدفوعات (مالك المحل فقط؛ تعمل حتى في وضع القراءة فقط) -----
  R('GET', '/payments/methods', (q, b, a) => ({ methods: payments.listMethods(db, { reveal: true, onlyActive: true }) }), ['owner']);
  R('GET', '/payments/quote', (q, b, a) => payments.quote(db, a.store_id, { kind: q.kind, plan_id: q.plan_id, period: q.period }), ['owner']);
  R('POST', '/payments/orders', (q, body, a) => ({ order: payments.orderView(db, payments.createOrder(db, a.store_id, a.id, body)) }), ['owner']);
  R('GET', '/payments/orders', (q, b, a) => ({ orders: payments.ordersFor(db, a.store_id) }), ['owner']);
  R('GET', '/payments/order', (q, b, a) => { const o = payments.getOrder(db, String(q.id || '')); if (!o || o.store_id !== a.store_id) throw new HttpErr(404, 'الطلب غير موجود', 'NOT_FOUND'); return { order: payments.orderView(db, o) }; }, ['owner']);
  R('POST', '/payments/orders/cancel', (q, body, a) => ({ order: payments.orderView(db, payments.cancelOrder(db, a.store_id, String(body.id || ''))) }), ['owner']);
  R('POST', '/payments/orders/submit', (q, body, a) => { const r = payments.submitProof(db, a.store_id, a.id, body, { uploadDir }); audit(db, a.store_id, a.name, 'اشتراك', 'تأكيد دفع بانتظار المراجعة'); return { order: payments.orderView(db, r.order) }; }, ['owner']);
  R('GET', '/payments/receipt', (q, b, a) => { const r = payments.receiptFor(db, String(q.no || ''), a.store_id); if (!r) throw new HttpErr(404, 'الإيصال غير موجود', 'NOT_FOUND'); return { receipt: r }; }, ['owner']);
  R('POST', '/refunds', (q, body, a) => { const r = payments.createRefund(db, a.store_id, a.id, body); return { refund: { id: r.id, status: r.status, reason: r.reason, created_at: r.created_at } }; }, ['owner']);
  R('GET', '/refunds', (q, b, a) => ({ refunds: db.prepare('SELECT id,order_id,reason,details,status,decision_reason,refund_amount,refunded_at,created_at FROM refund_requests WHERE store_id=? ORDER BY created_at DESC').all(a.store_id) }), ['owner']);
  R('GET', '/health', () => ({ ok: true, t: Date.now() }));
  R('GET', '/auth/config', () => ({ google_client_id: gclient() || null }));
  R('POST', '/auth/register', (q, body) => {
    const store = normName(body.store_name), name = String(body.name || '').trim(), pw = String(body.password || ''), email = String(body.email || '').trim().toLowerCase();
    need(store.length >= 2 && store.length <= 80, 'اسم المتجر من 2 إلى 80 حرفاً');
    need(name.length >= 2 && name.length <= 60, 'اسم المستخدم من 2 إلى 60 حرفاً');
    need(pw.length >= 8, 'كلمة المرور 8 أحرف على الأقل');
    need(body.password_confirm === undefined || body.password_confirm === pw, 'تأكيد كلمة المرور لا يطابق كلمة المرور');
    need(!email || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email), 'البريد الإلكتروني غير صالح');
    if (nameTaken(store)) throw new HttpErr(409, 'اسم المتجر مستخدم بالفعل — اختر اسماً مختلفاً، أو سجّل الدخول إن كان متجرك', 'NAME_TAKEN');
    const docs = legalRequired(body), sid = createStore(store, name, pw, { email: email || null }); recordLegal(sid, docs);
    return { store_id: sid };
  });
  R('POST', '/auth/login', (q, body) => {
    const ref = normName(body.store_id), name = String(body.name || '').trim(), key = ref.toLowerCase() + '|' + name;
    const f = fails.get(key) || { n: 0, until: 0 };
    if (f.until > Date.now()) throw new HttpErr(429, 'محاولات كثيرة، انتظر قليلاً', 'LOCKED');
    // اسم المتجر قد يتكرر في بيانات قديمة: نطابق كلمة المرور في كل المتاجر المحتملة بدل رفض الدخول
    const cands = [];
    for (const st of db.prepare('SELECT id,name,created_at FROM stores WHERE id=? OR lower(name)=lower(?)').all(ref, ref)) {
      const u = db.prepare('SELECT * FROM users WHERE store_id=? AND name=? AND active=1 AND has_pw=1').get(st.id, name);
      if (u && pwOk(u, body.password)) cands.push({ u, st });
    }
    if (!cands.length) { f.n++; if (f.n >= 5) { f.until = Date.now() + 60e3; f.n = 0; } fails.set(key, f); throw new HttpErr(401, 'بيانات الدخول غير صحيحة — تأكد من اسم المتجر (أو رمزه) واسم المستخدم وكلمة المرور', 'AUTH'); }
    let pick = cands[0];
    if (cands.length > 1) {
      pick = cands.find((c) => c.st.id === String(body.pick || ''));
      if (!pick) return { choose: cands.map((c) => ({ store_id: c.st.id, store_name: c.st.name, created_at: c.st.created_at, role: c.u.role })) };
    }
    const { u, st } = pick;
    if (u.totp_on) {
      if (!body.code) throw new HttpErr(401, 'أدخل رمز التحقق الثنائي من تطبيق المصادقة', 'TOTP_REQUIRED');
      if (!verifyTotp(u.totp_secret, body.code)) { f.n++; if (f.n >= 5) { f.until = Date.now() + 60e3; f.n = 0; } fails.set(key, f); throw new HttpErr(401, 'رمز التحقق غير صحيح', 'AUTH'); }
    }
    fails.delete(key);
    return issue(u, st.name);
  });
  R('POST', '/auth/google/register', async (q, body) => {
    const g = await gverify(body.credential), store = normName(body.store_name);
    need(store.length >= 2 && store.length <= 80, 'اسم المتجر من 2 إلى 80 حرفاً');
    if (nameTaken(store)) throw new HttpErr(409, 'اسم المتجر مستخدم بالفعل — اختر اسماً مختلفاً، أو سجّل الدخول إن كان متجرك', 'NAME_TAKEN');
    const docs = legalRequired(body), owner = (g.name || g.email.split('@')[0]).slice(0, 60), sid = createStore(store, owner, null, { email: g.email, google_sub: g.sub }); recordLegal(sid, docs);
    audit(db, sid, owner, 'مستخدم', 'إنشاء الحساب عبر Google (' + g.email + ')');
    return issue(db.prepare('SELECT * FROM users WHERE store_id=? AND google_sub=?').get(sid, g.sub), store);
  });
  R('POST', '/auth/google/login', async (q, body) => {
    const g = await gverify(body.credential), rows = db.prepare('SELECT u.*, s.name AS sname FROM users u JOIN stores s ON s.id=u.store_id WHERE u.google_sub=? AND u.active=1').all(g.sub);
    if (!rows.length) throw new HttpErr(404, 'لا يوجد حساب مرتبط بهذا الحساب في Google — أنشئ متجراً جديداً بحساب Google، أو اربطه من الإعدادات بعد الدخول', 'NO_ACCOUNT');
    let u = rows[0];
    if (rows.length > 1) { u = rows.find((r) => r.store_id === String(body.store_id || '')); if (!u) return { choose: rows.map((r) => ({ store_id: r.store_id, store_name: r.sname, role: r.role })) }; }
    return issue(u, u.sname);
  });
  R('POST', '/auth/google/link', async (q, body, a) => {
    const g = await gverify(body.credential);
    if (db.prepare('SELECT 1 FROM users WHERE store_id=? AND google_sub=? AND id!=?').get(a.store_id, g.sub, a.id)) throw new HttpErr(409, 'حساب Google هذا مرتبط بمستخدم آخر في المتجر', 'EXISTS');
    db.prepare('UPDATE users SET google_sub=?, email=COALESCE(email,?) WHERE id=?').run(g.sub, g.email, a.id);
    audit(db, a.store_id, a.name, 'مستخدم', 'ربط حساب Google (' + g.email + ')'); return { ok: true, email: g.email };
  });

  R('GET', '/state', (q, b, a) => {
    const s = a.store_id, priv = a.role !== 'seller';
    const rowsI = db.prepare("SELECT * FROM items WHERE store_id=? AND status NOT IN('مباع','مُسلَّمة')" + (priv ? '' : ' AND branch_id=?')).all(...(priv ? [s] : [s, a.branch_id]));
    const items = rowsI.map(priv ? itemFull : itemOut);
    const wages = {}; db.prepare('SELECT origin,k,fee FROM wages WHERE store_id=?').all(s).forEach((r) => ((wages[r.origin] ||= {})[r.k] = r.fee));
    const prices = {}, prices_t = {}; let pt = 0;
    for (const k of CARATS) { const r = db.prepare('SELECT price,t FROM price_history WHERE store_id=? AND k=? ORDER BY t DESC,id DESC LIMIT 1').get(s, k); if (r) { prices[k] = r.price; prices_t[k] = r.t; pt = Math.max(pt, r.t); } }
    const cursor = db.prepare('SELECT COALESCE(MAX(cursor),0) c FROM changes WHERE store_id=?').get(s).c;
    const row = db.prepare('SELECT name,stamp_fee,aml_usd,usd_rate,scrap_pct,mithqal_g,currency,dial_code,manager_wa,waste_max_pct,po_tol_pct,lead_days,conc_pct,pos_verify,tpl,price_source,iqw_key,iqw_license,iqw_interval,iqw_status,iqw_pause_until,iqw_override_h,aml_enforce FROM stores WHERE id=?').get(s);
    const { iqw_key, iqw_status, ...rest } = row, st = { ...rest, iqw_has_key: !!iqw_key, iqw_status: JSON.parse(iqw_status || '{}') }; // المفتاح لا يغادر الخادم أبداً
    const origins = db.prepare('SELECT name,active FROM origins WHERE store_id=? ORDER BY rowid').all(s).map((o) => ({ name: o.name, active: !!o.active }));
    const amanat = db.prepare('SELECT item_id,customer,phone,reason,due,cust_id,(signature IS NOT NULL) AS has_sig,t FROM amanat WHERE store_id=? AND returned_at IS NULL ORDER BY due').all(s).map((r) => ({ ...r, has_sig: !!r.has_sig }));
    const customers = db.prepare('SELECT id,name,phone,id_no,notes,active,created_at,(id_image IS NOT NULL) AS has_img' + (a.role === 'owner' ? ',token' : '') + ' FROM customers WHERE store_id=? ORDER BY name').all(s).map((r) => ({ ...r, has_img: !!r.has_img }));
    const branches = db.prepare('SELECT id,name,active FROM branches WHERE store_id=? ORDER BY rowid').all(s).map((r) => ({ ...r, active: !!r.active }));
    const wa = a.role === 'owner' ? db.prepare("SELECT id,t,cust_id,phone,text,kind,ref,status,by FROM wa_queue WHERE store_id=? AND (status IN('pending','opened') OR updated_t>?) ORDER BY t DESC LIMIT 200").all(s, Date.now() - 30 * 864e5) : [];
    const ent = billing.entitlement(db, s);
    return { entitlement: { ...ent, token: billing.signEntitlement(ent) }, store: st, me: { name: a.name, email: a.email || '', google: !!a.google_sub, has_pw: !!a.has_pw }, totp: !!a.totp_on, branch: a.branch_id, role: a.role, branches, origins, amanat, customers, wa, items, wages, prices, prices_at: pt, prices_t, cursor, server_time: Date.now() };
  });

  // الكتابة الوحيدة: دفعة عمليات من طابور Outbox على الجهاز
  R('POST', '/sync/push', (q, body, a) => {
    need(Array.isArray(body.ops) && body.ops.length <= 200, 'ops مطلوبة (حتى 200)');
    const results = body.ops.map((op) => applyOp(db, { store: a.store_id, user: a }, { ...op, device: body.device }));
    return { results, cursor: db.prepare('SELECT COALESCE(MAX(cursor),0) c FROM changes WHERE store_id=?').get(a.store_id).c };
  });
  R('GET', '/subscription/entitlement', (q, b, a) => { const ent = billing.entitlement(db, a.store_id); return { ...ent, token: billing.signEntitlement(ent) }; });
  R('GET', '/sync/pull', (q, b, a) => {
    const rows = db.prepare('SELECT cursor,entity,data FROM changes WHERE store_id=? AND cursor>? ORDER BY cursor LIMIT 500').all(a.store_id, Number(q.since) || 0);
    return { changes: rows.map((r) => ({ cursor: r.cursor, entity: r.entity, data: JSON.parse(r.data) })), cursor: rows.length ? rows[rows.length - 1].cursor : Number(q.since) || 0 };
  });

  R('GET', '/audit', (q, b, a) => {
    const w = ['a.store_id=?'], p = [a.store_id];
    if (q.type) { w.push('a.type=?'); p.push(q.type); }
    if (q.user) { w.push('a.user=?'); p.push(q.user); }
    if (q.from) { w.push('a.t>=?'); p.push(Number(q.from)); }
    if (q.to) { w.push('a.t<?'); p.push(Number(q.to)); }
    const rows = db.prepare(`SELECT a.seq,a.t,a.type,a.user,a.det,(r.seq IS NOT NULL) AS reviewed FROM audit a LEFT JOIN reviews r ON r.store_id=a.store_id AND r.seq=a.seq WHERE ${w.join(' AND ')} ORDER BY a.seq DESC LIMIT ?`).all(...p, Math.min(Number(q.limit) || 100, 500));
    return { rows: rows.map((r) => ({ ...r, reviewed: !!r.reviewed })) };
  }, ['owner', 'accountant']);
  R('GET', '/audit/verify', (q, b, a) => verifyAudit(db, a.store_id), ['owner', 'accountant']);

  R('GET', '/reports/daily', (q, b, a) => {
    const [from, to] = dayRange(q.date), inv = db.prepare('SELECT * FROM invoices WHERE store_id=? AND t>=? AND t<? ORDER BY t').all(a.store_id, from, to);
    const sales = inv.filter((i) => i.type === 'sale'), by = { k: {}, origin: {}, pay: { cash: 0, card: 0 } };
    for (const i of sales) { by.pay[i.pay] += i.total; for (const l of JSON.parse(i.lines)) for (const [key, v] of [['k', l.item.k], ['origin', l.item.origin]]) { const x = (by[key][v] ||= { grams: 0, total: 0 }); x.grams += l.item.w; x.total += l.total; } }
    const sc = inv.filter((i) => i.type === 'scrap');
    return { date: new Date(from).toISOString().slice(0, 10), invoices: sales.length, total: sales.reduce((s, i) => s + i.total, 0), grams: Object.values(by.k).reduce((s, x) => s + x.grams, 0), by_carat: by.k, by_origin: by.origin, by_payment: by.pay, scrap: { count: sc.length, paid: sc.reduce((s, i) => s + i.total, 0) } };
  }, ['owner', 'accountant']);
  R('GET', '/reports/unstamped', (q, b, a) => ({ items: db.prepare("SELECT * FROM items WHERE store_id=? AND stamped=0 AND status NOT IN('مباع','مُسلَّمة')").all(a.store_id).map(itemOut) }), ['owner', 'accountant']);
  R('GET', '/reports/attempts', (q, b, a) => ({ rows: db.prepare("SELECT t,user,det FROM audit WHERE store_id=? AND type='محاولة منع' ORDER BY seq DESC LIMIT 200").all(a.store_id) }), ['owner', 'accountant']);

  R('GET', '/invoices', (q, b, a) => {
    const own = a.role === 'seller', to = Number(q.to) || Date.now() + 1, from = Math.max(Number(q.from) || to - 7 * 864e5, to - (own ? 62 : 366) * 864e5);
    const rows = db.prepare(`SELECT no,type,t,by,lines,total,pay,card_no,customer,cust_id,branch_id,ex_ref FROM invoices WHERE store_id=? AND t>=? AND t<? ${own ? 'AND by=?' : ''} ORDER BY t DESC LIMIT 1000`).all(...[a.store_id, from, to, ...(own ? [a.name] : [])]);
    return { rows: rows.map((r) => ({ ...r, lines: JSON.parse(r.lines).map((l) => (own ? (({ cost, ...x }) => x)(l) : l)), customer: r.customer ? JSON.parse(r.customer) : null })) };
  });
  R('GET', '/prices/history', (q, b, a) => {
    const since = Date.now() - Math.min(Number(q.days) || 30, 365) * 864e5, m = new Map();
    for (const r of db.prepare('SELECT t,k,price,by,source FROM price_history WHERE store_id=? AND t>=? ORDER BY t DESC,id DESC LIMIT 3000').all(a.store_id, since)) {
      const key = r.t + '|' + r.by; if (!m.has(key)) m.set(key, { t: r.t, by: r.by, source: r.source, prices: {} }); m.get(key).prices[r.k] = r.price;
    }
    return { rows: [...m.values()] };
  });
  R('GET', '/conflicts', (q, b, a) => ({ rows: db.prepare("SELECT id,op_id,reason,op,t,status FROM conflicts WHERE store_id=? AND status='open'").all(a.store_id).map((r) => ({ ...r, op: JSON.parse(r.op) })) }), ['owner']);
  R('POST', '/conflicts/resolve', (q, body, a) => {
    const r = db.prepare("UPDATE conflicts SET status='resolved',resolved_by=?,note=? WHERE id=? AND store_id=? AND status='open'").run(a.name, String(body.note || ''), body.id, a.store_id);
    need(r.changes, 'تعارض غير موجود'); audit(db, a.store_id, a.name, 'حل تعارض', `#${body.id} ${body.note || ''}`); return { ok: true };
  }, ['owner']);

  R('GET', '/users', (q, b, a) => ({ users: db.prepare('SELECT id,name,role,active,branch_id,totp_on FROM users WHERE store_id=?').all(a.store_id) }), ['owner']);
  R('POST', '/users', (q, body, a) => {
    need(body.name && ['seller', 'accountant', 'owner'].includes(body.role) && String(body.password || '').length >= 8, 'بيانات المستخدم غير صالحة');
    const br = body.branch_id || 'main'; need(db.prepare('SELECT 1 FROM branches WHERE store_id=? AND id=? AND active=1').get(a.store_id, br), 'فرع غير صالح');
    billing.assertCanAddUser(db, a.store_id);
    try { const u = mkUser(db, a.store_id, body.name, body.role, body.password); db.prepare('UPDATE users SET branch_id=? WHERE id=?').run(br, u.id); audit(db, a.store_id, a.name, 'مستخدم', `إنشاء ${body.name} (${body.role})`); return u; }
    catch (e) { if (/UNIQUE/.test(e.message)) throw new HttpErr(409, 'الاسم مستخدم', 'EXISTS'); throw e; }
  }, ['owner']);

  R('POST', '/users/update', (q, body, a) => {
    const u = db.prepare('SELECT * FROM users WHERE id=? AND store_id=?').get(String(body.id || ''), a.store_id); need(u, 'مستخدم غير موجود');
    if (body.active !== undefined) {
      need(typeof body.active === 'boolean', 'قيمة غير صالحة'); need(body.active || u.id !== a.id, 'لا يمكنك تعطيل حسابك');
      if (body.active && !u.active) billing.assertCanAddUser(db, a.store_id);
      db.prepare('UPDATE users SET active=? WHERE id=?').run(body.active ? 1 : 0, u.id); audit(db, a.store_id, a.name, 'مستخدم', `${body.active ? 'تفعيل' : 'تعطيل'} ${u.name}`);
    }
    if (body.totp_reset === true) { db.prepare('UPDATE users SET totp_on=0,totp_secret=NULL WHERE id=?').run(u.id); audit(db, a.store_id, a.name, 'مستخدم', `إعادة ضبط التحقق الثنائي لـ ${u.name}`); }
    if (body.password !== undefined) {
      need(String(body.password).length >= 8, 'كلمة المرور 8 أحرف على الأقل');
      const salt = crypto.randomBytes(16).toString('hex'); db.prepare('UPDATE users SET salt=?,hash=? WHERE id=?').run(salt, hashPw(String(body.password), salt), u.id);
      audit(db, a.store_id, a.name, 'مستخدم', `إعادة تعيين كلمة مرور ${u.name}`);
    }
    return { ok: true };
  }, ['owner']);
  R('POST', '/auth/totp/setup', (q, body, a) => {
    // إن كان التحقق الثنائي مفعّلاً فإعادة الإعداد تُلغي عامل التحقق الحالي، فتُشترط إعادة التحقق برمز صالح حالي
    const cur = db.prepare('SELECT totp_on,totp_secret FROM users WHERE id=?').get(a.id);
    if (cur && cur.totp_on) {
      if (!body.code) throw new HttpErr(401, 'أدخل رمز التحقق الثنائي الحالي لإعادة الإعداد', 'TOTP_REQUIRED');
      const key = 'totp|' + a.id, f = fails.get(key) || { n: 0, until: 0 };
      if (f.until > Date.now()) throw new HttpErr(429, 'محاولات كثيرة، انتظر قليلاً', 'LOCKED');
      if (!verifyTotp(cur.totp_secret, body.code)) { f.n++; if (f.n >= 5) { f.until = Date.now() + 60e3; f.n = 0; } fails.set(key, f); throw new HttpErr(401, 'رمز التحقق غير صحيح', 'AUTH'); }
      fails.delete(key);
    }
    const secret = b32enc(crypto.randomBytes(20)); db.prepare('UPDATE users SET totp_secret=?,totp_on=0 WHERE id=?').run(secret, a.id);
    return { secret, uri: `otpauth://totp/Dhahab:${encodeURIComponent(a.name)}?secret=${secret}&issuer=Dhahab` };
  });
  R('POST', '/auth/totp/enable', (q, body, a) => {
    const u = db.prepare('SELECT totp_secret FROM users WHERE id=?').get(a.id); need(u.totp_secret, 'ابدأ الإعداد أولاً');
    if (!verifyTotp(u.totp_secret, body.code)) throw new HttpErr(400, 'الرمز غير صحيح — تأكد من وقت جهازك', 'INVALID');
    db.prepare('UPDATE users SET totp_on=1 WHERE id=?').run(a.id); audit(db, a.store_id, a.name, 'مستخدم', 'تفعيل التحقق الثنائي'); return { ok: true };
  });
  R('POST', '/auth/totp/disable', (q, body, a) => {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(a.id);
    if (!crypto.timingSafeEqual(Buffer.from(hashPw(String(body.password || ''), u.salt), 'hex'), Buffer.from(u.hash, 'hex'))) throw new HttpErr(401, 'كلمة المرور غير صحيحة', 'AUTH');
    db.prepare('UPDATE users SET totp_on=0,totp_secret=NULL WHERE id=?').run(a.id); audit(db, a.store_id, a.name, 'مستخدم', 'إيقاف التحقق الثنائي'); return { ok: true };
  });
  R('POST', '/auth/password', (q, body, a) => {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(a.id), k = 'pw|' + a.id, f = fails.get(k) || { n: 0, until: 0 };
    if (f.until > Date.now()) throw new HttpErr(429, 'محاولات كثيرة، انتظر قليلاً', 'LOCKED');
    if (u.has_pw && !crypto.timingSafeEqual(Buffer.from(hashPw(String(body.old || ''), u.salt), 'hex'), Buffer.from(u.hash, 'hex'))) {
      f.n++; if (f.n >= 5) { f.until = Date.now() + 60e3; f.n = 0; } fails.set(k, f); throw new HttpErr(401, 'كلمة المرور الحالية غير صحيحة', 'AUTH');
    }
    need(String(body.new || '').length >= 8, 'كلمة المرور الجديدة 8 أحرف على الأقل');
    const salt = crypto.randomBytes(16).toString('hex'); db.prepare('UPDATE users SET salt=?,hash=?,has_pw=1 WHERE id=?').run(salt, hashPw(String(body.new), salt), a.id);
    audit(db, a.store_id, a.name, 'مستخدم', 'تغيير كلمة المرور'); return { ok: true };
  });

  routes.register(R, { db, need, HttpErr, archiveDir });
  const pub = routes.publicHandler(db), adm = require('./admin').handler(db, { uploadDir });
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
        a = t && db.prepare('SELECT id,store_id,name,role,branch_id,totp_on,email,google_sub,has_pw FROM users WHERE id=? AND active=1').get(t.sub);
        if (!a) throw new HttpErr(401, 'غير مصرّح', 'AUTH');
        if (r.roles && !r.roles.includes(a.role)) throw new HttpErr(403, 'لا تملك الصلاحية', 'FORBIDDEN');
        const gr = billing.guardRoute(db, a.store_id, req.method, url.pathname);
        if (gr) throw new HttpErr(gr.status, gr.message, gr.code);
      }
      let body = {};
      if (req.method === 'POST') {
        let raw = ''; for await (const c of req) { raw += c; if (raw.length > (url.pathname === '/payments/orders/submit' ? 3.2e6 : 2e6)) throw new HttpErr(413, 'الطلب كبير', 'TOO_BIG'); }
        try { body = raw ? JSON.parse(raw) : {}; } catch { throw new HttpErr(400, 'JSON غير صالح', 'INVALID'); }
      }
      send(200, await r.fn(Object.fromEntries(url.searchParams), body, a));
    } catch (e) {
      if (e instanceof HttpErr) return send(e.s, { error: e.code, message: e.message });
      if (e instanceof billing.BillingError) return send(e.status, { error: e.code, message: e.message, details: e.details });
      console.error(e); send(500, { error: 'SERVER', message: 'خطأ داخلي' });
    }
  };
}

if (require.main === module) {
  if (!process.env.JWT_SECRET && !process.env.DATA_KEY) process.env.JWT_SECRET = loadSecret(path.join(path.dirname(path.resolve(process.env.DB_FILE || './dhahab.db')), '.dhahab-secret'));
  const db = open(process.env.DB_FILE || './dhahab.db'), port = process.env.PORT || 8787;
  const bdir = process.env.BACKUP_DIR || './backups', bk = () => { try { backup(db, bdir); } catch (e) { console.error('[نسخ احتياطي] فشل:', e.message); } };
  const mirror = process.env.BACKUP_MIRROR_DIR, adir = process.env.ARCHIVE_DIR || './archives';
  const bk2 = () => { bk(); try { const f = backup(db, bdir); if (mirror) { fs.mkdirSync(mirror, { recursive: true }); fs.copyFileSync(f, path.join(mirror, path.basename(f))); } routes.archiveMonths(db, adir); } catch (e) { console.error('[أرشفة] فشل:', e.message); } };
  bk2(); setInterval(bk2, 6 * 3600e3).unref();
  const tk = () => { try { billing.tick(db); payments.expireOrders(db); } catch (e) { console.error('[اشتراكات] tick:', e.message); } }; // تسجيل انتقالات حالة الاشتراك
  tk(); setInterval(tk, 10 * 60e3).unref();
  const ps = () => pricesMod.syncAll(db).catch((e) => console.error('[أسعار] فشل:', e.message)); // جلب أسعار IQWealth للمتاجر المفعَّلة (يحترم الفاصل والحد اليومي)
  setTimeout(ps, 5000).unref(); setInterval(ps, 5 * 60e3).unref();
  http.createServer(createApp(db)).listen(port, () => console.log('ذَهَب API → http://localhost:' + port));
}
module.exports = { createApp, backup, totp, verifyTotp, b32enc, loadSecret };
