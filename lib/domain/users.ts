// منطق المستخدمين والمصادقة بلا HTTP: دوال متزامنة تستقبل db ومدخلاتها صراحةً،
// وتُرجع نتائج عادية أو ترمي Reject برمز ورسالة ثابتين. لا تلمس req/res ولا الحالة الرقمية لـ HTTP؛
// server.js هو الذي يحوّل Reject إلى الاستجابة نفسها التي كانت تُرسل قبل النقل.
// M1.5.2 (docs/migration-plan.md, M1.5): نُقل من users.js بلا تغيير منطق ولا حذف سطر. users.js غلاف من سطر للاختبارات، والإنتاج
// (server.js) يستورد هذا الملف. سطور الاستيراد في مواضعها، والأنواع تصف ولا تغيّر.
import crypto from 'node:crypto';

class Reject extends Error {
  declare code: any;
  constructor(code?: any, message?: any) { super(message); this.code = code; carry(this, message); } // L.11: رمز الرسالة
}
const need = (c?: any, m?: any) => { if (!c) throw new Reject('INVALID', m); };

// M1.5.3: hashPw وpasswordMatches نُقلتا إلى lib/auth/password.ts، وB32 وb32enc وb32dec وtotp وverifyTotp إلى lib/auth/totp.ts
// (نقلاً لا حذفاً)، ويستوردها هذا الملف ويعيد تصديرها بالأسماء نفسها
<<<<<<< HEAD
import { hashPw, passwordMatches, newSalt, needsRehash, strongHashing, STRONG } from '../auth/password.ts';
import { guardKeys, isLocked, recordFail, clearPair, acctKey } from '../auth/guard.ts'; // FX.5b: لكل IP ولكل زوج في القاعدة، وFX.5c: ولكل حساب
=======
import { hashPw, passwordMatches } from '../auth/password.ts';
import { guardKeys, isLocked, recordFail, clearPair, acctKey, revokeSession, isRevoked } from '../auth/guard.ts'; // FX.5b: لكل IP ولكل زوج في القاعدة، وFX.5c: ولكل حساب
>>>>>>> origin/main
import { needed as turnstileNeeded } from '../auth/turnstile.ts'; // ENG-M9
import { b32enc, b32dec, totp, verifyTotp, isSealed, sealSeed, seedOk, seedStep } from '../auth/totp.ts'; // FX.7: seedOk وsealSeed للبذرة المشفَّرة
import { sessionLive, SESSION_MS } from '../auth/token.ts'; // FX.6: إصدار الجلسة

// ===== قفل الدخول =====
// الـ Map (fails) يبقى في createApp ويُمرَّر إلى الدوال لعدّادَي التحقق الثنائي وكلمة المرور (5 محاولات ثم 60 ثانية)؛ وعدّاد الدخول لكل حساب في القاعدة منذ FX.5c
const assertNotLocked = (f?: any) => { if (f.until > Date.now()) throw new Reject('LOCKED', srv('auth.locked')); };
const failLock = (fails?: any, key?: any, f?: any) => { f.n++; if (f.n >= 5) { f.until = Date.now() + 60e3; f.n = 0; } fails.set(key, f); };

// ===== إنشاء المستخدمين والمتاجر =====
import * as billing from './billing.ts';
import * as legal from './legal.ts';
import { audit } from './ops.ts';
import { CARATS } from './engine.ts';
import { clientOf } from '../db/client-of.ts';
import { withStoreTx, lockStore } from '../db/store-lock.ts';
import { withStore } from '../db/store-context.ts';
import { cross, sqliteOnlyCross } from '../db/cross-store.ts';
import { pageOf } from './cursor.ts';
import { carry, srv } from '../i18n/srv.ts';

const normName = (x?: any) => String(x || '').trim().replace(/\s+/g, ' ');
// حد التسجيل الأعلى (60 حرفاً بعد قصّ الفراغين) في إضافة المستخدم وتغيير اسمه أيضاً، وكانا بلا حد، بنص التسجيل نفسه.
// والحد الأدنى 2 للتسجيل وحده: اسم من حرف واحد مقبول لمستخدم يضيفه المالك منذ البداية، وتعتمد عليه فحوص من الـ 412 (test7.js)
const NAME_LEN = srv('auth.user_name_len'); // L.11: رسائل هذا الملف في lib/i18n/srv-ar.ts
const nameMaxOk = (x?: any) => String(x || '').trim().length <= 60;
// الدفعة 4 PR 4.8 ((س4)): المسارات التي تجد المتجر أولاً عابرة للمتاجر: دالة DEFINER على PostgreSQL، والعبارة نفسها على SQLite
const nameTaken = async (db?: any, n?: any) => !!(await cross(clientOf(db), 'one', 'dhahab_store_name_taken', [n], 'SELECT 1 FROM stores WHERE lower(name)=lower(?)', [n]));

