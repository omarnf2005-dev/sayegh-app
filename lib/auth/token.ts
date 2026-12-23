// رمز جلسة المتجر (HMAC-SHA256 بسرّ الخادم) وسرّه
// M1.5.4 (docs/migration-plan.md, M1.5): نُقل من server.js بلا تغيير منطق ولا حذف سطر. server.js يستورده ويبقى فيه
// billing.setSecretProvider(() => secretKey()) في موضعه، ويعيد تصدير loadSecret للاختبارات. cachedSecret نسخة واحدة. الأنواع تصف ولا تغيّر.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const RANDOM_SECRET = crypto.randomBytes(32).toString('hex');
let cachedSecret: any = null; // (billing يستعمل المزوّد نفسه) // يُثبَّت عند أول استخدام كي لا تتغير توقيعات الجلسات أثناء التشغيل
const secretKey = () => cachedSecret || (cachedSecret = process.env.JWT_SECRET || process.env.DATA_KEY || RANDOM_SECRET);
// سر الجلسات يُحفظ في ملف بجانب قاعدة البيانات إن لم يُضبط JWT_SECRET، فلا تسقط الجلسات عند كل إعادة تشغيل
function loadSecret(file?: any) {
  try { const s = fs.readFileSync(file, 'utf8').trim(); if (s.length >= 32) return s; } catch { /* سيُنشأ */ }
  const s = crypto.randomBytes(48).toString('hex'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, s, { mode: 0o600 }); return s;
}
const b64 = (o?: any) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const sign = (d?: any) => crypto.createHmac('sha256', secretKey()).update(d).digest('base64url');
function makeToken(u?: any) { const h = b64({ alg: 'HS256' }) + '.' + b64({ sub: u.id, st: u.store_id, exp: Date.now() + 12 * 3600e3 }); return h + '.' + sign(h); }
function readToken(t?: any) {
  const [h, p, s] = String(t || '').split('.');
  if (!s) return null;
  const a = Buffer.from(sign(h + '.' + p)), b = Buffer.from(s);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const d = JSON.parse(Buffer.from(p!, 'base64url') as any); return d.exp > Date.now() ? d : null;
}

export { secretKey, loadSecret, makeToken, readToken };
