// M3.2.1 (خطة M3.2): سعر اليوم، بسلوك V.pr وsavePr وspark وSC0 في public/core.js. الأسعار بالغرام والمثقال (st.mithqal_g)، وتنبيه حين
// تغيب العيارات الإلزامية أو لم يُحدَّث السعر اليوم، وآخر تحديث ومصدره. والمالك وحده يعدّل (price.set للمالك وحده في الخادم): العيارات
// الإلزامية 18 و21 و24، وتحقّق savePr نفسه بلا تقريب (الكسر يُرفض)، ثم price.set في الطابور مع التحديث المحلي نفسه (prices وptk وpt وph)، ثم المزامنة.
// ومخطط آخر 7 أيام لعيار واحد، وآخر 8 تحديثات. ومصدر الأسعار التلقائي في /price-source (M3.2.3، والرابط إليه للمالك)، والأجور والمنشأ في /wages (M3.2.2).
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { enqueue, update } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { CAR, REQ, dt, f, isT, tm } from './format.ts';
import { changed, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { useCur } from './currency.ts';

type Hist = { t: number; by: string; source: string; prices: Record<string, number> };

function Spark({ ph, k }: { ph: Hist[]; k: number }) {
  const CUR = useCur();
  const pts = ph.filter((r) => r.prices[k] && Date.now() - r.t < 7 * 864e5).slice().reverse();
  if (pts.length < 2) return <p className="text-[13px] text-muted">لا بيانات كافية لآخر 7 أيام (تظهر بعد تحديثين على الأقل)</p>;
  const xs = pts.map((r) => r.t), ys = pts.map((r) => r.prices[k]!), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), W = 320, H = 80;
  const px = (t: number) => (x1 === x0 ? W / 2 : 6 + ((t - x0) / (x1 - x0)) * (W - 12)), py = (v: number) => (y1 === y0 ? H / 2 : H - 8 - ((v - y0) / (y1 - y0)) * (H - 16));
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`سعر عيار ${k} في آخر 7 أيام`} className="h-[90px] w-full max-w-[420px]">
        <polyline fill="none" stroke="var(--color-gold)" strokeWidth="2" points={pts.map((r) => px(r.t) + ',' + py(r.prices[k]!)).join(' ')} />
        {pts.map((r) => <circle key={r.t} cx={px(r.t)} cy={py(r.prices[k]!)} r="3" fill="var(--color-gold)" />)}
      </svg>
      <p className="num text-[13px] text-muted">من {f(y0)} إلى {f(y1)} {CUR}</p>
    </>
  );
}

