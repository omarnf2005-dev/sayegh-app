// M3.4.4 (خطة M3.4): الفواتير /app/invoices للأدوار الثلاثة، بسلوك V.iv وivl في public/core.js: «آخر 7 أيام — نسخ غير قابلة للتعديل»، والبحث
// بالرقم والقطعة والبائع، والتصفية بالنوع واليوم، وأول 150 (invoices.ts). ولكل فاتورة رقمها أو «بانتظار الترقيم»، ونوعها والدفع بالبطاقة،
// والوقت والبائع والقطع، والإجمالي، و«عرض / طباعة» يفتح الإيصال نفسه (Receipt). والبائع يرى فواتيره وحده كما يعيدها الخادم.
// ومنذ INV.6 (المرتجع) وسم كل مرتجع زرٌّ يفتح ورقته المطبوعة (ReturnNote).
// ومنذ INV.7 «مرتجع» لفاتورة البيع المرقّمة للمالك ولمدير الفرع في فرعه (ReturnPanel)، ووسم كل مرتجع برقمه، ومرتجع بانتظار المزامنة.
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { AppShell } from './AppShell.tsx';
import { dt, f, tm } from './format.ts';
import { allInvoices, filterInvoices, type InvFilter } from './invoices.ts';
import { g } from './items.ts';
import { Receipt, type Invoice } from './Receipt.tsx';
import { ReturnPanel } from './ReturnPanel.tsx';
import { ReturnNote } from './ReturnNote.tsx';
import { canFindOlder, canReturn, findOlder, pendingReturn, rets, type InvRet } from './returns.ts';
import { api } from './session.ts';
import { SaleTabs } from './SaleTabs.tsx';
import { hasRead, useStored } from './store-hook.ts';
import { t } from '../i18n/t.ts';
import { useReadPhase } from './read-state.ts';
import { Skeleton } from '../ui/Skeleton.tsx';

const SEL = 'min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3 text-ink';
const TAG = 'inline-flex whitespace-nowrap rounded-full border border-line bg-card px-2.5 text-[12px] font-bold text-muted';

export function Invoices() {
  const s = useStored();
  const phase = useReadPhase(s); // U1: هيكل حتى أول قراءة، لا أصفار
  const role = s.auth?.user.role;
  const [q, setQ] = useState(''), [ty, setT] = useState<InvFilter['t']>(''), [d, setD] = useState('');
  const [open, setOpen] = useState<Invoice | null>(null), [ret, setRet] = useState<Invoice | null>(null), [note, setNote] = useState<{ inv: Invoice; ret: InvRet } | null>(null);
  const [old, setOld] = useState(''), [oldErr, setOldErr] = useState(''), [busy, setBusy] = useState(false);
  const list = filterInvoices(allInvoices(s), { q, t: ty, d });
  const findOld = async () => {
    setBusy(true); setOldErr('');
    const r = await findOlder(api, old);
    setBusy(false);
    if (typeof r === 'string') setOldErr(r); else { setOld(''); setRet(r); }
  };
  return (
    <AppShell section={role === 'accountant' ? 'rp' : 'sale'}>
      {role === 'accountant' ? null : <SaleTabs at="invoices" />}
      <h1 className="text-screen font-extrabold">{t('invoices.1')} <span className={TAG}>{t('invoices.2')}</span></h1>
      {phase === 'loading' ? <Skeleton kind="list" /> : <>
      {!hasRead(s) ? <Alert tone="warn">{t('invoices.3')}</Alert> : null}
      {note ? <ReturnNote inv={note.inv} ret={note.ret} onClose={() => setNote(null)} /> : ret ? <ReturnPanel inv={ret} onClose={() => setRet(null)} /> : open ? <Receipt inv={open} onClose={() => setOpen(null)} closeLabel={t('invoices.4')} /> : (
        <>
          <section aria-label={t('invoices.5')} className="no-print grid gap-2 md:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))]">
            <input id="iv_q" type="search" aria-label={t('invoices.6')} placeholder={t('invoices.7')} value={q} onChange={(e) => setQ(e.target.value)} className={SEL} />
            <select id="iv_t" aria-label={t('invoices.8')} value={ty} onChange={(e) => setT(e.target.value as InvFilter['t'])} className={SEL}>
              <option value="">{t('invoices.9')}</option><option value="sale">{t('invoices.10')}</option><option value="scrap">{t('invoices.11')}</option>
            </select>
            <input id="iv_d" type="date" aria-label={t('invoices.12')} value={d} onChange={(e) => setD(e.target.value)} className={SEL} />
          </section>
          {canFindOlder(s) ? (
            <section aria-labelledby="iv_old_h" className="no-print flex flex-col gap-2 rounded-[14px] border border-line bg-card p-3">
              <h2 id="iv_old_h" className="text-[15px] font-extrabold">{t('invoices.13')}</h2>
              <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void findOld(); }}>
                <input id="iv_old" type="search" aria-label={t('invoices.14')} placeholder={t('invoices.14')} value={old} onChange={(e) => { setOld(e.target.value); setOldErr(''); }} className={SEL + ' num min-w-0 flex-1'} />
                <Button type="submit" disabled={busy || !old.trim()}>{t('invoices.6')}</Button>
              </form>
              {oldErr ? <Alert tone="bad">{oldErr}</Alert> : null}
            </section>
          ) : null}
          <section aria-label={t('invoices.1')} className="rounded-[14px] border border-line bg-card">
            {!list.length ? <p className="p-4 text-muted">{t('invoices.15')}</p> : (
              <ul className="flex flex-col">
                {list.map((x, i) => (
                  <li key={x.op_id || x.no || i} data-op={x.op_id || ''} data-no={x.no || ''} className="flex flex-wrap items-center gap-3 border-b border-line p-3 last:border-b-0">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <b className="num">{x.no || t('invoices.16')}</b>
                        <span className={TAG}>{x.type === 'sale' ? t('invoices.10') : t('invoices.11')}</span>
                        {x.pay === 'card' ? <span className={TAG}>POS</span> : null}
                        {rets(x).map((v) => <button key={v.no} type="button" data-ret={v.no} onClick={() => setNote({ inv: x, ret: v })} className={TAG + ' cursor-pointer underline'}>{t('invoices.17')} <span className="num ms-1">{v.no}</span></button>)}
                        {x.type === 'sale' && pendingReturn(s, x) ? <span className={TAG}>{t('invoices.18')}</span> : null}
                      </div>
                      <p className="text-[13px] text-muted"><span className="num">{dt(x.t)} {tm(x.t)}</span> · {x.by} · {(Array.isArray(x.lines) ? x.lines : []).map((l) => l.item.name + ' ' + g(l.item.w) + t('invoices.19')).join('، ')}</p>
                    </div>
                    <b className="num">{f(x.total)}</b>
                    <Button onClick={() => setOpen(x)}>{t('invoices.20')}</Button>
                    {canReturn(s, x) ? <Button write onClick={() => setRet(x)}>{t('invoices.17')}</Button> : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
      </>}
    </AppShell>
  );
}
