// SEC-1 (M1.5.7, docs/migration-plan.md «M1.5: PR plan»): مفتاح لكل غرض مشتق من جذر واحد، ومعرّف مفتاح kid في كل رمز ونص مشفَّر جديد.
// - الجذر: JWT_SECRET ثم DATA_KEY (بترتيب الجلسات منذ البداية)، ثم سر عشوائي للعملية إن لم يُضبط أيهما. يُثبَّت عند أول استعمال كي لا
//   تتغيّر توقيعات الجلسات أثناء التشغيل (نُقل من lib/auth/token.ts، وكان فيه منذ M1.5.4). ومفتاح IQWealth وحده يقرأ المتغيّرين عند كل
//   استدعاء ولا يقبل السر العشوائي، كما كان prices.ts يفعل، لكن بالترتيب نفسه (إصلاح الملاحظة (أ) من M1.5.6).
// - المفتاح: HKDF-SHA256 من الجذر بوسم الغرض ورقم جيله. ووسم dhahab/totp-secret كان محجوزاً لـ SEC-6، وصار غرضاً منذ FX.7a.
// - kid: من الجذر والغرض والجيل بـ HKDF بوسم مستقل، 12 حرفاً base64url، فلا يكشف السر ولا المفتاح.
// - التدوير: جيل لكل غرض (KEY_GEN_SESSION، KEY_GEN_ENTITLEMENT، KEY_GEN_ADMIN_SESSION، KEY_GEN_PAYMENT_METHOD، KEY_GEN_IQWEALTH_KEY؛
//   KEY_GEN_TOTP_SECRET منذ FX.7a؛ الافتراضي 1)، وجذور سابقة في JWT_SECRET_PREVIOUS (مفصولة بفواصل) للتحقق وفكّ التشفير فقط، لا للتوقيع ولا للتشفير.
//   الرمز يُقبل بجيل غرضه الحالي وحده (فرفع الجيل يبطل رموزه)، والنص المشفَّر يُفكّ بأي جيل من 1 إلى الحالي (فلا تُفقد بيانات).
// ورقة لا تستورد إلا node:crypto، فلا حلقة تحميل.
import crypto from 'node:crypto';

const LABELS: Record<string, string> = {
  session: 'dhahab/session', entitlement: 'dhahab/entitlement', 'admin-session': 'dhahab/admin-session',
  'payment-method': 'dhahab/payment-method', 'iqwealth-key': 'dhahab/iqwealth-key',
  'totp-secret': 'dhahab/totp-secret', // FX.7a (SEC-6): بذور التحقق الثنائي في الراحة، بالوسم الذي حُجز لها في M1.5.7
};
const RESERVED: string[] = []; // كان ['dhahab/totp-secret'] حتى FX.7a

const RANDOM_SECRET = crypto.randomBytes(32).toString('hex');
let cachedSecret: string | null = null;
// M1.5.8: في الإنتاج لا سر عشوائي أبداً (يمنعه bootProblem عند الإقلاع، وهذا حارس ثانٍ لأي استعمال بلا إقلاع الخادم)
const root = () => cachedSecret || (cachedSecret = process.env.JWT_SECRET || process.env.DATA_KEY || randomRoot());
function randomRoot() {
  if (process.env.NODE_ENV === 'production') throw new Error('لا سر للخادم في الإنتاج: اضبط JWT_SECRET (32 حرفاً على الأقل)');
  return RANDOM_SECRET;
}
const envRoot = () => process.env.JWT_SECRET || process.env.DATA_KEY || '';
const rootOf = (purpose: string) => (purpose === 'iqwealth-key' ? envRoot() : root());
const previousRoots = () => String(process.env.JWT_SECRET_PREVIOUS || '').split(',').map((s) => s.trim()).filter(Boolean);

function label(purpose: string) {
  const l = LABELS[purpose];
  if (!l) throw new Error('غرض مفتاح غير معروف: ' + purpose);
  return l;
}
const genName = (purpose: string) => 'KEY_GEN_' + purpose.toUpperCase().replace(/-/g, '_');
function genOf(purpose: string) {
  const name = genName(purpose), v = process.env[name];
  if (v === undefined || v === '') return 1;
  const n = Number(v);
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(n) || n < 1) throw new Error(`${name} يجب أن يكون عدداً صحيحاً موجباً`);
  return n;
}

const derived = new Map<string, { kid: string; key: Buffer }>();
function derive(r: string, purpose: string, gen: number) {
  const id = purpose + '\u0000' + gen + '\u0000' + r;
  let d = derived.get(id);
  if (!d) {
    const info = label(purpose) + '|' + gen;
    d = {
      key: Buffer.from(crypto.hkdfSync('sha256', r, 'dhahab', info, 32)),
      kid: Buffer.from(crypto.hkdfSync('sha256', r, 'dhahab', 'dhahab/kid|' + info, 9)).toString('base64url'),
    };
    derived.set(id, d);
  }
  return d;
}

/** مفتاح التوقيع أو التشفير الحالي لغرض: الجذر الحالي وجيل الغرض الحالي. */
const current = (purpose: string) => derive(rootOf(purpose), purpose, genOf(purpose));
const currentKid = (purpose: string) => current(purpose).kid;

/** مفتاح التحقق من رمز: الجيل الحالي وحده، بالجذر الحالي أو بجذر سابق. null إن لم يطابق kid شيئاً. */
function forVerify(purpose: string, kid: any) {
  if (typeof kid !== 'string' || !kid) return null;
  const g = genOf(purpose);
  for (const r of [rootOf(purpose), ...previousRoots()]) if (r) { const d = derive(r, purpose, g); if (d.kid === kid) return d.key; }
  return null;
}