async function mkUser(db?: any, store?: any, name?: any, role?: any, pw?: any, extra: any = {}, tx?: any) { // pw=null لحساب Google بلا كلمة مرور (يمكن تعيينها لاحقاً)
  const salt = newSalt(), id = crypto.randomUUID(); // L5: الكلفة مع الملح
  await (tx || clientOf(db)).run('INSERT INTO users(id,store_id,name,role,salt,hash,email,google_sub,has_pw) VALUES(?,?,?,?,?,?,?,?,?)',
    [id, store, name, role, salt, await hashPw(pw === null ? crypto.randomBytes(24).toString('hex') : pw, salt), extra.email || null, extra.google_sub || null, pw === null ? 0 : 1]);
  return { id, name, role };
}
async function createStore(db?: any, storeName?: any, ownerName?: any, pw?: any, extra: any = {}) {
  const sid = crypto.randomUUID();
  // الدفعة 4 PR 4.4 ((س1)): المعاملة كلها في سياق المتجر الجديد، فإدراج صفه أول عبارة بسياقه
  await withStore(sid, () => clientOf(db).tx(async (t0?: any) => {
    await t0.run('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)', [sid, storeName, Date.now()]);
    // 3b PR 12: قفل صف المتجر الجديد بعد إدراجه (لا ينتظر شيئاً: الصف غير مرئي لغير هذه المعاملة)، فتمرّ t المقفلة إلى billing
    // التي ترفض الآن أي tx غير مقفلة على المتجر نفسه؛ ويبقى createStore في L8-ج لأن القفل ليس أول عبارة فيها
    const { tx: t } = await lockStore(t0, sid);
    await mkUser(db, sid, ownerName, 'owner', pw, extra, t);
    await billing.startTrial(db, sid, { actor: ownerName, tx: t }); // 14 يوماً بميزات كاملة
    for (const o of ['عراقي محلي', 'إماراتي', 'تركي', 'إيطالي', 'هندي']) { await t.run('INSERT INTO origins(store_id,name,active) VALUES(?,?,1)', [sid, o]); for (const k of CARATS) await t.run('INSERT INTO wages(store_id,origin,k,fee) VALUES(?,?,?,0)', [sid, o, k]); }
    await t.run("INSERT INTO branches(id,store_id,name,active) VALUES('main',?,'الفرع الرئيسي',1)", [sid]);
    await audit(db, sid, ownerName, 'نظام', 'إنشاء المتجر', undefined, t); // داخل معاملة createStore: عميلها t
  }));
  return sid;
}
const legalRequired = async (db?: any, body?: any) => { // الموافقة على الشروط والخصوصية عند التسجيل إن كانت منشورة
  const docs = await legal.signupDocs(db);
  if (docs.length && body.accept_legal !== true) throw new Reject('LEGAL_REQUIRED', srv('auth.legal_required', { docs: docs.map((d?: any) => legal.KIND_LABEL[d.kind]).join(' و') }));
  return docs;
};
// M1.2b-3b PR 7 (القرار 23، L2): كل عملية حساب معاملة واحدة يقفل أولها صف المتجر، فيها الفحص والكتابة والتدقيق. createStore وحده مستثنى
// (L8-ج: صف المتجر الجديد غير مرئي لغيره قبل التثبيت)؛ وما بعده (قبول الشروط وتدقيق Google) معاملة مقفلة.
// ip (موافقة المالك الصريحة 2026-12-23): عنوان IP الطلب يُحفظ مع كل موافقة على الشروط؛ يمرّره server.js، وبلا مستدعٍ يمرّره يبقى null
const recordLegal = async (db?: any, sid?: any, docs?: any, t?: any, ip: any = null) => { if (docs.length) await legal.record(db, sid, ((await t.one("SELECT id FROM users WHERE store_id=? AND role='owner'", [sid])) || {}).id, docs, ip, Date.now(), t); };

// تسجيل متجر جديد بكلمة مرور (المالك)
async function register(db?: any, body?: any, ip: any = null) {
  const store = normName(body.store_name), name = String(body.name || '').trim(), pw = String(body.password || ''), email = String(body.email || '').trim().toLowerCase();
  need(store.length >= 2 && store.length <= 80, srv('auth.store_name_len'));
  need(name.length >= 2 && name.length <= 60, NAME_LEN);
  need(pw.length >= 8, srv('auth.password_len'));
  need(body.password_confirm === undefined || body.password_confirm === pw, srv('auth.password_confirm'));
  need(!email || (email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)), srv('auth.email_invalid')); // M7: الطول أولاً (254، حد RFC 5321)، فالتعبير تربيعي على نص طويل
  if (await nameTaken(db, store)) throw new Reject('NAME_TAKEN', srv('auth.store_name_taken'));
  const docs = await legalRequired(db, body), sid = await createStore(db, store, name, pw, { email: email || null });
  if (docs.length) await withStoreTx(db, sid, null, (t?: any) => recordLegal(db, sid, docs, t, ip));
  return { store_id: sid };
}

// L1 (eng review 2027-01-01): a fixed dummy account (not a secret). When no account of that name exists, scrypt still runs once
// against it, so the time of a failed sign-in no longer tells whether the name exists (it was 1.7 ms against 34 ms). Its hash
// is computed once, on first use.
const DUMMY_SALT = '8f1c2a0e5b7d4936a1e0c4f2d9b6a873';
let dummyUser: Promise<{ salt: string; hash: string }> | null = null;
// L5: بكلفة الملح الجديد حين تكون مفعّلة، فاسم غير موجود يأخذ وقت حساب جديد (L1)
const dummy = () => (dummyUser ??= (async () => { const salt = (strongHashing() ? STRONG : '') + DUMMY_SALT; return { salt, hash: await hashPw('dummy-store-password', salt) }; })());
// L7: no real store or user name is longer than this (80 and 60 at sign-up), so a longer one fails at once, before any
// login_guard row is written with its key (keys were up to 64 KB long).
const LOGIN_MAX = 100;

