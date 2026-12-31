// التحقق من رمز هوية Google (ID token / JWT بتوقيع RS256) محلياً بمفاتيح Google العامة — بلا مكتبات
// M1.5.1 (docs/migration-plan.md, M1.5): نُقل من google.js بلا تغيير منطق ولا حذف سطر. google.js غلاف من سطر للاختبارات، والإنتاج
// (server.js) يستورد هذا الملف. الأنواع تصف ولا تغيّر.
import crypto from 'node:crypto';
import { srv, carry, type SrvKey } from '../i18n/srv.ts';
// L.11: رسائل التحقق في lib/i18n/srv-ar.ts؛ الخطأ يحمل رمز رسالته، فيمرّره مسار الدخول في خانة reason_key
const gerr = (k: SrvKey): Error => { const m = srv(k); const e = new Error(m as unknown as string); carry(e, m); return e; };
const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
let cache: any = { keys: null, exp: 0 };
const dec = (part?: any) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

async function getKeys(fetchImpl?: any, force?: any) {
  const now = Date.now();
  if (!force && cache.keys && now < cache.exp) return cache.keys;
  const r = await fetchImpl(CERTS_URL);
  if (!r.ok) throw gerr('google.certs_failed');
  const j = await r.json(), cc = r.headers && r.headers.get ? /max-age=(\d+)/.exec(r.headers.get('cache-control') || '') : null;
  cache = { keys: j.keys || [], exp: now + (cc ? +cc[1]! : 3600) * 1000 };
  return cache.keys;
}

async function verifyIdToken(token?: any, { clientId, fetchImpl = fetch, now = Date.now() }: any = {}) {
  if (!clientId) throw gerr('google.client_unset');
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw gerr('google.token_invalid');
  let h: any, p: any; try { h = dec(parts[0]); p = dec(parts[1]); } catch { throw gerr('google.token_invalid'); }
  if (h.alg !== 'RS256') throw gerr('google.alg_unsupported');
  let jwk = (await getKeys(fetchImpl, false)).find((k?: any) => k.kid === h.kid);
  if (!jwk) jwk = (await getKeys(fetchImpl, true)).find((k?: any) => k.kid === h.kid); // مفاتيح Google تدور دورياً
  if (!jwk) throw gerr('google.key_unknown');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2]!, 'base64url'));
  if (!ok) throw gerr('google.signature_wrong');
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(p.iss)) throw new Error('جهة إصدار الرمز غير صحيحة');
  if (!(Array.isArray(p.aud) ? p.aud : [p.aud]).includes(clientId)) throw gerr('google.aud_other');
  if (!(p.exp * 1000 > now - 60e3)) throw gerr('google.expired');
  if (p.iat && p.iat * 1000 > now + 300e3) throw gerr('google.iat_wrong');
  if (!p.sub || !p.email) throw gerr('google.claims_missing');
  if (p.email_verified !== true && p.email_verified !== 'true') throw gerr('google.email_unverified');
  return { sub: String(p.sub), email: String(p.email).toLowerCase(), name: String(p.name || '').trim(), picture: p.picture || null };
}
const _resetCache = () => { cache = { keys: null, exp: 0 }; };
export { verifyIdToken, _resetCache };