/** مفتاح فكّ نص مشفَّر: أي جيل من الحالي نزولاً إلى 1، بالجذر الحالي أو بجذر سابق. null إن لم يطابق kid شيئاً. */
function forDecrypt(purpose: string, kid: any) {
  if (typeof kid !== 'string' || !kid) return null;
  for (let g = genOf(purpose); g >= 1; g--)
    for (const r of [rootOf(purpose), ...previousRoots()]) if (r) { const d = derive(r, purpose, g); if (d.kid === kid) return d.key; }
  return null;
}

/** v2:<kid>:base64(iv 12 | tag 16 | ciphertext)، AES-256-GCM بالمفتاح الحالي للغرض. */
function seal(purpose: string, text: string) {
  const { kid, key } = current(purpose), iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return 'v2:' + kid + ':' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
/** يفكّ نصاً v2؛ '' إن لم يكن v2 أو لم يُعرف kid أو فشل التحقق. */
function open(purpose: string, s: any) {
  const m = String(s || '').match(/^v2:([A-Za-z0-9_-]+):(.*)$/s);
  if (!m) return '';
  const key = forDecrypt(purpose, m[1]);
  if (!key) return '';
  try {
    // وسم GCM بطوله الكامل 16 بايتاً: بلا authTagLength يقبل Node وسماً مقصوصاً حتى 4 بايتات، فيُرفض كل نص أقصر من iv مع الوسم
    const b = Buffer.from(m[2]!, 'base64'); if (b.length < 28) return '';
    const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { return ''; }
}

// M1.5.8 (SEC-1): مع NODE_ENV=production لا يُقلع الخادم بلا JWT_SECRET بطول 32 حرفاً على الأقل، ولا مع DATA_KEY مضبوط وأقصر من ذلك
// أو فارغ (فهو جذر التشفير إن لم يُضبط JWT_SECRET، وجذر القراءة القديمة لمفتاح IQWealth). الرسالة تسمّي المتغير ولا تطبع قيمته.
// وخارج الإنتاج لا شيء يتغيّر: يُولَّد السر في .dhahab-secret بجانب القاعدة كما كان (server.js).
const MIN_ROOT = 32;
const GEN_CMD = `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`;
function bootProblem(env: any = process.env) {
  if (env.NODE_ENV !== 'production') return null;
  const why = (v: any) => (v === undefined || v === '' ? 'غير مضبوط' : 'أقصر من 32 حرفاً');
  if (typeof env.JWT_SECRET !== 'string' || env.JWT_SECRET.length < MIN_ROOT)
    return `لا يُقلع الخادم في الإنتاج: JWT_SECRET ${why(env.JWT_SECRET)}. ولّد سراً بطول 96 حرفاً بالأمر: ${GEN_CMD}`;
  if (env.DATA_KEY !== undefined && env.DATA_KEY.length < MIN_ROOT)
    return `لا يُقلع الخادم في الإنتاج: DATA_KEY مضبوط لكنه ${env.DATA_KEY === '' ? 'فارغ' : 'أقصر من 32 حرفاً'}. احذفه أو ولّد له سراً بالأمر: ${GEN_CMD}`;
  // FX.7a (SEC-1، مراجعة المنسّق لـ M1.5.9): جيل كل غرض وجذوره السابقة تُفحص عند الإقلاع، لا عند أول استعمال. واسم KEY_GEN_ لا يعرفه
  // الخادم خطأ كتابة على الأرجح، فرفع الجيل الذي قصده لم يحدث؛ فيُرفض هو أيضاً. والرسائل تسمّي المتغير ولا تطبع قيمته
  const known = Object.keys(LABELS).map(genName);
  for (const k of Object.keys(env).filter((k) => k.startsWith('KEY_GEN_')).sort()) {
    if (!known.includes(k)) return `لا يُقلع الخادم في الإنتاج: ${k} ليس اسماً يعرفه الخادم. الأسماء المعروفة: ${known.join('، ')}`;
    const v = env[k]; if (v === undefined || v === '') continue;
    if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)) || Number(v) < 1) return `لا يُقلع الخادم في الإنتاج: ${k} يجب أن يكون عدداً صحيحاً موجباً`;
  }
  const prev = String(env.JWT_SECRET_PREVIOUS || '').split(',').map((x: string) => x.trim());
  if (env.JWT_SECRET_PREVIOUS !== undefined && env.JWT_SECRET_PREVIOUS !== '')
    for (let i = 0; i < prev.length; i++) if (prev[i]!.length < MIN_ROOT) return `لا يُقلع الخادم في الإنتاج: الجذر رقم ${i + 1} في JWT_SECRET_PREVIOUS ${prev[i] === '' ? 'فارغ' : 'أقصر من 32 حرفاً'}`;
  return null;
}

/** HMAC-SHA256 بمفتاح، base64url، ومقارنة بزمن ثابت. */
const mac = (key: Buffer | string, data: string) => crypto.createHmac('sha256', key).update(data).digest('base64url');
function macOk(key: Buffer | string, data: string, sig: any) {
  const a = Buffer.from(mac(key, data)), b = Buffer.from(String(sig || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
/** يقرأ JSON من base64url بلا رمي؛ null عند الخطأ. */
function jsonOf(b64: any) {
  try { const v = JSON.parse(Buffer.from(String(b64 || ''), 'base64url').toString('utf8')); return v && typeof v === 'object' ? v : null; } catch { return null; }
}

export { LABELS, RESERVED, MIN_ROOT, bootProblem, root, envRoot, current, currentKid, forVerify, forDecrypt, seal, open, mac, macOk, jsonOf };
