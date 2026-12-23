// M1.6.4 (docs/migration-plan.md «M1.6: PR plan»): مسارات المستخدمين وTOTP وكلمة المرور من createApp في server.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. createApp يستدعي هذا الملف في موضع المسارات نفسه، فترتيب التسجيل كما كان.
import * as users from '../../domain/users.ts';
import { dbErrorKind } from '../../db/errors.ts';
import { clientOf } from '../../db/client-of.ts';
import { decodeCursor, tuple, pageOf, withNext } from '../page.ts'; // M1.6.12 (PERF-6): حدود القوائم بمؤشّر

function register(R?: any, { db, HttpErr, fails }: any = {}) {
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js
  R('GET', '/users', async (q?: any, b?: any, a?: any) => { // M1.6.12 (PERF-6): 500 في الصفحة بترتيب listUsers نفسه (rowid، وهو seq على PostgreSQL)
    const c = decodeCursor(q.after, tuple('number'));
    const got = await clientOf(db).all(`SELECT id,name,role,active,branch_id,totp_on,rowid AS k FROM users WHERE store_id=?${c ? ' AND rowid>?' : ''} ORDER BY rowid LIMIT 501`, c ? [a.store_id, c[0]] : [a.store_id]);
    const pg = pageOf(got, 500, (r?: any) => [Number(r.k)]);
    return withNext({ users: pg.rows.map(({ k, ...u }: any) => u) }, pg.next); // k مفتاح الترتيب وحده، لا يُعاد
  }, ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/users', async (q?: any, body?: any, a?: any) => {
    const br = await users.validateNewUser(db, a.store_id, body);
    try { return await users.insertUser(db, a, body, br); }
    catch (e: any) { if (dbErrorKind(e) === 'unique') throw new HttpErr(409, 'الاسم مستخدم', 'EXISTS'); throw e; }
  }, ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/users/update', async (q?: any, body?: any, a?: any) => users.updateUser(db, a, body), ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/auth/totp/setup', async (q?: any, body?: any, a?: any) => users.totpSetup(db, fails, a, body));
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/auth/totp/enable', async (q?: any, body?: any, a?: any) => users.totpEnable(db, a, body));
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/auth/totp/disable', async (q?: any, body?: any, a?: any) => users.totpDisable(db, a, body));
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/auth/password', async (q?: any, body?: any, a?: any) => users.changePassword(db, fails, a, body));
}

export { register };
