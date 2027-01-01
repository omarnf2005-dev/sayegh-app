// M1.5.3 (docs/migration-plan.md, M1.5): نُقل من lib/domain/users.ts (وقبله users.js) بلا تغيير منطق ولا حذف سطر. يستورده
// lib/domain/users.ts ويعيد تصديره، ولوحة المنصة (lib/domain/admin.ts) استيراداً ثابتاً بدل الكسول من server.js. الأنواع تصف ولا تغيّر.
import crypto from 'node:crypto';
import * as keys from './keys.ts';

// ===== التحقق الثنائي (TOTP — RFC 6238) متوافق مع Google/Microsoft Authenticator =====
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32enc = (buf?: any) => { let bits = 0, val = 0, out = ''; for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) out += B32[(val << (5 - bits)) & 31]; return out; };
const b32dec = (s?: any) => { let bits = 0, val = 0; const out = []; for (const c of String(s).replace(/=+$/, '').toUpperCase()) { const i = B32.indexOf(c); if (i < 0) continue; val = (val << 5) | i; bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
function totp(secret?: any, t: any = Date.now()) {
  const ctr = Buffer.alloc(8); ctr.writeBigUInt64BE(BigInt(Math.floor(t / 30000)));
  const h: any = crypto.createHmac('sha1', b32dec(secret)).update(ctr).digest(), o = h[19] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}
const verifyTotp = (secret?: any, code?: any, t: any = Date.now()) => /^\d{6}$/.test(String(code).trim()) && [-1, 0, 1].some((d?: any) => totp(secret, t + d * 30000) === String(code).trim());

// FX.7a (SEC-6): البذرة في الراحة نص مشفَّر v2:<kid>: بمفتاح الغرض totp-secret، ولا تُخزَّن صريحة بعد اليوم. والبذرة الصريحة التي كُتبت
// قبل FX.7a تُقرأ كما هي، وتُعاد كتابتها مشفّرة عند أول دخول ناجح أو إعداد جديد. وفشل الفكّ (مفتاح لا يُعرف أو نص تالف) بذرة فارغة،
// وseedOk يرفض البذرة الفارغة: b32dec يتجاهل كل حرف خارج الأبجدية، فلا يُمرَّر إلى verifyTotp إلا بذرة مفكوكة غير فارغة (فشل مغلق)
const isSealed = (s?: any) => typeof s === 'string' && s.startsWith('v2:');
const sealSeed = (secret: string) => keys.seal('totp-secret', secret);
const openSeed = (stored?: any) => (typeof stored !== 'string' || !stored ? '' : isSealed(stored) ? keys.open('totp-secret', stored) : stored);
const seedOk = (stored?: any, code?: any, t: any = Date.now()) => { const s = openSeed(stored); return !!s && verifyTotp(s, code, t); };
// L4 (eng review 2027-01-01): the time step a code belongs to (the one before, the current one or the next), or 0 when it matches
// none. A sign-in stores the step it accepted (users.totp_step, platform_admins.totp_step, 0030_totp_step.sql) and accepts a later
// step only, so a code that signed in once cannot sign in again in the 90 seconds it stays valid.
const totpStep = (secret?: any, code?: any, t: any = Date.now()) => {
  const c = String(code ?? '').trim(); if (!/^\d{6}$/.test(c)) return 0;
  const now = Math.floor(t / 30000);
  for (const d of [-1, 0, 1]) if (totp(secret, t + d * 30000) === c) return now + d;
  return 0;
};
const seedStep = (stored?: any, code?: any, t: any = Date.now()) => { const s = openSeed(stored); return s ? totpStep(s, code, t) : 0; };
export { b32enc, b32dec, totp, verifyTotp, isSealed, sealSeed, openSeed, seedOk, totpStep, seedStep };