// صفوف users تُقرأ بأعمدة مسمّاة لا بـ *: جدول PostgreSQL فيه عمود seq (بديل rowid) لا يوجد في SQLite (M1.2b، PR F)
// دخول بالاسم وكلمة المرور (وبالتحقق الثنائي إن كان مفعّلاً). تُرجع { choose } أو { user, storeName }
async function login(db?: any, _fails?: any, body?: any, ip?: any, captcha: { on: boolean; verify: (token: unknown) => Promise<boolean> } | undefined = undefined) { // ENG-M9: captcha من المسار حين يكون Turnstile مفعّلاً // _fails: لم يعد يُقرأ منذ FX.5c (العدّاد في القاعدة)، ويبقى في التوقيع لمستدعيه
  // ip: عنوان الطلب (FX.5b)، وبلا عنوان لا عدّاد للعنوان ولا للزوج
  const ref = normName(body.store_id), name = String(body.name || '').trim(), key = ref.toLowerCase() + '|' + name;
  if (ref.length > LOGIN_MAX || name.length > LOGIN_MAX) throw new Reject('AUTH', srv('auth.login_failed')); // L7: no such account can exist, so the time tells nothing
  const gk = [acctKey(key), ...guardKeys(ip, key)]; // FX.5c: عدّاد الحساب في القاعدة (كان في الـ Map)، ومعه العنوان والزوج (FX.5b)
  if (await isLocked(db, gk, Date.now())) throw new Reject('LOCKED', srv('auth.locked')); // قبل كلفة scrypt
  // ENG-M9: بعد محاولات فاشلة لهذا الحساب يُطلب رمز Turnstile قبل مطابقة كلمة المرور، ورمز مرفوض محاولة فاشلة كغيرها
  if (captcha && captcha.on && await turnstileNeeded(db, gk)) {
    if (!body.captcha) throw new Reject('CAPTCHA_REQUIRED', srv('auth.captcha_required'));
    if (!(await captcha.verify(body.captcha))) { await recordFail(db, gk, Date.now()); throw new Reject('CAPTCHA_INVALID', srv('auth.captcha_invalid')); }
  }
  // اسم المتجر قد يتكرر في بيانات قديمة: نطابق كلمة المرور في كل المتاجر المحتملة بدل رفض الدخول
  // FX.5c: العدّ زيادة ذرّية في القاعدة (recordFail)، فلا تضيع زيادة بين محاولتين متوازيتين، ويُفحص القفل ثانيةً بعد المطابقة
  const rows = [];
  for (const st of await cross(clientOf(db), 'all', 'dhahab_login_stores', [ref], 'SELECT id,name,created_at FROM stores WHERE id=? OR lower(name)=lower(?) ORDER BY created_at, id', [ref, ref]) as any[]) {
    rows.push({ st, u: await withStore(st.id, () => clientOf(db).one('SELECT id,store_id,name,role,salt,hash,active,branch_id,totp_secret,totp_on,email,google_sub,has_pw FROM users WHERE store_id=? AND name=? AND active=1 AND has_pw=1', [st.id, name])) }); // 4.4: قراءة مستخدم المتجر المرشّح في سياقه
  }
  const cands = []; // FX.5a: المطابقة (scrypt غير المتزامن) مع القراءات قبل المقطع المتزامن، فيبقى المقطع بلا await
  for (const { st, u } of rows) if (u && await passwordMatches(u, body.password)) cands.push({ u, st });
  if (!rows.some((x) => x.u)) await passwordMatches(await dummy(), body.password); // L1: the same work when the name is unknown
  if (await isLocked(db, gk, Date.now())) throw new Reject('LOCKED', srv('auth.locked')); // قفل وضعته محاولة متوازية أثناء المطابقة
  if (!cands.length) { await recordFail(db, gk, Date.now()); throw new Reject('AUTH', srv('auth.login_failed')); }
  let pick: any = cands[0];
  if (cands.length > 1) {
    pick = cands.find((c?: any) => c.st.id === String(body.pick || ''));
    if (!pick) return { choose: cands.map((c?: any) => ({ store_id: c.st.id, store_name: c.st.name, created_at: c.st.created_at, role: c.u.role })) };
  }
  const { u, st } = pick;
  if (u.totp_on) {
    if (!body.code) throw new Reject('TOTP_REQUIRED', srv('auth.totp_required'));
    if (!(await claimStep(db, u, body.code))) { await recordFail(db, gk, Date.now()); throw new Reject('AUTH', srv('auth.totp_wrong')); } // L4: once
  }
  await clearPair(db, gk); // يمحو عدّاد الحساب والزوج
  await stampLogin(db, u, Date.now(), needsRehash(u.salt) ? String(body.password) : undefined);
  return { user: u, storeName: st.name };
}
// P5-S2.3: وقت آخر دخول ناجح، تحت قفل المتجر، لدرجة الصحة («آخر دخول» بجانب «آخر نشاط»، قرار المنسّق التقني بتفويض المالك العام)
// FX.7 (SEC-6): وفي المعاملة نفسها تُعاد كتابة البذرة الصريحة القديمة مشفّرة، بشرط أنها لم تتغيّر منذ قُرئت
// L4: a sign-in's code is good once: its time step must be later than the last one accepted for this user, and is stored in the
// same statement, so two sign-ins with one code (in parallel or within its 90 seconds) let only the first in.
async function claimStep(db?: any, u?: any, code?: any): Promise<boolean> {
  const step = seedStep(u.totp_secret, code);
  if (!step) return false;
  return withStoreTx(db, u.store_id, null, async (t?: any) => Number((await t.run('UPDATE users SET totp_step=? WHERE store_id=? AND id=? AND totp_step<?', [step, u.store_id, u.id, step])).changes) === 1);
}

// L5: وكلمة مرور دخل بها صاحبها بتجزئة قديمة تُحسب بالكلفة الجديدة (scrypt قبل فتح المعاملة)، وتُكتب بشرط أن التجزئة لم تتغيّر منذ قُرئت،
// ولا تُنهى جلسة: كلمة المرور نفسها
async function stampLogin(db?: any, u?: any, now: number = Date.now(), pw: string | undefined = undefined) {
  const re = pw === undefined ? null : await (async () => { const salt = newSalt(); return { salt, hash: await hashPw(pw, salt) }; })();
  await withStoreTx(db, u.store_id, null, async (t?: any) => {
    if (re) await t.run('UPDATE users SET salt=?, hash=? WHERE store_id=? AND id=? AND hash=?', [re.salt, re.hash, u.store_id, u.id, u.hash]);
    await t.run('UPDATE users SET last_login_at=? WHERE store_id=? AND id=?', [now, u.store_id, u.id]);
    if (typeof u.totp_secret === 'string' && u.totp_secret && !isSealed(u.totp_secret))
      await t.run('UPDATE users SET totp_secret=? WHERE store_id=? AND id=? AND totp_secret=?', [sealSeed(u.totp_secret), u.store_id, u.id, u.totp_secret]);
  });
}

