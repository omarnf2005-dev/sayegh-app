// M1.6.2 (docs/migration-plan.md «M1.6: PR plan»): مسارات الأرشيف الشهري، ثم /pos/tx الذي يليه في ترتيب التسجيل، من register() في routes.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. register() في routes.js يستدعي هذا الملف بترتيب الأقسام نفسه، فترتيب التسجيل كما كان.
import { clientOf } from '../../db/client-of.ts';
import { archiveMonths, listArchives, readArchive } from '../../domain/archive.ts';

function register(R?: any, { db, need, archiveDir, PRIV }: any = {}) {
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/archive/list', async (q?: any, b?: any, a?: any) => ({ rows: listArchives(archiveDir, a.store_id) }), PRIV);
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/archive/get', async (q?: any, b?: any, a?: any) => { const r = readArchive(archiveDir, a.store_id, String(q.m || '')); need(r, 'الأرشيف غير موجود'); return r; }, PRIV);
  // @ts-expect-error TS6133: q وbody غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('POST', '/archive/run', async (q?: any, body?: any, a?: any) => ({ created: (await archiveMonths(db, archiveDir, Date.now(), a.store_id)).length }), ['owner']); // متجر المالك وحده
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('GET', '/pos/tx', async (q?: any, b?: any, a?: any) => ({ rows: await clientOf(db).all('SELECT * FROM pos_tx WHERE store_id=? ORDER BY t DESC LIMIT 200', [a.store_id]) }), PRIV);
}

export { register };
