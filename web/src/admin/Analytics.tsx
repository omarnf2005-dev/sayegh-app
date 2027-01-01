// P5-U.2 (docs/migration-plan.md «P5-U: PR plan»): قسم «التحليلات» في لوحة المنصة، لأدوار المنصة الثلاثة كمسارات /admin/api/analytics/*.
// بلغة التصميم المعتمد للوحة (البطاقات والجدول وشريط الحالات)، والشاشة بلا تصميم معتمد فوافق عليها المنسّق قراراً تقنياً بتفويض المالك العام
// (#331). التبويبات بـ ?tab=: «اليوم» (لقطة يوم بغداد: الحالات الثماني، وMRR وARR و«معرّض للخسارة» والمدفوعون) و«الفترة» (التدفقات
// ونسبة churn بمقامها، وأثر الترقية والتخفيض، والدفعات والاستردادات، والقمع رسماً مع جدوله البديل). والفحص قبل الطلب بقواعد الخادم ورسائله
// (analytics.ts)، والفارغ يُترك ليوم الخادم وفترته الافتراضية، والنسب من أجزاء الألف كما هي بلا تقريب جديد. والخادم هو الحكم في كل شيء.
// ومنذ P5-U.3 «الاحتفاظ» (مجموعات شهر أول دفعة بعد 1 و3 و6 أشهر، بشدّة لونية ونص معاً) و«صحة المتاجر» (الأضعف أولاً بالصفحات، والمكوّنات
// الست، والأوزان الحالية وتعديلها في «الإعدادات» للمالك)، و«تصدير CSV» لكلٍّ ملف الخادم نفسه. ومنذ P5-U.4 «قوائم الإجراءات»: القوائم الخمس
// بطاقات بعددها كله وصفوفها الأولى، وكل صف رابط إلى المشترك، و«عرض الكل» لما أعاده الخادم، و«تصدير CSV» لكل قائمة بصفوفها كلها.
// ومنذ P5-U.5 «لقطات اليوم» في «اليوم» بالصفحات لكل الأدوار، و«تصحيح» للمالك وحده: نموذج بالحقول القابلة للتصحيح وسبب إلزامي وتأكيد،
// يرسل ما تغيّر وحده (correctionBody)، والخادم يكتب مراجعة جديدة لا تعديلاً ويسجّلها في التدقيق.
import { useState, type FormEvent, type ReactNode } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';

/** U5 (design report m12): the chosen day in the Iraqi order under a date field, since the browser may show the field as mm/dd/yyyy. */
const dmy = (v: string): string => /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.slice(8, 10) + '/' + v.slice(5, 7) + '/' + v.slice(0, 4) : '';
import { Link } from '../ui/Link.tsx';
import { adminApi } from './useAdmin.ts';
import { StatusTag, useLoad } from './parts.tsx';
import { dt, money } from './subs.ts';
import { can, type Admin } from './labels.ts';
import { correctionBody, CORRECTABLE, actionLine, CARD_ROWS, LISTS, more, SERVER_ROWS, type ActionList, churnBase, csv, dayProblem, FLOWS, funnelBars, monthsProblem, paths, pct, periodProblem, points, retCell, scoreTone, signalValue, SIGNALS, STATES, stateLabel, stateTone, subLink, type Funnel, type RetCell } from './analytics.ts';
import { t } from '../i18n/ar-admin.ts';

export const TABS: ReadonlyArray<readonly [string, string]> = [['day', t('adm_analytics.1')], ['period', t('adm_analytics.2')], ['retention', t('adm_analytics.3')], ['health', t('adm_analytics.4')], ['actions', t('adm_analytics.5')]];
const TAB = 'inline-flex min-h-[44px] items-center px-4 font-bold ';
const CARD = 'rounded-[16px] border border-line bg-card p-4';
const TONE: Record<string, string> = { ok: 'text-ok', warn: 'text-warn', bad: 'text-bad', '': '' };
const IQD = (n: unknown) => <><span className="num">{money(n)}</span> {t('adm_analytics.6')}</>;

type Day = { day: string; taken: boolean; stores: number; counts: Record<string, number>; paying: number; mrr: number; arr: number; atRisk: number };
type Flows = { from: string; to: string; churn_base: number | null; churn_rate: number | null; plan_moves: { net_mrr_iqd: number; without_snapshots: number };
  payments: { count: number; total_iqd: number }; refunds: { count: number; total_iqd: number; rate: number | null } } & Record<string, unknown>;

