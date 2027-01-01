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
import { aboveLimit, amlWarn, buyScrap, emptyCart, over, scrapAbove, scrapDefault, scrapProblem, scrapTotal, threshold } from './sale.ts';
import { SaleTabs } from './SaleTabs.tsx';
import { changed, hasRead, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { useCur } from './currency.ts';
import { t } from '../i18n/t.ts';
import { useReadPhase } from './read-state.ts';
import { Skeleton } from '../ui/Skeleton.tsx';

const IN = 'min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3.5 text-ink';

export function Exchange() {
  const CUR = useCur();
  const s = useStored(), role = s.auth?.user.role, sid = s.auth?.store_id || '';
  const phase = useReadPhase(s); // U1: هيكل حتى أول قراءة، لا أصفار
  const pct = Number((s.st as { scrap_pct?: number } | undefined)?.scrap_pct) || 93, usd = Number((s.st as { aml_usd?: number } | undefined)?.aml_usd);
  // السعر المقترح يتبع سعر اليوم ما لم يكتب البائع سعراً (null)، فيظهر حين تصل الأسعار بعد فتح الشاشة.
  const [w, setW] = useState(''), [k, setK] = useState(21), [typed, setTyped] = useState<string | null>(null);
  const price = typed ?? String(scrapDefault(s, k));
  const [cn, setCn] = useState(''), [ci, setCi] = useState(''), [ok, setOk] = useState(false), [aw, setAw] = useState(false), [pw, setPw] = useState(false), [err, setErr] = useState('');
  const [done, setDone] = useState<{ inv: Invoice; op: string } | null>(null);
  const x = { w: Number(w), k, price: Number(price), cn, ci, aw, pw }, above = scrapAbove(s, x);
  const total = Number.isFinite(x.w * x.price) ? scrapTotal(x.w || 0, x.price || 0) : 0;
  const problem = scrapProblem(s, x);

  if (role === 'accountant') return <AppShell section="sale"><h1 className="text-screen font-extrabold">{t('exch.1')}</h1><Alert>{t('exch.2')}</Alert></AppShell>;
  const buy = () => {
    try {
      const { op, inv } = buyScrap(localStorage, s, x);
      setCart(sid, { ...emptyCart(), exOp: op.op_id }); changed(); requestSync(); setErr(''); setDone({ inv: inv as unknown as Invoice, op: op.op_id });
    } catch (e) { setErr((e as Error).message); }
  };

  return (
    <AppShell section="sale">
      <SaleTabs at="exchange" />
      <h1 className="text-screen font-extrabold no-print">{t('exch.3')}</h1>
      <Alert>{t('exch.4')}</Alert>
      {phase === 'loading' ? <Skeleton kind="list" /> : <>
      {!hasRead(s) ? <Alert tone="warn">{t('exch.5')}</Alert> : null}
      {done ? <Receipt inv={done.inv} onClose={() => navigate('/sale')} closeLabel={t('exch.6')} /> : (
        <section aria-label={t('exch.7')} className="flex max-w-[640px] flex-col gap-3 rounded-[14px] border border-line bg-card p-4">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="flex flex-col gap-1"><label htmlFor="ex_w" className="text-[13px] text-muted">{t('exch.8')}</label>
              <input id="ex_w" inputMode="decimal" value={w} onChange={(e) => { setW(e.target.value); setOk(false); setAw(false); }} className={IN + ' num'} /></div>
            <div className="flex flex-col gap-1"><label htmlFor="ex_k" className="text-[13px] text-muted">{t('exch.9')}</label>
              <select id="ex_k" value={k} onChange={(e) => { const v = Number(e.target.value); setK(v); setTyped(null); setOk(false); setPw(false); }} className={IN}>
                {CAR.map((c) => <option key={c} value={c}>{c}</option>)}
              </select></div>
            <div className="flex flex-col gap-1"><label htmlFor="ex_st" className="text-[13px] text-muted">{t('exch.10')}</label>
              <input id="ex_st" value="كسر" disabled className={IN + ' opacity-70'} /></div>
            <div className="flex flex-col gap-1"><label htmlFor="ex_g" className="text-[13px] text-muted">{t('exch.11')}{pct}{t('exch.12')}</label>
              <input id="ex_g" inputMode="numeric" value={price} onChange={(e) => { setTyped(e.target.value); setOk(false); setAw(false); setPw(false); }} className={IN + ' num'} /></div>
          </div>
          <div className="flex justify-between border-t border-dashed border-line pt-2 text-[22px] font-extrabold text-gold-ink"><span>{t('exch.13')}</span><span className="num">{f(total)} {CUR}</span></div>
          {aboveLimit(s, total) ? (
            <div className="flex flex-col gap-1.5">
              <Alert tone="warn">{over(s, total)
                ? <>{t('exch.14')}<span className="num">{f(usd)}$</span>{t('exch.15')}</>
                : <>{t('exch.14')}<span className="num">{f(usd)}$</span>{t('exch.16')}</>}</Alert>
              <div className="grid grid-cols-2 gap-2">
                <div className="flex flex-col gap-1"><label htmlFor="ex_cn" className="text-[13px] text-muted">{t('exch.17')}{over(s, total) ? ' *' : ''}</label>
                  <input id="ex_cn" value={cn} onChange={(e) => setCn(e.target.value)} className={IN} /></div>
                <div className="flex flex-col gap-1"><label htmlFor="ex_ci" className="text-[13px] text-muted">{t('exch.18')}{over(s, total) ? ' *' : ''}</label>
                  <input id="ex_ci" value={ci} onChange={(e) => setCi(e.target.value)} className={IN} /></div>
              </div>
            </div>
          ) : null}
          {amlWarn(s, x, total) ? (
            <div id="ex_aml" className="flex flex-col gap-2 rounded-ctl border border-warn px-3 py-2.5 text-warn">
              <p className="font-bold">{t('exch.19')}<span className="num">{f(threshold(s))}</span> {CUR}{t('exch.20')}</p>
              <label className="flex items-center gap-2.5 font-bold">
                <input id="ex_aw" type="checkbox" checked={aw} onChange={(e) => setAw(e.target.checked)} className="size-[22px] accent-gold" />
                <span>{t('exch.21')}</span>
              </label>
            </div>
          ) : null}
          {above ? (
            <div id="ex_pw_box" className="flex flex-col gap-2 rounded-ctl border border-warn px-3 py-2.5 text-warn">
              <p className="font-bold">{t('exch.24', { k, v0: f(above), IQD: CUR })}</p>
              <label className="flex items-center gap-2.5 font-bold">
                <input id="ex_pw" type="checkbox" checked={pw} onChange={(e) => setPw(e.target.checked)} className="size-[22px] accent-gold" />
                <span>{t('exch.21')}</span>
              </label>
            </div>
          ) : null}
          <label className="flex items-center gap-2.5 rounded-ctl border border-gold bg-gold/10 px-3 py-2.5 font-bold">
            <input id="ex_ok" type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} className="size-[22px] accent-gold" />
            <span>{t('exch.22')}</span>
          </label>
          {err ? <Alert tone="bad">{err}</Alert> : problem && (w || price) ? <p id="ex_why" className="text-[13px] text-muted">{problem}</p> : null}
          <Button write tone="primary" disabled={!ok || !!problem} aria-describedby={problem ? 'ex_why' : undefined} onClick={buy} className="min-h-[52px] self-start text-[17px]">{t('exch.23')}</Button>
        </section>
      )}
      </>}
    </AppShell>
  );
}
