// M3.8.0: طلبات /admin/api كـ api() في public/admin.html: JSON، والرمز في authorization، والصفحة التالية من x-next-cursor (M1.6.12).
// 401 على غير /login يمحو الجلسة ويرمي «انتهت الجلسة — سجّل الدخول من جديد» كالقديمة (إن كانت الجلسة ما زالت برمز الطلب نفسه). ولا عمل دون اتصال (القرار 3): انقطاع الشبكة
// خطأ net برسالة واحدة. ولا يحفظ شيئاً من الأجوبة.
import { clearSession, readSession, type SessionStorage } from './session.ts';
import { t } from '../i18n/ar-admin.ts';
import { srvText } from '../i18n/srv.ts';

export const EXPIRED = t('adm_api_m.1');
export const OFFLINE = t('adm_api_m.2');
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
export type AdminFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string | Blob }) => Promise<Res>;
export type Result = { body: Record<string, unknown>; next: string | null };
export type AdminApi = {
  call(method: string, path: string, body?: unknown): Promise<Result>;
  all(path: string, fields: string[]): Promise<Record<string, unknown>>;
  file(path: string, failure: string, headers?: Record<string, string>): Promise<Blob>;
  upload(path: string, data: Blob): Promise<Result>;
};

export function createAdminApi(fetchFn: AdminFetch, storage: SessionStorage, onExpired: () => void = () => {}): AdminApi {
  const token = (): string => readSession(storage)?.token || '';
  const send = async (method: string, path: string, tok: string, body?: unknown, raw?: Blob, extra: Record<string, string> = {}): Promise<Res> => {
    try {
      if (raw) return await fetchFn(BASE + path, { method, headers: { 'content-type': 'application/octet-stream', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: raw }); // BK.5: ملف خام
      return await fetchFn(BASE + path, { method, headers: { 'content-type': 'application/json', ...extra, ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    } catch {
      throw new AdminApiError(OFFLINE, 0, '', true);
    }
  };
  // M3.8.2 (فشل CI على #277): 401 لطلب أُرسل برمز قديم لا يمحو جلسة جديدة ولا يعيد رسالة الانتهاء، فيُمحى وحده ما أُرسل الطلب به.
  const expire = (tok: string) => { if (tok && token() === tok) { clearSession(storage); onExpired(); } throw new AdminApiError(EXPIRED, 401, 'AUTH'); };
  const call = async (method: string, path: string, body?: unknown, raw?: Blob): Promise<Result> => {
    const tok = token(), r = await send(method, path, tok, body, raw);
    let j: unknown = {};
    try { j = await r.json(); } catch { j = {}; }
    const o = (j && typeof j === 'object' ? j : {}) as Record<string, unknown>;
    if (r.status === 401 && path !== '/login') expire(tok);
    if (!r.ok) throw new AdminApiError(typeof o.message === 'string' ? srvText(o.message, o.key, o.vars) : t('common.error'), r.status, typeof o.error === 'string' ? o.error : '', false, o.details);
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
  /** ملف بالرمز (الإيصال المرفق وCSV)، وفشله برسالة الشاشة. L3: وبترويسات إضافية (رمز التحقق لتنزيل نسخة)، وحينها رسالة الخادم إن كانت. */
  const file = async (path: string, failure: string, headers?: Record<string, string>): Promise<Blob> => {
    const tok = token(), r = await send('GET', path, tok, undefined, undefined, headers || {});
    if (r.status === 401) expire(tok);
    if (!r.ok) {
      let o: Record<string, unknown> = {};
      if (headers) { try { const j = await r.json(); if (j && typeof j === 'object') o = j as Record<string, unknown>; } catch { o = {}; } }
      throw new AdminApiError(typeof o.message === 'string' ? srvText(o.message, o.key, o.vars) : failure, r.status, typeof o.error === 'string' ? o.error : '');
    }
    return r.blob();
  };
  /** BK.5: ملف خام (نسخة احتياطية) بجواب JSON كـ call. */
  const upload = (path: string, data: Blob): Promise<Result> => call('POST', path, undefined, data);
  return { call: (m: string, p: string, b?: unknown) => call(m, p, b), all, file: (p: string, f: string, h?: Record<string, string>) => file(p, f, h), upload };
}
