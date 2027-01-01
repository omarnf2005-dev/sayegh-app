// ENG-M9 (المراجعة الهندسية 2027-01-01؛ قرار المالك 2027-01-01 «2أ»): Cloudflare Turnstile في دخول المتجر بعد محاولات فاشلة، بديلاً عن
// قفل الحساب وحده الذي يستطيع أي أحد أن يديمه. معطّل ما لم يُضبط TURNSTILE_SITE_KEY وTURNSTILE_SECRET معاً، فيبقى الدخول كما كان.
// وحين يُضبطان: بعد AFTER محاولات فاشلة لحساب أو لزوج (عنوان وحساب) يطلب الدخول رمز التحقق، ويُتحقق منه عند Cloudflare
// (siteverify) بمهلة 5 ثوانٍ، وأي فشل في الوصول يُعدّ تحققاً مرفوضاً (فشل مغلق). لا اعتماد جديد: fetch المدمج في Node.
import { clientOf } from '../db/client-of.ts';

export const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const SCRIPT_ORIGIN = 'https://challenges.cloudflare.com';
export const AFTER = 3;

/** مفتاح الموقع حين يكون Turnstile مفعّلاً (المفتاحان مضبوطان)، وإلا ''. */
export function siteKey(env: NodeJS.ProcessEnv = process.env): string {
  const k = String(env['TURNSTILE_SITE_KEY'] || '').trim(), s = String(env['TURNSTILE_SECRET'] || '').trim();
  return k && s ? k : '';
}

/** هل يلزم التحقق لمفاتيح هذه المحاولة: حساب أو زوج بلغ AFTER محاولات فاشلة، أو قُفل من قبل. والعنوان وحده لا يطلبه (شبكات الهاتف مشتركة). */
export async function needed(db: any, keys: string[]): Promise<boolean> {
  for (const k of keys) {
    if (!k.startsWith('acct:') && !k.startsWith('pair:')) continue;
    const r: any = await clientOf(db).one('SELECT fails, locks FROM login_guard WHERE k=?', [k]);
    if (r && (Number(r.fails) >= AFTER || Number(r.locks) > 0)) return true;
  }
  return false;
}

/** يتحقق من رمز Turnstile عند Cloudflare. true للنجاح وحده؛ رمز غائب أو طويل أو خطأ شبكة أو جواب غير صالح: false. */
export async function verify(token: unknown, ip: unknown, opts: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  const env = opts.env || process.env, secret = String(env['TURNSTILE_SECRET'] || '').trim();
  if (!secret || typeof token !== 'string' || !token || token.length > 2048) return false;
  const form = new URLSearchParams({ secret, response: token });
  if (typeof ip === 'string' && ip) form.set('remoteip', ip);
  try {
    const r = await (opts.fetchImpl || fetch)(VERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(5000) });
    if (!r.ok) return false;
    const j: any = await r.json();
    return !!(j && j.success === true);
  } catch { return false; }
}
