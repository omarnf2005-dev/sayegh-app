// FX.5b (docs/migration-plan.md «14. FX ثم P8a»، جزء SEC-3): عدّادات محاولات الدخول الفاشلة في القاعدة (جدول login_guard)، لكل IP ولكل
// زوج (IP وحساب)، لمستخدمي المتجر ولمديري المنصة. كل حدّ يقفل مدة تتضاعف عند كل تكرار حتى سقف، ويبدأ العدّ من صفر بعد القفل:
//  - IP: 100 محاولة فاشلة تقفل 5 دقائق ثم 10 ثم 20… حتى 24 ساعة. الحد عالٍ لأن شبكات الهاتف في العراق تشارك عنواناً واحداً بين محلات
//    كثيرة (CGNAT، ملاحظة المنسّق).
//  - الزوج: 5 محاولات تقفل دقيقة ثم دقيقتين… حتى ساعة. والدخول الناجح يمحو عدّاد الزوج وحده (لا IP).
// ومنذ FX.5c عدّاد كل حساب هنا أيضاً (كان في ذاكرة العملية، فيُمحى عند إعادة التشغيل ولا يُشارك بين نسختين؛ موافقة المالك الصريحة
// 2026-12-30): 5 محاولات فاشلة تقفل الحساب دقيقة، بلا تضاعف كما كان، وبلا عنوان أيضاً. وبلا عنوان لا عدّاد للعنوان ولا للزوج. والصفوف التي لم تُلمس
// 24 ساعة ولا قفل فيها تُحذف في المهمة الخلفية، لأن العنوان بيانات شخصية. قراري التقني بتفويض المالك العام، وللمالك أن يغيّره.
import { clientOf } from '../db/client-of.ts';

type Rule = { max: number; base: number; cap: number };
export const RULES: Record<'ip' | 'pair' | 'acct', Rule> = {
  ip: { max: 100, base: 5 * 60e3, cap: 24 * 3600e3 },
  pair: { max: 5, base: 60e3, cap: 3600e3 },
  acct: { max: 5, base: 60e3, cap: 60e3 }, // FX.5c: كما كان في الذاكرة: الخامسة تقفل 60 ثانية، ثم يبدأ العدّ من صفر
};
export const KEEP_MS = 24 * 3600e3;

/** مفاتيح محاولة: عنوانها وزوجها بالحساب (للمتجر «<المتجر>|<الاسم>»، وللمنصة «admin:<الاسم>»). بلا عنوان لا مفاتيح. */
export function guardKeys(ip: unknown, account: string): string[] {
  const a = typeof ip === 'string' ? ip.trim() : '';
  if (!a) return [];
  return ['ip:' + a, 'pair:' + a + '|' + account];
}
/** FX.5c: مفتاح الحساب (للمتجر «<المتجر>|<الاسم>»، وللمنصة «admin:<الاسم>»)، بعنوان أو بلا عنوان. */
export const acctKey = (account: string): string => 'acct:' + account;
const ruleOf = (k: string): Rule => (k.startsWith('ip:') ? RULES.ip : k.startsWith('acct:') ? RULES.acct : RULES.pair);
/** مدة القفل رقم n (من 1): الأساس مضاعفاً n-1 مرة، بسقف القاعدة. */
export const lockMs = (r: Rule, n: number): number => Math.min(r.base * 2 ** Math.max(0, n - 1), r.cap);

/** هل أي مفتاح مقفل الآن. */
export async function isLocked(db: any, keys: string[], now: number): Promise<boolean> {
  for (const k of keys) if (await clientOf(db).one('SELECT 1 AS x FROM login_guard WHERE k=? AND lock_until>?', [k, now])) return true;
  return false;
}

