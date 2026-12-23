// رمز جلسة المتجر (HMAC-SHA256 بسرّ الخادم) وسرّه
// M1.5.4 (docs/migration-plan.md, M1.5): نُقل من server.js بلا تغيير منطق ولا حذف سطر. server.js يستورده ويبقى فيه
// billing.setSecretProvider(() => secretKey()) في موضعه، ويعيد تصدير loadSecret للاختبارات. cachedSecret نسخة واحدة. الأنواع تصف ولا تغيّر.
// M1.5.7 (SEC-1): الجذر صار في lib/auth/keys.ts، والرمز يوقَّع بمفتاح الجلسات المشتق ويحمل kid؛ والرمز القديم بلا kid يُقرأ حتى صلاحيته.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as keys from './keys.ts';

// M1.5.7 (SEC-1): الجذر ونسخته المثبَّتة صارا في lib/auth/keys.ts، وsecretKey اسمه هنا (billing يستعمل المزوّد نفسه)
const secretKey = () => keys.root();
const SESSION_MS = 12 * 3600e3;
// سر الجلسات يُحفظ في ملف بجانب قاعدة البيانات إن لم يُضبط JWT_SECRET، فلا تسقط الجلسات عند كل إعادة تشغيل
function loadSecret(file?: any) {
  try { const s = fs.readFileSync(file, 'utf8').trim(); if (s.length >= 32) return s; } catch { /* سيُنشأ */ }
  const s = crypto.randomBytes(48).toString('hex'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, s, { mode: 0o600 }); return s;
}
const b64 = (o?: any) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
// M1.5.7 (SEC-1): يوقَّع الرمز بمفتاح الجلسات المشتق، وkid حقل في الحمولة الموقَّعة. والرمز بلا kid (صدر قبل M1.5.7 بالجذر نفسه) يُقبل
// حتى انتهاء صلاحيته المكتوبة فيه، وبشرط ألا تتجاوز 12 ساعة من الآن (أطول صلاحية صدرت)؛ ويُحذف هذا المسار في P8a.
function makeToken(u?: any) {
  const { kid, key } = keys.current('session'), h = b64({ alg: 'HS256' }) + '.' + b64({ sub: u.id, st: u.store_id, exp: Date.now() + SESSION_MS, kid });
  return h + '.' + keys.mac(key, h);
}
function readToken(t?: any) {
  const [h, p, s] = String(t || '').split('.');
  if (!s) return null;
  const d = keys.jsonOf(p), now = Date.now();
  if (!d) return null;
  if (d.kid !== undefined) { const key = keys.forVerify('session', d.kid); if (!key || !keys.macOk(key, h + '.' + p, s)) return null; }
  else if (!keys.macOk(secretKey(), h + '.' + p, s) || !(d.exp <= now + SESSION_MS)) return null;
  return d.exp > now ? d : null;
}

export { secretKey, loadSecret, makeToken, readToken };
