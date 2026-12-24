// M3.8.0: طلبات /admin/api كـ api() في public/admin.html: JSON، والرمز في authorization، والصفحة التالية من x-next-cursor (M1.6.12).
// 401 على غير /login يمحو الجلسة ويرمي «انتهت الجلسة — سجّل الدخول من جديد» كالقديمة. ولا عمل دون اتصال (القرار 3): انقطاع الشبكة
// خطأ net برسالة واحدة. ولا يحفظ شيئاً من الأجوبة.
import { clearSession, readSession, type SessionStorage } from './session.ts';

export const EXPIRED = 'انتهت الجلسة — سجّل الدخول من جديد';
export const OFFLINE = 'لوحة المنصة تحتاج اتصالاً بالخادم.';
export const BASE = '/admin/api';

export class AdminApiError extends Error {
  status: number;
  code: string;
  net: boolean;
  details: unknown;
  constructor(message: string, status = 0, code = '', net = false, details: unknown = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.net = net;
    this.details = details;
  }
}
type Res = { ok: boolean; status: number; headers: { get(k: string): string | null }; json(): Promise<unknown>; blob(): Promise<Blob> };
export type AdminFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<Res>;
export type Result = { body: Record<string, unknown>; next: string | null };
export type AdminApi = {
  call(method: string, path: string, body?: unknown): Promise<Result>;
  all(path: string, fields: string[]): Promise<Record<string, unknown>>;
  file(path: string, failure: string): Promise<Blob>;
};

export function createAdminApi(fetchFn: AdminFetch, storage: SessionStorage, onExpired: () => void = () => {}): AdminApi {
  const headers = (): Record<string, string> => { const s = readSession(storage); return { 'content-type': 'application/json', ...(s ? { authorization: 'Bearer ' + s.token } : {}) }; };
  const send = async (method: string, path: string, body?: unknown): Promise<Res> => {
    try {
      return await fetchFn(BASE + path, { method, headers: headers(), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    } catch {
      throw new AdminApiError(OFFLINE, 0, '', true);
    }
  };
  const expire = () => { clearSession(storage); onExpired(); throw new AdminApiError(EXPIRED, 401, 'AUTH'); };
  const call = async (method: string, path: string, body?: unknown): Promise<Result> => {
    const r = await send(method, path, body);
    let j: unknown = {};
    try { j = await r.json(); } catch { j = {}; }
    const o = (j && typeof j === 'object' ? j : {}) as Record<string, unknown>;
    if (r.status === 401 && path !== '/login') expire();
    if (!r.ok) throw new AdminApiError(typeof o.message === 'string' ? o.message : 'خطأ', r.status, typeof o.error === 'string' ? o.error : '', false, o.details);
    return { body: o, next: r.headers.get('x-next-cursor') };
  };
  /** القوائم القصيرة كلها كـ apiAll في القديمة: تجمع الصفحات حتى 100 صفحة بعد الأولى. */
  const all = async (path: string, fields: string[]): Promise<Record<string, unknown>> => {
    const first = await call('GET', path), out = { ...first.body };
    let next = first.next;
    for (let i = 0; next && i < 100; i++) {
      const n = await call('GET', path + (path.includes('?') ? '&' : '?') + 'after=' + encodeURIComponent(next));
      for (const f of fields) out[f] = ([] as unknown[]).concat((out[f] as unknown[]) || [], (n.body[f] as unknown[]) || []);
      next = n.next;
    }
    return out;
  };
  /** ملف بالرمز (الإيصال المرفق وCSV)، وفشله برسالة الشاشة. */
  const file = async (path: string, failure: string): Promise<Blob> => {
    const r = await send('GET', path);
    if (r.status === 401) expire();
    if (!r.ok) throw new AdminApiError(failure, r.status);
    return r.blob();
  };
  return { call, all, file };
}
