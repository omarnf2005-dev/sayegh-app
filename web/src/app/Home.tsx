// M3.4b.1 (خطة M3.4b): الرئيسية /app/ على تصميم «الرئيسية وأسعار اليوم» المعتمد، بأرقام home.ts (M3.4b.0) وتعريف V.home في public/core.js:
// «صورة يومك» وتاريخ اليوم، وأزرار «استبدال» و«إضافة قطعة» و«استلام أمانة» و«+ بيع جديد» (لغير المحاسب)، وتنبيه الأسعار كما SC، وشريط
// سعر اليوم (من حدّثه ومتى، وعيارات 24 و22 و21 و18 بالغرام والمثقال)، وأربع بطاقات (مبيعات اليوم، والخزينة لغير البائع بالدينار كاملاً، ومنذ M3.4b.2 رابطها /treasury،
// القرار 2، والأمانات المستحقة، وغير الموسومة بعبارة القرار 3)، و«يحتاجك الآن» بروابطه (القرار 4)، وآخر خمس فواتير (القرار 7). ومنذ M3.5.4 «استلام أمانة» وبطاقة الأمانات وأسطرها إلى /amanat، للمحاسب أيضاً.
import type { ReactNode } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { f, tm } from './format.ts';
import { dueAmanat, needs, priceAlert, recentInvoices, salesToday, treasury, unstamped, type Need } from './home.ts';
import { g, mithqal, mq } from './items.ts';
import { hasRead, useStored } from './store-hook.ts';
import { useCur } from './currency.ts';
import { t } from '../i18n/t.ts';
import { useReadPhase } from './read-state.ts';
import { Skeleton } from '../ui/Skeleton.tsx';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const BTN = 'inline-flex min-h-[46px] items-center justify-center rounded-ctl border px-[18px] font-bold no-underline ';
const TONE: Record<Need['tone'], string> = { bad: 'text-bad', warn: 'text-warn', info: 'text-info' };
const today = () => new Date().toLocaleDateString('ar-IQ-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
/** رابط داخل التطبيق، أو إلى قسم في القديمة (/#..) حتى تُبنى شاشته، وبلا رابط (null) لما لا يفتحه الدور. */
const To = ({ to, className, children }: { to: string | null; className: string; children: ReactNode }) =>
  to === null ? <div className={className}>{children}</div>
    : to.startsWith('/#') ? <a href={to} className={className}>{children}</a> : <Link to={to} className={className}>{children}</Link>;

export function Home() {
  const CUR = useCur();
  const s = useStored();
  const phase = useReadPhase(s); // U1: هيكل حتى أول قراءة، لا أصفار
  const role = s.auth?.user.role, owner = role === 'owner', mine = role === 'seller', mgr = role === 'manager', seller = mine || mgr, acc = role === 'accountant'; // BM.7: مدير الفرع كالبائع، ومبيعاته مبيعات فرعه
  const prices = (s.prices || {}) as Record<string, number>, mg = mithqal(s);
  const ph = (Array.isArray(s.ph) ? s.ph : []) as { t: number; by: string }[], pt = typeof s.pt === 'number' ? s.pt : 0;
  const alert = priceAlert(s), sa = salesToday(s), tr = treasury(s), due = dueAmanat(s), un = unstamped(s), list = needs(s), inv = recentInvoices(s);
  const am = Array.isArray(s.am) ? s.am.length : 0;
  return (
    <AppShell section="home">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex-1"><h1 className="text-screen font-extrabold">{t('home.1')}</h1><p className="text-[13px] text-muted">{today()}</p></div>
        {acc ? null : (
          <div className="flex flex-wrap gap-2">
            <Link to="/exchange" className={BTN + 'border-line bg-card text-ink'}>{t('home.2')}</Link>
            <Link to="/inventory?add=1" className={BTN + 'border-line bg-card text-ink'}>{t('home.3')}</Link>
            <Link to="/amanat?add=1" className={BTN + 'border-line bg-card text-ink'}>{t('home.4')}</Link>
            <Link to="/sale" className={BTN + 'border-gold bg-gold px-[26px] text-[16px] text-[#1c1912]'}>{t('home.5')}</Link>
          </div>
        )}
      </div>
      {phase === 'loading' ? <Skeleton kind="home" /> : <>
      {!hasRead(s) ? <Alert tone="warn">{t('home.6')}</Alert> : null}
      {alert === 'missing'
        ? <Alert tone="bad">{t('home.7')}{owner ? <> — <Link to="/prices">{t('home.8')}</Link></> : t('home.9')}</Alert>
        : alert === 'stale' ? <Alert tone="warn">{t('home.10')} {pt ? new Date(pt).toLocaleDateString('en-GB') + ' ' + tm(pt) : '—'}){owner ? <> — <Link to="/prices">{t('home.11')}</Link></> : null}</Alert> : null}
      <section aria-label={t('home.12')} className="flex flex-col rounded-[14px] border border-line bg-card md:flex-row">
        <div className="flex flex-col gap-0.5 border-line p-3.5 md:w-[190px] md:border-e">
          <b>{t('home.12')}</b>
          <span className="text-[13px] text-muted">{pt ? (ph[0]?.by ? t('home.11b') + ' ' + ph[0].by + ' ' : t('home.13') + ' ') + tm(pt) : t('home.14')}</span>
          {owner ? <Link to="/prices" className="text-[13px] font-bold">{t('home.15')}</Link> : null}
        </div>
        <div className="grid flex-1 grid-cols-2 md:grid-cols-4">
          {[24, 22, 21, 18].map((k) => (
            <div key={k} data-k={k} className={'border-line p-3.5 md:border-e md:last:border-e-0 ' + (k === 21 ? 'bg-gold/10' : '')}>
              <div className={'text-[13px] ' + (k === 21 ? 'font-bold text-gold-ink' : 'text-muted')}>{t('home.16')} {k}</div>
              <div className="num text-[22px] font-extrabold">{prices[k]! > 0 ? f(prices[k]!) : '—'}</div>
              <div className="num text-[13px] text-muted">{prices[k]! > 0 ? t('home.17') + ' ' + f(prices[k]! * mg) : t('home.18')}</div>
            </div>
          ))}
        </div>
      </section>
      <section aria-label={t('home.19')} className={'m-stagger grid grid-cols-2 gap-3 ' + (seller ? 'md:grid-cols-3' : 'md:grid-cols-4')}>
        <To to={mine ? '/invoices' : '/reports'} className={CARD + ' text-ink no-underline'}>
          <div className="text-[13px] text-muted">{t('home.20')}{mine ? ' ' + t('home.21') : mgr ? ' ' + t('home.22') : ''}</div>
          <div className="num text-[24px] font-extrabold">{f(sa.total)} <small className="text-[13px] text-muted">{CUR}</small></div>
          <div className="text-[13px] text-muted">{sa.n} {t('home.23')}{sa.card ? ' · ' + sa.card + ' ' + t('home.24') : ''}</div>
        </To>
        {seller ? null : (
          <Link to="/treasury" className={CARD + ' text-ink no-underline'}>
            <div className="text-[13px] text-muted">{t('home.25')}</div>
            <div className="num text-[24px] font-extrabold">{f(tr.total)} <small className="text-[13px] text-muted">{CUR}</small></div>
            <div className="num text-[13px] text-muted">{g(tr.w)} {t('home.26')} {mq(s, tr.w)} {t('home.17')}</div>
            {tr.missing ? <div className="text-[13px] text-warn">{t('home.27')}</div> : null}
          </Link>
        )}
        <To to="/amanat" className={CARD + ' text-ink no-underline'}>
          <div className="text-[13px] text-muted">{t('home.28')}</div>
          <div className={'num text-[24px] font-extrabold ' + (due.length ? 'text-warn' : 'text-ok')}>{due.length}{due.length ? ' ⚠' : ' ✓'}</div>
          <div className="text-[13px] text-muted">{t('home.29')} {am} {t('home.30')}</div>
        </To>
        <Link to="/inventory?f=unstamped" className={CARD + ' text-ink no-underline'}>
          <div className="text-[13px] text-muted">{t('home.31')}</div>
          <div className={'num text-[24px] font-extrabold ' + (un ? 'text-warn' : 'text-ok')}>{un}{un ? ' ⚠' : ' ✓'}</div>
          <div className="text-[13px] text-muted">{un ? t('home.32') : t('home.33')}</div>
        </Link>
      </section>
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
        <section aria-labelledby="hm_n" className={CARD}>
          <h2 id="hm_n" className="mb-1.5 text-[16px] font-extrabold">{t('home.34')}{list.length ? ' · ' + list.length : ''}</h2>
          {!list.length ? <p className="text-muted">{t('home.35')}</p> : (
            <ul className="flex flex-col">
              {list.map((n, i) => {
                const body = <><span>{n.text}</span><span className={'shrink-0 font-bold ' + TONE[n.tone]}>{n.tag}</span></>;
                const cls = 'flex justify-between gap-3 border-b border-line py-2 text-ink no-underline last:border-b-0';
                return <li key={i} data-to={n.to || ''}><To to={n.to} className={cls}>{body}</To></li>;
              })}
            </ul>
          )}
        </section>
        <section aria-labelledby="hm_i" className={CARD + ' min-w-0'}>
          <div className="mb-1 flex items-center justify-between"><h2 id="hm_i" className="text-[16px] font-extrabold">{t('home.36')}</h2><Link to="/invoices" className="text-[13px] font-bold">{t('home.37')}</Link></div>
          {!inv.length ? <p className="text-muted">{t('home.38')}</p> : (
            <div className="overflow-x-auto">
              <table className="tcards w-full border-separate border-spacing-0 text-[14px]">
                <caption className="sr-only">{t('home.36')}</caption>
                <thead><tr className="text-muted">{[t('home.39'), t('home.40'), t('home.41'), t('home.42'), t('home.43')].map((h) => <th key={h} scope="col" className="border-b border-line px-2.5 py-2 text-start font-bold">{h}</th>)}</tr></thead>
                <tbody>
                  {inv.map((x, i) => (
                    <tr key={x.op_id || x.no || i} data-op={x.op_id || ''}>
                      <td data-label={t('home.39')} className="num border-b border-line px-2.5 py-2 max-md:font-bold">{x.no || t('home.44')}</td>
                      <td data-label={t('home.40')} className="num border-b border-line px-2.5 py-2">{tm(x.t)}</td>
                      <td data-label={t('home.41')} className="border-b border-line px-2.5 py-2">{x.type === 'scrap' ? t('home.45') + ' ' : ''}{(Array.isArray(x.lines) ? x.lines : []).map((l) => l.item.name + ' ' + g(l.item.w) + ' ' + t('home.46')).join('، ')}</td>
                      <td data-label={t('home.42')} className="num border-b border-line px-2.5 py-2 font-bold">{f(x.total)}</td>
                      <td data-label={t('home.43')} className="border-b border-line px-2.5 py-2">{x.pay === 'card' ? t('home.47') : t('home.48')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
      <Alert>{t('home.49')}</Alert>
      </>}
    </AppShell>
  );
}
