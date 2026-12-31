// M1.6.4 (docs/migration-plan.md «M1.6: PR plan»): مسارات المستخدمين وTOTP وكلمة المرور من createApp في server.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. createApp يستدعي هذا الملف في موضع المسارات نفسه، فترتيب التسجيل كما كان.
import * as users from '../../domain/users.ts';
import { dbErrorKind } from '../../db/errors.ts';
import { decodeCursor, tuple, withNext } from '../page.ts'; // M1.6.12 (PERF-6): حدود القوائم بمؤشّر
import { srv } from '../../i18n/srv.ts';

function register(R?: any, { db, HttpErr, fails }: any = {}) {
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في server.js
  R('GET', '/users', async (q?: any, b?: any, a?: any) => { // M1.6.12 (PERF-6): 500 في الصفحة؛ والعبارة في users.listUsersPage منذ M3.2.6
    const { users: rows, next } = await users.listUsersPage(db, a.store_id, decodeCursor(q.after, tuple('number')), a.role === 'manager' ? a.branch_id || 'main' : undefined);
    return withNext({ users: rows }, next);
  }, ['owner', 'manager']); // BM.3: المدير يرى مستخدمي فرعه
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/users', async (q?: any, body?: any, a?: any) => {
    const br = await users.validateNewUser(db, a.store_id, body, undefined, a);
    try { return await users.insertUser(db, a, body, br); }
    catch (e: any) { if (dbErrorKind(e) === 'unique') throw new HttpErr(409, srv('users.name_taken'), 'EXISTS'); throw e; }
  }, ['owner', 'manager']); // BM.3: المدير يضيف بائعاً في فرعه
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/users/update', async (q?: any, body?: any, a?: any) => users.updateUser(db, a, body), ['owner', 'manager']); // BM.3: المدير لبائعي فرعه وحدهم
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/auth/totp/setup', async (q?: any, body?: any, a?: any) => users.totpSetup(db, fails, a, body));
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/auth/totp/enable', async (q?: any, body?: any, a?: any) => users.totpEnable(db, a, body));
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/auth/totp/disable', async (q?: any, body?: any, a?: any) => users.totpDisable(db, fails, a, body)); // FX.1: بعدّاد فشل الإعداد
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/auth/password', async (q?: any, body?: any, a?: any) => users.changePassword(db, fails, a, body));
}

export { register };
