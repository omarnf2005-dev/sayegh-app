// M1.6.4 (docs/migration-plan.md «M1.6: PR plan»): مسارات الصحة والإعداد والتسجيل والدخول وGoogle، ومعها مساعدات Google من createApp في server.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. createApp يستدعي هذا الملف في موضع المسارات نفسه، فترتيب التسجيل كما كان.
import { createRequire } from 'node:module';
import * as users from '../../domain/users.ts';
import { makeToken } from '../../auth/token.ts';
import { srv } from '../../i18n/srv.ts';
import { clientOf } from '../../db/client-of.ts'; // L13
import * as turnstile from '../../auth/turnstile.ts'; // ENG-M9

const require = createRequire(import.meta.url); // google.ts يُحمَّل داخل register كما كان يُحمَّل داخل createApp

function register(R?: any, { db, HttpErr, opts, fails }: any = {}) {
  const google = require('../../auth/google.ts'); // M1.5.1: من google.js، وما زال يُحمَّل داخل register كما كان يُحمَّل داخل createApp (M1.6.4)
  // FX.6 (SEC-4): الرمز يحمل إصدار جلسة الحساب الحالي (sess_ver)، يُقرأ في سياق متجره لأن قراءة Google العابرة لا تعيده
  const issue = async (u?: any, storeName?: any) => ({ token: makeToken({ ...u, sess_ver: await users.sessVerOf(db, u) }), user: { name: u.name, role: u.role }, store_id: u.store_id, store_name: storeName });
  const gclient = () => (opts.googleClientId !== undefined ? opts.googleClientId : process.env.GOOGLE_CLIENT_ID || '');
  const gverify = async (cred?: any) => {
    if (!gclient()) throw new HttpErr(503, srv('auth.google_off'), 'GOOGLE_OFF');
    try { return await google.verifyIdToken(cred, { clientId: gclient(), fetchImpl: opts.googleFetch || fetch }); }
    catch (e: any) { throw new HttpErr(401, srv('auth.google_failed', { reason: String(e.message), ...(typeof e.key === 'string' ? { reason_key: e.key } : {}) }), 'GOOGLE'); } // L.11: سبب الرفض ورمزه
  };

  R('GET', '/health', async () => ({ ok: true, t: Date.now() }));
  // L13 (eng review 2027-01-01): /health stays the device's cheap check; /ready also asks the database, for the compose
  // healthcheck and for monitoring, and answers 503 DB_DOWN when it cannot (a stopped database left /health at ok:true)
  R('GET', '/ready', async () => {
    try { await clientOf(db).one('SELECT 1 AS ok', []); } catch { throw new HttpErr(503, 'database unavailable', 'DB_DOWN'); }
    return { ok: true, t: Date.now() };
  });
  // ENG-M9: مفتاح موقع Turnstile في الإعداد حين يكون مفعّلاً وحده، فجواب الإعداد بلا Turnstile كما كان
  R('GET', '/auth/config', async () => { const tk = turnstile.siteKey(); return tk ? { google_client_id: gclient() || null, turnstile_site_key: tk } : { google_client_id: gclient() || null }; });
  // @ts-expect-error TS6133: q وa غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/auth/register', async (q?: any, body?: any, a?: any, rq?: any) => users.register(db, body, rq.ip));
  // @ts-expect-error TS6133: q وa غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/auth/login', async (q?: any, body?: any, a?: any, rq?: any) => { const r = await users.login(db, fails, body, rq.ip, { on: !!turnstile.siteKey(), verify: (tok) => turnstile.verify(tok, rq.ip, { fetchImpl: opts.turnstileFetch }) }); return 'choose' in r ? r : issue(r.user, r.storeName); }); // FX.5b: العنوان للعدّادات؛ ENG-M9: وTurnstile
  // @ts-expect-error TS6133: q وa غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/auth/google/register', async (q?: any, body?: any, a?: any, rq?: any) => {
    const g = await gverify(body.credential), r = await users.googleRegister(db, g, body.store_name, body, rq.ip);
    return issue(r.user, r.storeName);
  });
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/auth/google/login', async (q?: any, body?: any, a?: any, rq?: any) => {
    const g = await gverify(body.credential), r = await users.googleLogin(db, g.sub, String(body.store_id || ''), typeof body.code === 'string' ? body.code.trim() : undefined, rq && rq.ip); // H3: الرمز بعد Google
    return 'choose' in r ? r : issue(r.user, r.storeName);
  });
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/auth/google/link', async (q?: any, body?: any, a?: any) => users.googleLink(db, a, await gverify(body.credential), { password: body.password, code: typeof body.code === 'string' ? body.code.trim() : undefined }, fails)); // H3: كلمة المرور والرمز، بعدّاد فشل الإعداد
  // L2: الخروج ينهي الجلسة في الخادم
  // @ts-expect-error TS6133: q وbody غير مستعملين في المعالج
  R('POST', '/auth/logout', async (q?: any, body?: any, a?: any) => users.logout(db, a));
  // @ts-expect-error TS6133: q غير مستعمل في المعالج
  R('POST', '/auth/google/unlink', async (q?: any, body?: any, a?: any) => users.googleUnlink(db, a, { password: body.password, code: typeof body.code === 'string' ? body.code.trim() : undefined }, fails)); // H3: فكّ الربط بكلمة المرور والرمز
}

export { register };