// Google: تسجيل متجر جديد بعد التحقق من الرمز (التحقق نفسه يبقى في server.js لأنه غير متزامن)
async function googleRegister(db?: any, g?: any, rawStoreName?: any, body?: any, ip: any = null) {
  const store = normName(rawStoreName);
  need(store.length >= 2 && store.length <= 80, srv('auth.store_name_len'));
  if (await nameTaken(db, store)) throw new Reject('NAME_TAKEN', srv('auth.store_name_taken'));
  const docs = await legalRequired(db, body), owner = (g.name || g.email.split('@')[0]).slice(0, 60), sid = await createStore(db, store, owner, null, { email: g.email, google_sub: g.sub });
  await withStoreTx(db, sid, null, async (t?: any) => { await recordLegal(db, sid, docs, t, ip); await audit(db, sid, owner, 'مستخدم', 'إنشاء الحساب عبر Google (' + g.email + ')', undefined, t); });
  const user = await withStore(sid, () => clientOf(db).one('SELECT id,store_id,name,role,salt,hash,active,branch_id,totp_secret,totp_on,email,google_sub,has_pw FROM users WHERE store_id=? AND google_sub=?', [sid, g.sub]));
  await stampLogin(db, user);
  return { user, storeName: store };
}
// Google: دخول بحساب مرتبط. تُرجع { choose } أو { user, storeName }
// H3 (المراجعة الهندسية 2027-01-01): Google لا يتخطّى التحقق الثنائي. للمستخدم المفعّل له يُطلب الرمز كما في الدخول بكلمة المرور
// (TOTP_REQUIRED ثم الرمز مع اعتماد Google نفسه)، والرمز الخاطئ محاولة فاشلة في عدّاد حسابه (وعنوانه إن وُجد)، وخمس تقفله كما في الدخول
async function googleLogin(db?: any, sub?: any, storeRef?: any, code: any = undefined, ip: any = undefined) {
  const rows = await cross(clientOf(db), 'all', 'dhahab_google_users', [sub], 'SELECT u.id,u.store_id,u.name,u.role,u.salt,u.hash,u.active,u.branch_id,u.totp_secret,u.totp_on,u.email,u.google_sub,u.has_pw, s.name AS sname FROM users u JOIN stores s ON s.id=u.store_id WHERE u.google_sub=? AND u.active=1 ORDER BY u.id', [sub]);
  if (!rows.length) throw new Reject('NO_ACCOUNT', srv('auth.google_no_account'));
  let u: any = rows[0];
  if (rows.length > 1) { u = rows.find((r?: any) => r.store_id === storeRef); if (!u) return { choose: rows.map((r?: any) => ({ store_id: r.store_id, store_name: r.sname, role: r.role })) }; }
  if (u.totp_on) {
    const gk = [acctKey('g:' + u.store_id + '|' + u.id), ...guardKeys(ip, 'g:' + u.store_id + '|' + u.id)];
    if (await isLocked(db, gk, Date.now())) throw new Reject('LOCKED', srv('auth.locked'));
    if (!code) throw new Reject('TOTP_REQUIRED', srv('auth.totp_required'));
    if (!(await claimStep(db, u, code))) { await recordFail(db, gk, Date.now()); throw new Reject('AUTH', srv('auth.totp_wrong')); } // L4: once
    await clearPair(db, gk);
  }
  await stampLogin(db, u);
  return { user: u, storeName: u.sname };
}
// Google: ربط حساب Google بالمستخدم الحالي
// H3: الربط يطلب كلمة المرور الحالية (ورمز التحقق الثنائي حين يكون مفعّلاً)، فمن يجد جلسة مفتوحة لا يربط حسابه في Google باباً خلفياً.
// والخطأ في عدّاد الفشل نفسه الذي في الإعداد والإيقاف (totp|<المستخدم>)، وخمس محاولات تقفله دقيقة. وبعد الربط تُنهى جلسات المستخدم الأخرى
// (sess_ver) وتبقى هذه. والتحقق داخل المعاملة المقفلة كما في totpDisable، فقفل المتجر أول عبارة فيها
async function reauth(t?: any, fails?: any, a?: any, body?: any) {
  const u = await t.one('SELECT id,store_id,name,role,salt,hash,active,branch_id,totp_secret,totp_on,email,google_sub,has_pw FROM users WHERE id=?', [a.id]);
  const key = 'totp|' + a.id, f = fails.get(key) || { n: 0, until: 0 };
  assertNotLocked(f);
  if (u.has_pw && !(await passwordMatches(u, body && body.password))) { failLock(fails, key, f); throw new Reject('AUTH', srv('auth.password_wrong')); }
  if (u.totp_on) {
    if (!body || !body.code) throw new Reject('TOTP_REQUIRED', srv('auth.totp_required'));
    if (!seedOk(u.totp_secret, body.code)) { failLock(fails, key, f); throw new Reject('AUTH', srv('auth.totp_wrong')); }
  }
  fails.delete(key);
  return u;
}
async function googleLink(db?: any, a?: any, g?: any, body: any = {}, fails: any = new Map()) {
  // الفحص والتحديث والتدقيق في معاملة واحدة مقفلة (3b PR 7): لا قيد UNIQUE على google_sub، فالقفل وحده يمنع ربطين متوازيين
  await withStoreTx(db, a.store_id, null, async (t?: any) => {
    await reauth(t, fails, a, body);
    if (await t.one('SELECT 1 FROM users WHERE store_id=? AND google_sub=? AND id!=?', [a.store_id, g.sub, a.id])) throw new Reject('EXISTS', srv('auth.google_linked_other'));
    await t.run('UPDATE users SET google_sub=?, email=COALESCE(email,?) WHERE id=?', [g.sub, g.email, a.id]); await bumpSess(t, a.store_id, a.id, a.sid);
    await audit(db, a.store_id, a.name, 'مستخدم', 'ربط حساب Google (' + g.email + ')', undefined, t);
  });
  return { ok: true, email: g.email };
}

