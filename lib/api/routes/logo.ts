// L.1 (plans/logo-plan.md): شعار المحل. POST /store-logo للمالك وحده، متصلاً (ليس عملية في الطابور، فلا تبقى 100 كيلوبايت في جهاز
// أو سجل عمليات)، و{logo: ''} يحذفه. GET /store-logo لكل مستخدمي المتجر: الصورة بنوعها وبصمتها في ETag، و304 حين يطابقها
// If-None-Match، وذاكرة سنة لا تتغير حين يُطلب بـ ?v=<البصمة> (الواجهة تطلبه هكذا، فتغيّر الشعار يغيّر العنوان)، و404 بلا شعار.
import * as logo from '../../domain/logo.ts';
import { HttpErr, FILE } from '../http.ts';
import { srv } from '../../i18n/srv.ts';

function register(R?: any, { db }: any = {}) {
  // @ts-expect-error TS6133: q غير مستعمل في المعالج
  R('POST', '/store-logo', async (q?: any, body?: any, a?: any) => logo.save(db, a.store_id, a.name, body && body.logo), ['owner']);
  // @ts-expect-error TS6133: b غير مستعمل في المعالج
  R('GET', '/store-logo', async (q?: any, b?: any, a?: any, rq?: any) => {
    const img = await logo.read(db, a.store_id);
    if (!img) throw new HttpErr(404, srv('logo.none'), 'NO_LOGO');
    const tag = '"' + img.hash + '"';
    const cache = q.v === img.hash ? 'private, max-age=31536000, immutable' : 'private, no-cache';
    if (rq && rq.inm === tag) return { [FILE]: { status: 304, headers: { etag: tag, 'cache-control': cache } } };
    return { [FILE]: { status: 200, headers: { 'content-type': img.mime, 'content-length': img.bytes.length, etag: tag, 'cache-control': cache }, body: img.bytes } };
  });
}

export { register };
