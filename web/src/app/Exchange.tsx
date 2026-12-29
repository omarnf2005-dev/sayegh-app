// M3.4.3 (خطة M3.4): الاستبدال الشرعي، الخطوة الأولى (شراء الذهب القديم)، بسلوك V.ex وxp وexBuy في public/core.js ومنطق buyScrap في
// sale.ts، بلغة تصميم «بيع جديد» (لا تصميم معتمد لهذه الشاشة). الوزن والعيار (21 افتراضياً) والحالة «كسر»، وسعر غرام الكسر مقترحاً بنسبة
// شراء الكسر من سعر اليوم ويعود إلى المقترح عند تغيير العيار كما xp(1)، ويُكتب عدداً صحيحاً بلا تقريب (القرار 4)، والثمن كما يحسبه
// الخادم. وفوق الحد حقلا الهوية: إلزاميان مع aml_enforce، واختياريان بدونه (القرار 5). و«تأكيد دفع الثمن نقداً للزبون في المجلس» شرط
// «إتمام شراء الكسر». ثم الإيصال، وإغلاقه يفتح الخطوة الثانية في شاشة البيع بسلة تحمل معرّف عملية الشراء (ex_op)، كما P_.exOp. ولا
// حقل «فرق» في أي من العقدين.
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { AppShell } from './AppShell.tsx';
import { setCart } from './cart.ts';
import { CAR, f } from './format.ts';
import { Receipt, type Invoice } from './Receipt.tsx';
import { navigate } from './route.ts';
import { aboveLimit, amlWarn, buyScrap, emptyCart, over, scrapDefault, scrapProblem, scrapTotal, threshold } from './sale.ts';
import { SaleTabs } from './SaleTabs.tsx';
import { changed, hasRead, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { useCur } from './currency.ts';

const IN = 'min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3.5 text-ink';

export function Exchange() {
  const CUR = useCur();
  const s = useStored(), role = s.auth?.user.role, sid = s.auth?.store_id || '';
  const pct = Number((s.st as { scrap_pct?: number } | undefined)?.scrap_pct) || 93, usd = Number((s.st as { aml_usd?: number } | undefined)?.aml_usd);
  // السعر المقترح يتبع سعر اليوم ما لم يكتب البائع سعراً (null)، فيظهر حين تصل الأسعار بعد فتح الشاشة.
  const [w, setW] = useState(''), [k, setK] = useState(21), [typed, setTyped] = useState<string | null>(null);
  const price = typed ?? String(scrapDefault(s, k));
  const [cn, setCn] = useState(''), [ci, setCi] = useState(''), [ok, setOk] = useState(false), [aw, setAw] = useState(false), [err, setErr] = useState('');
  const [done, setDone] = useState<{ inv: Invoice; op: string } | null>(null);
  const x = { w: Number(w), k, price: Number(price), cn, ci, aw };
  const total = Number.isFinite(x.w * x.price) ? scrapTotal(x.w || 0, x.price || 0) : 0;
  const problem = scrapProblem(s, x);

  if (role === 'accountant') return <AppShell section="sale"><h1 className="text-screen font-extrabold">الاستبدال الشرعي</h1><Alert>البيع والاستبدال للمالك والبائع.</Alert></AppShell>;
  const buy = () => {
    try {
      const { op, inv } = buyScrap(localStorage, s, x);
      setCart(sid, { ...emptyCart(), exOp: op.op_id }); changed(); requestSync(); setErr(''); setDone({ inv: inv as unknown as Invoice, op: op.op_id });
    } catch (e) { setErr((e as Error).message); }
  };

  return (
    <AppShell section="sale">
      <SaleTabs at="exchange" />
      <h1 className="text-screen font-extrabold no-print">الاستبدال الشرعي — الخطوة ١ من ٢: شراء الذهب القديم</h1>
      <Alert>تذكير شرعي: لا يجوز مقايضة الذهب بالذهب مع فرق نقدي. نُتمّ عقدين منفصلين: (١) نشتري ذهبك القديم نقداً، (٢) ثم تشتري الجديد نقداً. لا يوجد حقل «الفرق».</Alert>
      {!hasRead(s) ? <Alert tone="warn">لم تُقرأ بيانات المتجر على هذا الجهاز بعد: اتصل بالخادم مرة لتظهر الأسعار.</Alert> : null}
      {done ? <Receipt inv={done.inv} onClose={() => navigate('/sale')} closeLabel="الخطوة ٢: بيع الذهب الجديد" /> : (
        <section aria-label="شراء الكسر" className="flex max-w-[640px] flex-col gap-3 rounded-[14px] border border-line bg-card p-4">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="flex flex-col gap-1"><label htmlFor="ex_w" className="text-[13px] text-muted">وزن الذهب القديم (غ)</label>
              <input id="ex_w" inputMode="decimal" value={w} onChange={(e) => { setW(e.target.value); setOk(false); setAw(false); }} className={IN + ' num'} /></div>
            <div className="flex flex-col gap-1"><label htmlFor="ex_k" className="text-[13px] text-muted">العيار</label>
              <select id="ex_k" value={k} onChange={(e) => { const v = Number(e.target.value); setK(v); setTyped(null); setOk(false); }} className={IN}>
                {CAR.map((c) => <option key={c} value={c}>{c}</option>)}
              </select></div>
            <div className="flex flex-col gap-1"><label htmlFor="ex_st" className="text-[13px] text-muted">الحالة</label>
              <input id="ex_st" value="كسر" disabled className={IN + ' opacity-70'} /></div>
            <div className="flex flex-col gap-1"><label htmlFor="ex_g" className="text-[13px] text-muted">سعر شراء الكسر للغرام ({pct}% من سعر اليوم — قابل للتعديل)</label>
              <input id="ex_g" inputMode="numeric" value={price} onChange={(e) => { setTyped(e.target.value); setOk(false); setAw(false); }} className={IN + ' num'} /></div>
          </div>
          <div className="flex justify-between border-t border-dashed border-line pt-2 text-[22px] font-extrabold text-gold-ink"><span>الثمن</span><span className="num">{f(total)} {CUR}</span></div>
          {aboveLimit(s, total) ? (
            <div className="flex flex-col gap-1.5">
              <Alert tone="warn">{over(s, total)
                ? <>العملية فوق الحد القانوني (<span className="num">{f(usd)}$</span>): اسم الزبون ورقم هويته إلزاميان.</>
                : <>العملية فوق الحد القانوني (<span className="num">{f(usd)}$</span>): اسم الزبون ورقم هويته اختياريان، وتُوسم الفاتورة للمراجعة إن بقيا فارغين.</>}</Alert>
              <div className="grid grid-cols-2 gap-2">
                <div className="flex flex-col gap-1"><label htmlFor="ex_cn" className="text-[13px] text-muted">اسم الزبون{over(s, total) ? ' *' : ''}</label>
                  <input id="ex_cn" value={cn} onChange={(e) => setCn(e.target.value)} className={IN} /></div>
                <div className="flex flex-col gap-1"><label htmlFor="ex_ci" className="text-[13px] text-muted">رقم الهوية{over(s, total) ? ' *' : ''}</label>
                  <input id="ex_ci" value={ci} onChange={(e) => setCi(e.target.value)} className={IN} /></div>
              </div>
            </div>
          ) : null}
          {amlWarn(s, x, total) ? (
            <div id="ex_aml" className="flex flex-col gap-2 rounded-ctl border border-warn px-3 py-2.5 text-warn">
              <p className="font-bold">المبلغ يبلغ حد الإبلاغ (<span className="num">{f(threshold(s))}</span> {CUR}) ولم تُكتب هوية الزبون. يمكنك إتمام العملية، وتُسجَّل في سجل التدقيق تحت مسؤولية المحل.</p>
              <label className="flex items-center gap-2.5 font-bold">
                <input id="ex_aw" type="checkbox" checked={aw} onChange={(e) => setAw(e.target.checked)} className="size-[22px] accent-gold" />
                <span>أفهم ذلك وأريد الإتمام</span>
              </label>
            </div>
          ) : null}
          <label className="flex items-center gap-2.5 rounded-ctl border border-gold bg-gold/10 px-3 py-2.5 font-bold">
            <input id="ex_ok" type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} className="size-[22px] accent-gold" />
            <span>تأكيد دفع الثمن نقداً للزبون في المجلس</span>
          </label>
          {err ? <Alert tone="bad">{err}</Alert> : problem && (w || price) ? <p id="ex_why" className="text-[13px] text-muted">{problem}</p> : null}
          <Button write tone="primary" disabled={!ok || !!problem} aria-describedby={problem ? 'ex_why' : undefined} onClick={buy} className="min-h-[52px] self-start text-[17px]">إتمام شراء الكسر</Button>
        </section>
      )}
    </AppShell>
  );
}