// H3: فكّ الربط بكلمة المرور الحالية (ورمز التحقق الثنائي حين يكون مفعّلاً)، بعدّاد الفشل نفسه. لمن له كلمة مرور وحده، وإلا لا يبقى له
// طريق للدخول (الشاشة تخفي الزر عنه). وتُنهى جلسات المستخدم الأخرى، فجلسة فتحها حساب Google المفكوك لا تبقى
async function googleUnlink(db?: any, a?: any, body: any = {}, fails: any = new Map()) {
  await withStoreTx(db, a.store_id, null, async (t?: any) => {
    const u = await t.one('SELECT has_pw FROM users WHERE id=?', [a.id]);
    if (!u || !u.has_pw) throw new Reject('FORBIDDEN', srv('auth.forbidden'));
    await reauth(t, fails, a, body);
    const up = await t.run('UPDATE users SET google_sub=NULL WHERE id=? AND store_id=? AND google_sub IS NOT NULL', [a.id, a.store_id]);
    if (Number(up.changes)) { await bumpSess(t, a.store_id, a.id, a.sid); await audit(db, a.store_id, a.name, String(srv('users.audit_kind')), String(srv('auth.google_unlinked_audit')), undefined, t); }
  });
  return { ok: true };
}

// L2 (المراجعة الهندسية 2027-01-01): الخروج ينهي جلسة هذا الجهاز في الخادم أيضاً، وكان الرمز يبقى صالحاً 12 ساعة بعد الخروج. تُسجَّل الجلسة
// (sid في الرمز) ملغاة حتى آخر عمر أي رمز، وجلسات المستخدم على أجهزته الأخرى كما هي. ورفع إصدار الحساب لكل الجلسات (تغيير كلمة المرور أو
// التحقق الثنائي) كما كان. ورمز قديم بلا sid لا جلسة له تُلغى، فيبقى حتى انتهائه كما كان
async function logout(db?: any, a?: any) {
  if (typeof a.sid === 'string' && a.sid) await revokeSession(db, a.sid, Date.now() + SESSION_MS);
  return { ok: true };
}

