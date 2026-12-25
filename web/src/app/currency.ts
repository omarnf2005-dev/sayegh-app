// M4.1.1b (docs/migration-plan.md «M4.1: PR plan»): رمز عملة المتجر في كل الشاشات، كما cur() وdigs في public/core.js: القديمة تبدّل كل
// «د.ع» في الصفحة برمز المتجر (currency في إعداداته)، والجديدة تأخذ الرمز من هنا وحده. ويمنع test-pg/currency-guard.test.js «د.ع»
// ثابتة في web/src خارج هذا الملف (ولوحة مالك المنصة خارجه: مبالغها مبالغ المنصة بالدينار، لا مبالغ متجر).
// والمبالغ نفسها لا تتغيّر: الرمز تسمية وحده، كما في القديمة.
import type { State } from '../client/index.ts';
import { useStored } from './store-hook.ts';

/** رمز الدينار: الافتراضي حين لا رمز للمتجر، ونص الوصف في السجلات المحفوظة (الطابور ومحاولات البيع) كما تكتبه القديمة حرفياً. */
export const IQD = 'د.ع';
/** رمز عملة المتجر كما cur() في core.js. */
export const cur = (s: State | { st?: unknown }): string => String(((s.st || {}) as { currency?: unknown }).currency || IQD);
/** الرمز في مكوّن لا يقرأ الحالة بنفسه. */
export const useCur = (): string => cur(useStored());
