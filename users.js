'use strict';
// منطق المستخدمين والمصادقة بلا HTTP: دوال متزامنة تستقبل db ومدخلاتها صراحةً،
// وتُرجع نتائج عادية أو ترمي Reject برمز ورسالة ثابتين. لا تلمس req/res ولا الحالة الرقمية لـ HTTP؛
// server.js هو الذي يحوّل Reject إلى الاستجابة نفسها التي كانت تُرسل قبل النقل.
const crypto = require('node:crypto');

class Reject extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const need = (c, m) => { if (!c) throw new Reject('INVALID', m); };

const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
// مطابقة كلمة المرور بالمقارنة الثابتة زمنياً (السلوك نفسه قبل النقل، بما فيه الرمي عند اختلاف طول hash)
const passwordMatches = (u, pw) => crypto.timingSafeEqual(Buffer.from(hashPw(String(pw || ''), u.salt), 'hex'), Buffer.from(u.hash, 'hex'));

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

module.exports = { Reject, need, hashPw, passwordMatches, b32enc, b32dec, totp, verifyTotp };