const tabOf = (): string => { const tv = new URLSearchParams(location.search).get('tab') || ''; return TABS.some(([k]) => k === tv) ? tv : 'day'; };

export function Analytics({ admin }: { admin: Admin }) {
  const [tab, setTab] = useState(tabOf);
  const pick = (tv: string) => { setTab(tv); const u = new URL(location.href); u.searchParams.set('tab', tv); history.replaceState(null, '', u.pathname + u.search); };
  return (
    <main className="flex flex-col gap-3">
      <h1 className="text-[24px] font-extrabold">{t('adm_analytics.7')}</h1>
      <nav role="tablist" aria-label={t('adm_analytics.7')} className="flex flex-wrap gap-1 border-b border-line">
        {TABS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => pick(k)} className={TAB + (tab === k ? 'border-b-[3px] border-gold text-ink' : 'text-muted')}>{label}</button>)}
      </nav>
      {tab === 'period' ? <PeriodTab /> : tab === 'retention' ? <RetentionTab /> : tab === 'health' ? <HealthTab admin={admin} /> : tab === 'actions' ? <ActionsTab /> : <DayTab admin={admin} />}
    </main>
  );
}

function Stat({ k, children, note }: { k: string; children: ReactNode; note?: string }) {
  return <div className={CARD}><p className="text-[13px] text-muted">{k}</p><p className="text-[20px] font-extrabold">{children}</p>{note ? <p className="text-[13px] text-muted">{note}</p> : null}</div>;
}

function DayTab({ admin }: { admin: Admin }) {
  const [draft, setDraft] = useState(''), [day, setDay] = useState(''), [bad, setBad] = useState('');
  const { data: r, error, reload } = useLoad(async () => (await adminApi.call('GET', paths.day(day))).body as unknown as Day, [day]);
  const show = (e: FormEvent) => { e.preventDefault(); const p = dayProblem(draft); setBad(p || ''); if (!p) setDay(draft); };
  return (
    <section aria-label={t('adm_analytics.1')} className="flex flex-col gap-3">
      <form onSubmit={show} className={CARD + ' flex flex-wrap items-end gap-2.5'}>
        <Field id="an_day" label={t('adm_analytics.8')} type="date" lang="en-GB" hint={dmy(draft)} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <Button type="submit" tone="primary">{t('adm_analytics.9')}</Button>
      </form>
      {bad ? <Alert tone="bad">{bad}</Alert> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!r && !error ? <p>{t('common.loading')}</p> : null}
      {r ? (<>
        <h2 className="text-[18px] font-extrabold">{t('adm_analytics.10')} <span className="num">{r.day}</span></h2>
        {!r.taken ? <Alert tone="warn">{t('adm_analytics.11')}</Alert> : (<>
          <nav aria-label={t('adm_analytics.12')} className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {STATES.map((s) => {
              const body = <><span className="block text-[13px] text-muted">{stateLabel(s)}</span><span className={'num block text-[20px] font-extrabold ' + (r.counts[s] ? TONE[stateTone(s)] : '')}>{r.counts[s] || 0}</span></>;
              const box = 'rounded-[14px] border border-line bg-card px-3 py-2.5 text-start text-ink no-underline';
              return s === 'none' ? <div key={s} className={box}>{body}</div> : <Link key={s} to={'/admin/subs?status=' + s} className={box}>{body}</Link>;
            })}
          </nav>
          <div className="grid gap-2.5 md:grid-cols-4">
            <Stat k={t('adm_analytics.13')}>{IQD(r.mrr)}</Stat>
            <Stat k={t('adm_analytics.14')}>{IQD(r.arr)}</Stat>
            <Stat k={t('adm_analytics.15')} note={t('adm_analytics.16')}>{IQD(r.atRisk)}</Stat>
            <Stat k={t('adm_analytics.17')}><span className="num">{r.paying}</span> {t('adm_analytics.18')} <span className="num">{r.stores}</span></Stat>
          </div>
          <Snapshots day={r.day} admin={admin} onChanged={reload} />
        </>)}
      </>) : null}
    </section>
  );
}

