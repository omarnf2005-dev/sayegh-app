// M3.7b.1 (خطة M3.7b): «التحليلات» /app/analytics بأرقام analytics.ts (M3.7b.0) وسلوك V.an وsendWeekly وV.fc وsugPO وsgGo وrecFb في
// public/mods3.js، بعناصر التصاميم المعتمدة وحدها (القرار 1: البطاقات والأشرطة والجداول والتنبيهات والتبويبات والوسوم).
// - شاشة واحدة بتبويبات كـ NAV (القرار 2): «لوحة التحليلات» و«التنبؤ والشراء» (M3.7b.1)، و«ماذا لو» و«الرسوم» (M3.7b.2)، و«الشذوذ
//   والتوصيات» و«المساعد» (M3.7b.3)، ورابط التبويب في ?tab=. والبائع «التحليلات للمالك والمحاسب.» بلا طلب.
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
  AI_HELLO, anomalies, anomalyOf, approvePo, ask, bestSupplier, branchOf, cards, catName, change, concentration, feedback, levelOf, maxOf, barPct, methodOf, months, needs, NO_SUPPLIER,
  flow, heat, originsOf, poDraft, pullAnalytics, readOf, SCENARIOS, sendWeekly, TABS, tabsOf, vzOrigins, WI_DEFAULT, WI_NOTE, whatIf, wiNum, yoyRows, type An,
  type Reorder, type Tab, type WiScenario,
} from './analytics.ts';
import { AppShell } from './AppShell.tsx';
import { CAR, dt, f, tm } from './format.ts';
import { g } from './items.ts';
import { api } from './session.ts';
import { changed, useStored } from './store-hook.ts';
import { NewPo } from './Suppliers.tsx';
import { requestSync } from './useSync.ts';
import { useOps } from './Workshop.tsx';
import { cur as curOf } from './currency.ts';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const TAB = 'inline-flex min-h-[44px] items-center px-4 font-bold no-underline ';
const TAG = 'inline-flex whitespace-nowrap rounded-full border px-2.5 text-[12px] font-bold ';
const TONE = { bad: 'border-bad text-bad', warn: 'border-warn text-warn', '': 'border-line text-muted' } as const;
const SEL = 'min-h-[42px] rounded-ctl border border-line bg-bg px-3 text-ink';
const IN = 'min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3 text-ink', LBL = 'mb-1 block text-[13px] text-muted';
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
          {owner ? <Button write tone="primary" onClick={send} aria-describedby={msg && !msg.ok ? 'an_wkm' : undefined}>إرسال إلى واتساب المدير</Button> : null}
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
                  {owner ? <span className="no-print flex gap-2"><Button write tone="primary" onClick={() => approve(r)}>موافقة</Button><Button write onClick={() => reject(r)}>رفض</Button></span> : null}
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

