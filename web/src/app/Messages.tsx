// M3.9.1 (خطة M3.9، القرار 3): رسائل واتساب /app/messages للمالك وحده، كما V.wa في public/mods1.js وبعناصر التصاميم المعتمدة (لا تصميم
// لها، وتصميمها الجديد في P4): «كيف يعمل» ورقم المدير، ثم «جاهزة للإرسال» بـ «فتح واتساب» و«إهمال»، و«فُتحت وتنتظر تأكيد الإرسال»
// بـ «إعادة الفتح» و«تم الإرسال ✓»، و«تذكيرات أمانات مقترحة» بـ «تجهيز وفتح واتساب»، و«سجل الإرسال (آخر 15)». ومنطقها في messages.ts.
// ولا أزرار قبل القراءة الأولى (hasRead).
import { useState, type ReactNode } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { dt, tm } from './format.ts';
import { canSee, markWa, nameOf, openWa, prepare, SENT_SHOWN, suggestions, waGroups, type Wa } from './messages.ts';
import { changed, hasRead, useStored } from './store-hook.ts';
import { TPL_LBL } from './templates.ts';
import { requestSync } from './useSync.ts';
import { t } from '../i18n/t.ts';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const TAG = 'inline-flex whitespace-nowrap rounded-full border px-2.5 text-[12px] font-bold ';
const ROW = 'flex flex-col gap-2 border-b border-line py-3 last:border-0 md:flex-row md:items-center';

function Card({ id, title, n, children, empty }: { id: string; title: string; n?: number; children: ReactNode[]; empty: string }) {
  return (
    <section aria-labelledby={id} className={CARD}>
      <h2 id={id} className="text-[16px] font-extrabold">{title}{n === undefined ? '' : ' (' + n + ')'}</h2>
      {children.length ? <ul>{children}</ul> : <p className="py-2 text-[13px] text-muted">{empty}</p>}
    </section>
  );
}
const Kind = ({ k, tone = 'border-line text-muted' }: { k: string; tone?: string }) => <span className={TAG + tone}>{TPL_LBL[k] || k}</span>;

export function Messages() {
  const s = useStored(), write = hasRead(s), [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  if (!canSee(s)) return <AppShell section="cu"><h1 className="text-screen font-extrabold">{t('msgs.1')}</h1><Alert>{t('msgs.2')}</Alert></AppShell>;
  const g = waGroups(s), sg = suggestions(s), mgr = String(((s.st || {}) as { manager_wa?: string }).manager_wa || '');
  const done = () => { changed(); requestSync(); };
  const go = (w: Wa) => { const link = openWa(localStorage, s, w.id); done(); if (link) open(link, '_blank', 'noopener'); };
  const mark = (w: Wa, st: 'sent' | 'dismissed') => { markWa(localStorage, w.id, st); done(); };
  const who = (w: Wa) => <b>{nameOf(s, w)}</b>;

  return (
    <AppShell section="cu">
      <div className="flex items-center gap-2.5">
        <h1 className="flex-1 text-screen font-extrabold">{t('msgs.1')}</h1>
        <Link to="/customers" className="font-bold">{t('msgs.3')}</Link>
      </div>
      <Alert>
        {t('msgs.4')}
        <span className="mt-1 block">{mgr ? <>{t('msgs.5')} <b className="num">{mgr}</b> {t('msgs.6')}</> : <b className="text-warn">{t('msgs.7')} <Link to="/store-settings">{t('msgs.8')}</Link>.</b>}</span>
      </Alert>
      {!write ? <Alert tone="warn">{t('msgs.9')}</Alert> : null}
      {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}
      <Card id="wa_q" title={t('msgs.10')} n={g.pending.length} empty={t('msgs.11')}>
        {g.pending.map((w) => (
          <li key={w.id} data-wa={w.id} className={ROW}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">{who(w)} <Kind k={w.kind} /></div>
              <p className="whitespace-pre-wrap text-[13px] text-muted">{w.text}</p>
              <p className="num text-[12px] text-muted">{t('msgs.12')} {w.by || ''} · {tm(w.t)}</p>
            </div>
            {write ? <div className="grid grid-cols-2 gap-1.5 md:flex"><Button write tone="primary" className="min-h-[44px]" onClick={() => go(w)}>{t('msgs.13')}</Button><Button write className="min-h-[44px]" onClick={() => mark(w, 'dismissed')}>{t('msgs.14')}</Button></div> : null}
          </li>
        ))}
      </Card>
      <Card id="wa_o" title={t('msgs.15')} n={g.opened.length} empty="—">
        {g.opened.map((w) => (
          <li key={w.id} data-wa={w.id} className={ROW}>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{who(w)} <Kind k={w.kind} /></div>
            {write ? <div className="grid grid-cols-2 gap-1.5 md:flex"><Button write className="min-h-[44px]" onClick={() => go(w)}>{t('msgs.16')}</Button><Button write tone="primary" className="min-h-[44px]" onClick={() => mark(w, 'sent')}>{t('msgs.17')}</Button></div> : null}
          </li>
        ))}
      </Card>
      <Card id="wa_s" title={t('msgs.18')} n={sg.length} empty={t('msgs.19')}>
        {sg.map(({ a, k, ref }) => (
          <li key={ref} data-sg={a.item_id} className={ROW}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2"><b>{a.customer}</b> <Kind k={k} tone={k === 'amanat_late' ? 'border-bad text-bad' : 'border-warn text-warn'} /></div>
              <p className="num text-[13px] text-muted">{a.name ? a.name + ' · ' : ''}{t('msgs.20')} {a.due}</p>
            </div>
            {write ? <Button write tone="primary" className="min-h-[44px]" onClick={() => {
              const r = prepare(localStorage, s, a); setNote({ tone: r.ok ? 'ok' : 'bad', text: r.message });
              if (r.ok) { done(); if (r.link) open(r.link, '_blank', 'noopener'); }
            }}>{t('msgs.21')}</Button> : null}
          </li>
        ))}
      </Card>
      <Card id="wa_l" title={t('msgs.22') + ' ' + SENT_SHOWN + ')'} empty={t('msgs.23')}>
        {g.sent.map((w) => (
          <li key={w.id} data-wa={w.id} className="flex justify-between gap-2 border-b border-line py-2 text-[14px] last:border-0">
            <span>{nameOf(s, w)} · {TPL_LBL[w.kind] || w.kind}</span><span className="num text-[13px] text-muted">{dt(w.t)} {tm(w.t)}</span>
          </li>
        ))}
      </Card>
    </AppShell>
  );
}
