// M3.9.4 (خطة M3.9، القرار 6): «API المفتوح» بلا React، كما V.api وakNew وakRevoke في public/mods4.js، للمالك وحده كما الخادم.
// القائمة طلب مباشر بصفحات (x-next-cursor) لا تُحفظ في التخزين المشترك، والمفتاح الجديد يعيده الخادم مرة واحدة فلا يمرّ هذا الملف به
// إلى أي تخزين ولا سجل ولا رابط: يعيده لمن طلبه وحده.
import { ApiError, type Api, type State } from '../client/index.ts';

export type Key = { id: string; name: string; prefix: string; sandbox: boolean; scopes: string; created_at: number; last_used?: number | null; active: boolean };
export const NAME_MAX = 60;
export const SCOPES: [string, string][] = [['read', 'قراءة (مخزون، مبيعات، أسعار، تقارير)'], ['pos', 'إشعارات POS'], ['read,pos', 'الاثنان']];
export const canSee = (s: State): boolean => s.auth?.user.role === 'owner';
export const NET = 'يتطلب اتصالاً بالإنترنت';
const err = (e: unknown): string => (e instanceof ApiError && !e.net ? e.message : NET);

/** «اسم المفتاح مطلوب» كما akNew والخادم (فارغاً أو فوق 60 حرفاً بعد القص). */
export const nameProblem = (name: string): string | null => { const n = name.trim(); return !n || n.length > NAME_MAX ? 'اسم المفتاح مطلوب' : null; };
export const keysUrl = (after?: string | null): string => (after ? '/apikeys?after=' + encodeURIComponent(after) : '/apikeys');

/** صفحة من المفاتيح: الأحدث أولاً، 200 في الصفحة، والتالية في next. */
export async function listKeys(api: Api, after?: string | null): Promise<{ rows: Key[]; next: string | null } | string> {
  try { const r = await api('GET', keysUrl(after)); return { rows: (Array.isArray(r.body.rows) ? r.body.rows : []) as Key[], next: r.next || null }; }
  catch (e) { return err(e); }
}
/** «إنشاء المفتاح» كما akNew: الاسم مقصوصاً والصلاحية والنوع. يعيد المفتاح وملاحظة الخادم، أو رسالة الخطأ. */
export async function createKey(api: Api, f: { name: string; scopes: string; sandbox: boolean }): Promise<{ key: string; note: string } | string> {
  const p = nameProblem(f.name); if (p) return p;
  try { const r = await api('POST', '/apikeys', { name: f.name.trim(), scopes: f.scopes, sandbox: f.sandbox }); return { key: String(r.body.key), note: String(r.body.note || '') }; }
  catch (e) { return err(e); }
}
/** «إلغاء» كما akRevoke (بعد التأكيد في الشاشة). يعيد رسالة الخطأ أو null. */
export async function revokeKey(api: Api, id: string): Promise<string | null> {
  try { await api('POST', '/apikeys/revoke', { id }); return null; } catch (e) { return err(e); }
}
/** التوثيق السريع كما V.api، بعنوان الخادم نفسه وبلا مفتاح حقيقي. */
export const docs = (base: string): string => `curl ${base}/api/v1/prices -H "x-api-key: dhs_live_…"
curl "${base}/api/v1/sales?from=1700000000000" -H "x-api-key: …"
curl ${base}/api/v1/inventory -H "x-api-key: …"
curl "${base}/api/v1/reports/daily?date=2026-11-10" -H "x-api-key: …"

# إشعار دفع من مزوّد POS (صلاحية pos)
curl -X POST ${base}/pos/webhook -H "x-api-key: …" -H "content-type: application/json" -d '{"tx_id":"123456","amount":542500}'`;
