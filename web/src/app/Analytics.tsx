// M3.7b.1 (خطة M3.7b): «التحليلات» /app/analytics بأرقام analytics.ts (M3.7b.0) وسلوك V.an وsendWeekly وV.fc وsugPO وsgGo وrecFb في
// public/mods3.js، بعناصر التصاميم المعتمدة وحدها (القرار 1: البطاقات والأشرطة والجداول والتنبيهات والتبويبات والوسوم).
// - شاشة واحدة بتبويبات كـ NAV (القرار 2): هنا «لوحة التحليلات» و«التنبؤ والشراء»، والباقية تأتي في M3.7b.2 وM3.7b.3، ورابط التبويب في
//   ?tab=. والبائع «التحليلات للمالك والمحاسب.» بلا طلب.
// - القراءة (القرار 3): pullAnalytics كل 60 ثانية للفرع المختار، و«آخر قراءة من الخادم»، ودون اتصال آخر قراءة مع تنبيه، وبلا قراءة للفرع
//   «جارٍ حساب التحليلات… (يتطلب اتصالاً بالخادم)». ولا تُعرض قراءة فرع آخر.
// - الأرقام من الخادم كما هي بالدينار كاملاً (القرار 4). والكتابة للمالك وحده (القرار 5): التقرير الأسبوعي إلى واتساب المدير، و«موافقة»
//   على اقتراح الشراء بنموذج أمر الشراء نفسه (NewPo) بافتراضيات sugPO، و«رفض».
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { load, mine, update } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import {
  approvePo, bestSupplier, branchOf, cards, concentration, feedback, levelOf, maxOf, barPct, methodOf, months, needs, NO_SUPPLIER,
  poDraft, pullAnalytics, readOf, sendWeekly, TABS, tabsOf, yoyRows, type An, type Reorder, type Tab,
} from './analytics.ts';
import { AppShell } from './AppShell.tsx';
import { dt, f, tm } from './format.ts';
import { g } from './items.ts';
import { api } from './session.ts';
import { changed, useStored } from './store-hook.ts';
import { NewPo } from './Suppliers.tsx';
import { requestSync } from './useSync.ts';
import { useOps } from './Workshop.tsx';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const TAB = 'inline-flex min-h-[44px] items-center px-4 font-bold no-underline ';
const TAG = 'inline-flex whitespace-nowrap rounded-full border px-2.5 text-[12px] font-bold ';
const TONE = { bad: 'border-bad text-bad', warn: 'border-warn text-warn', '': 'border-line text-muted' } as const;
const SEL = 'min-h-[42px] rounded-ctl border border-line bg-bg px-3 text-ink';
const TH = 'border-b border-line px-2.5 py-2 text-start font-bold', TD = 'border-b border-line px-2.5 py-2';
const money = (n: number, cur: string) => f(n) + ' ' + cur;

/** القراءة كـ anLoad: عند الفتح وعند تغيير الفرع، وكل 60 ثانية ما دامت الشاشة مفتوحة. off: آخر محاولة انقطعت. */
function useAnalytics() {
  const s = useStored(), br = branchOf(s), [busy, setBusy] = useState(false), [off, setOff] = useState(false), alive = useRef(true);
  const read = async (force = false) => {
    setBusy(true);
    try { await pullAnalytics(localStorage, api, force); setOff(false); } catch { setOff(true); }
    if (alive.current) { setBusy(false); changed(); }
  };
  /** كـ afterSync: بعد أن يُرسل الطابور (أو 16 ثانية) تُقرأ التحليلات من جديد. */
  const after = () => {
    requestSync();
    let n = 0;
    const t = setInterval(() => { n++; if (!mine(load(localStorage)).length || n > 40) { clearInterval(t); void read(true); } }, 400);
  };
  useEffect(() => { alive.current = true; void read(); const t = setInterval(() => void read(), 60000); return () => { alive.current = false; clearInterval(t); }; }, [br]);
  return { busy, off, read, after };
}

