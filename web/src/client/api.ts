// M3.0: طلبات الخادم كما api() في core.js: JSON، ورمز الجلسة في authorization، ومؤشّر الصفحة التالية من x-next-cursor (M1.6.12)،
// وخطأ بالحالة والرمز ورسالة الخادم، وانقطاع الشبكة خطأ net. ولا يحفظ شيئاً. ومنذ M3.9.6 محاكاة الانقطاع (sim.ts) خطأ net قبل الإرسال.
import { simulating } from './sim.ts';
import { t } from '../i18n/t.ts';
import { srvText } from '../i18n/srv.ts';

export class ApiError extends Error {
  status: number;
  code: string;
  net: boolean;
  /** L.11: رمز رسالة الخادم وخاناتها (lib/i18n/srv.ts)، وmessage النص العربي كما كان. */
  key?: string;
  vars?: Readonly<Record<string, string | number>>;
  constructor(message: string, status = 0, code = '', net = false) {
    super(message);
    this.status = status;
    this.code = code;
    this.net = net;
  }
}
const keyed = (e: ApiError, obj: Record<string, unknown>): ApiError => {
  if (typeof obj.key === 'string') e.key = obj.key;
  if (obj.vars && typeof obj.vars === 'object') e.vars = obj.vars as Readonly<Record<string, string | number>>;
  e.message = srvText(e.message, e.key, e.vars); // L.12.17: بالكردية نص الرمز، وبالعربية الرسالة كما وصلت
  return e;
};
export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{
  ok: boolean; status: number; headers: { get(k: string): string | null }; json(): Promise<unknown>;
}>;
export type ApiResult = { body: Record<string, unknown>; next: string | null };
export type Api = (method: string, path: string, body?: unknown) => Promise<ApiResult>;

export function createApi(fetchFn: Fetch, token: () => string | null, base = ''): Api {
  return async (method, path, body) => {
    if (simulating()) throw new ApiError('net', 0, '', true);
    const tok = token();
    let r;
    try {
      r = await fetchFn(base + path, {
        method,
        headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ApiError('net', 0, '', true);
    }
    let j: unknown = {};
    try { j = await r.json(); } catch { j = {}; }
    const obj = (j && typeof j === 'object' ? j : {}) as Record<string, unknown>;
    if (!r.ok) throw keyed(new ApiError(typeof obj.message === 'string' ? obj.message : t('common.error'), r.status, typeof obj.error === 'string' ? obj.error : ''), obj);
    return { body: obj, next: r.headers.get('x-next-cursor') };
  };
}