function PeriodTab() {
  const [draft, setDraft] = useState({ from: '', to: '' }), [p, setP] = useState({ from: '', to: '' }), [bad, setBad] = useState('');
  const { data, error } = useLoad(async () => {
    const [f, u] = await Promise.all([adminApi.call('GET', paths.flows(p.from, p.to)), adminApi.call('GET', paths.funnel(p.from, p.to))]);
    return { flows: f.body as unknown as Flows, funnel: u.body as unknown as Funnel & { from: string; to: string } };
  }, [p.from, p.to]);
  const show = (e: FormEvent) => { e.preventDefault(); const x = periodProblem(draft.from, draft.to); setBad(x || ''); if (!x) setP({ ...draft }); };
  const r = data?.flows, fu = data?.funnel, bars = fu ? funnelBars(fu) : [];
  return (
    <section aria-label={t('adm_analytics.2')} className="flex flex-col gap-3">
      <form onSubmit={show} className={CARD + ' flex flex-wrap items-end gap-2.5'}>
        <Field id="an_from" label={t('adm_analytics.18')} type="date" lang="en-GB" hint={dmy(draft.from)} value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
        <Field id="an_to" label={t('adm_analytics.19')} type="date" lang="en-GB" hint={dmy(draft.to)} value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
        <Button type="submit" tone="primary">{t('adm_analytics.9')}</Button>
        <p className="w-full text-[13px] text-muted">{t('adm_analytics.20')}</p>
      </form>
      {bad ? <Alert tone="bad">{bad}</Alert> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!data && !error ? <p>{t('common.loading')}</p> : null}
      {r && fu ? (<>
        <h2 className="text-[18px] font-extrabold">{t('adm_analytics.18')} <span className="num">{r.from}</span> {t('adm_analytics.19')} <span className="num">{r.to}</span></h2>
        <section aria-label={t('adm_analytics.21')} className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
          {FLOWS.map(([k, label]) => <Stat key={k} k={label}><span className="num">{Number(r[k]) || 0}</span></Stat>)}
        </section>
        <div className="grid gap-2.5 md:grid-cols-3">
          <Stat k={t('adm_analytics.22')} note={churnBase(r.churn_base)}><span className="num">{pct(r.churn_rate)}</span></Stat>
          <Stat k={t('adm_analytics.23')} note={r.plan_moves.without_snapshots ? t('adm_analytics.24', { without_snapshots: r.plan_moves.without_snapshots }) : t('adm_analytics.25')}>
            <span className="num">{r.plan_moves.net_mrr_iqd > 0 ? '+' : ''}{money(r.plan_moves.net_mrr_iqd)}</span> {t('adm_analytics.6')}</Stat>
          <Stat k={t('adm_analytics.26')} note={t('adm_analytics.27', { count: r.refunds.count, v1: money(r.refunds.total_iqd), v2: pct(r.refunds.rate) })}>
            <span className="num">{r.payments.count}</span> · {IQD(r.payments.total_iqd)}</Stat>
        </div>
        <section aria-labelledby="an_fu" className={CARD}>
          <h3 id="an_fu" className="mb-2 text-[16px] font-extrabold">{t('adm_analytics.28')} <span className="num">{fu.started}</span> {t('adm_analytics.29')}</h3>
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 176" role="img" aria-labelledby="an_fu" direction="ltr" className="w-full max-w-[560px]">
            {bars.map((b, i) => (
              <g key={b.key}>
                <text x={360} y={14 + i * 44} fontSize={12} fill="var(--color-ink)" textAnchor="end">{b.label}</text>
                <rect x={0} y={20 + i * 44} width={360} height={18} rx={4} fill="var(--color-line)" />
                <rect x={0} y={20 + i * 44} width={Math.max(b.n ? 2 : 0, b.share * 360)} height={18} rx={4} fill={b.key === 'never' ? 'var(--color-bad)' : 'var(--color-gold)'} />
                <text x={368} y={34 + i * 44} fontSize={12} fill="var(--color-ink)">{b.n} · {b.rate}</text>
              </g>
            ))}
          </svg>
          <div className="overflow-x-auto">
            <table aria-label={t('adm_analytics.30')} className="mt-2 w-full text-[14px]">
              <thead className="text-muted"><tr>{[t('adm_analytics.31'), t('adm_analytics.32'), t('adm_analytics.33')].map((h) => <th key={h} scope="col" className="p-2 text-start">{h}</th>)}</tr></thead>
              <tbody>{bars.map((b) => <tr key={b.key} className="border-t border-line"><td className="p-2 font-bold">{b.label}</td><td className="num p-2">{b.n}</td><td className="num p-2">{b.rate}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
      </>) : null}
    </section>
  );
}

/** «تصدير CSV»: ملف الخادم نفسه كما هو، كتصدير المشتركين. */
function useCsv(): [string, (path: string, name: string) => Promise<void>] {
  const [err, setErr] = useState('');
  const get = async (path: string, name: string) => {
    setErr('');
    try {
      const b = await adminApi.file(path, t('adm_analytics.34'));
      const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (x) { setErr(x instanceof Error ? x.message : t('adm_analytics.34')); }
  };
  return [err, get];
}

const SHADE = ['', 'bg-gold/10', 'bg-gold/25', 'bg-gold/45', 'bg-gold/65'];
type Cohort = { month: string; size: number; m1: RetCell; m3: RetCell; m6: RetCell };

function RetentionTab() {
  const [draft, setDraft] = useState({ from: '', to: '' }), [p, setP] = useState({ from: '', to: '' }), [bad, setBad] = useState('');
  const { data: r, error } = useLoad(async () => (await adminApi.call('GET', paths.retention(p.from, p.to))).body as unknown as { from: string; to: string; cohorts: Cohort[] }, [p.from, p.to]);
  const [csvErr, getCsv] = useCsv();
  const show = (e: FormEvent) => { e.preventDefault(); const x = monthsProblem(draft.from, draft.to); setBad(x || ''); if (!x) setP({ ...draft }); };
  const qs = new URLSearchParams(Object.entries(p).filter(([, v]) => v)).toString();
  return (
    <section aria-label={t('adm_analytics.3')} className="flex flex-col gap-3">
      <form onSubmit={show} className={CARD + ' flex flex-wrap items-end gap-2.5'}>
        <Field id="an_mf" label={t('adm_analytics.35')} type="month" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
        <Field id="an_mt" label={t('adm_analytics.36')} type="month" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
        <Button type="submit" tone="primary">{t('adm_analytics.9')}</Button>
        <Button onClick={() => getCsv(csv.retention() + (qs ? '?' + qs : ''), 'retention.csv')}>{t('adm_analytics.37')}</Button>
        <p className="w-full text-[13px] text-muted">{t('adm_analytics.38')}</p>
      </form>
      {bad ? <Alert tone="bad">{bad}</Alert> : null}
      {csvErr ? <Alert tone="bad">{csvErr}</Alert> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!r && !error ? <p>{t('common.loading')}</p> : null}
      {r ? (<>
        <h2 className="text-[18px] font-extrabold">{t('adm_analytics.18')} <span className="num">{r.from}</span> {t('adm_analytics.19')} <span className="num">{r.to}</span></h2>
        <div className="overflow-x-auto rounded-[16px] border border-line bg-card">
          <table aria-label={t('adm_analytics.39')} className="w-full text-[14px]">
            <thead className="bg-bg text-muted"><tr>{[t('adm_analytics.40'), t('adm_analytics.41'), t('adm_analytics.42'), t('adm_analytics.43'), t('adm_analytics.44')].map((h) => <th key={h} scope="col" className="whitespace-nowrap p-2.5 text-start">{h}</th>)}</tr></thead>
            <tbody>
              {r.cohorts.length ? r.cohorts.map((c) => (
                <tr key={c.month} className="border-t border-line">
                  <th scope="row" className="num p-2.5 text-start">{c.month}</th><td className="num p-2.5">{c.size}</td>
                  {[c.m1, c.m3, c.m6].map((x, i) => { const v = retCell(x); return <td key={i} className={'p-2.5 ' + SHADE[v.level]}><span className="num block font-bold">{v.text}</span>{v.sub ? <span className="num block text-[12px] text-muted">{v.sub}</span> : null}</td>; })}
                </tr>
              )) : <tr><td colSpan={5} className="p-2.5 text-muted">{t('adm_analytics.45')}</td></tr>}
            </tbody>
          </table>
        </div>
      </>) : null}
    </section>
  );
}

type Comp = { key: string; value: unknown; score: number; weight: number; points: number };
type HRow = { store_id: string; name: string; plan_name?: string; status: string; score: number; last_login_at: number | null; last_activity: number | null; components: Comp[] };
type HPage = { weights: Record<string, number>; rows: HRow[]; total: number; page: number; pages: number };

function HealthTab({ admin }: { admin: Admin }) {
  const [page, setPage] = useState(1), [open, setOpen] = useState<string | null>(null);
  const { data: r, error } = useLoad(async () => (await adminApi.call('GET', paths.health(page, 50))).body as unknown as HPage, [page]);
  const [csvErr, getCsv] = useCsv();
  return (
    <section aria-label={t('adm_analytics.4')} className="flex flex-col gap-3">
      {r ? (
        <div className={CARD + ' flex flex-wrap items-center gap-2.5'}>
          <p className="flex-1 text-[14px]"><b>{t('adm_analytics.46')}</b> {Object.entries(SIGNALS).map(([k, l]) => l + ' ' + (r.weights[k] ?? 0)).join(' · ')}</p>
          {can(admin, 'owner') ? <Link to="/admin/settings">{t('adm_analytics.47')}</Link> : null}
          <Button onClick={() => getCsv(csv.health(), 'health.csv')}>{t('adm_analytics.37')}</Button>
        </div>
      ) : null}
      {csvErr ? <Alert tone="bad">{csvErr}</Alert> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!r && !error ? <p>{t('common.loading')}</p> : null}
      {r ? (<>
        <p className="text-[13px] text-muted">{t('adm_analytics.48')}</p>
        <div className="overflow-x-auto rounded-[16px] border border-line bg-card">
          <table aria-label={t('adm_analytics.49')} className="w-full text-[14px]">
            <thead className="bg-bg text-muted"><tr>{[t('adm_analytics.50'), t('adm_analytics.51'), t('adm_analytics.52'), t('adm_analytics.53'), t('adm_analytics.54'), t('adm_analytics.55')].map((h) => <th key={h} scope="col" className="whitespace-nowrap p-2.5 text-start">{h}</th>)}</tr></thead>
            <tbody>
              {r.rows.length ? r.rows.flatMap((x) => [
                <tr key={x.store_id} className="border-t border-line">
                  <td className="p-2.5"><button type="button" aria-expanded={open === x.store_id} className="font-bold text-gold-ink underline" onClick={() => setOpen(open === x.store_id ? null : x.store_id)}>{x.name}</button></td>
                  <td className="p-2.5">{x.plan_name || ''}</td><td className="p-2.5"><StatusTag status={x.status} /></td>
                  <td className="p-2.5"><span className={'num font-extrabold ' + TONE[scoreTone(x.score)]}>{x.score}</span>
                    <svg viewBox="0 0 100 6" aria-hidden="true" className="block h-1.5 w-24"><rect width={100} height={6} rx={3} fill="var(--color-line)" /><rect width={x.score} height={6} rx={3} fill={x.score < 40 ? 'var(--color-bad)' : 'var(--color-gold)'} /></svg></td>
                  <td className="num whitespace-nowrap p-2.5">{dt(x.last_login_at)}</td><td className="num whitespace-nowrap p-2.5">{dt(x.last_activity)}</td>
                </tr>,
                open === x.store_id ? (
                  <tr key={x.store_id + ':c'} className="bg-bg"><td colSpan={6} className="p-2.5">
                    <table aria-label={t('adm_analytics.56') + ' ' + x.name} className="w-full text-[13px]">
                      <thead className="text-muted"><tr>{[t('adm_analytics.57'), t('adm_analytics.58'), t('adm_analytics.53'), t('adm_analytics.59'), t('adm_analytics.60')].map((h) => <th key={h} scope="col" className="p-1.5 text-start">{h}</th>)}</tr></thead>
                      <tbody>{x.components.map((c) => <tr key={c.key}><td className="p-1.5">{SIGNALS[c.key] || c.key}</td><td className="num p-1.5">{signalValue(c.key, c.value, dt)}</td><td className="num p-1.5">{c.score}</td><td className="num p-1.5">{c.weight}</td><td className="num p-1.5">{points(c.points)}</td></tr>)}</tbody>
                    </table>
                    <Link to={subLink(x.store_id)} className="mt-1.5 inline-block">{t('adm_analytics.61')}</Link>
                  </td></tr>
                ) : null,
              ]) : <tr><td colSpan={6} className="p-2.5 text-muted">{t('adm_analytics.62')}</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-center gap-2">
          <Button disabled={r.page <= 1} onClick={() => setPage(r.page - 1)}>{t('adm_analytics.63')}</Button>
          <span className="text-[13px] text-muted">{t('adm_analytics.64')} <span className="num">{r.page}</span> {t('adm_analytics.18')} <span className="num">{r.pages}</span></span>
          <Button disabled={r.page >= r.pages} onClick={() => setPage(r.page + 1)}>{t('adm_analytics.65')}</Button>
        </div>
      </>) : null}
    </section>
  );
}

type Lists = { at: number; counts: Record<ActionList, number> } & Record<ActionList, Record<string, unknown>[]>;

function ActionsTab() {
  const { data: r, error } = useLoad(async () => (await adminApi.call('GET', paths.actions())).body as unknown as Lists, []);
  const [all, setAll] = useState<Record<string, boolean>>({});
  const [csvErr, getCsv] = useCsv();
  return (
    <section aria-label={t('adm_analytics.5')} className="flex flex-col gap-3">
      {csvErr ? <Alert tone="bad">{csvErr}</Alert> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!r && !error ? <p>{t('common.loading')}</p> : null}
      {r ? <p className="text-[13px] text-muted">{t('adm_analytics.66')} <span className="num">{dt(r.at)}</span>.</p> : null}
      {r ? (
        <div className="grid gap-3 md:grid-cols-2">
          {LISTS.map(([k, title, sub]) => {
            const rows = r[k] || [], total = r.counts[k] ?? rows.length, shown = all[k] ? rows : rows.slice(0, CARD_ROWS);
            return (
              <section key={k} aria-labelledby={'al_' + k} className={CARD + ' flex flex-col gap-2'}>
                <div className="flex items-start gap-2">
                  <div className="flex-1"><h2 id={'al_' + k} className="text-[16px] font-extrabold">{title} <span className="num">({total})</span></h2><p className="text-[13px] text-muted">{sub}</p></div>
                  <Button onClick={() => getCsv(csv.actions(k), k + '.csv')}>{t('adm_analytics.37')}</Button>
                </div>
                {rows.length ? (
                  <ul className="flex flex-col divide-y divide-line">
                    {shown.map((x, i) => (
                      <li key={String(x.order_id ?? x.store_id) + i} className="py-2">
                        <Link to={subLink(String(x.store_id))} className="font-bold">{String(x.name ?? x.store_id)}</Link>
                        <p className="num text-[13px] text-muted">{actionLine(k, x, dt)}</p>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-[14px] text-muted">{t('adm_analytics.67')}</p>}
                {more(shown.length, rows.length) ? <div><Button onClick={() => setAll({ ...all, [k]: true })}>{t('adm_analytics.68')}{rows.length})</Button></div> : null}
                {all[k] && more(rows.length, total) ? <p className="text-[13px] text-muted">{t('adm_analytics.69')} {SERVER_ROWS}{t('adm_analytics.70')}</p> : null}
              </section>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

type Snap = Record<string, unknown> & { store_id: string; rev: number; status: string };
type SnapPage = { day: string; rows: Snap[]; total: number; page: number; pages: number };
const SNAP_SIZE = 25;
const IN = 'min-h-[46px] rounded-ctl border border-line bg-bg px-3 text-ink';

/** لقطات اليوم بالصفحات، و«تصحيح» للمالك وحده (والخادم يقبله من المالك وحده). */
function Snapshots({ day, admin, onChanged }: { day: string; admin: Admin; onChanged: () => void }) {
  const [page, setPage] = useState(1), [edit, setEdit] = useState<Snap | null>(null), [done, setDone] = useState('');
  const { data: r, error, reload } = useLoad(async () => (await adminApi.call('GET', paths.snapshots(day, page, SNAP_SIZE))).body as unknown as SnapPage, [day, page]);
  const owner = can(admin, 'owner');
  return (
    <section aria-labelledby="sn_h" className="flex flex-col gap-2">
      <h3 id="sn_h" className="text-[16px] font-extrabold">{t('adm_analytics.71')}</h3>
      {done ? <Alert tone="ok">{done}</Alert> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {r ? (<>
        <div className="overflow-x-auto rounded-[16px] border border-line bg-card">
          <table aria-label={t('adm_analytics.71')} className="w-full text-[14px]">
            <thead className="bg-bg text-muted"><tr>{[t('adm_analytics.50'), t('adm_analytics.72'), t('adm_analytics.52'), t('adm_analytics.51'), t('adm_analytics.73'), t('adm_analytics.74'), t('adm_analytics.75'), ...(owner ? [''] : [])].map((h, i) => <th key={i} scope="col" className="whitespace-nowrap p-2.5 text-start">{h}</th>)}</tr></thead>
            <tbody>{r.rows.map((x) => (
              <tr key={x.store_id} className="border-t border-line">
                <td className="p-2.5"><Link to={subLink(x.store_id)} className="num">{x.store_id}</Link></td>
                <td className="num p-2.5">{x.rev}</td><td className="p-2.5">{stateLabel(x.status)}</td><td className="p-2.5">{String(x.plan_code ?? '—')}</td>
                <td className="num p-2.5">{money(x.mrr_iqd)}</td><td className="num p-2.5">{String(x.branches)}</td><td className="num p-2.5">{String(x.users)}</td>
                {owner ? <td className="p-2.5"><Button onClick={() => { setDone(''); setEdit(x); }}>{t('adm_analytics.76')}</Button></td> : null}
              </tr>
            ))}</tbody>
          </table>
        </div>
        {r.pages > 1 ? (
          <div className="flex items-center justify-center gap-2">
            <Button disabled={r.page <= 1} onClick={() => setPage(r.page - 1)}>{t('adm_analytics.63')}</Button>
            <span className="text-[13px] text-muted">{t('adm_analytics.64')} <span className="num">{r.page}</span> {t('adm_analytics.18')} <span className="num">{r.pages}</span></span>
            <Button disabled={r.page >= r.pages} onClick={() => setPage(r.page + 1)}>{t('adm_analytics.65')}</Button>
          </div>
        ) : null}
      </>) : null}
      {edit && owner ? <Correct day={day} row={edit} onClose={() => setEdit(null)} onDone={(rev) => { setEdit(null); setDone(t('adm_analytics.77', { store_id: edit.store_id, rev })); reload(); onChanged(); }} /> : null}
    </section>
  );
}

function Correct({ day, row, onClose, onDone }: { day: string; row: Snap; onClose: () => void; onDone: (rev: number) => void }) {
  const [form, setForm] = useState<Record<string, string>>(() => Object.fromEntries(CORRECTABLE.map(([k]) => [k, row[k] == null ? '' : String(row[k])])));
  const [reason, setReason] = useState(''), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const b = correctionBody(day, row.store_id, row, form, reason);
    if ('error' in b && b.error) { setMsg(b.error); return; }
    const body = (b as { body: { fields: Record<string, unknown> } }).body;
    if (!confirm(t('adm_analytics.78', { store_id: row.store_id, day, v2: Object.keys(body.fields).join('، ') }))) return;
    setBusy(true); setMsg('');
    try { const res = (await adminApi.call('POST', paths.correct(), body as unknown as Record<string, unknown>)).body as unknown as { rev: number }; onDone(res.rev); }
    catch (x) { setMsg(x instanceof Error ? x.message : t('common.error')); }
    setBusy(false);
  };
  return (
    <form onSubmit={save} aria-label={t('adm_analytics.79') + ' ' + row.store_id} className={CARD + ' flex flex-col gap-2.5'}>
      <h4 className="text-[16px] font-extrabold">{t('adm_analytics.79')} <span className="num">{row.store_id}</span> {t('adm_analytics.80')} <span className="num">{day}</span> {t('adm_analytics.81')} <span className="num">{row.rev}</span>)</h4>
      {msg ? <Alert tone="bad">{msg}</Alert> : null}
      <div className="grid gap-2.5 md:grid-cols-3">
        {CORRECTABLE.map(([k, l, tv]) => tv === 'status' ? (
          <label key={k} className="flex flex-col gap-1 text-[13px] text-muted">{l}
            <select id={'sc_' + k} className={IN} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })}>{STATES.map((s) => <option key={s} value={s}>{stateLabel(s)}</option>)}</select></label>
        ) : <Field key={k} id={'sc_' + k} label={l} inputMode={tv === 'int' ? 'numeric' : undefined} value={form[k] ?? ''} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />)}
      </div>
      <Field id="sc_reason" label={t('adm_analytics.82')} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="flex gap-2"><Button type="submit" tone="primary" disabled={busy}>{t('adm_analytics.83')}</Button><Button onClick={onClose}>{t('common.cancel')}</Button></div>
    </form>
  );
}
