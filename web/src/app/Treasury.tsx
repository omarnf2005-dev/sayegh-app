// M3.4b.2 (خطة M3.4b): الخزينة /app/treasury للمالك والمحاسب، بسلوك V.tr في public/core.js وأرقام home.ts (M3.4b.0): «الخزينة — القيمة
// الحقيقية بسعر اليوم»، وتنبيه الأسعار كما SC، وإجمالي الغرامات والمثاقيل والقيمة والمعدن والمصنعية بالدينار كاملاً (القرار 2)، وجدولان
// حسب العيار وحسب المنشأ (الأثقل أولاً)، وأن الأمانات لا تدخل، وبآخر سعر معروف. وتنبيه القطع التي لا سعر لعيارها، وهي لا تدخل القيمة
// (القرار 1، والقديمة تضيف مصنعيتها). والبائع لا يرى الخزينة كما القديمة.
import type { ReactNode } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { dt, f, tm } from './format.ts';
import { priceAlert, treasury, treasuryBy, type Worth } from './home.ts';
import { g, mq } from './items.ts';
import { hasRead, useStored } from './store-hook.ts';
import { useCur } from './currency.ts';
import { t } from '../i18n/t.ts';
import { useReadPhase } from './read-state.ts';
import { Skeleton } from '../ui/Skeleton.tsx';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const TD = 'num border-b border-line px-2.5 py-2';

function Table({ title, rows, carat }: { title: string; rows: (Worth & { key: string })[]; carat: boolean }) {
  const s = useStored();
  return (
    <section aria-labelledby={'tr_' + (carat ? 'k' : 'o')} className={CARD + ' min-w-0'}>
      <h2 id={'tr_' + (carat ? 'k' : 'o')} className="mb-1 text-[16px] font-extrabold">{title}</h2>
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-[14px]">
          <caption className="sr-only">{title}</caption>
          <thead><tr className="text-muted">{['', t('treasury.1'), t('treasury.2'), t('treasury.3'), t('treasury.4'), t('treasury.5'), t('treasury.6')].map((h, i) => <th key={i} scope="col" className="border-b border-line px-2.5 py-2 text-start font-bold">{h}</th>)}</tr></thead>
          <tbody>
            {!rows.length ? <tr><td colSpan={7} className="px-2.5 py-2 text-muted">{t('treasury.7')}</td></tr> : rows.map((a) => (
              <tr key={a.key} data-key={a.key}>
                <th scope="row" className="border-b border-line px-2.5 py-2 text-start font-bold">{carat ? t('treasury.8') + ' ' : ''}{a.key}{a.missing ? <span className="ms-1 text-warn" title={t('treasury.9')}> ⚠</span> : null}</th>
                <td className={TD}>{a.n}</td><td className={TD}>{g(a.w)}</td><td className={TD}>{mq(s, a.w)}</td>
                <td className={TD}>{f(a.metal)}</td><td className={TD}>{f(a.wage)}</td><td className={TD + ' font-bold'}>{f(a.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function Treasury() {
  const CUR = useCur();
  const s = useStored();
  const phase = useReadPhase(s); // U1: هيكل حتى أول قراءة، لا أصفار
  const role = s.auth?.user.role, owner = role === 'owner';
  if (role !== 'owner' && role !== 'accountant') return <AppShell section="home"><h1 className="text-screen font-extrabold">{t('treasury.10')}</h1><Alert>{t('treasury.11')}</Alert></AppShell>;
  const tr = treasury(s), alert = priceAlert(s), pt = typeof s.pt === 'number' ? s.pt : 0;
  const box = (k: string, v: ReactNode, gold = false) => (
    <div className={CARD + (gold ? ' border-gold bg-gold/10' : '')}><div className="text-[13px] text-muted">{k}</div><div className="num text-[24px] font-extrabold">{v}</div></div>
  );
  return (
    <AppShell section="home">
      <h1 className="text-screen font-extrabold">{t('treasury.12')}</h1>
      {phase === 'loading' ? <Skeleton kind="list" /> : <>
      {!hasRead(s) ? <Alert tone="warn">{t('treasury.13')}</Alert> : null}
      {alert === 'missing'
        ? <Alert tone="bad">{t('treasury.14')}{owner ? <> — <Link to="/prices">{t('treasury.15')}</Link></> : t('treasury.16')}</Alert>
        : alert === 'stale' ? <Alert tone="warn">{t('treasury.17')} {pt ? dt(pt) + ' ' + tm(pt) : '—'}){owner ? <> — <Link to="/prices">{t('treasury.18')}</Link></> : null}</Alert> : null}
      {tr.missing ? <Alert tone="warn">⚠ {tr.missing} {t('treasury.19')}</Alert> : null}
      <section aria-label={t('treasury.20')} className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {box(t('treasury.21'), <>{g(tr.w)} <small className="text-[13px] text-muted">{t('treasury.22')} {mq(s, tr.w)} {t('treasury.3')}</small></>, true)}
        {box(t('treasury.23'), <>{f(tr.total)} <small className="text-[13px] text-muted">{CUR}</small></>)}
        {box(t('treasury.24'), f(tr.metal))}
        {box(t('treasury.25'), f(tr.wage))}
      </section>
      <Table title={t('treasury.26')} rows={treasuryBy(s, 'k')} carat />
      <Table title={t('treasury.27')} rows={treasuryBy(s, 'origin')} carat={false} />
      <p className="text-[13px] text-muted">{t('treasury.28')}{pt ? dt(pt) + ' ' + tm(pt) : '—'}).</p>
      </>}
    </AppShell>
  );
}