/** «ماذا لو» كـ V.wi: السيناريو، والنسبة (والمرونة للمصنعية) أو المنشأ، والنتيجة تقدير لا يُحفظ ولا يُكتب منه شيء (القرار 6). */
function WhatIf({ a, cur }: { a: An; cur: string }) {
  const orgs = originsOf(a), [sc, setSc] = useState<WiScenario>(WI_DEFAULT.sc), [pct, setPct] = useState(String(WI_DEFAULT.pct)), [el, setEl] = useState(String(WI_DEFAULT.el)), [org, setOrg] = useState(orgs[0] || '');
  const x = whatIf(a, sc, wiNum(pct), wiNum(el), org);
  const line = (k: string, v: ReactNode, tone = '') => <div className="flex justify-between gap-3 border-b border-line py-1.5 last:border-b-0"><span>{k}</span><span className={'num ' + tone}>{v}</span></div>;
  const cmp = (k: string, [a0, a1]: [number, number]) => line(k, <>{money(a0, cur)} ← <b className={a1 >= a0 ? 'text-ok' : 'text-bad'}>{money(a1, cur)}</b> ({g(change(a0, a1))}%)</>);
  return (
    <>
      <Card title="تحليل «ماذا لو»" id="wi_h">
        <p id="wi_note" className="mb-2 rounded-ctl border border-warn px-3 py-2 text-[14px] font-bold text-warn">{WI_NOTE}</p>
        <div className="grid gap-2 md:grid-cols-3">
          <div><label htmlFor="wi_sc" className={LBL}>السيناريو</label>
            <select id="wi_sc" value={sc} onChange={(e) => setSc(e.target.value as WiScenario)} className={IN}>{SCENARIOS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          {sc === 'stop' ? (
            <div><label htmlFor="wi_o" className={LBL}>المنشأ</label>
              <select id="wi_o" value={org} onChange={(e) => setOrg(e.target.value)} className={IN}>{orgs.map((o) => <option key={o}>{o}</option>)}</select></div>
          ) : (
            <div><label htmlFor="wi_p" className={LBL}>{sc === 'wage' ? 'نسبة التغيير % (+ رفع / − خفض)' : 'نسبة خفض السعر %'}</label>
              <input id="wi_p" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} className={IN + ' num'} /></div>
          )}
          {sc === 'wage' ? (
            <div><label htmlFor="wi_e" className={LBL}>مرونة الطلب السعرية (افتراض)</label>
              <input id="wi_e" inputMode="decimal" value={el} onChange={(e) => setEl(e.target.value)} className={IN + ' num'} /></div>
          ) : null}
        </div>
      </Card>
      <section id="wi_r" aria-label="النتيجة التقديرية" aria-live="polite" className={CARD + ' text-[14px]'}>
        {x.sc === 'wage' ? <>{cmp('الإيراد المتوقع (30 يوماً)', x.rev)}{cmp('الربح المتوقع (30 يوماً)', x.profit)}</>
          : x.sc === 'scrap' ? (
            <>
              {line('كسر مشترى آخر 30 يوماً', `${g(x.grams)} غ بسعر ${f(x.price)}`)}
              {line(`الوفر من خفض السعر ${wiNum(pct)}%`, '+' + money(x.save, cur), 'text-ok')}
              {line('انخفاض متوقع في حجم الكسر (مرونة العرض 0.5)', '−' + g(x.lostG) + ' غ')}
              {line('ربح ضائع تقديري على المبيعات المرتبطة', '−' + money(x.lostProfit, cur), 'text-bad')}
              <div className="flex justify-between gap-3 pt-2 font-extrabold"><span>الأثر الصافي</span><span className="num">{money(x.net, cur)}</span></div>
            </>
          ) : (
            <>
              {line('أصناف ' + org, String(x.n))}
              {line('إيراد ضائع خلال 30 يوماً (نفاد المخزون)', '−' + money(x.lostRev, cur), 'text-bad')}
              {line('ربح ضائع', '−' + money(x.lostProfit, cur), 'text-bad')}
              {line('رأس مال لا يُصرف على الشراء (مخزون حالي بالتكلفة)', money(x.freed, cur))}
              <p className="mt-1 text-[13px] text-muted">إيقاف الشراء يوفّر السيولة لكنه يخسر المبيعات بعد نفاد المخزون الحالي.</p>
            </>
          )}
      </section>
      <Alert>النتائج تقدير يعتمد على مبيعات آخر 30 يوماً وافتراض المرونة؛ جرّب قيماً مختلفة قبل أي قرار.</Alert>
    </>
  );
}

/** «تصدير صورة PNG» كـ svgPng: يرسم الرسم على لوحة بضعف حجمه بخلفية الصفحة. ورموز الألوان (var(--color-…)) تُحلّ إلى قيمها في الوضع
 *  الحالي، لأن الصورة المنفصلة لا تعرف رموز الصفحة. */
export function svgPng(svg: SVGSVGElement | null, name: string): void {
  if (!svg) return;
  const css = getComputedStyle(document.documentElement);
  const xml = new XMLSerializer().serializeToString(svg).replace(/var\((--color-[a-z-]+)\)/g, (_, v: string) => css.getPropertyValue(v).trim() || '#000');
  const vb = svg.viewBox.baseVal, im = new Image();
  im.onload = () => {
    const c = document.createElement('canvas'); c.width = vb.width * 2; c.height = vb.height * 2;
    const x = c.getContext('2d'); if (!x) return;
    x.fillStyle = css.getPropertyValue('--color-bg').trim() || '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0, c.width, c.height);
    const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = 'dhahab-' + name + '.png'; document.body.appendChild(a); a.click(); a.remove();
  };
  im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
}

/** «الرسوم» كـ V.vz: الخريطة الحرارية والشلال والمقارنة السنوية بـ SVG وألوان رموز التصميم وحدها، ولكل رسم عنوان وبديل نصي (جدول مختصر)
 *  و«تصدير صورة PNG» (القرار 7). */