// ===== إدارة المستخدمين =====
async function listUsers(db?: any, storeId?: any) {
  return clientOf(db).all('SELECT id,name,role,active,branch_id,totp_on FROM users WHERE store_id=? ORDER BY rowid', [storeId]);
}
// M3.2.6 (ملاحظة المنسّق على M1.6.12): صفحة GET /users، نُقلت من المسار بلا تغيير منطق: 500 في الصفحة بترتيب listUsers نفسه (rowid، وهو
// seq على PostgreSQL)، بعد المؤشّر after (مفكوك ومفحوص في المسار) إن وُجد. وk مفتاح الترتيب وحده، لا يُعاد.
// BM.3: branch (لمدير الفرع) يقصر الصفحة على مستخدمي ذلك الفرع
async function listUsersPage(db?: any, storeId?: any, after?: any, branch?: any) {
  const got = await clientOf(db).all(`SELECT id,name,role,active,branch_id,totp_on,rowid AS k FROM users WHERE store_id=?${branch ? ' AND branch_id=?' : ''}${after ? ' AND rowid>?' : ''} ORDER BY rowid LIMIT 501`, [storeId, ...(branch ? [branch] : []), ...(after ? [after[0]] : [])]);
  const pg = pageOf(got, 500, (r?: any) => [Number(r.k)]);
  return { users: pg.rows.map(({ k, ...u }: any) => u), next: pg.next };
}
// التحقق من بيانات مستخدم جديد؛ تُرجع الفرع. (الالتقاط برمز UNIQUE يبقى في server.js)
// tx (3b PR 7، R3): من معاملة insertUser المقفلة. server.js يستدعيها قبل insertUser كما كان (للرفض المبكر)، وinsertUser يعيدها تحت القفل
// الدفعة 4 PR 4.4 ((س1)): قراءاتها في سياق المتجر storeId (المستدعي بلا tx، كالاختبارات أو قبل insertUser)
// BM.3: actor من يُنشئ (المستدعي بلا actor كالاختبارات يُعامَل كالمالك، كما كان). المالك وحده يُنشئ مديراً، والمدير يُنشئ بائعاً في فرعه وحده
async function validateNewUser(db?: any, storeId?: any, body?: any, tx?: any, actor?: any) {
  need(body.name && ['seller', 'accountant', 'owner', 'manager'].includes(body.role) && String(body.password || '').length >= 8, srv('users.invalid'));
  need(nameMaxOk(body.name), NAME_LEN);
  const mgr = actor && actor.role === 'manager', own = mgr ? actor.branch_id || 'main' : null;
  // BM.5: اسم سابق لمستخدم في المتجر محجوز له، فلا يأخذه مستخدم جديد
  if (await withStore(storeId, () => (tx || clientOf(db)).one('SELECT 1 FROM user_names WHERE store_id=? AND name=?', [storeId, body.name]))) throw new Reject('EXISTS', srv('users.name_was_other'));
  if (mgr && body.role !== 'seller') throw new Reject('FORBIDDEN', srv('users.manager_adds_seller'));
  if (mgr && body.branch_id && body.branch_id !== own) throw new Reject('FORBIDDEN', srv('users.other_branch'));
  return withStore(storeId, async () => {
    const br = mgr ? own : body.branch_id || 'main'; need(await (tx || clientOf(db)).one('SELECT 1 FROM branches WHERE store_id=? AND id=? AND active=1', [storeId, br]), srv('users.branch_invalid'));
    await billing.assertCanAddUser(db, storeId, Date.now(), tx);
    return br;
  });
}
// 3b PR 7: التحقق وحد المستخدمين والإدراج والتدقيق معاملة مقفلة واحدة، فإضافتان متوازيتان عند الحد تعطيان واحدة وLIMIT_USERS
async function insertUser(db?: any, a?: any, body?: any, br?: any) {
  return withStoreTx(db, a.store_id, null, async (t?: any) => {
    await validateNewUser(db, a.store_id, body, t, a);
    const r = await mkUser(db, a.store_id, body.name, body.role, body.password, {}, t); await t.run('UPDATE users SET branch_id=? WHERE id=?', [br, r.id]);
    await audit(db, a.store_id, a.name, 'مستخدم', `إنشاء ${body.name} (${body.role})`, undefined, t); return r;
  });
}
async function updateUser(db?: any, a?: any, body?: any) {
  const u: any = await clientOf(db).one('SELECT id,store_id,name,role,salt,hash,active,branch_id,totp_secret,totp_on,email,google_sub,has_pw FROM users WHERE id=? AND store_id=?', [String(body.id || ''), a.store_id]); need(u, srv('users.not_found'));
  if (a.role === 'manager') { // BM.3: بائعو فرعه وحدهم، ولا يمسّ مديراً آخر ولا محاسباً ولا المالك ولا نفسه
    if ((u.branch_id || 'main') !== (a.branch_id || 'main')) throw new Reject('FORBIDDEN', srv('users.other_branch'));
    if (u.role !== 'seller') throw new Reject('FORBIDDEN', srv('users.manager_own_sellers'));
  }
  // 3b PR 7: كل تغيير من الثلاثة معاملة مقفلة مستقلة فيها الكتابة وتدقيقها، كما كان كل منها يُثبَّت وحده قبله (فلا يتغيّر ما يبقى عند
  // فشل تغيير لاحق). التفعيل يعيد قراءة الحالة ويفحص حد المستخدمين داخل معاملته
  const locked = (fn?: any) => withStoreTx(db, a.store_id, null, fn);
  const bump = (t?: any) => bumpSess(t, a.store_id, u.id, u.id === a.id ? a.sid : null); // FX.6: من يغيّر حسابه بنفسه يبقى جهازه داخلاً
  // BM.5 (موافقة المالك الصريحة 2026-12-29): المالك وحده يغيّر اسم دخول مستخدم في متجره (ونفسه). الاسم السابق محجوز لصاحبه في user_names،
  // والسجلات القديمة تبقى باسمها الأول، والتدقيق قبل التغيير فيقرأ فرع الفاعل باسمه الحالي
  if (body.name !== undefined) {
    if (a.role !== 'owner') throw new Reject('FORBIDDEN', srv('users.rename_owner_only'));
    const name = typeof body.name === 'string' ? body.name.trim() : ''; need(name, srv('users.invalid')); need(nameMaxOk(name), NAME_LEN);
    if (name === u.name) throw new Reject('INVALID', srv('users.name_same'));
    await locked(async (t?: any) => {
      const cur = await t.one('SELECT name FROM users WHERE id=? AND store_id=?', [u.id, a.store_id]);
      if (await t.one('SELECT 1 FROM users WHERE store_id=? AND name=? AND id<>?', [a.store_id, name, u.id])) throw new Reject('EXISTS', srv('users.name_taken_store'));
      const was = await t.one('SELECT user_id FROM user_names WHERE store_id=? AND name=?', [a.store_id, name]);
      if (was && was.user_id !== u.id) throw new Reject('EXISTS', srv('users.name_was_other'));
      await audit(db, a.store_id, a.name, 'مستخدم', `تغيير اسم ${cur.name} إلى ${name}`, undefined, t);
      await t.run('INSERT INTO user_names(store_id,name,user_id,t) VALUES(?,?,?,?) ON CONFLICT DO NOTHING', [a.store_id, cur.name, u.id, Date.now()]);
      await t.run('UPDATE users SET name=? WHERE id=? AND store_id=?', [name, u.id, a.store_id]); await bump(t);
    });
  }
  if (body.active !== undefined) {
    need(typeof body.active === 'boolean', srv('users.value_invalid')); need(body.active || u.id !== a.id, srv('users.no_self_disable'));
    await locked(async (t?: any) => {
      const cur = await t.one('SELECT active FROM users WHERE id=? AND store_id=?', [u.id, a.store_id]);
      if (body.active && !cur.active) await billing.assertCanAddUser(db, a.store_id, Date.now(), t);
      await t.run('UPDATE users SET active=? WHERE id=?', [body.active ? 1 : 0, u.id]); if (!body.active) await bump(t); await audit(db, a.store_id, a.name, 'مستخدم', `${body.active ? 'تفعيل' : 'تعطيل'} ${u.name}`, undefined, t);
    });
  }
  if (body.totp_reset === true) await locked(async (t?: any) => { await t.run('UPDATE users SET totp_on=0,totp_secret=NULL,totp_step=0 WHERE id=?', [u.id]); await bump(t); await audit(db, a.store_id, a.name, 'مستخدم', `إعادة ضبط التحقق الثنائي لـ ${u.name}`, undefined, t); });
  if (body.password !== undefined) {
    need(String(body.password).length >= 8, srv('auth.password_len'));
    const salt = newSalt(), hash = await hashPw(String(body.password), salt); // scrypt قبل فتح المعاملة؛ L5: الكلفة مع الملح
    await locked(async (t?: any) => { await t.run('UPDATE users SET salt=?,hash=? WHERE id=?', [salt, hash, u.id]); await bump(t); await audit(db, a.store_id, a.name, 'مستخدم', `إعادة تعيين كلمة مرور ${u.name}`, undefined, t);
      // H3: إعادة التعيين تفكّ ربط Google أيضاً، فمن ربط حسابه في Google بجلسة مأخوذة لا يبقى له باب بعد أن يستعيد المالك الحساب
      if (Number((await t.run('UPDATE users SET google_sub=NULL WHERE id=? AND store_id=? AND google_sub IS NOT NULL', [u.id, a.store_id])).changes)) await audit(db, a.store_id, a.name, String(srv('users.audit_kind')), String(srv('auth.google_unlinked_by_reset')) + ' (' + u.name + ')', undefined, t); });
  }
  return { ok: true };
}

