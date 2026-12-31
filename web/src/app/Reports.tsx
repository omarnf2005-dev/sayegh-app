// M3.7.1 (خطة M3.7): «التقارير» /app/reports على تصميمها المعتمد، بأرقام reports.ts (M3.7.0) وسلوك V.rp وcsv في public/core.js:
// - الفترة مرة واحدة في الأعلى (القرار 2): «اليوم» و«هذا الشهر» و«فترة مخصّصة»، وما داخل الأيام السبعة الأخيرة من الجهاز فيعمل دون اتصال،
//   وغيره من /invoices، و«تعرض الأرقام أول 1000 فاتورة في الفترة فقط» عند حد الخادم (القرار 3).
// - التبويبات الأربعة: «المبيعات» و«مطابقة الصندوق» هنا، و«الامتثال القانوني» و«سجل التدقيق» في القديمة حتى M3.7.2 وM3.7.3.
// - المبيعات (القرار 4): البطاقات الأربع، وحسب العيار أشرطة، وحسب المنشأ جدول، بالدينار كاملاً، و«يحتاج انتباهك» برابط كل سطر،
//   والقبض غير المؤكد بـ «تمت المراجعة» للمالك (review.mark)، والمحاولات بتصفية نوعها.
// - مطابقة الصندوق (القرار 7): النقد والبطاقة والمدفوع للكسر وصافي النقد، بلا «ابدأ المطابقة».
// - «تصدير Excel» بأسطر csv() حرفياً، و«طباعة» بمنطقة الطباعة برأس المتجر والفترة (القرار 8). والبائع بلا تقارير (القرار 9).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { enqueue } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { branchOnly } from './branches.ts';
import { AppShell } from './AppShell.tsx';
import { Audit } from './Audit.tsx';
import { Compliance, CURRENT, pickLarge, useGet } from './Compliance.tsx';
import { dt, f, tm } from './format.ts';
import { unstamped } from './home.ts';
import { g, mq } from './items.ts';
import type { Invoice } from './Receipt.tsx';
import {
  attLabel, attempts, attention, CAP_NOTE, cashUp, capped, NO_RET, pickReturns, refunded, returnsUrl, type Ret, complianceBadge, withCapNote, csvLines, csvName, csvText, CSV_HEAD, invoicesUrl, largeUrl, localInvoices, onDevice, pct, periodOf,
  periodProblem, reviewPayload, sales, unconfirmed, type Attention, type Kind, type Period,
} from './reports.ts';
import { api, msg } from './session.ts';
import { changed, hasRead, useStored } from './store-hook.ts';
import { useCur } from './currency.ts';
import { t } from '../i18n/ar-reports.ts';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const BTN = 'inline-flex min-h-[42px] items-center rounded-ctl border px-4 font-bold ';
const ON = BTN + 'border-gold bg-gold text-[#1c1912]', OFF = BTN + 'border-line bg-card text-ink';
const TAB = 'inline-flex min-h-[44px] items-center px-4 font-bold no-underline ';
const IN = 'min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3 text-ink';
const LBL = 'mb-1 block text-[13px] text-muted';
const TAG = 'inline-flex whitespace-nowrap rounded-full border px-2.5 text-[12px] font-bold ';
const OLD = t('reports.1');
type Tab = 'sales' | 'compliance' | 'audit' | 'cash';

/** فواتير الفترة: من الجهاز داخل الأيام السبعة، ومن الخادم لغيرها. */
function useInvoices(p: Period) {
  const s = useStored(), local = onDevice(p);
  const [srv, setSrv] = useState<{ key: string; rows: Invoice[] | null; err: string; busy: boolean }>({ key: '', rows: null, err: '', busy: false });
  const key = p.from + '_' + p.to, live = useRef(key);
  live.current = key;
  useEffect(() => {
    if (local) return;
    setSrv({ key, rows: null, err: '', busy: true });
    api('GET', invoicesUrl(p))
      .then((r) => { if (live.current === key) setSrv({ key, rows: (Array.isArray(r.body.rows) ? r.body.rows : []) as Invoice[], err: '', busy: false }); })
      .catch((e: { net?: boolean }) => { if (live.current === key) setSrv({ key, rows: null, err: e && e.net ? OLD : msg(e), busy: false }); });
  }, [key, local]);
  if (local) return { rows: localInvoices(s, p), err: '', busy: false, server: false };
  return srv.key === key ? { rows: srv.rows || [], err: srv.err, busy: srv.busy, server: true } : { rows: [], err: '', busy: true, server: true };
}

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
}

