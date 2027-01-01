// M3.5.1 (خطة M3.5): شاشة الأمانات /app/amanat على تصميم «الأمانات» المعتمد، بسلوك V.am وamForm وamAdd وamReceipt وamRet في
// public/core.js وamWa في mods1.js، ومنطقها في amanat.ts (M3.5.0): المجموعات الثلاث (متأخرة ثم مستحقة اليوم ثم القادمة) وعددها ووزنها،
// وفي كل سطر «تذكير واتساب» و«تسليم» (القرار 1)، واسم القطعة رابط إلى تفاصيلها في المخزون (القرار 9). ونموذج الاستلام بجانب القائمة على
// الحاسوب، و«+ أمانة» يفتحه على الهاتف: الزبون المحفوظ أو الاسم والهاتف، والوصف والوزن والعيار والسبب من الأربعة والاستحقاق بعد سبعة
// أيام، وتوقيع الزبون بالإصبع أو الفأرة، اختيارياً، و«مسح التوقيع» (القرار 2). والرفض قبل الطابور برسائل الخادم، ثم الإيصال للطباعة.
// والتسليم بتأكيد يذكر الزبون (القرار 5)، والتذكير بالمسار نفسه لـ «شكر عبر واتساب» (القرار 4). والمحاسب يرى ولا يكتب، ولا نموذج ولا أزرار
// قبل القراءة الأولى (hasRead).
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { addAmanah, dueLine, emptyForm, groups, lateTag, remind, returnAmanah, REASONS, type Amanah, type Form, type Payload } from './amanat.ts';
import { activeCustomers, customerOf } from './customers.ts';
import { CAR, dt, tm } from './format.ts';
import { g } from './items.ts';
import { changed, hasRead, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { t } from '../i18n/t.ts';
import { useReadPhase } from './read-state.ts';
import { Skeleton } from '../ui/Skeleton.tsx';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const IN = 'min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3 text-ink';
const LBL = 'mb-0.5 block text-[13px] text-muted';
const TAG = 'inline-flex whitespace-nowrap rounded-full border px-2.5 text-[12px] font-bold';

/** لوحة التوقيع كما sigInit: خلفية بيضاء وخط داكن، بمؤشر الفأرة أو الإصبع أو القلم. onSign تتلقى PNG بعد كل خط، وnull بعد المسح. */
function Signature({ onSign }: { onSign: (png: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null), last = useRef<{ x: number; y: number } | null>(null);
  const ctx = () => { try { return ref.current?.getContext('2d') ?? null; } catch { return null; } };
  const blank = () => { const c = ref.current, x = ctx(); if (!c || !x) return; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.lineWidth = 2; x.lineCap = 'round'; x.strokeStyle = '#222'; };
  useEffect(blank, []);
  const at = (e: PointerEvent<HTMLCanvasElement>) => { const c = e.currentTarget, r = c.getBoundingClientRect(); return { x: (e.clientX - r.left) * (c.width / (r.width || c.width)), y: (e.clientY - r.top) * (c.height / (r.height || c.height)) }; };
  const down = (e: PointerEvent<HTMLCanvasElement>) => { e.preventDefault(); try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* jsdom */ } last.current = at(e); };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const p = last.current, x = ctx(); if (!p) return;
    const q = at(e); if (x) { x.beginPath(); x.moveTo(p.x, p.y); x.lineTo(q.x, q.y); x.stroke(); }
    last.current = q;
  };
  const up = () => { if (!last.current) return; last.current = null; try { onSign(ref.current!.toDataURL('image/png')); } catch { onSign(null); } };
  const clear = () => { blank(); onSign(null); };
  return (
    <div>
      <span id="am_sg_l" className={LBL}>{t('amanat.1')}</span>
      <canvas id="am_sg" ref={ref} width={320} height={120} role="img" aria-labelledby="am_sg_l" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={up}
        className="block h-[100px] w-full touch-none rounded-ctl border border-dashed border-line bg-white" />
      <button type="button" onClick={clear} className="mt-1 text-[13px] text-gold-ink underline">{t('amanat.2')}</button>
    </div>
  );
}