// ===== التحقق الثنائي للمستخدم الحالي =====
async function totpSetup(db?: any, fails?: any, a?: any, body?: any) {
  // إن كان التحقق الثنائي مفعّلاً فإعادة الإعداد تُلغي عامل التحقق الحالي، فتُشترط إعادة التحقق برمز صالح حالي
  // 3b PR 7: القراءة والتحقق والكتابة معاملة مقفلة واحدة، فلا تكتب إعادة إعداد فوق تفعيل تمّ بينهما
  const secret = b32enc(crypto.randomBytes(20));
  await withStoreTx(db, a.store_id, null, async (t?: any) => {
    const cur = await t.one('SELECT totp_on,totp_secret FROM users WHERE id=?', [a.id]);
    if (cur && cur.totp_on) {
      if (!body.code) throw new Reject('TOTP_REQUIRED', srv('auth.totp_reset_code'));
      const key = 'totp|' + a.id, f = fails.get(key) || { n: 0, until: 0 };
      assertNotLocked(f);
      if (!seedOk(cur.totp_secret, body.code)) { failLock(fails, key, f); throw new Reject('AUTH', srv('auth.totp_wrong')); }
      fails.delete(key);
    }
    await t.run('UPDATE users SET totp_secret=?,totp_on=0,totp_step=0 WHERE id=?', [sealSeed(secret), a.id]); // FX.7: مشفّرة في الراحة، والصريحة للمستخدم مرة واحدة
  });
  return { secret, uri: `otpauth://totp/Dhahab:${encodeURIComponent(a.name)}?secret=${secret}&issuer=Dhahab` };
}
async function totpEnable(db?: any, a?: any, body?: any) {
  return withStoreTx(db, a.store_id, null, async (t?: any) => { // 3b PR 7: معاملة مقفلة واحدة
    const u = await t.one('SELECT totp_secret FROM users WHERE id=?', [a.id]); need(u.totp_secret, srv('auth.totp_setup_first'));
    if (!seedOk(u.totp_secret, body.code)) throw new Reject('INVALID', srv('auth.totp_code_wrong_time'));
    await t.run('UPDATE users SET totp_on=1 WHERE id=?', [a.id]); await bumpSess(t, a.store_id, a.id, a.sid); await audit(db, a.store_id, a.name, 'مستخدم', 'تفعيل التحقق الثنائي', undefined, t); return { ok: true };
  });
}
// FX.1 (docs/migration-plan.md «14. FX ثم P8a»، جزء SEC-6): الإيقاف يطلب كلمة المرور ورمز التحقق الحالي معاً حين يكون مفعّلاً، بعدّاد
// الفشل نفسه الذي في الإعداد (totp|<المستخدم>): كلمة مرور خاطئة أو رمز خاطئ يزيده، وخمس محاولات تقفله دقيقة. وما لم يُفعَّل بعد (إعداد لم
// يُؤكَّد) يكفيه كلمة المرور، فلا عامل ثانٍ يُحمى.
async function totpDisable(db?: any, fails?: any, a?: any, body?: any) {
  return withStoreTx(db, a.store_id, null, async (t?: any) => { // 3b PR 7: معاملة مقفلة واحدة
    const u = await t.one('SELECT id,store_id,name,role,salt,hash,active,branch_id,totp_secret,totp_on,email,google_sub,has_pw FROM users WHERE id=?', [a.id]);
    const key = 'totp|' + a.id, f = fails.get(key) || { n: 0, until: 0 };
    assertNotLocked(f);
    if (!(await passwordMatches(u, body.password))) { failLock(fails, key, f); throw new Reject('AUTH', srv('auth.password_wrong')); }
    if (u.totp_on) {
      if (!body.code) throw new Reject('TOTP_REQUIRED', srv('auth.totp_disable_code'));
      if (!seedOk(u.totp_secret, body.code)) { failLock(fails, key, f); throw new Reject('AUTH', srv('auth.totp_wrong')); }
    }
    fails.delete(key);
    await t.run('UPDATE users SET totp_on=0,totp_secret=NULL,totp_step=0 WHERE id=?', [a.id]); await bumpSess(t, a.store_id, a.id, a.sid); await audit(db, a.store_id, a.name, 'مستخدم', 'إيقاف التحقق الثنائي', undefined, t); return { ok: true };
  });
}

// ===== كلمة المرور للمستخدم الحالي =====
async function changePassword(db?: any, fails?: any, a?: any, body?: any) {
  return withStoreTx(db, a.store_id, null, async (t?: any) => { // 3b PR 7: القراءة والتحقق والكتابة والتدقيق معاملة مقفلة واحدة
    const u = await t.one('SELECT id,store_id,name,role,salt,hash,active,branch_id,totp_secret,totp_on,email,google_sub,has_pw FROM users WHERE id=?', [a.id]), k = 'pw|' + a.id, f = fails.get(k) || { n: 0, until: 0 };
    assertNotLocked(f);
    if (u.has_pw && !(await passwordMatches(u, body.old))) { failLock(fails, k, f); throw new Reject('AUTH', srv('auth.password_current_wrong')); }
    need(String(body.new || '').length >= 8, srv('auth.password_new_len'));
    const salt = newSalt(); await t.run('UPDATE users SET salt=?,hash=?,has_pw=1 WHERE id=?', [salt, await hashPw(String(body.new), salt), a.id]); await bumpSess(t, a.store_id, a.id, a.sid);
    await audit(db, a.store_id, a.name, 'مستخدم', 'تغيير كلمة المرور', undefined, t); return { ok: true };
  });
}

