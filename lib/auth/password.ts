// كلمة المرور: scrypt بملح عشوائي، والمطابقة بالمقارنة الثابتة زمنياً
// M1.5.3 (docs/migration-plan.md, M1.5): نُقل من lib/domain/users.ts (وقبله users.js) بلا تغيير منطق ولا حذف سطر. يستورده
// lib/domain/users.ts ويعيد تصديره. للوحة المنصة نسختها في lib/domain/admin.ts، ولا توحَّدان هنا (تغيير سلوك، الخطة M1.5). الأنواع تصف ولا تغيّر.
// FX.5a (docs/migration-plan.md «14. FX ثم P8a»، جزء SEC-3): crypto.scrypt غير المتزامن مكان scryptSync، فلا يحجب حساب كلمة المرور
// (عشرات الأجزاء من الألف لكل محاولة) حلقة الأحداث عن بقية الطلبات. والنتيجة نفسها بايتاً ببايت.
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt) as (pw: any, salt: any, len: number) => Promise<Buffer>;
const hashPw = async (pw?: any, salt?: any) => (await scrypt(pw, salt, 64)).toString('hex');
// مطابقة كلمة المرور بالمقارنة الثابتة زمنياً (السلوك نفسه قبل النقل، بما فيه الرمي عند اختلاف طول hash)
const passwordMatches = async (u?: any, pw?: any) => crypto.timingSafeEqual(Buffer.from(await hashPw(String(pw || ''), u.salt), 'hex'), Buffer.from(u.hash, 'hex'));

export { hashPw, passwordMatches };
