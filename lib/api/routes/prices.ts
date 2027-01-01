// M1.6.2 (docs/migration-plan.md «M1.6: PR plan»): مسارات مصدر أسعار الذهب التلقائي (IQWealth)، من register() في routes.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. register() في routes.js يستدعي هذا الملف بترتيب الأقسام نفسه، فترتيب التسجيل كما كان.
import { createRequire } from 'node:module';
import * as P from '../../domain/prices.ts';
import { strictNum } from '../../../validate.js';
import { clientOf } from '../../db/client-of.ts';
import { withStoreTx } from '../../db/store-lock.ts';
import { srv } from '../../i18n/srv.ts';

const require = createRequire(import.meta.url); // الاستيراد الكسول لـ ops.ts في /prices/source يبقى كسولاً

function register(R?: any, { db, need, HttpErr }: any = {}) {
  // ----- مصدر أسعار الذهب التلقائي (IQWealth) -----
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('POST', '/prices/source', async (q?: any, body?: any, a?: any) => {
    await withStoreTx(db, a.store_id, null, async (tx?: any) => { // 3b PR 9: معاملة مقفلة أولاً فيها القراءة والتحديث والتدقيق
      const st = await tx.one('SELECT * FROM stores WHERE id=?', [a.store_id]);
      need(['manual', 'iqwealth'].includes(body.source) && (body.review === undefined || typeof body.review === 'boolean'), 'مصدر غير صالح'); // review: «مراجعة قبل الاعتماد» أو «تلقائي مع الحماية» (0026)
      let key = st.iqw_key;
      if (typeof body.api_key === 'string' && body.api_key.trim()) {
        need(/^[\w.-]{8,200}$/.test(body.api_key.trim()), 'صيغة المفتاح غير صالحة');
        try { key = P.enc(body.api_key.trim()); } catch (e: any) { throw new HttpErr(400, e.message, 'NO_SECRET'); }
      }
      if (body.clear_key === true) key = '';
      const rv = body.review === undefined ? Number(st.iqw_review) : body.review ? 1 : 0;
      const ack = body.license === true ? 1 : body.license === false ? 0 : st.iqw_license;
      const iv = strictNum(body.interval ?? st.iqw_interval), oh = strictNum(body.override_h ?? st.iqw_override_h); // H1 (القرار 36): لا تقريب؛ الكسر والمنطقي والمصفوفة مرفوض
      need(Number.isInteger(iv) && iv >= 20 && iv <= 720, 'الفترة بين 20 و720 دقيقة (حصة الخطة المجانية 100 طلب/يوم)'); need(Number.isInteger(oh) && oh >= 1 && oh <= 48, 'مدة إيقاف الجلب بين 1 و48 ساعة');
      if (body.source === 'iqwealth') { need(key, 'أدخل مفتاح API أولاً'); need(ack, 'يجب الإقرار بشروط الاستخدام أولاً'); }
      await tx.run('UPDATE stores SET price_source=?,iqw_key=?,iqw_license=?,iqw_interval=?,iqw_override_h=?,iqw_review=?,iqw_pause_until=0 WHERE id=?', [body.source, key, ack, iv, oh, rv, a.store_id]);
      await require('../../domain/ops.ts').audit(db, a.store_id, a.name, 'مصدر الأسعار', `المصدر: ${body.source === 'iqwealth' ? 'IQWealth تلقائي' : 'يدوي'} · كل ${iv} دقيقة · ${rv ? srv('prices.mode_review') : srv('prices.mode_auto')}${typeof body.api_key === 'string' && body.api_key.trim() ? ' · تم تحديث المفتاح' : ''}`, Date.now(), tx);
    });
    return { ok: true };
  }, ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('POST', '/prices/test', async (q?: any, body?: any, a?: any) => P.testConnection(db, a.store_id, typeof body.api_key === 'string' && body.api_key.trim() ? body.api_key.trim() : null), ['owner']);
  // @ts-expect-error TS6133: q وbody غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('POST', '/prices/sync-now', async (q?: any, body?: any, a?: any) => {
    const st: any = await clientOf(db).one('SELECT price_source FROM stores WHERE id=?', [a.store_id]); need(st.price_source === 'iqwealth', 'المصدر الحالي يدوي');
    return P.syncStore(db, a.store_id, { force: true });
  }, ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('POST', '/prices/apply-pending', async (q?: any, body?: any, a?: any) => { const r = await P.applyPending(db, a.store_id, a.name, undefined, body.prices ?? null); need(r.ok, r.message); return r; }, ['owner']);
}

export { register };