/** محاولة فاشلة: يزيد كل عدّاد، ومن بلغ حدّه يُقفل مدة القفل التالية ويعود عدّه صفراً. */
export async function recordFail(db: any, keys: string[], now: number): Promise<void> {
  const c = clientOf(db);
  for (const k of keys) {
    const r: any = await c.one('INSERT INTO login_guard(k,fails,locks,lock_until,t) VALUES(?,1,0,0,?) ON CONFLICT(k) DO UPDATE SET fails=login_guard.fails+1, t=excluded.t RETURNING fails, locks', [k, now]);
    const rule = ruleOf(k);
    if (Number(r.fails) >= rule.max) await c.run('UPDATE login_guard SET fails=0, locks=locks+1, lock_until=? WHERE k=?', [now + lockMs(rule, Number(r.locks) + 1), k]);
  }
}

/** دخول ناجح: يمحو عدّاد الزوج وعدّاد الحساب (والعنوان يبقى بعدّه). */
export async function clearPair(db: any, keys: string[]): Promise<void> {
  const pair = keys.filter((k) => k.startsWith('pair:') || k.startsWith('acct:'));
  for (const k of pair) await clientOf(db).run('DELETE FROM login_guard WHERE k=?', [k]);
}

/** يحذف ما لم يُلمس KEEP_MS ولا قفل فيه الآن. */
export async function pruneGuard(db: any, now: number): Promise<number> {
  const r: any = await clientOf(db).run('DELETE FROM login_guard WHERE t<? AND lock_until<=?', [now - KEEP_MS, now]);
  return Number((r && (r.changes ?? r.count)) || 0);
}

// P8a.2 (docs/migration-plan.md «14. FX ثم P8a»، جزء SEC-3): حدّ معدل بنافذة ثابتة في الجدول نفسه، بمفتاح «rl:<المسار>|<العنوان أو
// المستخدم أو المتجر>». fails عدد الطلبات في النافذة، وt بداية النافذة، وlock_until يبقى 0 فلا يقرأه isLocked. وكل طلب يُعدّ ولو رُفض،
// والنافذة لا تمتد. والعدّ زيادة ذرّية واحدة، فلا يتجاوز الحدّ طلبان متوازيان. قراري التقني بتفويض المالك العام، وللمالك أن يغيّره.
export type Rate = { max: number; win: number };
/** يعدّ طلباً، ويعيد كم مللي ثانية ينتظر إن تجاوز الحد، أو 0. */
export async function hitRate(db: any, key: string, rule: Rate, now: number): Promise<number> {
  const edge = now - rule.win;
  const r: any = await clientOf(db).one('INSERT INTO login_guard(k,fails,locks,lock_until,t) VALUES(?,1,0,0,?) ON CONFLICT(k) DO UPDATE SET fails = CASE WHEN login_guard.t <= ? THEN 1 ELSE login_guard.fails + 1 END, t = CASE WHEN login_guard.t <= ? THEN excluded.t ELSE login_guard.t END RETURNING fails, t', ['rl:' + key, now, edge, edge]);
  return Number(r.fails) > rule.max ? Math.max(1, Number(r.t) + rule.win - now) : 0;
}

// L2 (المراجعة الهندسية 2027-01-01): جلسة خرج صاحبها من جهاز واحد. سطر في login_guard بمفتاح «rev:<معرّف الجلسة>»، وlock_until
// آخر عمر الرمز، فلا تقبل الجلسة بعده وإن كان الرمز صحيحاً، وبقية جلسات المستخدم على أجهزته الأخرى كما هي. ويمسحه pruneGuard بعد انتهائه
// بيوم كبقية السطور. ومعرّف الجلسة عشوائي (newSid)، فالمفتاح لا يحمل بيانات شخصية
export const revKey = (sid: string): string => 'rev:' + sid;
export async function revokeSession(db: any, sid: string, until: number, now: number = Date.now()): Promise<void> {
  await clientOf(db).run('INSERT INTO login_guard(k,fails,locks,lock_until,t) VALUES(?,0,0,?,?) ON CONFLICT(k) DO UPDATE SET lock_until=excluded.lock_until, t=excluded.t', [revKey(sid), until, now]);
}
export async function isRevoked(db: any, sid: unknown, now: number = Date.now()): Promise<boolean> {
  if (typeof sid !== 'string' || !sid) return false;
  return !!(await clientOf(db).one('SELECT 1 AS x FROM login_guard WHERE k=? AND lock_until>?', [revKey(sid), now]));
}
