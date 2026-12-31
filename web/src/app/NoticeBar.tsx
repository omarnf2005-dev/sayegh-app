// P4-U.2 (docs/migration-plan.md «P4-U: PR plan»): رسائل المنصة في المتجر لكل الأدوار: الجرس في الترويسة بعدد غير المقروء، والشريط تحت
// شريط الاشتراك (التحذير والحرجة غير المغلقة، حتى ثلاث)، وقائمة /notices («إشعارات المنصة»). والرسالة بـ MessageView نفسه الذي تعاين به
// اللوحة. وعرض القائمة يسجّل قراءة ما ظهر منها وحده، والإغلاق يُسجَّل في الخادم فلا تعود الرسالة على جهاز آخر. ولا تمنع شيئاً (د6).
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { MessageView } from '../msg/MessageView.tsx';
import { bannerOf, shownOf, unreadOf } from './notices.ts';
import { dismissOne, useNotices } from './useNotices.ts';
import { msg } from './session.ts';
import { t } from '../i18n/t.ts';

export const BELL = t('noticebar.1');
export const bellLabel = (n: number): string => (n ? BELL + ': ' + n + ' ' + t('noticebar.2') : BELL);

function BellIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

export function Bell({ sid }: { sid: string }) {
  const n = unreadOf(useNotices(sid).list);
  return (
    <Link to="/notices" aria-label={bellLabel(n)} className="relative inline-flex size-10 items-center justify-center rounded-full border border-line bg-card text-ink no-underline">
      <BellIcon />
      {n ? <span aria-hidden="true" className="num absolute -top-1 -end-1 min-w-5 rounded-full bg-bad px-1 text-center text-[11px] font-bold text-white">{n > 99 ? '99+' : n}</span> : null}
    </Link>
  );
}

export function Close({ id, onErr }: { id: string; onErr: (s: string) => void }) {
  const [busy, setBusy] = useState(false);
  return <Button disabled={busy} className="min-h-[36px] px-3 text-[13px]" onClick={async () => { setBusy(true); onErr(''); try { await dismissOne(id); } catch (e) { onErr(msg(e)); } finally { setBusy(false); } }}>{t('common.close')}</Button>;
}

export function NoticeBanner({ sid }: { sid: string }) {
  const { list } = useNotices(sid), [err, setErr] = useState('');
  const { shown, more } = bannerOf(list);
  if (!shown.length && !err) return null;
  return (
    <section id="nb" aria-label={t('noticebar.3')} className="flex flex-col gap-2 border-b border-line px-4 py-2 md:px-6">
      {shown.map((m) => <MessageView key={m.id} m={shownOf(m)} compact actions={m.dismissible ? <Close id={m.id} onErr={setErr} /> : null} />)}
      {more ? <Link to="/notices" className="text-[14px]">{t('common.and')}{more} {t('noticebar.4')}</Link> : null}
      {err ? <Alert tone="bad">{err}</Alert> : null}
    </section>
  );
}

