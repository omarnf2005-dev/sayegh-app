// P5-U.2 (docs/migration-plan.md «P5-U: PR plan»): قسم «التحليلات» في لوحة المنصة، لأدوار المنصة الثلاثة كمسارات /admin/api/analytics/*.
// بلغة التصميم المعتمد للوحة (البطاقات والجدول وشريط الحالات)، والشاشة بلا تصميم معتمد فوافق عليها المنسّق قراراً تقنياً بتفويض المالك العام
// (#331). التبويبات بـ ?tab=: «اليوم» (لقطة يوم بغداد: الحالات الثماني، وMRR وARR و«معرّض للخسارة» والمدفوعون) و«الفترة» (التدفقات
// ونسبة churn بمقامها، وأثر الترقية والتخفيض، والدفعات والاستردادات، والقمع رسماً مع جدوله البديل). والفحص قبل الطلب بقواعد الخادم ورسائله
// (analytics.ts)، والفارغ يُترك ليوم الخادم وفترته الافتراضية، والنسب من أجزاء الألف كما هي بلا تقريب جديد. والخادم هو الحكم في كل شيء.
import { useState, type FormEvent, type ReactNode } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { Link } from '../ui/Link.tsx';
import { adminApi } from './useAdmin.ts';
import { useLoad } from './parts.tsx';
import { money } from './subs.ts';
import { churnBase, dayProblem, FLOWS, funnelBars, paths, pct, periodProblem, STATES, stateLabel, stateTone, type Funnel } from './analytics.ts';

export const TABS: ReadonlyArray<readonly [string, string]> = [['day', 'اليوم'], ['period', 'الفترة']];
const TAB = 'inline-flex min-h-[44px] items-center px-4 font-bold ';
const CARD = 'rounded-[16px] border border-line bg-card p-4';
const TONE: Record<string, string> = { ok: 'text-ok', warn: 'text-warn', bad: 'text-bad', '': '' };
const IQD = (n: unknown) => <><span className="num">{money(n)}</span> د.ع</>;

type Day = { day: string; taken: boolean; stores: number; counts: Record<string, number>; paying: number; mrr: number; arr: number; atRisk: number };
type Flows = { from: string; to: string; churn_base: number | null; churn_rate: number | null; plan_moves: { net_mrr_iqd: number; without_snapshots: number };
  payments: { count: number; total_iqd: number }; refunds: { count: number; total_iqd: number; rate: number | null } } & Record<string, unknown>;

const tabOf = (): string => { const t = new URLSearchParams(location.search).get('tab') || ''; return TABS.some(([k]) => k === t) ? t : 'day'; };

export function Analytics() {
  const [tab, setTab] = useState(tabOf);
  const pick = (t: string) => { setTab(t); const u = new URL(location.href); u.searchParams.set('tab', t); history.replaceState(null, '', u.pathname + u.search); };
  return (
    <main className="flex flex-col gap-3">
      <h1 className="text-[24px] font-extrabold">التحليلات</h1>
      <nav role="tablist" aria-label="التحليلات" className="flex flex-wrap gap-1 border-b border-line">
        {TABS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => pick(k)} className={TAB + (tab === k ? 'border-b-[3px] border-gold text-ink' : 'text-muted')}>{label}</button>)}
      </nav>
      {tab === 'period' ? <PeriodTab /> : <DayTab />}
    </main>
  );
}

function Stat({ k, children, note }: { k: string; children: ReactNode; note?: string }) {
  return <div className={CARD}><p className="text-[13px] text-muted">{k}</p><p className="text-[20px] font-extrabold">{children}</p>{note ? <p className="text-[13px] text-muted">{note}</p> : null}</div>;
}