function Charts({ a, cur }: { a: An; cur: string }) {
  const [o, setO] = useState(''), [k, setK] = useState(''), h = heat(a, o, k), fl = flow(a), yy = yoyRows(a), my = maxOf(yy.flatMap((x) => [x.total, x.prev_total]));
  const heatRef = useRef<SVGSVGElement>(null), wfRef = useRef<SVGSVGElement>(null), yoyRef = useRef<SVGSVGElement>(null);
  const cw = 46, ch = 26, W = 110 + h.months.length * cw, H = 40 + h.cats.length * ch;
  const wf: [string, number, number][] = [['الإيراد', fl.revenue, 0], ['− التكلفة', -fl.cost, fl.revenue], ['= الربح', fl.profit, 0]], mw = Math.max(1, fl.revenue);
  const png = (r: React.RefObject<SVGSVGElement | null>, n: string) => <Button className="no-print" onClick={() => svgPng(r.current, n)}>تصدير صورة PNG</Button>;
  return (
    <>
      <div className="no-print flex flex-wrap gap-2">
        <select id="vz_o" aria-label="المنشأ" value={o} onChange={(e) => setO(e.target.value)} className={SEL}><option value="">كل المناشئ</option>{vzOrigins(a).map((x) => <option key={x}>{x}</option>)}</select>
        <select id="vz_k" aria-label="العيار" value={k} onChange={(e) => setK(e.target.value)} className={SEL}><option value="">كل العيارات</option>{CAR.map((c) => <option key={c} value={c}>{c}</option>)}</select>
      </div>
      <Card title="خريطة حرارية: المبيعات (غرام) حسب الصنف والشهر" id="vz_ht">
        <div className="overflow-x-auto">
          <svg id="svg_heat" ref={heatRef} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby="vz_ht" direction="ltr" style={{ width: '100%', minWidth: Math.min(W, 620) + 'px' }}>
            {h.months.map((m, i) => <text key={m.m} x={110 + i * cw + cw / 2} y={24} textAnchor="middle" fontSize={10} fill="var(--color-ink)">{m.m.slice(2)}</text>)}
            {h.cats.map((c, r) => (
              <g key={c}>
                <text x={104} y={40 + r * ch + 17} textAnchor="end" fontSize={11} fill="var(--color-ink)">{catName(c)}</text>
                {h.months.map((m, i) => { const v = h.value(m, c); return <rect key={m.m} x={110 + i * cw} y={34 + r * ch} width={cw - 3} height={ch - 3} rx={4} fill="var(--color-gold)" opacity={h.opacity(v)}><title>{`${m.m} · ${c} · ${v} غ`}</title></rect>; })}
              </g>
            ))}
          </svg>
        </div>
        {png(heatRef, 'heatmap')}
        <Table label="بديل الخريطة الحرارية" head={['الصنف', 'مجموع 12 شهراً (غ)', 'أعلى شهر']}
          rows={h.cats.map((c) => { const vs = h.months.map((m) => h.value(m, c)), top = vs.indexOf(Math.max(...vs)); return [catName(c), g(vs.reduce((x, y) => x + y, 0)), h.months[top] && vs[top] ? h.months[top]!.m + ' · ' + g(vs[top]!) + ' غ' : '—']; })} />
      </Card>
      <Card title="مخطط الشلال: من الإيراد إلى الربح (30 يوماً)" id="vz_wt">
        <svg id="svg_wf" ref={wfRef} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 460 130" role="img" aria-labelledby="vz_wt" direction="ltr" style={{ width: '100%', maxWidth: '520px' }}>
          {wf.map(([l, v, base], i) => {
            const y = 20 + i * 38, x0 = base ? (base + v) / mw : 0, w = Math.abs(v) / mw, left = Math.min(x0, (base + v) / mw);
            return (
              <g key={l}>
                <text x={4} y={y + 14} fontSize={12} fill="var(--color-ink)">{l}</text>
                <rect x={110 + left * 300} y={y} width={Math.max(2, w * 300)} height={22} rx={4} fill={v < 0 ? 'var(--color-bad)' : i === 2 ? 'var(--color-ok)' : 'var(--color-gold)'} />
                <text x={116 + (left + w) * 300} y={y + 15} fontSize={11} fill="var(--color-ink)">{f(Math.abs(v))}</text>
              </g>
            );
          })}
        </svg>
        <p className="text-[13px] text-muted">منها مصنعية {money(fl.wage, cur)}.</p>
        {png(wfRef, 'waterfall')}
        <Table label="بديل مخطط الشلال" head={['البند', 'تقدير 30 يوماً']} rows={[['الإيراد', money(fl.revenue, cur)], ['التكلفة', money(fl.cost, cur)], ['منها مصنعية', money(fl.wage, cur)], ['الربح', money(fl.profit, cur)]]} />
      </Card>
      <Card title="مقارنة سنوية (رمادي = السنة السابقة، ذهبي = هذه السنة)" id="vz_yt">
        {yy.length ? (
          <>
            <svg id="svg_yoy" ref={yoyRef} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${14 + yy.length * 50} 130`} role="img" aria-labelledby="vz_yt" direction="ltr" style={{ width: '100%', maxWidth: '560px' }}>
              {yy.map((x, i) => (
                <g key={x.m}>
                  <rect x={14 + i * 50} y={110 - (x.prev_total / my) * 90} width={18} height={(x.prev_total / my) * 90} fill="var(--color-muted)" />
                  <rect x={33 + i * 50} y={110 - (x.total / my) * 90} width={18} height={(x.total / my) * 90} fill="var(--color-gold)" />
                  <text x={33 + i * 50} y={124} textAnchor="middle" fontSize={9} fill="var(--color-ink)">{x.m.slice(2)}</text>
                </g>
              ))}
            </svg>
            {png(yoyRef, 'yoy')}
            <Table label="بديل المقارنة السنوية" head={['الشهر', 'هذا العام', 'السابق', 'التغيّر']} rows={yy.map((x) => [x.m, f(x.total), f(x.prev_total), g(x.change) + '%'])} />
          </>
        ) : <p className="text-muted">تحتاج بيانات سنتين لعرض المقارنة</p>}
      </Card>
    </>
  );
}

/** «الشذوذ والتوصيات» كـ V.ao: الشذوذ بنوعه (أول 30)، وتوصيات الشراء بدرجتها وسببها، و«قبول» و«رفض» للمالك (rec.feedback كما
 *  recFb)، و«قبول» يفتح «التنبؤ والشراء» كـ go('fc'). */
function Anomalies({ a, owner, after, toFc }: { a: An; owner: boolean; after: () => void; toFc: () => void }) {
  const s = useStored(), xs = anomalies(a), [msg, setMsg] = useState('');
  const fb = (cat: string, ok: boolean) => { feedback(localStorage, s, cat, ok); changed(); after(); if (ok) toFc(); else setMsg('سُجّل الرفض — ستنخفض درجته'); };
  return (
    <>
      <Card title="كشف الشذوذ" id="ao_an">
        {!xs.length ? <Alert tone="ok">لا شذوذ مرصود ✓</Alert> : (
          <ul id="ao_list">
            {xs.map((x, i) => { const [l, tone] = anomalyOf(x.type); return (
              <li key={i} className="flex flex-wrap items-start justify-between gap-2 border-b border-line py-2 last:border-b-0">
                <div><Tag t={l} tone={tone} /> <b>{x.title}</b><div className="text-[13px] text-muted">{x.detail}</div></div>
                <span className="num text-[13px] text-muted">{dt(x.t)}</span>
              </li>
            ); })}
          </ul>
        )}
        <p className="mt-1 text-[13px] text-muted">يفحص: المبيعات اليومية (انحراف إحصائي)، أجور المصنعية المعدّلة، نشاط البائعين في ساعات غير معتادة، محاولات المنع المتكررة، وحركات المخزون. هي تنبيهات للمراجعة وليست اتهاماً.</p>
      </Card>
      <Card title="توصيات الشراء الذكية" id="ao_rc">
        {!a.recs.length ? <p className="text-muted">لا توصيات بعد (تحتاج مبيعات مرتبطة بزبائن)</p> : (
          <ul id="ao_recs">
            {a.recs.map((r) => (
              <li key={r.cat} data-rec={r.cat} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 last:border-b-0">
                <div><b>{r.origin} عيار {r.k}</b> <Tag t={'درجة ' + r.score} tone="" /><div className="text-[13px] text-muted">{r.reason} · توقع {r.forecast_g} غ</div></div>
                {owner ? <span className="no-print flex gap-2"><Button write tone="primary" onClick={() => fb(r.cat, true)}>قبول</Button><Button write onClick={() => fb(r.cat, false)}>رفض</Button></span> : null}
              </li>
            ))}
          </ul>
        )}
        {msg ? <p id="ao_msg" role="status" className="mt-1 text-[13px] text-ok">{msg}</p> : null}
        <p className="mt-1 text-[13px] text-muted">الدرجة = (عدد الزبائن الذين يفضّلون الصنف × 2) + ضغط التغطية + التوقع، وتُعدَّل بقراراتك السابقة (قبول/رفض) لهذا الصنف.</p>
      </Card>
    </>
  );
}

/** «المساعد» كـ V.ai: السؤال إلى /assistant والجواب نصاً، والسجل في الذاكرة وحدها كالقديمة، وبلا رموز تعبيرية (القرار 8). */
function Assistant() {
  const [log, setLog] = useState<{ me: boolean; t: string }[]>([{ me: false, t: AI_HELLO }]), [q, setQ] = useState(''), [busy, setBusy] = useState(false), end = useRef<HTMLLIElement>(null);
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'nearest' }); }, [log]);
  const send = async () => {
    const t = q.trim(); if (!t || busy) return;
    setLog((l) => [...l, { me: true, t }]); setQ(''); setBusy(true);
    const ans = await ask(api, t);
    setLog((l) => [...l, { me: false, t: ans }]); setBusy(false);
  };
  return (
    <Card title="المساعد الذكي" id="ai_h">
      <ul id="ai_l" aria-live="polite" className="flex max-h-[340px] flex-col gap-2 overflow-auto">
        {log.map((m, i) => (
          <li key={i} ref={i === log.length - 1 ? end : undefined} className={'whitespace-pre-wrap rounded-ctl border px-3 py-2 text-[14px] ' + (m.me ? 'border-info' : 'border-line bg-bg')}>
            <b className="me-1">{m.me ? 'أنت:' : 'المساعد:'}</b>{m.t}
          </li>
        ))}
      </ul>
      {busy ? <p className="text-[13px] text-muted">جارٍ البحث…</p> : null}
      <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <label htmlFor="ai_q" className="sr-only">سؤالك</label>
        <input id="ai_q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="اكتب سؤالك…" maxLength={299} className={IN} />
        <Button tone="primary" type="submit" disabled={busy}>اسأل</Button>
      </form>
      <p className="mt-1 text-[13px] text-muted">يفهم أسئلة عربية بسيطة عن المبيعات والمخزون والأمانات والأسعار والهوامش بقواعد لغوية صريحة (ليس نموذجاً لغوياً خارجياً)، ويقرأ بيانات متجرك فقط.</p>
    </Card>
  );
}

const tabFromUrl = (all: Tab[]): Tab => { const t = new URLSearchParams(location.search).get('tab') as Tab | null; return t && all.includes(t) ? t : all[0]!; };

export function Analytics() {
  const s = useStored(), role = s.auth?.user.role, owner = role === 'owner', all = tabsOf(s);
  const [tab, setTab] = useState<Tab>(() => tabFromUrl(all));
  const d = useAnalytics(), r = readOf(s), cur = curOf(s);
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
        {all.map((t) => <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => pick(t)} className={TAB + (tab === t ? 'border-b-[3px] border-gold text-ink' : 'text-muted')}>{TABS[t]}</button>)}
      </nav>
      <div className="print-area flex flex-col gap-3">
        <p className="text-[13px] text-muted">{String((s.st as { name?: string } | undefined)?.name || '')} · {TABS[tab]}{r ? ' · ' + dt(r.t) : ''}</p>
        {r ? <p id="an_t" className="no-print num text-[13px] text-muted">آخر قراءة من الخادم {dt(r.t)} {tm(r.t)}{d.busy ? ' · جارٍ التحديث…' : ''}</p> : null}
        {r && d.off ? <Alert tone="warn">دون اتصال: هذه آخر قراءة، والتحديث يحتاج اتصالاً.</Alert> : null}
        {err ? <Alert tone="bad">تعذّر تحميل التحليلات: {err}</Alert> : null}
        {tab === 'ai' ? <Assistant />
          : !r ? <Alert>جارٍ حساب التحليلات… (يتطلب اتصالاً بالخادم)</Alert>
          : tab === 'fc' ? <Forecast a={r.an} owner={owner} after={d.after} />
            : tab === 'wi' ? <WhatIf a={r.an} cur={cur} />
            : tab === 'vz' ? <Charts a={r.an} cur={cur} />
            : tab === 'ao' ? <Anomalies a={r.an} owner={owner} after={d.after} toFc={() => pick('fc')} />
            : <Dashboard a={r.an} owner={owner} cur={cur} />}
      </div>
    </AppShell>
  );
}