// ===== الجلسة والصلاحيات =====
// يحلّ الرمز المفكوك (tok) إلى مستخدم نشط؛ الرمز نفسه يُفكّ ويُتحقق منه في server.js (سر JWT)
// الدفعة 4 PR 4.4 ((س1)): رمز server.js يحمل متجر المستخدم (st)، فتُقرأ الجلسة في سياقه، ومستخدم من متجر غير st يُرفض كغير المصرّح.
// رمز بلا st (عقد الدالة في test12) يبقى قراءةً بالمعرّف وحده على SQLite، ويُرفض AUTH على PostgreSQL (4.8b: لا دالة تقرأ أي
// مستخدم بمعرّفه)؛ ومسار الخادم يرفض رمزاً بلا st على القاعدتين
const readSession = (db?: any, id?: any) => clientOf(db).one('SELECT id,store_id,name,role,branch_id,totp_on,email,google_sub,has_pw,sess_ver,sess_keep FROM users WHERE id=? AND active=1', [id]);
// FX.6 (SEC-4): كل تغيير للحساب (كلمة المرور، التحقق الثنائي، الاسم، التعطيل) يرفع إصدار جلسته، فيُرفض كل رمز صدر قبله إلا رمز
// الجلسة التي غيّرته بنفسها (keep: معرّف جلستها sid، أو null حين غيّره غيره). داخل معاملة التغيير المقفلة
const bumpSess = (t?: any, storeId?: any, id?: any, keep?: any) => t.run('UPDATE users SET sess_ver=sess_ver+1, sess_keep=? WHERE id=? AND store_id=?', [typeof keep === 'string' && keep ? keep : null, id, storeId]);
const sessVerOf = (db?: any, u?: any) => withStore(u.store_id, async () => Number((await clientOf(db).one('SELECT sess_ver FROM users WHERE id=? AND store_id=?', [u.id, u.store_id]) || {}).sess_ver || 0));
async function resolveSession(db?: any, tok?: any) {
  const st = tok && typeof tok.st === 'string' && tok.st ? tok.st : null;
  const row = !tok ? null : st ? await withStore(st, () => readSession(db, tok.sub)) : clientOf(db).dialect === 'postgres' ? null : await sqliteOnlyCross(clientOf(db), 'users.js resolveSession بلا st', () => readSession(db, tok.sub));
  if (!row || (st && row.store_id !== st) || !sessionLive(row, tok) || (await isRevoked(db, tok.sid))) throw new Reject('AUTH', srv('auth.unauthorized')); // L2: وجلسة خرج صاحبها
  const { sess_ver: _v, sess_keep: _k, ...a } = row; // لا يخرج الإصدار ولا الجلسة المحفوظة مع المستخدم المصادَق
  return { ...a, sid: typeof tok.sid === 'string' ? tok.sid : null };
}
function assertRole(allowed?: any, role?: any) { if (allowed && !allowed.includes(role)) throw new Reject('FORBIDDEN', srv('auth.forbidden')); }

// الدفعة 4 PR 4.4 ((س1)): الدوال التي تعمل لمستخدم مصادَق (a) أو لمتجر معلوم تعمل في سياق متجره، أياً كان المستدعي (مسار server.js
// المصادَق في السياق نفسه أصلاً، فلا يتغيّر فيه شيء؛ والاستدعاء المباشر كالاختبارات يأخذ السياق هنا).
const inStore = (fn?: any, storeOf?: any) => (...args: any[]) => withStore(storeOf(...args), () => fn(...args));
const ofA = (i?: any) => (...args: any[]) => args[i].store_id;
// ESM لا تصدّر تعبيراً باسم، فيُعطى كل غلاف inStore ثابتاً محلياً ويُصدَّر بالاسم القديم (قواعد M1.4)
// @ts-expect-error TS6133: db غير مستعمل في دالة المتجر لـ listUsers، كما كان في users.js (لا تغيير في النقل)
const listUsersX = inStore(listUsers, (db?: any, storeId?: any) => storeId);
// @ts-expect-error TS6133: db غير مستعمل في دالة المتجر لـ listUsersPage
const listUsersPageX = inStore(listUsersPage, (db?: any, storeId?: any) => storeId);
const googleLinkX = inStore(googleLink, ofA(1)), googleUnlinkX = inStore(googleUnlink, ofA(1)), logoutX = inStore(logout, ofA(1)), insertUserX = inStore(insertUser, ofA(1)), updateUserX = inStore(updateUser, ofA(1));
const totpSetupX = inStore(totpSetup, ofA(2)), totpEnableX = inStore(totpEnable, ofA(1)), totpDisableX = inStore(totpDisable, ofA(2)), changePasswordX = inStore(changePassword, ofA(2));
export {
  Reject, need, hashPw, passwordMatches, b32enc, b32dec, totp, verifyTotp,
  normName, nameTaken, mkUser, createStore, register, login, googleRegister, googleLogin, googleLinkX as googleLink, googleUnlinkX as googleUnlink, logoutX as logout,
  listUsersX as listUsers, listUsersPageX as listUsersPage, validateNewUser, insertUserX as insertUser, updateUserX as updateUser,
  totpSetupX as totpSetup, totpEnableX as totpEnable, totpDisableX as totpDisable, changePasswordX as changePassword,
  resolveSession, assertRole, sessVerOf,
};
