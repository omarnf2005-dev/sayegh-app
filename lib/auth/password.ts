// كلمة المرور: scrypt بملح عشوائي، والمطابقة بالمقارنة الثابتة زمنياً
// M1.5.3 (docs/migration-plan.md, M1.5): نُقل من lib/domain/users.ts (وقبله users.js) بلا تغيير منطق ولا حذف سطر. يستورده
// lib/domain/users.ts ويعيد تصديره. للوحة المنصة نسختها في lib/domain/admin.ts، ولا توحَّدان هنا (تغيير سلوك، الخطة M1.5). الأنواع تصف ولا تغيّر.
import crypto from 'node:crypto';

const hashPw = (pw?: any, salt?: any) => crypto.scryptSync(pw, salt, 64).toString('hex');
// مطابقة كلمة المرور بالمقارنة الثابتة زمنياً (السلوك نفسه قبل النقل، بما فيه الرمي عند اختلاف طول hash)
const passwordMatches = (u?: any, pw?: any) => crypto.timingSafeEqual(Buffer.from(hashPw(String(pw || ''), u.salt), 'hex'), Buffer.from(u.hash, 'hex'));

export { hashPw, passwordMatches };