function Card({ title, id, children }: { title: string; id: string; children: ReactNode }) {
  return <section aria-labelledby={id} className={CARD + ' min-w-0'}><h2 id={id} className="mb-2 text-[16px] font-extrabold">{title}</h2>{children}</section>;
}
function Table({ head, rows, label }: { head: string[]; rows: ReactNode[][]; label: string }) {
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full border-separate border-spacing-0 text-[14px]">
        <thead><tr className="text-muted">{head.map((h, i) => <th key={i} scope="col" className={TH}>{h}</th>)}</tr></thead>
        <tbody>{!rows.length ? <tr><td colSpan={head.length} className={TD + ' text-muted'}>لا بيانات</td></tr> : rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={TD + (j ? ' num' : ' font-bold')}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}
function Bar({ label, v, max, text }: { label: string; v: number; max: number; text: string }) {
  return (
    <li className="flex items-center gap-2.5 text-[14px]">
      <span className="w-[110px] shrink-0">{label}</span>
      <span className="min-w-[80px] flex-1"><i aria-hidden="true" className="block h-3.5 rounded-full bg-gold" style={{ width: barPct(v, max) + '%' }} /></span>
      <span className="num min-w-[90px] text-end text-[13px]">{text}</span>
    </li>
  );
}
const box = (k: string, v: ReactNode, sub: string, tone = '', gold = false) => (
  <div className={CARD + (gold ? ' border-gold' : '')}>
    <div className="text-[13px] text-muted">{k}</div><div className={'num text-[24px] font-extrabold ' + tone}>{v}</div><div className="num text-[13px] text-muted">{sub}</div>
  </div>
);
const Tag = ({ t, tone }: { t: string; tone: 'bad' | 'warn' | '' }) => <span className={TAG + TONE[tone]}>{t}</span>;

function Dashboard({ a, owner, cur }: { a: An; owner: boolean; cur: string }) {
  const s = useStored(), c = cards(a), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const wa = String((s.st as { manager_wa?: string } | undefined)?.manager_wa || '');
  const send = () => {
    try { const link = sendWeekly(localStorage, s, a.weekly.text); changed(); requestSync(); window.open(link, '_blank', 'noopener'); setMsg({ ok: true, text: 'فُتح واتساب والتقرير جاهز للإرسال' }); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const copy = async () => { try { await navigator.clipboard.writeText(a.weekly.text); setMsg({ ok: true, text: 'نُسخ النص' }); } catch { setMsg({ ok: false, text: 'تعذّر النسخ: انسخ النص يدوياً' }); } };
  const maxA = maxOf(a.aging.map((x) => x.value)), ms = months(a), maxM = maxOf(ms.map((x) => x.total)), ex = a.exchange;
  return (
    <>
      <section aria-label="المجاميع" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {box('آخر شهر مسجَّل', c.last ? money(c.last.total, cur) : '—', c.last ? c.last.m + ' · ' + g(c.last.grams) + ' غ' : '', '', true)}
        {box('مخزون ميت (+180 يوم)', money(c.dead, cur), c.deadN + ' قطعة', c.dead ? 'text-warn' : 'text-ok')}
        {box('أصناف تحتاج شراءً الآن', String(c.trig), c.red + ' على وشك النفاد', c.trig ? 'text-bad' : 'text-ok')}
        {box('تنبيهات شذوذ', String(c.anomalies), '')}
      </section>
      <Card title="تقرير الشراء الأسبوعي" id="an_wk">
        <p id="an_wkt" className="whitespace-pre-wrap rounded-ctl border border-line bg-bg p-3 text-[14px]">{a.weekly.text}</p>
        <div className="no-print mt-2 flex flex-wrap gap-2">
          {owner ? <Button tone="primary" onClick={send} aria-describedby={msg && !msg.ok ? 'an_wkm' : undefined}>إرسال إلى واتساب المدير</Button> : null}
          <Button onClick={() => void copy()}>نسخ النص</Button>
        </div>
        {msg ? <p id="an_wkm" role={msg.ok ? 'status' : 'alert'} className={'mt-1 text-[13px] ' + (msg.ok ? 'text-ok' : 'text-bad')}>{msg.text}</p> : null}
        {owner ? (
          <p className="mt-1 text-[13px] text-muted">
            {wa ? <>يفتح واتساب على جهازك على رقم المدير <span className="num" dir="ltr">{wa}</span> والتقرير جاهز — تضغط إرسال. مقترح كل يوم أحد.</>
              : <>يفتح واتساب على جهازك والتقرير جاهز. اضبط رقم المدير من <Link to="/store-settings" className="text-gold-ink underline">إعدادات المتجر</Link>.</>}
          </p>
        ) : null}
      </Card>
      <Card title="دوران المخزون وتغطيته (الأبطأ أولاً)" id="an_to">
        <Table label="دوران المخزون" head={['الصنف', 'مبيع 30 يوم (غ)', 'مخزون (غ)', 'الدوران', 'يكفي (يوم)', 'الحالة', 'القيمة']}
          rows={a.turnover.map((t) => { const [l, tone] = levelOf(t.level); return [t.origin + ' ع' + t.k, t.sold_g, t.stock_g, t.turnover === null ? '—' : t.turnover + '×', t.cover_days === null ? '—' : t.cover_days, <Tag t={l} tone={tone} />, money(t.stock_value, cur)]; })} />
        <p className="mt-1 text-[13px] text-muted">أحمر: يكفي أقل من 7 أيام · أصفر: أكثر من 90 يوماً أو بلا مبيعات. «الدوران» = المباع خلال 30 يوماً ÷ المخزون الحالي.</p>
      </Card>
      <div className="grid gap-3 md:grid-cols-2">
        <Card title="أعمار المخزون" id="an_ag">
          <ul className="flex flex-col gap-2">{a.aging.map((x) => <Bar key={x.label} label={x.label + ' يوم'} v={x.value} max={maxA} text={`${x.count} قطعة · ${g(x.grams)}غ · ${f(x.value)}`} />)}</ul>
          {a.dead.length ? (
            <>
              <h3 className="mt-3 font-extrabold">قطع تجاوزت 180 يوماً</h3>
              <ul id="an_dead">{a.dead.slice(0, 8).map((d) => <li key={d.id} className="flex justify-between gap-2 border-b border-line py-1.5 text-[14px] last:border-b-0"><span>{d.name} {g(d.w)}غ ع{d.k} · {d.origin} · {d.age} يوم</span><b className="num">{f(d.value)}</b></li>)}</ul>
              <Alert tone="warn">اقتراح: اعرضها بخصم، أو أرسلها للورشة لإعادة التصنيع، أو اصهرها لتوقف نزيف رأس المال.</Alert>
            </>
          ) : null}
        </Card>
        <Card title="مخاطر التركّز" id="an_cc">
          <p className="mb-2 text-[13px] text-muted">الحد {a.concentration.threshold}%</p>
          {a.concentration.alerts.length ? a.concentration.alerts.map((x, i) => <Alert key={i} tone="warn">{x}</Alert>) : <Alert tone="ok">لا تركّز مفرط ✓</Alert>}
          {concentration(a).map(([t, xs]) => (
            <div key={t} className="mt-2"><h3 className="mb-1 font-bold">{t}</h3>
              {xs.length ? <ul className="flex flex-col gap-1.5">{xs.map((x) => <Bar key={x.name} label={x.name} v={x.pct} max={100} text={x.pct + '%'} />)}</ul> : <p className="text-muted">—</p>}</div>
          ))}
        </Card>
      </div>
      <Card title="هامش الربح الحقيقي لكل غرام (آخر 30 يوماً)" id="an_mg">
        <Table label="هامش الربح" head={['المنشأ', 'غرامات', 'سعر البيع/غ', 'التكلفة/غ', 'صافي/غ', 'الهامش', 'قبل 30 يوماً']}
          rows={a.margins.map((x) => [x.origin, x.grams, f(x.avg_price_g), f(x.avg_cost_g), <b>{f(x.net_g)}</b>, <>{x.margin_pct}%{x.est ? <> <Tag t="تقديري" tone="warn" /></> : null}</>, x.prev_net_g === null ? '—' : f(x.prev_net_g)])} />
        <p className="mt-1 text-[13px] text-muted">«تقديري» = لا تكلفة مسجَّلة للقطع (تُحسب التكلفة بقيمة المعدن فيظهر الهامش = المصنعية+الوسم). القطع القادمة من الورشة أو أوامر الشراء تحمل تكلفتها الفعلية.</p>
      </Card>
      <Card title="الموسمية العراقية — المبيعات الشهرية" id="an_ms">
        {ms.length ? <ul className="flex flex-col gap-1.5">{ms.map((x) => <Bar key={x.m} label={x.m} v={x.total} max={maxM} text={f(x.total) + (x.occ.length ? ' · ' + x.occ.join('، ') : '')} />)}</ul> : <p className="text-muted">لا بيانات</p>}
        {a.season_tip ? <Alert>{a.season_tip}</Alert> : null}
        {a.yoy.length ? (
          <>
            <h3 className="mt-3 font-extrabold">مقارنة بنفس الشهر من العام السابق</h3>
            <Table label="المقارنة السنوية" head={['الشهر', 'هذا العام', 'السابق', 'التغيّر']}
              rows={yoyRows(a).map((x) => [x.m, f(x.total), f(x.prev_total), <b className={x.up ? 'text-ok' : 'text-bad'}>{g(x.change)}%</b>])} />
          </>
        ) : null}
      </Card>
      <Card title="سلوك الاستبدال" id="an_ex">
        <p className="text-[14px]">نسبة المبيعات المرتبطة باستبدال: <b className="num">{ex.share_pct}%</b> · كسر في المخزون: <b className="num">{ex.scrap_stock_g} غ</b></p>
        {ex.tip ? <Alert tone="warn">{ex.tip}</Alert> : null}
        <Table label="الاستبدالات" head={['الوقت', 'ما جلبه الزبون', 'ما اشتراه']}
          rows={ex.rows.slice(0, 10).map((r) => [dt(r.t), r.brought.map((b) => `${g(b.w)}غ ع${b.k}`).join('، '), r.bought.map((b) => `${b.origin} ${g(b.w)}غ ع${b.k}`).join('، ')])} />
      </Card>
    </>
  );
}

function Forecast({ a, owner, after }: { a: An; owner: boolean; after: () => void }) {
  const s = useStored(), need = needs(a), [po, setPo] = useState<Reorder | null>(null), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const ops = useOps();
  const approve = (r: Reorder) => { setMsg(null); if (!poDraft(s, r)) { setMsg({ ok: false, text: NO_SUPPLIER }); return; } setPo(r); };
  const reject = (r: Reorder) => { feedback(localStorage, s, r.cat, false); changed(); setMsg({ ok: true, text: 'سُجّل الرفض لتحسين التوصيات' }); after(); };
  const draft = po ? poDraft(s, po) : null;
  return (
    <>
      <Card title={`اقتراحات الشراء (${need.length})`} id="fc_sg">
        {ops.loading && !s.ops ? <p className="text-muted">جارٍ قراءة الموردين…</p> : null}
        {!need.length ? <Alert tone="ok">لا صنف وصل نقطة الطلب ✓</Alert> : (
          <ul>
            {need.map((r) => {
              const b = bestSupplier(s, r.cat);
              return (
                <li key={r.cat} data-cat={r.cat} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 last:border-b-0">
                  <div>
                    <b>{r.origin} عيار {r.k}</b> <Tag t={r.critical ? 'حرج' : 'وصل نقطة الطلب'} tone={r.critical ? 'bad' : 'warn'} />
                    <div className="num text-[13px] text-muted">
                      اطلب {r.suggest_qty_g} غ · المخزون {r.stock_g}غ {r.pending_g ? '+ قيد التوريد ' + r.pending_g + 'غ ' : ''}· يكفي {r.days_left ?? '—'} يوم · التوريد {r.lead_days} يوم{b ? ' · المورد الأفضل تكلفة: ' + String(b.name) : ''}
                    </div>
                  </div>
                  {owner ? <span className="no-print flex gap-2"><Button tone="primary" onClick={() => approve(r)}>موافقة</Button><Button onClick={() => reject(r)}>رفض</Button></span> : null}
                </li>
              );
            })}
          </ul>
        )}
        {msg ? <p id="fc_msg" role={msg.ok ? 'status' : 'alert'} className={'mt-1 text-[13px] ' + (msg.ok ? 'text-ok' : 'text-bad')}>{msg.text}{!msg.ok ? <> — <Link to="/suppliers" className="text-gold-ink underline">الموردون</Link></> : null}</p> : null}
      </Card>
      {po && draft ? (
        <NewPo key={po.cat} init={draft} title={`أمر شراء مقترح: ${po.origin} عيار ${po.k} — ${po.suggest_qty_g} غ`}
          submit={(fm) => approvePo(localStorage, load(localStorage), po.cat, fm)}
          onDone={() => { setPo(null); setMsg({ ok: true, text: 'أُصدر أمر الشراء' }); after(); ops.after(); }} onClose={() => setPo(null)} />
      ) : null}
      <Card title="نقاط إعادة الطلب لكل صنف" id="fc_rop">
        <Table label="نقاط إعادة الطلب" head={['الصنف', 'مخزون', 'قيد التوريد', 'بيع/يوم', 'مدة التوريد', 'مخزون أمان', 'نقطة الطلب', 'يكفي']}
          rows={a.reorder.map((r) => [r.origin + ' ع' + r.k, r.stock_g, r.pending_g, r.daily_g, r.lead_days + ' يوم', r.safety_g, <b>{r.rop_g}</b>, r.days_left === null ? '—' : r.days_left + ' يوم'])} />
      </Card>
      <Card title="توقع الـ30 يوماً القادمة (غرام)" id="fc_fc">
        <Table label="التوقع" head={['الصنف', 'التوقع', 'النطاق (80%)', 'الدقة', 'الطريقة', 'أشهر البيانات']}
          rows={a.forecast.map((x) => [x.origin + ' ع' + x.k, <b>{x.f}</b>, `${x.lo} – ${x.hi}`, x.acc === null ? '—' : x.acc + '%', methodOf(x.method), x.n])} />
        <p className="mt-1 text-[13px] text-muted">نموذج إحصائي (تمهيد أسّي مع اتجاه، وموسمية عند توفر سنتين). تتحسن الدقة مع تراكم 6 أشهر فأكثر من البيانات؛ الدقة المعروضة محسوبة من آخر توقعات تاريخية.</p>
      </Card>
    </>
  );
}

const tabFromUrl = (all: Tab[]): Tab => { const t = new URLSearchParams(location.search).get('tab') as Tab | null; return t && all.includes(t) ? t : all[0]!; };

export function Analytics() {
  const s = useStored(), role = s.auth?.user.role, owner = role === 'owner', all = tabsOf(s), ready: Tab[] = all.filter((t) => t === 'an' || t === 'fc');
  const [tab, setTab] = useState<Tab>(() => tabFromUrl(ready.length ? ready : all));
  const d = useAnalytics(), r = readOf(s), cur = String((s.st as { currency?: string } | undefined)?.currency || 'د.ع');
  if (!all.length) return <AppShell section="an"><h1 className="text-screen font-extrabold">التحليلات</h1><Alert>التحليلات للمالك والمحاسب.</Alert></AppShell>;
  const branches = (Array.isArray(s.br) ? s.br : []) as { id: string; name: string; active?: unknown }[], br = branchOf(s);
  const setBr = (v: string) => { update(localStorage, (x) => { x.brSel = v; x._t_an = 0; }); changed(); };
  const pick = (t: Tab) => { setTab(t); history.replaceState(null, '', location.pathname + '?tab=' + t); };
  const err = typeof s._e_an === 'string' ? s._e_an : '';
  return (
    <AppShell section="an">
      <div className="no-print flex flex-wrap items-center gap-2">
        <h1 className="flex-1 text-screen font-extrabold">التحليلات</h1>
        {owner && branches.length > 1 ? (
          <span className="flex items-center gap-2"><label htmlFor="an_br" className="text-[13px] text-muted">الفرع</label>
            <select id="an_br" value={br} onChange={(e) => setBr(e.target.value)} className={SEL}><option value="">كل الفروع</option>{branches.filter((b) => b.active).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></span>
        ) : null}
        <Button onClick={() => void d.read(true)} disabled={d.busy}>تحديث</Button>
        <Button onClick={() => print()}>طباعة</Button>
      </div>
      <nav role="tablist" aria-label="التحليلات" className="no-print flex flex-wrap gap-1 border-b border-line">
        {all.map((t) => ready.includes(t)
          ? <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => pick(t)} className={TAB + (tab === t ? 'border-b-[3px] border-gold text-ink' : 'text-muted')}>{TABS[t]}</button>
          : <a key={t} href={'/#' + t} className={TAB + 'text-muted'}>{TABS[t]}</a>)}
      </nav>
      <div className="print-area flex flex-col gap-3">
        <p className="text-[13px] text-muted">{String((s.st as { name?: string } | undefined)?.name || '')} · {TABS[tab]}{r ? ' · ' + dt(r.t) : ''}</p>
        {r ? <p id="an_t" className="no-print num text-[13px] text-muted">آخر قراءة من الخادم {dt(r.t)} {tm(r.t)}{d.busy ? ' · جارٍ التحديث…' : ''}</p> : null}
        {r && d.off ? <Alert tone="warn">دون اتصال: هذه آخر قراءة، والتحديث يحتاج اتصالاً.</Alert> : null}
        {err ? <Alert tone="bad">تعذّر تحميل التحليلات: {err}</Alert> : null}
        {!r ? <Alert>جارٍ حساب التحليلات… (يتطلب اتصالاً بالخادم)</Alert>
          : tab === 'fc' ? <Forecast a={r.an} owner={owner} after={d.after} />
            : <Dashboard a={r.an} owner={owner} cur={cur} />}
      </div>
    </AppShell>
  );
}
