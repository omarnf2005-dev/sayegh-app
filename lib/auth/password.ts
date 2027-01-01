// كلمة المرور: scrypt بملح عشوائي، والمطابقة بالمقارنة الثابتة زمنياً
// M1.5.3 (docs/migration-plan.md, M1.5): نُقل من lib/domain/users.ts (وقبله users.js) بلا تغيير منطق ولا حذف سطر. يستورده
// lib/domain/users.ts ويعيد تصديره. للوحة المنصة نسختها في lib/domain/admin.ts، ولا توحَّدان هنا (تغيير سلوك، الخطة M1.5). الأنواع تصف ولا تغيّر.
// FX.5a (docs/migration-plan.md «14. FX ثم P8a»، جزء SEC-3): crypto.scrypt غير المتزامن مكان scryptSync، فلا يحجب حساب كلمة المرور
// (عشرات الأجزاء من الألف لكل محاولة) حلقة الأحداث عن بقية الطلبات. والنتيجة نفسها بايتاً ببايت.
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt) as (pw: any, salt: any, len: number, opts?: crypto.ScryptOptions) => Promise<Buffer>;
// L5 (المراجعة الهندسية 2027-01-01): كلفة scrypt الافتراضية (N=2^14) أقل من توصية OWASP الحالية (N=2^17، r=8، p=1). الكلفة تُحفظ مع
// الملح: ملح يبدأ بـ «n17$» يُحسب بـ N=2^17 (وذاكرة 128 MB، فحدّها 256 MB)، وملح بلا بادئة بالكلفة القديمة كما كان، فكل تجزئة قديمة
// تبقى صحيحة. والملح الجديد بالكلفة الجديدة في الإنتاج (NODE_ENV=production) أو حين PW_SCRYPT=strong، وPW_SCRYPT=legacy يعطّلها؛ وخارج
// الإنتاج بلا متغير كما كان، فالاختبارات الـ 412 بسرعتها. والدخول الناجح بتجزئة قديمة يعيد حسابها بالكلفة الجديدة (users.ts stampLogin)
export const STRONG = 'n17$';
const STRONG_OPTS: crypto.ScryptOptions = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
export const strongHashing = (env: NodeJS.ProcessEnv = process.env): boolean => env['PW_SCRYPT'] === 'strong' || (env['NODE_ENV'] === 'production' && env['PW_SCRYPT'] !== 'legacy');
/** ملح جديد لكلمة مرور تُكتب الآن، ببادئة الكلفة حين تكون الكلفة الجديدة مفعّلة. */
export const newSalt = (): string => (strongHashing() ? STRONG : '') + crypto.randomBytes(16).toString('hex');
/** تجزئة قديمة تستحق إعادة الحساب عند الدخول التالي. */
export const needsRehash = (salt: unknown): boolean => strongHashing() && !(typeof salt === 'string' && salt.startsWith(STRONG));
const hashPw = async (pw?: any, salt?: any) => (await (typeof salt === 'string' && salt.startsWith(STRONG) ? scrypt(pw, salt, 64, STRONG_OPTS) : scrypt(pw, salt, 64))).toString('hex');
// مطابقة كلمة المرور بالمقارنة الثابتة زمنياً (السلوك نفسه قبل النقل، بما فيه الرمي عند اختلاف طول hash)
const passwordMatches = async (u?: any, pw?: any) => crypto.timingSafeEqual(Buffer.from(await hashPw(String(pw || ''), u.salt), 'hex'), Buffer.from(u.hash, 'hex'));

export { hashPw, passwordMatches };