export function Prices() {
  const CUR = useCur();
  const s = useStored();
  const prices = (s.prices || {}) as Record<string, number>, ptk = (s.ptk || {}) as Record<string, number>;
  const st = (s.st || {}) as { mithqal_g?: number; price_source?: string };
  const ph = (Array.isArray(s.ph) ? s.ph : []) as Hist[], last = ph[0];
  const owner = s.auth?.user.role === 'owner';
  const fromPrices = () => Object.fromEntries(CAR.map((c) => [c, prices[c] ? String(prices[c]) : ''])) as Record<number, string>;
  const [vals, setVals] = useState<Record<number, string>>(fromPrices);
  // الحقول من الأسعار المخزَّنة كما V.pr، وتتبع ما تقرؤه المزامنة حين تتغيّر الأسعار ما لم يبدأ المستخدم الكتابة
  const touched = useRef(false), key = JSON.stringify(prices);
  useEffect(() => { if (!touched.current) setVals(fromPrices()); }, [key]);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [k, setK] = useState(21);
  const mq = st.mithqal_g || 5;
  const missing = REQ.some((c) => !(prices[c]! > 0)), stale = REQ.some((c) => !ptk[c] || !isT(ptk[c]!));
  const shown = CAR.slice().reverse().filter((c) => prices[c]! > 0);

  function save(e: FormEvent) {
    e.preventDefault(); setOk('');
    const v: Record<number, number> = {};
    for (const c of CAR) {
      const raw = (vals[c] ?? '').trim();
      if (raw === '') { if (REQ.includes(c)) { setErr('سعر عيار ' + c + ' إلزامي'); return; } continue; }
      // بلا تقريب (القرار 36): savePr في القديمة يقرّب بصمت، وهنا يُرفض الكسر ويُطلب عدد صحيح بالدينار
      if (!Number.isSafeInteger(+raw)) { setErr('سعر عيار ' + c + ' يجب أن يكون عدداً صحيحاً بالدينار'); return; }
      v[c] = +raw;
      if (!(v[c]! > 0)) { setErr('سعر عيار ' + c + ' غير صالح'); return; }
    }
    setErr('');
    const det = Object.keys(v).sort((a, b) => +b - +a).map((c) => c + ': ' + f(v[+c]!)).join(' · ');
    enqueue(localStorage, 'price.set', { prices: v }, undefined, det);
    const now = Date.now();
    update(localStorage, (x) => {
      Object.assign(x.prices as object, v);
      const t = x.ptk as Record<string, number>; Object.keys(v).forEach((c) => { t[c] = now; });
      x.pt = now;
      (x.ph as Hist[]).unshift({ t: now, by: x.auth ? x.auth.user.name : '', source: 'manual', prices: { ...v } });
    });
    touched.current = false; changed(); requestSync(); setOk('تم التحديث');
  }

  return (
    <AppShell section="admin">
      <p><Link to="/settings">الإدارة</Link></p>
      <h1 className="text-screen font-extrabold">سعر اليوم</h1>
      {missing ? <Alert tone="bad">لم تُدخَل أسعار العيارات الإلزامية (24 و21 و18) بعد{owner ? '' : '. اطلب من المالك إدخالها.'}</Alert>
        : stale ? <Alert tone="warn">سعر اليوم لم يُحدَّث (آخر تحديث {s.pt ? dt(s.pt as number) + ' ' + tm(s.pt as number) : '—'})</Alert> : null}
      {st.price_source === 'iqwealth' ? <p className="text-[13px] text-muted"><a href="https://iraqsm.com" target="_blank" rel="noopener" className="underline">البيانات من IQWealth — iraqsm.com</a></p> : null}
      {shown.length ? (
        <section aria-label="الأسعار الحالية" className="grid grid-cols-2 overflow-hidden rounded-[14px] border border-line bg-card md:grid-cols-6">
          {shown.map((c) => (
            <div key={c} className={'border-line p-3.5 ' + (c === 21 ? 'bg-gold/10' : '')}>
              <div className={'text-[13px] ' + (c === 21 ? 'font-bold text-gold-ink' : 'text-muted')}>عيار {c}</div>
              <div className="num text-[22px] font-extrabold">{f(prices[c]!)}</div>
              <div className="num text-[13px] text-muted">مثقال {f(prices[c]! * mq)}</div>
            </div>
          ))}
        </section>
      ) : null}
      {owner ? <p className="text-[13px]"><Link to="/price-source">مصدر الأسعار: {st.price_source === 'iqwealth' ? 'IQWealth تلقائي' : 'يدوي'}</Link></p> : null}
      <p className="text-[13px] text-muted">{last ? `آخر تحديث: ${dt(last.t)} ${tm(last.t)} (${last.source === 'api' ? 'تلقائي' : 'يدوي'} — ${last.by})` : 'لم تُدخَل أسعار بعد'}</p>

      {owner ? (
        <form noValidate onSubmit={save} className="flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4">
          <h2 className="text-title font-bold">تحديث الأسعار</h2>
          <div className="grid gap-3 md:grid-cols-3">
            {CAR.slice().reverse().map((c) => (
              <Field key={c} id={'p' + c} type="number" inputMode="numeric" min={1} className="num" label={`عيار ${c} (${CUR}/غرام) ${REQ.includes(c) ? '* إلزامي' : '— اختياري'}`}
                value={vals[c] ?? ''} onChange={(e) => { const v = e.target.value; touched.current = true; setVals((o) => ({ ...o, [c]: v })); }} />
            ))}
          </div>
          {err ? <Alert tone="bad">{err}</Alert> : null}
          {ok ? <Alert tone="ok">{ok}</Alert> : null}
          <Button write type="submit" tone="primary" className="self-start">تحديث الأسعار</Button>
          <p className="text-[13px] text-muted">يعيد حساب أسعار البيع فوراً ويُسجَّل بتاريخه ومن عدّله. اترك العيارات الاختيارية (22 و14 و9) فارغة إن كنت لا تتعامل بها.</p>
        </form>
      ) : <p className="text-muted">المالك وحده يعدّل الأسعار.</p>}

      <section aria-labelledby="sp" className="flex flex-col gap-2 rounded-[14px] border border-line bg-card p-4">
        <h2 id="sp" className="text-title font-bold">آخر 7 أيام</h2>
        <label htmlFor="pc" className="text-[13px] text-muted">العيار</label>
        <select id="pc" value={k} onChange={(e) => setK(+e.target.value)} className="min-h-[46px] w-32 rounded-ctl border border-line bg-bg px-3">
          {CAR.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <Spark ph={ph} k={k} />
      </section>
      <section aria-labelledby="hs" className="flex flex-col gap-1 rounded-[14px] border border-line bg-card p-4">
        <h2 id="hs" className="text-title font-bold">السجل التاريخي للأسعار</h2>
        {ph.length ? (
          <ul className="flex flex-col">
            {ph.slice(0, 8).map((h, i) => (
              <li key={h.t + '-' + i} className="flex flex-wrap justify-between gap-2 border-b border-line py-2 last:border-0">
                <span>{dt(h.t)} {tm(h.t)} · {h.by} · {h.source === 'api' ? 'تلقائي' : 'يدوي'}</span>
                <span className="num text-[13px] text-muted">{[24, 22, 21, 18, 14, 9].filter((c) => h.prices[c]).map((c) => c + ': ' + f(h.prices[c]!)).join(' · ')}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-[13px] text-muted">لا تغييرات بعد</p>}
      </section>
    </AppShell>
  );
}
