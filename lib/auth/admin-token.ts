// M1.6.8 (docs/migration-plan.md «M1.6: PR plan»): رمز جلسة مدير المنصة من lib/domain/admin.ts بلا تغيير منطق ولا حذف سطر؛ الأنواع وحدها
// مضافة وتُمحى عند التجريد. وكان SESSION_MS معرّفاً في سطر واحد مع MAX_BODY، فقُسم السطر: SESSION_MS هنا وMAX_BODY في lib/api/admin.ts.
// يعيد lib/domain/admin.ts تصدير makeToken وreadToken بالاسمين نفسيهما.
import crypto from 'node:crypto';
import * as billing from '../domain/billing.ts';
import * as keys from './keys.ts';

const SESSION_MS = 8 * 3600e3;
const b64 = (o?: any) => Buffer.from(JSON.stringify(o)).toString('base64url');
// M1.5.7 (SEC-1): يوقَّع بمفتاح جلسة المدير المشتق، وkid حقل في الجسم الموقَّع. والرمز بلا kid (بالاشتقاق القديم: السر مع
// '|admin-session') يُقبل حتى exp المكتوب فيه، وبشرط ألا يتجاوز SESSION_MS (8 ساعات) من الآن؛ ويُحذف هذا المسار في P8a.
// FX.6 (SEC-4): sv إصدار جلسة المدير (platform_admins.sess_ver)، وsid معرّف هذه الجلسة، كرمز المتجر في lib/auth/token.ts
function makeToken(a?: any, now: any = Date.now()) {
  const { kid, key } = keys.current('admin-session'), body = b64({ aud: 'admin', sub: a.id, role: a.role, exp: now + SESSION_MS, kid, sv: Number(a.sess_ver) || 0, sid: crypto.randomBytes(12).toString('base64url') });
  return body + '.' + keys.mac(key, body);
}
function readToken(tok?: any, now: any = Date.now()) {
  const [body, m] = String(tok || '').split('.'); if (!body || !m) return null;
  const p = keys.jsonOf(body); if (!p) return null;
  if (p.kid !== undefined) { const key = keys.forVerify('admin-session', p.kid); if (!key || !keys.macOk(key, body, m)) return null; }
  else if (!keys.macOk(billing.getSecret() + '|admin-session', body, m) || !(p.exp <= now + SESSION_MS)) return null;
  return p.aud === 'admin' && p.exp > now ? p : null;
}

export { makeToken, readToken, SESSION_MS };
