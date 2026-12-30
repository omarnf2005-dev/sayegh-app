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
          <thead><tr className="text-muted">{['', 'القطع', 'غرام', 'مثقال', 'معدن', 'مصنعية', 'الإجمالي'].map((h, i) => <th key={i} scope="col" className="border-b border-line px-2.5 py-2 text-start font-bold">{h}</th>)}</tr></thead>
          <tbody>
            {!rows.length ? <tr><td colSpan={7} className="px-2.5 py-2 text-muted">لا قطع</td></tr> : rows.map((a) => (
              <tr key={a.key} data-key={a.key}>
                <th scope="row" className="border-b border-line px-2.5 py-2 text-start font-bold">{carat ? 'عيار ' : ''}{a.key}{a.missing ? <span className="ms-1 text-warn" title="بلا سعر"> ⚠</span> : null}</th>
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
  const role = s.auth?.user.role, owner = role === 'owner';
  if (role !== 'owner' && role !== 'accountant') return <AppShell section="home"><h1 className="text-screen font-extrabold">الخزينة</h1><Alert>الخزينة للمالك والمحاسب.</Alert></AppShell>;
  const t = treasury(s), alert = priceAlert(s), pt = typeof s.pt === 'number' ? s.pt : 0;
  const box = (k: string, v: ReactNode, gold = false) => (
    <div className={CARD + (gold ? ' border-gold bg-gold/10' : '')}><div className="text-[13px] text-muted">{k}</div><div className="num text-[24px] font-extrabold">{v}</div></div>
  );
  return (
    <AppShell section="home">
      <h1 className="text-screen font-extrabold">الخزينة — القيمة الحقيقية بسعر اليوم</h1>
      {!hasRead(s) ? <Alert tone="warn">لم تُقرأ بيانات المتجر على هذا الجهاز بعد: اتصل بالخادم مرة لتظهر القطع.</Alert> : null}
      {alert === 'missing'
        ? <Alert tone="bad">لم تُدخَل أسعار العيارات الإلزامية (24 و21 و18) بعد{owner ? <> — <Link to="/prices">أدخلها الآن</Link></> : '. اطلب من المالك إدخالها.'}</Alert>
        : alert === 'stale' ? <Alert tone="warn">سعر اليوم لم يُحدَّث (آخر تحديث {pt ? dt(pt) + ' ' + tm(pt) : '—'}){owner ? <> — <Link to="/prices">حدّثه</Link></> : null}</Alert> : null}
      {t.missing ? <Alert tone="warn">⚠ {t.missing} قطعة بعيارات بلا سعر لا تُحتسب قيمتها (وتُحتسب غراماتها).</Alert> : null}
      <section aria-label="المجاميع" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {box('إجمالي الغرامات', <>{g(t.w)} <small className="text-[13px] text-muted">غ · {mq(s, t.w)} مثقال</small></>, true)}
        {box('القيمة الإجمالية', <>{f(t.total)} <small className="text-[13px] text-muted">{CUR}</small></>)}
        {box('قيمة المعدن', f(t.metal))}
        {box('قيمة المصنعية', f(t.wage))}
      </section>
      <Table title="حسب العيار" rows={treasuryBy(s, 'k')} carat />
      <Table title="حسب المنشأ" rows={treasuryBy(s, 'origin')} carat={false} />
      <p className="text-[13px] text-muted">تُحتسب القطع الجديدة والكسر والمحجوزة وعند الورشة. الأمانات ليست ملكاً للمتجر فلا تدخل. بآخر سعر معروف ({pt ? dt(pt) + ' ' + tm(pt) : '—'}).</p>
    </AppShell>
  );
}
