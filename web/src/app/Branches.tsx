// M3.9.2 (خطة M3.9، القرار 4): الفروع /app/branches للمالك وحده، كما V.br في public/mods1.js وبعناصر التصاميم المعتمدة (لا تصميم لها):
// الفروع بعدد القطع ووزنها وقيمتها بسعر اليوم، و«+ فرع» برمز إنجليزي واسم، و«تعطيل»/«تفعيل» إلا الرئيسي، ونقل قطعة جديدة أو كسر بين
// الفروع. والقيمة بقاعدة الخزينة الجديدة، ويقال تحت الجدول إن لم تُحتسب قطع بلا سعر لعيارها. ومنطقها في branches.ts. ولا كتابة قبل
// القراءة الأولى (hasRead).
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { AppShell } from './AppShell.tsx';
import { branches, brName, canSee, MOVE_SHOWN, moveItem, moveLabel, movable, saveBranch, toggleBranch, worthBy } from './branches.ts';
import { f } from './format.ts';
import { g } from './items.ts';
import { changed, hasRead, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { cur as curOf } from './currency.ts';
import { t } from '../i18n/t.ts';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const IN = 'min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3 text-ink';
const LBL = 'mb-0.5 block text-[13px] text-muted';
const TH = 'border-b border-line px-2.5 py-2 text-start font-bold', TD = 'border-b border-line px-2.5 py-2';
type Note = { tone: 'ok' | 'bad'; text: string };

export function Branches() {
  const s = useStored(), write = hasRead(s);
  const [adding, setAdding] = useState(false), [id, setId] = useState(''), [name, setName] = useState(''), [err, setErr] = useState('');
  const [q, setQ] = useState(''), [it, setIt] = useState(''), [to, setTo] = useState(''), [mErr, setMErr] = useState(''), [note, setNote] = useState<Note | null>(null);
  if (!canSee(s)) return <AppShell section="inv"><h1 className="text-screen font-extrabold">{t('branches.1')}</h1><Alert>{t('branches.2')}</Alert></AppShell>;
  const br = branches(s), by = worthBy(s), cur = curOf(s);
  const missing = Object.values(by).reduce((a, b) => a + b.missing, 0), active = br.filter((b) => b.active);
  const list = movable(s, q), shown = list.slice(0, MOVE_SHOWN), pick = shown.some((i) => i.id === it) ? it : shown[0]?.id || '';
  const dest = active.some((b) => b.id === to) ? to : active[0]?.id || '';
  const done = (n: Note) => { changed(); requestSync(); setNote(n); };
  const add = () => {
    try { const b = saveBranch(localStorage, id, name); setAdding(false); setId(''); setName(''); setErr(''); done({ tone: 'ok', text: t('branches.3') + ' ' + b.name }); }
    catch (e) { setErr((e as Error).message); }
  };
  const tog = (bid: string, a: boolean) => { try { toggleBranch(localStorage, s, bid, a); done({ tone: 'ok', text: (a ? t('branches.4') + ' ' : t('branches.5') + ' ') + brName(s, bid) }); } catch (e) { setNote({ tone: 'bad', text: (e as Error).message }); } };
  const move = () => {
    if (!pick || !dest) return;
    try { moveItem(localStorage, s, pick, dest); setMErr(''); done({ tone: 'ok', text: t('branches.6') + ' ' + brName(s, dest) }); }
    catch (e) { setMErr((e as Error).message); }
  };
  const exists = br.some((b) => b.id === id.trim());

  return (
    <AppShell section="inv">
      <div className="flex items-center gap-2.5">
        <h1 className="flex-1 text-screen font-extrabold">{t('branches.1')}</h1>
        {write ? <Button write tone="primary" aria-expanded={adding} aria-controls="br_f" onClick={() => { setAdding(!adding); setErr(''); }} className="min-h-[44px]">{t('branches.7')}</Button> : null}
      </div>
      {!write ? <Alert tone="warn">{t('branches.8')}</Alert> : null}
      {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}
      {adding && write ? (
        <section id="br_f" aria-labelledby="br_ft" className={CARD + ' flex flex-col gap-2'}>
          <h2 id="br_ft" className="text-[18px] font-extrabold">{t('branches.9')}</h2>
          <div className="grid gap-2 md:grid-cols-2">
            <div><label htmlFor="br_i" className={LBL}>{t('branches.10')}</label><input id="br_i" dir="ltr" placeholder="basra" maxLength={30} value={id} onChange={(e) => { setId(e.target.value); setErr(''); }} className={IN} /></div>
            <div><label htmlFor="br_n" className={LBL}>{t('branches.11')}</label><input id="br_n" maxLength={60} value={name} onChange={(e) => { setName(e.target.value); setErr(''); }} className={IN} /></div>
          </div>
          {exists ? <p className="text-[13px] text-warn">{t('branches.12')}</p> : null}
          {err ? <p id="br_err" role="alert" className="text-[13px] text-bad">{err}</p> : null}
          <Button write tone="primary" onClick={add} aria-describedby={err ? 'br_err' : undefined} className="self-start">{t('branches.13')}</Button>
        </section>
      ) : null}
      <section aria-label={t('branches.1')} className={CARD + ' min-w-0'}>
        <div className="overflow-x-auto">
          <table aria-label={t('branches.1')} className="w-full border-separate border-spacing-0 text-[14px]">
            <thead><tr className="text-muted"><th scope="col" className={TH}>{t('branches.14')}</th><th scope="col" className={TH}>{t('branches.15')}</th><th scope="col" className={TH}>{t('branches.16')}</th><th scope="col" className={TH}>{t('branches.17')}</th><th scope="col" className={TH}><span className="sr-only">{t('branches.18')}</span></th></tr></thead>
            <tbody>{br.map((b) => {
              const w = by[b.id] || { n: 0, w: 0, v: 0, missing: 0 };
              return (
                <tr key={b.id} data-br={b.id}>
                  <td className={TD}><b>{b.name}</b> <span className="num text-[12px] text-muted" dir="ltr">{b.id}</span>{b.active ? null : <span className="ms-1 inline-flex rounded-full border border-bad px-2 text-[12px] font-bold text-bad">{t('branches.19')}</span>}</td>
                  <td className={TD + ' num'}>{w.n}</td><td className={TD + ' num'}>{g(w.w)} {t('branches.20')}</td><td className={TD + ' num font-bold'}>{f(w.v)} {cur}</td>
                  <td className={TD}>{write && b.id !== 'main' ? <Button write className="min-h-[40px] px-3" onClick={() => tog(b.id, !b.active)}>{b.active ? t('branches.21') : t('branches.22')}</Button> : null}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        {missing ? <p className="mt-2 text-[13px] text-warn num">{missing} {t('branches.23')}</p> : null}
      </section>
      <section aria-labelledby="mv_t" className={CARD + ' flex flex-col gap-2'}>
        <h2 id="mv_t" className="text-[16px] font-extrabold">{t('branches.24')}</h2>
        {write ? (
          <>
            <div className="grid gap-2 md:grid-cols-3">
              <div><label htmlFor="mv_q" className={LBL}>{t('branches.25')}</label><input id="mv_q" type="search" placeholder={t('branches.26')} value={q} onChange={(e) => { setQ(e.target.value); setMErr(''); }} className={IN} /></div>
              <div><label htmlFor="mv_it" className={LBL}>{t('branches.27')}</label>
                <select id="mv_it" value={pick} onChange={(e) => { setIt(e.target.value); setMErr(''); }} className={IN}>{shown.map((i) => <option key={i.id} value={i.id}>{moveLabel(s, i)}</option>)}</select></div>
              <div><label htmlFor="mv_to" className={LBL}>{t('branches.28')}</label>
                <select id="mv_to" value={dest} onChange={(e) => { setTo(e.target.value); setMErr(''); }} className={IN}>{active.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
            </div>
            {list.length > MOVE_SHOWN ? <p className="text-[13px] text-muted num">{t('branches.29')} {MOVE_SHOWN} {t('branches.30')} {list.length}{t('branches.31')}</p> : null}
            {!list.length ? <p className="text-[13px] text-muted">{t('branches.32')}{q.trim() ? ' ' + t('branches.33') : ''}.</p> : null}
            {mErr ? <p id="mv_err" role="alert" className="text-[13px] text-bad">{mErr}</p> : null}
            <Button write tone="primary" disabled={!pick || !dest} onClick={move} aria-describedby={mErr ? 'mv_err' : undefined} className="self-start">{t('branches.34')}</Button>
          </>
        ) : null}
        <p className="text-[13px] text-muted">{t('branches.35')}</p>
      </section>
    </AppShell>
  );
}
