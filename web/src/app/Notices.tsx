// P4-U.2 (docs/migration-plan.md «P4-U: PR plan»): قائمة رسائل المنصة /notices («إشعارات المنصة») لكل الأدوار، بـ MessageView نفسه. وعرضها
// يسجّل قراءة ما ظهر منها غير مقروء وحده، ويُعلَّم «جديدة» في هذا العرض. والجرس والشريط في NoticeBar.tsx.
import { useEffect, useRef, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { MessageView } from '../msg/MessageView.tsx';
import { listOrder } from './notices.ts';
import { readShown, refreshNotices, useNotices } from './useNotices.ts';
import { AppShell } from './AppShell.tsx';
import { Close } from './NoticeBar.tsx';
import { load } from '../client/index.ts';
import { msg } from './session.ts';

export function Notices() {
  const sid = load(localStorage).auth?.store_id || '';
  const s = useNotices(sid), [err, setErr] = useState(''), fresh = useRef<Set<string> | null>(null), [, bump] = useState(0);
  useEffect(() => { void refreshNotices(sid, true); }, [sid]);
  // ما ظهر غير مقروء عند الفتح يُعلَّم «جديدة» ويُسجَّل مقروءاً
  useEffect(() => {
    if (!s.read || fresh.current) return;
    fresh.current = new Set(s.list.filter((m) => !m.read).map((m) => m.id)); bump((x) => x + 1);
    if (fresh.current.size) void readShown([...fresh.current]).catch((e) => setErr(msg(e)));
  }, [s.read, s.list]);
  // الترتيب بما كان عند الفتح: الجديدة أولاً ولو قُرئت الآن، فلا تقفز القائمة بعد التسجيل
  const f = fresh.current, list = listOrder(f ? s.list.map((m) => (f.has(m.id) ? { ...m, read: false } : m)) : s.list);
  return (
    <AppShell section="admin">
      <h1 className="text-[22px] font-extrabold">إشعارات المنصة</h1>
      <p className="text-muted">رسائل إدارة المنصة إلى متجرك. ويمكنك إغلاق التنبيهات منها هنا أو من اللافتة.</p>
      {!s.read ? <p className="text-muted">{s.err ? 'لا اتصال بالخادم: الإشعارات تحتاج الاتصال' : 'جارٍ التحميل…'}</p>
        : !list.length ? <p id="nt_empty" className="text-muted">لا إشعارات الآن.</p>
        : (
          <ul id="nt_list" className="flex flex-col gap-2">
            {list.map((m) => (
              <li key={m.id}>
                <MessageView m={m} actions={
                  <>
                    {fresh.current && fresh.current.has(m.id) ? <span className="rounded-full bg-gold/20 px-2 text-[12px] font-bold text-gold-ink">جديدة</span> : null}
                    {m.dismissible && !m.dismissed ? <Close id={m.id} onErr={setErr} /> : m.dismissed ? <span className="text-[12px] text-muted">مغلقة</span> : null}
                  </>
                } />
              </li>
            ))}
          </ul>
        )}
      {err ? <Alert tone="bad">{err}</Alert> : null}
    </AppShell>
  );
}
