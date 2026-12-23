// M1.6.3 (docs/migration-plan.md «M1.6: PR plan»): مسارات المستندات القانونية من createApp في server.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. createApp يستدعي هذا الملف في الموضع نفسه، فترتيب التسجيل كما كان.
import * as legal from '../../domain/legal.ts';
import { audit } from '../../domain/ops.ts';
import { withStoreTx } from '../../db/store-lock.ts';

function register(R?: any, { db, need, HttpErr }: any = {}) {
  R('GET', '/legal/current', async (q?: any) => { need(legal.KINDS.includes(q.kind), 'نوع المستند غير صالح'); const d = await legal.current(db, q.kind); if (!d) throw new HttpErr(404, 'لا يوجد مستند منشور', 'NOT_FOUND'); return legal.view(db, d); });
  // @ts-expect-error TS6133: q وb غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('GET', '/legal/status', async (q?: any, b?: any, a?: any) => ({ pending: await legal.pendingFor(db, a.store_id), signup_kinds: legal.SIGNUP_KINDS }));
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في server.js (لا تغيير في النقل)
  R('POST', '/legal/accept', async (q?: any, body?: any, a?: any, rq?: any) => {
    const docs: any[] = []; for (const x of (Array.isArray(body.docs) ? body.docs : [])) { const d = await legal.current(db, String(x && x.kind)); need(d && d.version === Number(x.version), 'إصدار المستند غير حالي — حدّث الصفحة'); docs.push(d); }
    need(docs.length, 'لا مستندات للموافقة');
    await withStoreTx(db, a.store_id, null, async (t?: any) => { // 3b PR 10: الموافقات وتدقيقها معاملة مقفلة واحدة
      const now = Date.now();
      await legal.record(db, a.store_id, a.id, docs, rq.ip, now, t); await audit(db, a.store_id, a.name, 'قانوني', 'موافقة على ' + docs.map((d?: any) => `${legal.KIND_LABEL[d.kind]} v${d.version}`).join('، '), now, t);
    });
    return { ok: true };
  }, ['owner']);
}

export { register };