function DayTab() {
  const [draft, setDraft] = useState(''), [day, setDay] = useState(''), [bad, setBad] = useState('');
  const { data: r, error } = useLoad(async () => (await adminApi.call('GET', paths.day(day))).body as unknown as Day, [day]);
  const show = (e: FormEvent) => { e.preventDefault(); const p = dayProblem(draft); setBad(p || ''); if (!p) setDay(draft); };
  return (
    <section aria-label="اليوم" className="flex flex-col gap-3">
      <form onSubmit={show} className={CARD + ' flex flex-wrap items-end gap-2.5'}>
        <Field id="an_day" label="اليوم (بتوقيت بغداد، وفارغاً اليوم)" type="date" value={draft} onChange={(e) => setDraft(e.target.value)} />
        <Button type="submit" tone="primary">عرض</Button>
      </form>
      {bad ? <Alert tone="bad">{bad}</Alert> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!r && !error ? <p>جارٍ التحميل…</p> : null}
      {r ? (<>
        <h2 className="text-[18px] font-extrabold">لقطة يوم <span className="num">{r.day}</span></h2>
        {!r.taken ? <Alert tone="warn">لا لقطة لهذا اليوم، فلا أرقام له.</Alert> : (<>
          <nav aria-label="حالات المتاجر في اللقطة" className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {STATES.map((s) => {
              const body = <><span className="block text-[13px] text-muted">{stateLabel(s)}</span><span className={'num block text-[20px] font-extrabold ' + TONE[stateTone(s)]}>{r.counts[s] || 0}</span></>;
              const box = 'rounded-[14px] border border-line bg-card px-3 py-2.5 text-start text-ink no-underline';
              return s === 'none' ? <div key={s} className={box}>{body}</div> : <Link key={s} to={'/admin/subs?status=' + s} className={box}>{body}</Link>;
            })}
          </nav>
          <div className="grid gap-2.5 md:grid-cols-4">
            <Stat k="الإيراد الشهري المتكرر (MRR)">{IQD(r.mrr)}</Stat>
            <Stat k="السنوي (ARR)">{IQD(r.arr)}</Stat>
            <Stat k="معرّض للخسارة" note="مساهمة المتاجر في مهلة السماح، وهي داخلة في MRR.">{IQD(r.atRisk)}</Stat>
            <Stat k="المتاجر المدفوعة"><span className="num">{r.paying}</span> من <span className="num">{r.stores}</span></Stat>
          </div>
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
    <section aria-label="الفترة" className="flex flex-col gap-3">
      <form onSubmit={show} className={CARD + ' flex flex-wrap items-end gap-2.5'}>
        <Field id="an_from" label="من" type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
        <Field id="an_to" label="إلى" type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
        <Button type="submit" tone="primary">عرض</Button>
        <p className="w-full text-[13px] text-muted">فارغان: آخر 30 يوماً بتوقيت بغداد. والفترة 366 يوماً على الأكثر.</p>
      </form>
      {bad ? <Alert tone="bad">{bad}</Alert> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!data && !error ? <p>جارٍ التحميل…</p> : null}
      {r && fu ? (<>
        <h2 className="text-[18px] font-extrabold">من <span className="num">{r.from}</span> إلى <span className="num">{r.to}</span></h2>
        <section aria-label="التدفقات" className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
          {FLOWS.map(([k, label]) => <Stat key={k} k={label}><span className="num">{Number(r[k]) || 0}</span></Stat>)}
        </section>
        <div className="grid gap-2.5 md:grid-cols-3">
          <Stat k="نسبة churn" note={churnBase(r.churn_base)}><span className="num">{pct(r.churn_rate)}</span></Stat>
          <Stat k="أثر الترقية والتخفيض في MRR" note={r.plan_moves.without_snapshots ? `${r.plan_moves.without_snapshots} حركة بلا لقطتين قبلها وبعدها لا تدخل في الأثر.` : 'كل الحركات لها لقطتان.'}>
            <span className="num">{r.plan_moves.net_mrr_iqd > 0 ? '+' : ''}{money(r.plan_moves.net_mrr_iqd)}</span> د.ع</Stat>
          <Stat k="الدفعات المعتمدة" note={`الاستردادات: ${r.refunds.count}، بمبلغ ${money(r.refunds.total_iqd)} د.ع، ${pct(r.refunds.rate)} من المدفوع.`}>
            <span className="num">{r.payments.count}</span> · {IQD(r.payments.total_iqd)}</Stat>
        </div>
        <section aria-labelledby="an_fu" className={CARD}>
          <h3 id="an_fu" className="mb-2 text-[16px] font-extrabold">قمع التجربة: <span className="num">{fu.started}</span> بدأوا تجربة في الفترة</h3>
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
            <table aria-label="بديل القمع" className="mt-2 w-full text-[14px]">
              <thead className="text-muted"><tr>{['المرحلة', 'العدد', 'النسبة من البادئين'].map((h) => <th key={h} scope="col" className="p-2 text-start">{h}</th>)}</tr></thead>
              <tbody>{bars.map((b) => <tr key={b.key} className="border-t border-line"><td className="p-2 font-bold">{b.label}</td><td className="num p-2">{b.n}</td><td className="num p-2">{b.rate}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
      </>) : null}
    </section>
  );
}