/** إيصال الأمانة كما amReceipt: المتجر والزبون والقطعة والسبب والاستحقاق ووقت الاستلام والتوقيع أو سطره، ويُطبع وحده (print-area). */
function AmReceipt({ p, t: tv, onClose }: { p: Payload; t: number; onClose: () => void }) {
  const s = useStored(), st = (s.st || {}) as { name?: string };
  useEffect(() => { try { print(); } catch { /* المتصفح بلا طباعة */ } }, []);
  const row = 'flex justify-between gap-3 text-[14px]';
  return (
    <section aria-labelledby="ar_t" className="print-area flex max-w-[460px] flex-col gap-1.5 rounded-[14px] border border-line bg-card p-4">
      <p className="text-center font-brand text-[30px] leading-none text-gold-ink">{st.name || t('amanat.3')}</p>
      <h2 id="ar_t" className="text-center font-extrabold">{t('amanat.4')}</h2>
      <div className={row}><span>{t('amanat.5')}</span><span>{p.customer} {p.phone}</span></div>
      <div className={row}><span>{t('amanat.6')}</span><span className="num">{p.name} {g(p.w)}{t('amanat.7')} {p.k}</span></div>
      <div className={row}><span>{t('amanat.8')}</span><span>{p.reason}</span></div>
      <div className={row}><span>{t('amanat.9')}</span><span className="num">{p.due}</span></div>
      <div className={row}><span>{t('amanat.10')}</span><span className="num">{dt(tv)} {tm(tv)}</span></div>
      {p.signature
        ? <><p className="mt-2 text-[13px] text-muted">{t('amanat.11')}</p><img src={p.signature} alt={t('amanat.12')} className="w-full max-w-[300px] border border-line bg-white" /></>
        : <p className="mt-2 text-[13px] text-muted">{t('amanat.13')}</p>}
      <div className="no-print mt-2 grid grid-cols-2 gap-2">
        <Button tone="primary" onClick={() => print()}>{t('amanat.14')}</Button>
        <Button onClick={onClose}>{t('common.close')}</Button>
      </div>
    </section>
  );
}

function Row({ a, write, onNote }: { a: Amanah; write: boolean; onNote: (n: { tone: 'ok' | 'bad'; text: string }) => void }) {
  const s = useStored(), tag = lateTag(a), line = dueLine(a), urgent = a.days <= 0;
  const tone = a.days < 0 ? 'border-bad text-bad' : 'border-warn text-warn';
  const wa = () => {
    const r = remind(localStorage, s, a); onNote({ tone: r.ok ? 'ok' : 'bad', text: r.message });
    if (r.ok) { changed(); requestSync(); if (r.link) open(r.link, '_blank', 'noopener'); }
  };
  const give = () => {
    if (!confirm(t('amanat.15') + ' ' + a.customer + '؟')) return;
    returnAmanah(localStorage, a); changed(); requestSync(); onNote({ tone: 'ok', text: t('amanat.16') + ' ' + a.customer });
  };
  return (
    <li data-am={a.item_id} className="flex flex-col gap-2 border-b border-line py-3 last:border-0 md:flex-row md:items-center">
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2 md:justify-start"><span><b>{a.customer}</b>{a.phone ? <span className="text-[13px] text-muted num"> · {a.phone}</span> : null}</span>
          {tag ? <span className={TAG + ' ' + tone + ' md:hidden'}>{tag}</span> : null}</div>
        <div className="text-[13px] text-muted num">
          {a.name ? <Link to={'/inventory?id=' + encodeURIComponent(a.item_id)} className="text-muted">{a.name}</Link> : null}{a.w ? ' ' + g(a.w) + ' ' + t('amanat.7') + ' ' + a.k : ''} · {a.reason}{line ? ' · ' + line : ''}
        </div>
      </div>
      {tag ? <span className={TAG + ' ' + tone + ' hidden md:inline-flex'}>{tag}</span> : null}
      {write ? (
        <div className="grid grid-cols-2 gap-1.5 md:flex">
          <Button write className="min-h-[44px]" onClick={wa}>{t('amanat.17')}</Button>
          <Button write tone={urgent ? 'primary' : 'plain'} className="min-h-[44px]" onClick={give}>{t('amanat.18')}</Button>
        </div>
      ) : null}
    </li>
  );
}

