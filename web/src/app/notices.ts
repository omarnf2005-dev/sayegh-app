// P4-U.1 (docs/migration-plan.md «P4-U: PR plan»): رسائل المنصة في المتجر بلا React: ما يعيده GET /messages، وغير المقروء، والشريط، وترتيب
// القائمة، وما يُسجَّل مقروءاً (ما ظهر في القائمة وحده، كما يطلب phase-4.md)، والإغلاق. والخادم يحسب read وbanner، والواجهة تتبعه.
// ولا تُحفظ الرسائل في التخزين، ولا تمنع المزامنة ولا العمل.
import { lang } from '../i18n/lang.ts';
export type Notice = {
  id: string; title: string; body: string; kind: string; starts_at: number; ends_at: number | null; dismissible: boolean;
  delivered_at: number; read: boolean; dismissed: boolean; banner: boolean;
  title_ckb?: string; body_ckb?: string; // L.12.18: بالكردية، اختياريان معاً
};
type Call = (method: string, path: string, body?: unknown) => Promise<{ body: unknown }>;

/** L.12.18: ما يُعرض من الرسالة بلغة الشاشة: بالكردية عنوانها ونصها الكرديان إن كُتبا معاً، وإلا العربية كما هي. */
export const shownOf = (m: Notice, l: string = lang()): Notice => (l === 'ckb' && m.title_ckb && m.body_ckb ? { ...m, title: m.title_ckb, body: m.body_ckb } : m);
export const READ_MAX = 100; // READ_MAX في lib/domain/messages.ts
export const BANNER_MAX = 3;

/** غير المقروء: ما لم يُقرأ ولم يُغلق، كـ unread في جواب الخادم. */
export const unreadOf = (list: readonly Notice[]): number => list.filter((m) => !m.read).length;
/** الشريط: التحذير والحرجة غير المغلقة (banner من الخادم)، أحدثها أولاً، حتى ثلاث والباقي عدداً. */
export function bannerOf(list: readonly Notice[]): { shown: Notice[]; more: number } {
  const all = list.filter((m) => m.banner && !m.dismissed).sort((a, b) => b.starts_at - a.starts_at || (a.id < b.id ? 1 : -1));
  return { shown: all.slice(0, BANNER_MAX), more: Math.max(0, all.length - BANNER_MAX) };
}
/** القائمة: غير المقروء أولاً، ثم الأحدث. */
export const listOrder = (list: readonly Notice[]): Notice[] =>
  [...list].sort((a, b) => Number(a.read) - Number(b.read) || b.starts_at - a.starts_at || (a.id < b.id ? 1 : -1));
/** ما يُرسل إلى /messages/read: غير المقروء مما ظهر، بدفعات من 100. */
export function readBatches(list: readonly Notice[], shownIds: readonly string[]): string[][] {
  const want = new Set(shownIds), ids = list.filter((m) => !m.read && want.has(m.id)).map((m) => m.id), out: string[][] = [];
  for (let i = 0; i < ids.length; i += READ_MAX) out.push(ids.slice(i, i + READ_MAX));
  return out;
}
/** بعد القراءة أو الإغلاق في الخادم: الحالة على الجهاز كما سيعيدها الخادم. */
export const afterRead = (list: readonly Notice[], ids: readonly string[]): Notice[] => { const s = new Set(ids); return list.map((m) => (s.has(m.id) ? { ...m, read: true } : m)); };
export const afterDismiss = (list: readonly Notice[], id: string): Notice[] => list.map((m) => (m.id === id ? { ...m, read: true, dismissed: true, banner: false } : m));

/** الطلبات. */
export async function fetchNotices(call: Call): Promise<Notice[]> {
  const b = (await call('GET', '/messages')).body as { messages?: Notice[] };
  return Array.isArray(b.messages) ? b.messages : [];
}
export async function markRead(call: Call, list: readonly Notice[], shownIds: readonly string[]): Promise<Notice[]> {
  let out = [...list];
  for (const ids of readBatches(out, shownIds)) { await call('POST', '/messages/read', { ids }); out = afterRead(out, ids); }
  return out;
}
export async function dismissNotice(call: Call, list: readonly Notice[], id: string): Promise<Notice[]> {
  await call('POST', '/messages/dismiss', { id });
  return afterDismiss(list, id);
}