const box = (k: string, v: ReactNode, sub: ReactNode, gold = false) => (
  <div className={CARD + (gold ? ' border-gold bg-gold/10' : '')}>
    <div className="text-[13px] text-muted">{k}</div><div className="num text-[22px] font-extrabold">{v}</div><div className="num text-[13px] text-muted">{sub}</div>
  </div>
);

function Attn({ a, go }: { a: Attention; go: (to: string) => void }) {
  const act = !a.to ? <span className={'font-bold ' + (a.tone === 'ok' ? 'text-ok' : 'text-muted')}>✓</span>
    : a.to.startsWith('/') ? <Link to={a.to} className="font-bold">{a.action}</Link>
        : <button type="button" onClick={() => go(a.to!)} className="font-bold text-gold-ink underline">{a.action}</button>;
  return (
    <li className="flex items-center justify-between gap-3 border-b border-line py-2 last:border-b-0">
      <span className={a.tone === 'bad' ? 'text-bad' : a.tone === 'warn' ? 'text-warn' : ''}>{a.text}</span>{act}
    </li>
  );
}

type Rets = { data: Ret[] | null; err: string; busy: boolean };

function Sales({ p, rows, ret, toCompliance, toAudit }: { p: Period; rows: Invoice[]; ret: Rets; toCompliance: (() => void) | null; toAudit: () => void }) {
  const CUR = useCur();
  const s = useStored(), mark = s.auth?.user.role === 'owner' || s.auth?.user.role === 'manager'; // BM.7: ومدير الفرع «تمت المراجعة» لمحاولات فرعه
  const x = sales(rows), max = Math.max(1, ...x.byK.map((a) => a.total)), unc = unconfirmed(s), [af, setAf] = useState(''), at = attempts(s, p, af);
  const go = (id: string) => (id === 'compliance' ? toCompliance?.() : id === 'audit' ? toAudit() : document.getElementById('rp_unc')?.scrollIntoView({ block: 'start' }));
  const review = (seq: number) => { enqueue(localStorage, 'review.mark', reviewPayload(seq), undefined, '#' + seq); changed(); };
  const share = pct(x.wage, x.total), back = ret.data ? refunded(ret.data) : null, c = cashUp(x, back ? back.total : 0);
  return (
    <>
      <section aria-label={t('reports.2')} className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {box(t('reports.3'), <>{f(x.total)} <small className="text-[13px] text-muted">{CUR}</small></>, x.n + ' ' + t('reports.4'), true)}
        {box(t('reports.5'), g(x.w) + ' ' + t('reports.6'), mq(s, x.w) + ' ' + t('reports.7'))}
        {box(t('reports.8'), f(x.wage), share === null ? '—' : share + t('reports.9'))}
        {box(t('reports.10'), f(x.scrap.paid), g(x.scrap.w) + ' ' + t('reports.11') + ' ' + x.scrap.n + ' ' + t('reports.12'))}
      </section>
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_300px]">
        <section aria-labelledby="rp_k" className={CARD}>
          <h2 id="rp_k" className="mb-2 text-[16px] font-extrabold">{t('reports.13')}</h2>
          {!x.byK.length ? <p className="text-muted">{t('reports.14')}</p> : (
            <ul className="flex flex-col gap-2.5">
              {x.byK.map((a) => (
                <li key={a.key} data-k={a.key} className="flex items-center gap-2.5 text-[14px]">
                  <span className="w-[60px] shrink-0">{t('reports.15')} {a.key}</span>
                  <i aria-hidden="true" className="block h-3.5 rounded-full bg-gold" style={{ width: Math.max(2, (a.total / max) * 60) + '%' }} />
                  <b className="num">{f(a.total)}</b><span className="num text-[13px] text-muted">{g(a.w)} {t('reports.6')}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[13px] text-muted">{t('reports.16')}</p>
        </section>
        <section aria-labelledby="rp_o" className={CARD + ' min-w-0'}>
          <h2 id="rp_o" className="mb-1 text-[16px] font-extrabold">{t('reports.17')}</h2>
          <div className="overflow-x-auto">
            <table className="w-full border-separate border-spacing-0 text-[14px]">
              <thead><tr className="text-muted">{[t('reports.18'), t('reports.19'), t('reports.20'), t('reports.3')].map((h) => <th key={h} scope="col" className="border-b border-line px-2.5 py-2 text-start font-bold">{h}</th>)}</tr></thead>
              <tbody>
                {!x.byO.length ? <tr><td colSpan={4} className="px-2.5 py-2 text-muted">{t('reports.14')}</td></tr> : x.byO.map((a) => (
                  <tr key={a.key} data-o={a.key}>
                    <th scope="row" className="border-b border-line px-2.5 py-2 text-start font-bold">{a.key}</th>
                    <td className="num border-b border-line px-2.5 py-2">{a.n}</td><td className="num border-b border-line px-2.5 py-2">{g(a.w)}</td>
                    <td className="num border-b border-line px-2.5 py-2 font-bold">{f(a.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section aria-labelledby="rp_a" className={CARD}>
          <h2 id="rp_a" className="text-[16px] font-extrabold">{t('reports.21')}</h2>
          <ul>{attention(s, p, rows, unstamped(s)).map((a) => (a.to === 'compliance' && !toCompliance ? { ...a, to: null, action: null } : a)).map((a, i) => <Attn key={i} a={a} go={go} />)}</ul>
        </section>
      </div>
      <section aria-label={t('reports.22')} className="flex flex-wrap items-center gap-4 rounded-[14px] border border-[#2d2719] bg-[#17140d] p-4 text-[#f4edda]">
        <div className="flex-1"><div className="font-extrabold">{t('reports.23')}</div>
          <div className="num text-[13px] text-[#cfc6ad]">{t('reports.24')} {f(c.net)} {t('reports.25')} {f(c.card)} {t('reports.26')} {f(c.scrap)}{back && back.n ? <> {t('reports.27')} {f(c.back)}</> : null}</div>
          {ret.err ? <div className="text-[13px] text-[#cfc6ad]">{NO_RET}</div> : null}</div>
      </section>
      <section id="rp_unc" aria-labelledby="rp_unct" className={CARD}>
        <h2 id="rp_unct" className="mb-1 text-[16px] font-extrabold">{t('reports.28')}{unc.filter((a) => !a.done).length} {t('reports.29')}</h2>
        {!unc.length ? <Alert tone="ok">{t('reports.30')}</Alert> : (
          <ul>
            {unc.slice(0, 15).map((a, i) => (
              <li key={a.seq ?? i} data-seq={a.seq ?? ''} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 last:border-b-0">
                <div><div>{a.det}</div><div className="num text-[13px] text-muted">{dt(a.t)} {tm(a.t)} · {a.user}</div></div>
                {a.done ? <span className={TAG + 'border-line text-muted'}>{t('reports.31')}</span>
                  : mark && a.seq !== undefined ? <Button write onClick={() => review(a.seq!)}>{t('reports.32')}</Button>
                    : <span className={TAG + 'border-warn text-warn'}>{t('reports.33')}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section id="rp_at" aria-labelledby="rp_att" className={CARD}>
        <h2 id="rp_att" className="mb-1 text-[16px] font-extrabold">{t('reports.34')}{at.rows.length})</h2>
        <select id="rp_af" aria-label={t('reports.35')} value={af} onChange={(e) => setAf(e.target.value)} className={IN + ' mb-2 md:w-auto'}>
          <option value="">{t('reports.36')}</option>{at.labels.map((l) => <option key={l}>{l}</option>)}
        </select>
        {!at.rows.length ? <p className="text-muted">{t('reports.37')}</p> : (
          <ul>
            {at.rows.slice(0, 20).map((a, i) => (
              <li key={a.seq ?? i} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 last:border-b-0">
                <span><span className={TAG + 'border-bad text-bad'}>{attLabel(a)}</span> {a.det.replace(/^[^·]*· /, '')}</span>
                <span className="num text-[13px] text-muted">{a.user} · {dt(a.t)} {tm(a.t)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function Cash({ rows, ret }: { rows: Invoice[]; ret: Rets }) {
  const CUR = useCur();
  const back = ret.data ? refunded(ret.data) : null, c = cashUp(sales(rows), back ? back.total : 0);
  const line = (k: string, v: number, bold = false) => <div className={'flex justify-between gap-3 ' + (bold ? 'border-t border-line pt-2 font-extrabold' : '')}><span>{k}</span><span className="num">{f(v)} {CUR}</span></div>;
  return (
    <section aria-labelledby="rp_c" className={CARD + ' flex max-w-[520px] flex-col gap-2'}>
      <h2 id="rp_c" className="text-[16px] font-extrabold">{t('reports.22')}</h2>
      {line(t('reports.38'), c.cash)}
      {line(t('reports.39'), c.scrap)}
      {back ? <div className="flex justify-between gap-3"><span>{t('reports.40')}{back.n ? <span className="num text-[13px] text-muted"> ({back.n} {t('reports.41')}</span> : null}</span><span className="num">{f(c.back)} {CUR}</span></div> : null}
      {ret.err ? <Alert tone="warn">{NO_RET}</Alert> : ret.busy ? <p className="text-[13px] text-muted">{t('reports.42')}</p> : null}
      {line(t('reports.43'), c.net, true)}
      {line(t('reports.44'), c.card)}
      <p className="text-[13px] text-muted">{t('reports.45')}</p>
    </section>
  );
}

export function Reports() {
  const s = useStored(), role = s.auth?.user.role;
  const [kind, setKind] = useState<Kind>('today'), [cf, setCf] = useState(''), [ct, setCt] = useState(''), [cp, setCp] = useState<Period | null>(null), [perr, setPerr] = useState('');
  const [tab, setTab] = useState<Tab>('sales'), [auType, setAuType] = useState('');
  const open = (k: Tab, tv = '') => { setAuType(tv); setTab(k); };
  const p = kind === 'custom' && cp ? cp : periodOf(kind === 'custom' ? 'today' : kind);
  const d = useInvoices(p), staff = role === 'owner' || role === 'accountant', mgr = role === 'manager', [tick, setTick] = useState(0);
  const ret = useGet((staff || mgr) && !(kind === 'custom' && !cp) ? returnsUrl(p) : null, pickReturns, tick); // INV.4b
  const large = useGet(staff && !(kind === 'custom' && !cp) ? largeUrl(p) : null, pickLarge, tick), badge = large.data ? complianceBadge(large.data.rows) : 0;
  if (!staff && !mgr) return <AppShell section="rp"><h1 className="text-screen font-extrabold">{t('reports.46')}</h1><Alert>{t('reports.47')}</Alert></AppShell>;
  const pick = (k: Kind) => { setKind(k); setPerr(''); if (k !== 'custom') setCp(null); };
  const apply = () => { const q = periodOf('custom', Date.now(), cf, ct), e = periodProblem(q); setPerr(e || ''); if (!e) setCp(q); };
  const cut = d.server && capped(d.rows);
  const exportCsv = () => download(csvName(p), withCapNote(csvText(CSV_HEAD, csvLines(d.rows)), cut));
  const tabLink = (k: Tab, label: string) => (
    <button type="button" role="tab" aria-selected={tab === k} onClick={() => open(k)} className={TAB + (tab === k ? 'border-b-[3px] border-gold text-ink' : 'text-muted')}>{label}</button>
  );
  const title = kind === 'custom' && !cp ? t('reports.48') : p.from === p.to ? dt(new Date(p.from + 'T00:00:00').getTime()) : dt(new Date(p.from + 'T00:00:00').getTime()) + ' ' + t('reports.49') + ' ' + dt(new Date(p.to + 'T00:00:00').getTime());
  return (
    <AppShell section="rp">
      <div className="no-print flex flex-wrap items-center gap-2">
        <h1 className="flex-1 text-screen font-extrabold">{t('reports.46')}</h1>
        <div role="group" aria-label={t('reports.50')} className="flex flex-wrap gap-2">
          {([['today', t('reports.51')], ['month', t('reports.52')], ['custom', t('reports.53')]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => pick(k)} className={kind === k ? ON : OFF}>{l}</button>)}
        </div>
        <Button onClick={exportCsv} disabled={d.busy || !!d.err || (kind === 'custom' && !cp)}>{t('reports.54')}</Button>
        <Button onClick={() => print()}>{t('reports.55')}</Button>
      </div>
      {kind === 'custom' ? (
        <section aria-label={t('reports.56')} className="no-print grid gap-2 md:grid-cols-[repeat(2,minmax(0,220px))_auto] md:items-end">
          <div><label htmlFor="rp_f" className={LBL}>{t('reports.57')}</label><input id="rp_f" type="date" value={cf} onChange={(e) => setCf(e.target.value)} className={IN} /></div>
          <div><label htmlFor="rp_t" className={LBL}>{t('reports.49')}</label><input id="rp_t" type="date" value={ct} onChange={(e) => setCt(e.target.value)} className={IN} /></div>
          <Button tone="primary" onClick={apply}>{t('reports.58')}</Button>
          {perr ? <p id="rp_perr" role="alert" className="text-bad md:col-span-3">{perr}</p> : null}
        </section>
      ) : null}
      <nav role="tablist" aria-label={t('reports.46')} className="no-print flex flex-wrap gap-1 border-b border-line">
        {tabLink('sales', t('reports.3'))}
        {staff ? <button type="button" role="tab" aria-selected={tab === 'compliance'} onClick={() => setTab('compliance')} className={TAB + (tab === 'compliance' ? 'border-b-[3px] border-gold text-ink' : 'text-muted')}>{t('reports.59')}{badge ? <span aria-label={badge + ' ' + t('reports.60') + ' ' + CURRENT} title={CURRENT} className="ms-1.5 rounded-full bg-warn px-2 text-[12px] text-bg">{badge}</span> : null}</button> : null}
        {tabLink('audit', t('reports.61'))}
        {tabLink('cash', t('reports.22'))}
      </nav>
      <div className="print-area flex flex-col gap-3">
        <p className="text-[13px] text-muted">{String((s.st as { name?: string } | undefined)?.name || '')} · {tab === 'sales' ? t('reports.62') : tab === 'cash' ? t('reports.22') : tab === 'audit' ? t('reports.61') : t('reports.59')} · <span className="num">{title}</span><span className="print-only"> {t('reports.63')} {dt(Date.now())} {tm(Date.now())} {t('reports.64')} {s.auth?.user.name}</span></p>
        {!hasRead(s) ? <Alert tone="warn">{t('reports.65')}</Alert> : null}
        {role === 'owner' ? null : <p className="text-[13px] text-muted">{branchOnly(s)}</p>}
        {kind === 'custom' && !cp ? <Alert>{t('reports.66')}</Alert>
          : tab === 'compliance' ? <Compliance p={p} large={large} reload={() => setTick(tick + 1)} />
          : tab === 'audit' ? <Audit key={auType} p={p} type={auType} />
          : d.busy ? <Alert>{t('reports.67')}</Alert>
            : d.err ? <Alert tone="bad">{d.err}</Alert>
              : (
                <>
                  {cut ? <Alert tone="warn">{CAP_NOTE}</Alert> : null}
                  {tab === 'sales' ? <Sales p={p} rows={d.rows} ret={ret} toCompliance={staff ? () => open('compliance') : null} toAudit={() => open('audit', 'محاولة منع')} /> : <Cash rows={d.rows} ret={ret} />}
                </>
              )}
      </div>
    </AppShell>
  );
}
