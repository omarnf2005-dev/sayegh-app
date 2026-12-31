// P3-U.6 (docs/migration-plan.md «P3-U: PR plan»): حوار إعادة قبول الشروط، يضعه الهيكل لكل الأدوار. يقرأ /legal/status عند الاتصال
// (مرة كل دقيقة على الأكثر في الصفحة، وعند عودة الاتصال)، فإن انتظر المتجر موافقة على مستند نُشر بطلب
// إعادة الموافقة فُتح الحوار للمالك: المستندات نصاً لا HTML، وخانة إقرار لا تُعلَّم مسبقاً، و«موافقة» بعدها، و«لاحقاً» تغلقه للصفحة
// فيبقى سطر بزر «مراجعة والموافقة». ومستند تسجيل لم يوافَق عليه قط بلا طلب إعادة الموافقة سطر بلا حوار. وغير المالك سطر وحده. ولا يمنع
// الحوار المزامنة ولا الإرسال (د6)، والخادم يرفض كتابات المالك المباشرة حتى الموافقة.
import { useEffect, useRef, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { api, msg } from './session.ts';
import { bgdt } from './subbar.ts';
import { RA_ACK, RA_DONE, RA_LEAD, RA_LEAD_SOFT, RA_OTHER, RA_TITLE, RA_TITLE_SOFT, acceptBody, blocking, type LegalDoc } from './reaccept.ts';
import { t } from '../i18n/t.ts';

const READ_EVERY = 60_000;
let cache: { sid: string; at: number; docs: LegalDoc[] } | null = null;
let later = ''; // المتجر الذي أُغلق حواره بـ «لاحقاً» في هذه الصفحة

export function Reaccept({ sid, role }: { sid: string; role: string }) {
  const owner = role === 'owner';
  const [docs, setDocs] = useState<LegalDoc[]>(() => (cache && cache.sid === sid ? cache.docs : []));
  const [open, setOpen] = useState(() => owner && !!cache && cache.sid === sid && blocking(cache.docs) && later !== sid), [ack, setAck] = useState(false), [busy, setBusy] = useState(false);
  const [err, setErr] = useState(''), [done, setDone] = useState(false);
  const first = useRef<HTMLHeadingElement>(null);

  async function read(force = false) {
    if (!force && cache && cache.sid === sid && Date.now() - cache.at < READ_EVERY) return;
    if (!navigator.onLine) return;
    try {
      const d = ((await api('GET', '/legal/status')).body as { pending?: LegalDoc[] }).pending || [];
      cache = { sid, at: Date.now(), docs: d }; setDocs(d);
      if (owner && blocking(d) && later !== sid) { setOpen(true); setAck(false); setErr(''); }
    } catch { /* يُعاد عند الطلب التالي، والخادم يحكم */ }
  }
  useEffect(() => {
    void read();
    const up = () => void read();
    addEventListener('online', up);
    return () => removeEventListener('online', up);
  }, [sid]);
  useEffect(() => { if (open) first.current?.focus(); }, [open]);

  async function accept() {
    setBusy(true); setErr('');
    try {
      await api('POST', '/legal/accept', acceptBody(docs));
      cache = { sid, at: Date.now(), docs: [] }; setDocs([]); setOpen(false); setDone(true);
    } catch (e) { setErr(msg(e)); void read(true); } finally { setBusy(false); }
  }
  const hard = blocking(docs);
  const close = () => { later = sid; setOpen(false); };

  if (done && !docs.length) return <div id="ra_done" role="status" className="border-b border-line bg-card px-4 py-2 text-[14px] text-ok md:px-6">{RA_DONE}</div>;
  if (!docs.length) return null;
  if (!owner) return hard ? <div id="ra_line" role="status" className="border-b border-warn/50 bg-card px-4 py-2 text-[14px] text-warn md:px-6">{RA_OTHER}</div> : null;
  return (
    <>
      {!open ? (
        <div id="ra_line" role="status" className={'flex flex-wrap items-center gap-3 border-b bg-card px-4 py-2 text-[14px] md:px-6 ' + (hard ? 'border-warn/50 text-warn' : 'border-line text-ink')}>
          <span className="flex-1 font-bold">{hard ? RA_TITLE : RA_TITLE_SOFT}</span>
          <Button onClick={() => { setOpen(true); setAck(false); setErr(''); }}>{t('reaccept.1')}</Button>
        </div>
      ) : null}
      {open ? (
        <div id="ra_dlg" role="dialog" aria-modal="true" aria-labelledby="ra_t" className="fixed inset-0 z-30 flex items-center justify-center bg-black/50 p-4"
          onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
          <div className="flex max-h-[90dvh] w-full max-w-xl flex-col gap-3 overflow-y-auto rounded-[14px] bg-card p-5">
            <h2 id="ra_t" ref={first} tabIndex={-1} className="text-title font-bold">{hard ? RA_TITLE : RA_TITLE_SOFT}</h2>
            <p className="text-[14px] text-muted">{hard ? RA_LEAD : RA_LEAD_SOFT}</p>
            {docs.map((d) => (
              <article key={d.kind} data-doc={d.kind} aria-labelledby={'ra_d_' + d.kind} className="flex flex-col gap-1 rounded-ctl border border-line p-3">
                <h3 id={'ra_d_' + d.kind} className="font-bold">{d.title}</h3>
                <p className="num text-[13px] text-muted">{t('reaccept.2')} {d.version}{d.published_at ? ' ' + t('reaccept.3') + ' ' + bgdt(d.published_at) : ''}</p>
                <div className="max-h-[40dvh] overflow-y-auto whitespace-pre-wrap leading-[1.9]">{d.text}</div>
              </article>
            ))}
            <div className="flex items-start gap-2">
              <input id="ra_ack" type="checkbox" className="mt-1.5 size-5 shrink-0" checked={ack} onChange={(e) => setAck(e.target.checked)} />
              <label htmlFor="ra_ack">{RA_ACK}</label>
            </div>
            {err ? <Alert tone="bad">{err}</Alert> : null}
            <div className="flex flex-wrap gap-2">
              <Button tone="primary" disabled={!ack || busy} onClick={() => void accept()}>{t('reaccept.4')}</Button>
              <Button onClick={close}>{t('reaccept.5')}</Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
