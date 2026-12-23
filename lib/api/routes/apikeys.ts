// M1.6.2 (docs/migration-plan.md «M1.6: PR plan»): مسارات مفاتيح API المفتوح، من register() في routes.js بلا تغيير منطق ولا حذف سطر؛
// الأنواع وحدها مضافة وتُمحى عند التجريد. register() في routes.js يستدعي هذا الملف بترتيب الأقسام نفسه، فترتيب التسجيل كما كان.
import crypto from 'node:crypto';
import { clientOf } from '../../db/client-of.ts';
import { withStoreTx } from '../../db/store-lock.ts';
import { decodeCursor, tuple, pageOf, withNext } from '../page.ts'; // M1.6.12 (PERF-6): حدود القوائم بمؤشّر

function register(R?: any, { db, need, sha }: any = {}) {
  // ----- مفاتيح API المفتوح -----
  // @ts-expect-error TS6133: b غير مستعمل في المعالج، كما كان في routes.js
  R('GET', '/apikeys', async (q?: any, b?: any, a?: any) => { // M1.6.12 (PERF-6): 200 في الصفحة، الأحدث أولاً والمعرّف يكسر التعادل
    const c = decodeCursor(q.after, tuple('number', 'string'));
    const got = await clientOf(db).all(`SELECT id,name,prefix,sandbox,scopes,created_at,last_used,active FROM api_keys WHERE store_id=?${c ? ' AND (created_at<? OR (created_at=? AND id<?))' : ''} ORDER BY created_at DESC, id DESC LIMIT 201`, c ? [a.store_id, c[0], c[0], c[1]] : [a.store_id]);
    const pg = pageOf(got, 200, (r?: any) => [r.created_at, r.id]);
    return withNext({ rows: pg.rows.map((r?: any) => ({ ...r, sandbox: !!r.sandbox, active: !!r.active })) }, pg.next);
  }, ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('POST', '/apikeys', async (q?: any, body?: any, a?: any) => {
    const name = String(body.name || '').trim(); need(name && name.length <= 60, 'اسم المفتاح مطلوب');
    const scopes = ['read', 'pos', 'read,pos'].includes(body.scopes) ? body.scopes : 'read', sandbox = body.sandbox === true ? 1 : 0;
    const key = `dhs_${sandbox ? 'test' : 'live'}_${crypto.randomBytes(20).toString('hex')}`, id = crypto.randomUUID();
    await withStoreTx(db, a.store_id, null, (tx?: any) => tx.run('INSERT INTO api_keys(id,store_id,name,prefix,key_hash,sandbox,scopes,created_at) VALUES(?,?,?,?,?,?,?,?)', [id, a.store_id, name, key.slice(0, 13), sha(key), sandbox, scopes, Date.now()]));
    return { id, key, note: 'احتفظ بالمفتاح الآن — لن يُعرض مرة أخرى.' };
  }, ['owner']);
  // @ts-expect-error TS6133: q غير مستعمل في المعالج، كما كان في routes.js (لا تغيير في النقل)
  R('POST', '/apikeys/revoke', async (q?: any, body?: any, a?: any) => { const r: any = await withStoreTx(db, a.store_id, null, (tx?: any) => tx.run('UPDATE api_keys SET active=0 WHERE id=? AND store_id=?', [String(body.id || ''), a.store_id])); need(r.changes, 'مفتاح غير موجود'); return { ok: true }; }, ['owner']);
}

export { register };
