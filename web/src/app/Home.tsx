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
  const role = s.auth?.user.role, owner = role === 'owner', mine = role === 'seller', mgr = role === 'manager', seller = mine || mgr, acc = role === 'accountant'; // BM.7: مدير الفرع كالبائع، ومبيعاته مبيعات فرعه
  const prices = (s.prices || {}) as Record<string, number>, mg = mithqal(s);
  const ph = (Array.isArray(s.ph) ? s.ph : []) as { t: number; by: string }[], pt = typeof s.pt === 'number' ? s.pt : 0;
  const alert = priceAlert(s), sa = salesToday(s), tr = treasury(s), due = dueAmanat(s), un = unstamped(s), list = needs(s), inv = recentInvoices(s);
  const am = Array.isArray(s.am) ? s.am.length : 0;
  return (
    <AppShell section="home">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex-1"><h1 className="text-screen font-extrabold">صورة يومك</h1><p className="text-[13px] text-muted">{today()}</p></div>
        {acc ? null : (
          <div className="flex flex-wrap gap-2">
            <Link to="/exchange" className={BTN + 'border-line bg-card text-ink'}>استبدال</Link>
            <Link to="/inventory?add=1" className={BTN + 'border-line bg-card text-ink'}>إضافة قطعة</Link>
            <Link to="/amanat?add=1" className={BTN + 'border-line bg-card text-ink'}>استلام أمانة</Link>
            <Link to="/sale" className={BTN + 'border-gold bg-gold px-[26px] text-[16px] text-[#1c1912]'}>+ بيع جديد</Link>
          </div>
        )}
      </div>
      {!hasRead(s) ? <Alert tone="warn">لم تُقرأ بيانات المتجر على هذا الجهاز بعد: اتصل بالخادم مرة لتظهر أرقام اليوم.</Alert> : null}
      {alert === 'missing'
        ? <Alert tone="bad">لم تُدخَل أسعار العيارات الإلزامية (24 و21 و18) بعد{owner ? <> — <Link to="/prices">أدخلها الآن</Link></> : '. اطلب من المالك إدخالها.'}</Alert>
        : alert === 'stale' ? <Alert tone="warn">سعر اليوم لم يُحدَّث (آخر تحديث {pt ? new Date(pt).toLocaleDateString('en-GB') + ' ' + tm(pt) : '—'}){owner ? <> — <Link to="/prices">حدّثه</Link></> : null}</Alert> : null}
      <section aria-label="سعر اليوم" className="flex flex-col rounded-[14px] border border-line bg-card md:flex-row">
        <div className="flex flex-col gap-0.5 border-line p-3.5 md:w-[190px] md:border-e">
          <b>سعر اليوم</b>
          <span className="text-[13px] text-muted">{pt ? (ph[0]?.by ? 'حدّثه ' + ph[0].by + ' ' : 'آخر تحديث ') + tm(pt) : 'لم يُحدَّث بعد'}</span>
          {owner ? <Link to="/prices" className="text-[13px] font-bold">تحديث السعر</Link> : null}
        </div>
        <div className="grid flex-1 grid-cols-2 md:grid-cols-4">
          {[24, 22, 21, 18].map((k) => (
            <div key={k} data-k={k} className={'border-line p-3.5 md:border-e md:last:border-e-0 ' + (k === 21 ? 'bg-gold/10' : '')}>
              <div className={'text-[13px] ' + (k === 21 ? 'font-bold text-gold-ink' : 'text-muted')}>عيار {k}</div>
              <div className="num text-[22px] font-extrabold">{prices[k]! > 0 ? f(prices[k]!) : '—'}</div>
              <div className="num text-[13px] text-muted">{prices[k]! > 0 ? 'مثقال ' + f(prices[k]! * mg) : 'لا سعر'}</div>
            </div>
          ))}
        </div>
      </section>
      <section aria-label="أرقام اليوم" className={'grid grid-cols-2 gap-3 ' + (seller ? 'md:grid-cols-3' : 'md:grid-cols-4')}>
        <To to={mine ? '/invoices' : '/reports'} className={CARD + ' text-ink no-underline'}>
          <div className="text-[13px] text-muted">مبيعات اليوم{mine ? ' (فواتيرك)' : mgr ? ' (فرعك)' : ''}</div>
          <div className="num text-[24px] font-extrabold">{f(sa.total)} <small className="text-[13px] text-muted">{CUR}</small></div>
          <div className="text-[13px] text-muted">{sa.n} فاتورة{sa.card ? ' · ' + sa.card + ' بالبطاقة' : ''}</div>
        </To>
        {seller ? null : (
          <Link to="/treasury" className={CARD + ' text-ink no-underline'}>
            <div className="text-[13px] text-muted">الخزينة بسعر اليوم</div>
            <div className="num text-[24px] font-extrabold">{f(tr.total)} <small className="text-[13px] text-muted">{CUR}</small></div>
            <div className="num text-[13px] text-muted">{g(tr.w)} غ · {mq(s, tr.w)} مثقال</div>
            {tr.missing ? <div className="text-[13px] text-warn">⚠ قطع بعيارات بلا سعر لا تُحتسب قيمتها</div> : null}
          </Link>
        )}
        <To to="/amanat" className={CARD + ' text-ink no-underline'}>
          <div className="text-[13px] text-muted">أمانات مستحقة اليوم</div>
          <div className={'num text-[24px] font-extrabold ' + (due.length ? 'text-warn' : 'text-ok')}>{due.length}{due.length ? ' ⚠' : ' ✓'}</div>
          <div className="text-[13px] text-muted">من أصل {am} أمانة</div>
        </To>
        <Link to="/inventory?f=unstamped" className={CARD + ' text-ink no-underline'}>
          <div className="text-[13px] text-muted">قطع غير موسومة</div>
          <div className={'num text-[24px] font-extrabold ' + (un ? 'text-warn' : 'text-ok')}>{un}{un ? ' ⚠' : ' ✓'}</div>
          <div className="text-[13px] text-muted">{un ? 'يجب وسمها قبل عرضها للبيع' : 'كل القطع موسومة'}</div>
        </Link>
      </section>
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
        <section aria-labelledby="hm_n" className={CARD}>
          <h2 id="hm_n" className="mb-1.5 text-[16px] font-extrabold">يحتاجك الآن{list.length ? ' · ' + list.length : ''}</h2>
          {!list.length ? <p className="text-muted">لا شيء ينتظرك الآن ✓</p> : (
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
          <div className="mb-1 flex items-center justify-between"><h2 id="hm_i" className="text-[16px] font-extrabold">آخر الفواتير</h2><Link to="/invoices" className="text-[13px] font-bold">كل الفواتير</Link></div>
          {!inv.length ? <p className="text-muted">لا فواتير بعد</p> : (
            <div className="overflow-x-auto">
              <table className="w-full border-separate border-spacing-0 text-[14px]">
                <caption className="sr-only">آخر الفواتير</caption>
                <thead><tr className="text-muted">{['الرقم', 'الوقت', 'القطع', 'الإجمالي', 'الدفع'].map((h) => <th key={h} scope="col" className="border-b border-line px-2.5 py-2 text-start font-bold">{h}</th>)}</tr></thead>
                <tbody>
                  {inv.map((x, i) => (
                    <tr key={x.op_id || x.no || i} data-op={x.op_id || ''}>
                      <td className="num border-b border-line px-2.5 py-2">{x.no || '⏳ بانتظار الترقيم'}</td>
                      <td className="num border-b border-line px-2.5 py-2">{tm(x.t)}</td>
                      <td className="border-b border-line px-2.5 py-2">{x.type === 'scrap' ? 'شراء كسر · ' : ''}{(Array.isArray(x.lines) ? x.lines : []).map((l) => l.item.name + ' ' + g(l.item.w) + ' غ').join('، ')}</td>
                      <td className="num border-b border-line px-2.5 py-2 font-bold">{f(x.total)}</td>
                      <td className="border-b border-line px-2.5 py-2">{x.pay === 'card' ? 'بطاقة' : 'نقدي'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
      <Alert>كل عملية تُحفظ على هذا الجهاز أولاً ثم تُرسل للخادم تلقائياً. الخادم هو من يعتمد السعر والامتثال الشرعي نهائياً.</Alert>
    </AppShell>
  );
}
