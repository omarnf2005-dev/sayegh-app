// P4-U.2 (docs/migration-plan.md «P4-U: PR plan»): رسائل المنصة في الصفحة، يتشاركها الجرس والشريط والقائمة. تُقرأ من GET /messages عند
// فتح الصفحة متصلاً، وبعد كل مزامنة ناجحة (dhahab:synced من useSync) وعند عودة الاتصال، مرة كل دقيقة على الأكثر، وفوراً حين تفتح
// القائمة. ولا تُحفظ في التخزين: دون اتصال يبقى ما قُرئ في الصفحة. ولا تمنع المزامنة ولا العمل، وفشل القراءة لا يظهر إلا في القائمة.
import { useEffect, useSyncExternalStore } from 'react';
import { api } from './session.ts';
import { dismissNotice, fetchNotices, markRead, type Notice } from './notices.ts';
import { t } from '../i18n/t.ts';

export const READ_EVERY = 60_000;
export const SYNCED_EV = 'dhahab:synced';
type St = { sid: string; list: Notice[]; at: number; read: boolean; err: string };
let st: St = { sid: '', list: [], at: 0, read: false, err: '' };
const subs = new Set<() => void>();
const set = (x: Partial<St>) => { st = { ...st, ...x }; subs.forEach((f) => f()); };
let busy: Promise<void> | null = null;

/** القراءة: لا تُعاد قبل دقيقة إلا بـ force، ولا تعمل دون اتصال. */
export function refreshNotices(sid: string, force = false): Promise<void> {
  if (st.sid !== sid) set({ sid, list: [], at: 0, read: false, err: '' });
  if (busy) return busy;
  if (!force && st.read && Date.now() - st.at < READ_EVERY) return Promise.resolve();
  if (!navigator.onLine) return Promise.resolve();
  busy = (async () => {
    try { const list = await fetchNotices(api); if (st.sid === sid) set({ list, at: Date.now(), read: true, err: '' }); }
    catch (e) { if (st.sid === sid) set({ err: e instanceof Error ? e.message : t('unot.1') }); }
    finally { busy = null; }
  })();
  return busy;
}
export async function readShown(ids: readonly string[]): Promise<void> { set({ list: await markRead(api, st.list, ids) }); }
export async function dismissOne(id: string): Promise<void> { set({ list: await dismissNotice(api, st.list, id) }); }

export function useNotices(sid: string): St {
  const s = useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => st, () => st);
  useEffect(() => {
    void refreshNotices(sid);
    const again = () => void refreshNotices(sid);
    addEventListener(SYNCED_EV, again); addEventListener('online', again);
    return () => { removeEventListener(SYNCED_EV, again); removeEventListener('online', again); };
  }, [sid]);
  return s.sid === sid ? s : { sid, list: [], at: 0, read: false, err: '' };
}