export function Amanat() {
  // المحاسب يرى ولا يكتب، ولا كتابة قبل أن يقرأ الجهاز حالة المتجر (قاعدة الشاشات، مراجعة المنسّق على #248)
  const s = useStored(), write = s.auth?.user.role !== 'accountant' && hasRead(s);
  const phase = useReadPhase(s); // U1: هيكل حتى أول قراءة، لا أصفار
  const [f, setF] = useState<Form>(() => emptyForm()), [open, setOpen] = useState(() => new URLSearchParams(location.search).get('add') === '1'); // M3.5.4: «استلام أمانة» في الرئيسية يفتح النموذج على الهاتف
  const [err, setErr] = useState(''), [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null), [done, setDone] = useState<{ p: Payload; t: number } | null>(null);
  const gr = groups(s), set = (x: Partial<Form>) => { setF((y) => ({ ...y, ...x })); setErr(''); };
  // كما amFill: الزبون المحفوظ يملأ الاسم والهاتف ويُربط بالأمانة (cust_id)، و«اكتب يدوياً» يرفع الربط ويُبقي ما كُتب.
  const pickCu = (v: string) => {
    const c = customerOf(s, v); setErr('');
    setF(({ cust_id: _, ...y }) => (c ? { ...y, cust_id: v, customer: c.name, phone: c.phone || '' } : y));
  };
  const save = () => {
    try {
      const p = addAmanah(localStorage, f); changed(); requestSync();
      // الإيصال يحلّ محلّ الصفحة، فتعود بعده بنموذج ولوحة توقيع جديدين
      setF(emptyForm()); setOpen(false); setNote(null); setDone({ p, t: Date.now() });
    } catch (e) { setErr((e as Error).message); }
  };
  const group = (title: string, list: Amanah[], tone: string) => (list.length ? (
    <>
      <h3 className={'mt-1.5 text-[14px] font-extrabold ' + tone}>{title} · {list.length}</h3>
      <ul>{list.map((a) => <Row key={a.item_id} a={a} write={write} onNote={setNote} />)}</ul>
    </>
  ) : null);
  const sub = gr.n + ' ' + t('amanat.19') + ' ' + g(gr.w) + ' ' + t('amanat.20');

  return (
    <AppShell section="am">
      {done ? <AmReceipt p={done.p} t={done.t} onClose={() => setDone(null)} /> : (
        <>
          <div className="flex items-center gap-2.5">
            <div className="flex-1">
              <h1 className="text-screen font-extrabold">{t('amanat.21')}</h1>
              <p className="text-[13px] text-muted num">{phase === 'loading' ? <span aria-hidden="true" className="skel inline-block h-3 w-40" /> : <>{sub} {t('amanat.22')}</>}</p>
            </div>
            {write ? <Button write tone="primary" aria-expanded={open} aria-controls="am_f" onClick={() => setOpen(!open)} className="min-h-[44px] md:hidden">{t('amanat.23')}</Button> : null}
          </div>
          {phase === 'loading' ? <Skeleton kind="cards" /> : <>
          {!hasRead(s) ? <Alert tone="warn">{t('amanat.24')}</Alert> : null}
          {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}
          <div className={'grid gap-4 md:items-start ' + (write ? 'md:grid-cols-[minmax(0,1fr)_360px]' : '')}>
            <section aria-label={t('amanat.25')} className={CARD + ' min-w-0 py-1.5'}>
              {gr.n ? (
                <>
                  {group(t('amanat.26'), gr.late, 'text-bad')}
                  {group(t('amanat.27'), gr.today, 'text-warn')}
                  {group(t('amanat.28'), gr.later, '')}
                </>
              ) : <p className="py-3 text-muted">{t('amanat.29')}</p>}
            </section>
            {write ? (
              <section id="am_f" aria-labelledby="am_ft" className={CARD + ' -order-1 flex-col gap-2 md:order-none md:flex ' + (open ? 'flex' : 'hidden')}>
                <h2 id="am_ft" className="text-[18px] font-extrabold">{t('amanat.30')}</h2>
                <div><label htmlFor="am_cu" className={LBL}>{t('amanat.31')}</label>
                  <select id="am_cu" value={f.cust_id || ''} onChange={(e) => pickCu(e.target.value)} className={IN}>
                    <option value="">{t('amanat.32')}</option>
                    {activeCustomers(s).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select></div>
                <div><label htmlFor="am_c" className={LBL}>{t('amanat.33')}</label><input id="am_c" value={f.customer} onChange={(e) => set({ customer: e.target.value })} className={IN} /></div>
                <div><label htmlFor="am_p" className={LBL}>{t('amanat.34')}</label><input id="am_p" inputMode="tel" dir="ltr" value={f.phone} onChange={(e) => set({ phone: e.target.value })} className={IN + ' num text-end'} /></div>
                <div><label htmlFor="am_n" className={LBL}>{t('amanat.35')}</label><input id="am_n" value={f.name} onChange={(e) => set({ name: e.target.value })} className={IN} /></div>
                <div className="grid grid-cols-2 gap-2">
                  <div><label htmlFor="am_w" className={LBL}>{t('amanat.36')}</label><input id="am_w" inputMode="decimal" value={f.w} onChange={(e) => set({ w: e.target.value })} className={IN + ' num'} /></div>
                  <div><label htmlFor="am_k" className={LBL}>{t('amanat.37')}</label><select id="am_k" value={f.k} onChange={(e) => set({ k: Number(e.target.value) })} className={IN}>{CAR.map((k) => <option key={k} value={k}>{k}</option>)}</select></div>
                  <div><label htmlFor="am_r" className={LBL}>{t('amanat.8')}</label><select id="am_r" value={f.reason} onChange={(e) => set({ reason: e.target.value })} className={IN}>{REASONS.map((r) => <option key={r}>{r}</option>)}</select></div>
                  <div><label htmlFor="am_d" className={LBL}>{t('amanat.38')}</label><input id="am_d" type="date" value={f.due} onChange={(e) => set({ due: e.target.value })} className={IN + ' num'} /></div>
                </div>
                <Signature onSign={(png) => set({ signature: png })} />
                {err ? <p id="am_err" role="alert" className="text-[13px] text-bad">{err}</p> : null}
                <Button write tone="primary" onClick={save} aria-describedby={err ? 'am_err' : undefined} className="min-h-[50px]">{t('amanat.39')}</Button>
              </section>
            ) : null}
          </div>
          </>}
        </>
      )}
    </AppShell>
  );
}
