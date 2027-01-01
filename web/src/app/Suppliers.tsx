// M3.6.1 (خطة M3.6، القرارات 1 إلى 8): شاشة الموردين والمشتريات /app/suppliers، بسلوك V.sp وspSave وpoForm وpoCalc وpoSubmit وpoRecv
// وrcDraw وrcCalc وrcSubmit وspStmt وspPay في public/mods2.js، ومنطقها في suppliers.ts (M3.6.0). ولا تصميم معتمد للموردين، فتُبنى من
// عناصر الأمانات والمخزون والورشة وحدها (القرار 1). القراءة من /ops/overview (useOps) عند الفتح وبعد كل مزامنة لعملياتها، وتعمل دون اتصال
// بآخر ما قُرئ. والكتابة للمالك وحده كما الخادم، بعد القراءة الأولى للمتجر ولبيانات الموردين. والمحاسب يرى الأوامر والتكلفة وكشف الحساب
// والتقييم بلا أزرار ولا نموذج دفعة، والبائع لا يقرأها أصلاً (403) فلا شاشة له (القرار 2). والاستلام تحت الأمر (القرار 4)، وكشف الحساب
// تحت المورد بمجاميع الخادم وحدها، ويقول صراحة إنه أحدث الحركات فقط حين تبلغ قائمة مقروءة حدّها (القرار 7 وشرط المنسّق).
import { useState } from 'react';
import { canReadOps } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { AppShell } from './AppShell.tsx';
import { CAR, dt, f, tm } from './format.ts';
import { activeOrigins, g } from './items.ts';
import { changed, hasRead, useStored } from './store-hook.ts';
import {
  createPo, CURRENCIES, emptyPo, emptyRc, got, LIMITS, money, needsConfirm, newLine, newRcRow, ordered, paySupplier, PO_ST, poCalc, receivedOf,
  receivePo, saveSupplier, spName, statement, suppliersOf, tolOf, variance, type Po, type PoForm, type RcForm, type RcRow, type SupEval,
} from './suppliers.ts';
import { useOps } from './Workshop.tsx';
import { late } from './workshop.ts';
import { offered, poText, sendPartner } from './partner-wa.ts';
import { cur as curOf } from './currency.ts';
import { t } from '../i18n/ar-suppliers.ts';
import { useReadPhase } from './read-state.ts';
import { Skeleton } from '../ui/Skeleton.tsx';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const IN = 'min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3 text-ink';
const LBL = 'mb-0.5 block text-[13px] text-muted';
const TAG = 'inline-flex whitespace-nowrap rounded-full border px-2.5 text-[12px] font-bold';
const TD = 'border-b border-line px-2.5 py-2';
const LINE = 'flex justify-between gap-3 text-[14px]';

function Receive({ po, onDone, onClose }: { po: Po; onDone: (text: string) => void; onClose: () => void }) {
  const s = useStored(), v = suppliersOf(s), prev = receivedOf(v, po), tol = tolOf(s);
  const [fm, setFm] = useState<RcForm>(() => emptyRc(po)), [err, setErr] = useState('');
  const set = (x: Partial<RcForm>) => { setFm({ ...fm, ...x }); setErr(''); };
  const setRow = (i: number, j: number, x: Partial<RcRow>) => set({ lines: fm.lines.map((rs, a) => (a === i ? rs.map((r, b) => (b === j ? { ...r, ...x } : r)) : rs)) });
  const vr = variance(s, v, po, fm), confirm = needsConfirm(s, v, po, fm);
  const submit = () => {
    try { receivePo(localStorage, s, po, fm); changed(); onDone(t('suppliers.1')); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <section id="sp_rv" aria-labelledby="sp_rvt" className="mt-2 flex flex-col gap-2 rounded-ctl border border-gold p-3">
      <h3 id="sp_rvt" className="font-extrabold">{t('suppliers.2')} {po.no} — {spName(v, po.supplier_id)}</h3>
      {po.lines.map((l, i) => (
        <fieldset key={i} data-line={i} className="flex flex-col gap-1.5 rounded-ctl border border-line p-2.5">
          <legend className="px-1 font-bold">{t('suppliers.3')} {i + 1}: {l.origin} {t('suppliers.4')} {l.k} <span className="text-[13px] font-normal text-muted num">{t('suppliers.5')} {g(l.w)}{t('suppliers.6')} {g(prev[i] || 0)}{t('suppliers.7')}</span></legend>
          {(fm.lines[i] || []).map((r, j) => (
            <div key={r.id} className="grid grid-cols-3 gap-2">
              <div><label htmlFor={`rc_n${i}_${j}`} className={LBL}>{t('suppliers.8')}</label><input id={`rc_n${i}_${j}`} value={r.name} onChange={(e) => setRow(i, j, { name: e.target.value })} className={IN} /></div>
              <div><label htmlFor={`rc_w${i}_${j}`} className={LBL}>{t('suppliers.9')}</label><input id={`rc_w${i}_${j}`} inputMode="decimal" value={r.w} onChange={(e) => setRow(i, j, { w: e.target.value })} className={IN + ' num'} /></div>
              <div><label htmlFor={`rc_s${i}_${j}`} className={LBL}>{t('suppliers.10')}</label><select id={`rc_s${i}_${j}`} value={r.stamped ? '1' : '0'} onChange={(e) => setRow(i, j, { stamped: e.target.value === '1' })} className={IN}><option value="1">{t('suppliers.11')}</option><option value="0">{t('suppliers.12')}</option></select></div>
            </div>
          ))}
          <button type="button" onClick={() => set({ lines: fm.lines.map((rs, a) => (a === i ? [...rs, newRcRow()] : rs)) })} className="self-start text-[13px] text-gold-ink underline">{t('suppliers.13')}</button>
        </fieldset>
      ))}
      <label className="flex min-h-[44px] items-center gap-2"><input id="rc_close" type="checkbox" checked={fm.close} onChange={(e) => set({ close: e.target.checked })} className="size-4" /> {t('suppliers.14')}</label>
      <div id="rc_sum" className="flex flex-col gap-1 border-t border-dashed border-line pt-2">
        {vr.map((x) => (
          <div key={x.i} className={LINE}>
            <span className="num">{t('suppliers.3')} {x.i + 1}{t('suppliers.15')} {g(x.ordered)} {t('suppliers.16')} {g(x.got)}</span>
            <b className={'num ' + (fm.close && x.over ? 'text-bad' : x.diff < 0 ? 'text-warn' : 'text-ok')}>{x.diff > 0 ? '+' : ''}{g(x.diff)}{t('suppliers.17')}{g(x.pct)}%)</b>
          </div>
        ))}
      </div>
      {confirm ? (
        <div role="alert" className="flex flex-col gap-2 rounded-ctl border border-bad p-2.5 text-bad">
          <p>{t('suppliers.18')}{tol}{t('suppliers.19')}</p>
          <label className="flex items-center gap-2"><input id="rc_conf" type="checkbox" checked={fm.confirm} onChange={(e) => set({ confirm: e.target.checked })} className="size-4" /> {t('suppliers.20')}</label>
          <div><label htmlFor="rc_note" className={LBL}>{t('suppliers.21')}</label><input id="rc_note" value={fm.note} onChange={(e) => set({ note: e.target.value })} className={IN} /></div>
        </div>
      ) : null}
      <p className="text-[13px] text-muted">{t('suppliers.22')}</p>
      {err ? <p id="rc_err" role="alert" className="text-[13px] text-bad">{err}</p> : null}
      <div className="flex gap-2"><Button write tone="primary" onClick={submit} aria-describedby={err ? 'rc_err' : undefined}>{t('suppliers.23')}</Button><Button onClick={onClose}>{t('common.cancel')}</Button></div>
    </section>
  );
}

/** نموذج أمر الشراء. والتحليلات (M3.7b.1) تفتحه بافتراضيات أمر مقترح (init) وعنوانه وإصداره (submit)، فلا نموذج ثانٍ للأمر. */
export function NewPo({ onDone, onClose, init, title = t('suppliers.24'), submit: send }: {
  onDone: (text: string) => void; onClose: () => void; init?: PoForm; title?: string; submit?: (fm: PoForm) => void;
}) {
  const s = useStored(), v = suppliersOf(s), orgs = activeOrigins(s.orgs, s.wages);
  const [fm, setFm] = useState<PoForm>(() => init || emptyPo(s)), [err, setErr] = useState('');
  const set = (x: Partial<PoForm>) => { setFm({ ...fm, ...x }); setErr(''); };
  const setLine = (i: number, x: Partial<PoForm['lines'][number]>) => set({ lines: fm.lines.map((l, j) => (j === i ? { ...l, ...x } : l)) });
  const k = poCalc(fm), cur = curOf(s);
  const submit = () => {
    try { if (send) send(fm); else createPo(localStorage, s, fm); changed(); onDone(t('suppliers.25')); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <section id="sp_po" aria-labelledby="sp_pot" className={CARD + ' flex flex-col gap-2'}>
      <h2 id="sp_pot" className="text-[18px] font-extrabold">{title}</h2>
      <div className="grid gap-2 md:grid-cols-3">
        <div><label htmlFor="po_s" className={LBL}>{t('suppliers.26')}</label><select id="po_s" value={fm.supplier_id} onChange={(e) => set({ supplier_id: e.target.value })} className={IN}>
          {v.suppliers.filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div><label htmlFor="po_c" className={LBL}>{t('suppliers.27')}</label><select id="po_c" value={fm.currency} onChange={(e) => set({ currency: e.target.value })} className={IN}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></div>
        {fm.currency !== 'IQD' ? <div><label htmlFor="po_fx" className={LBL}>{t('suppliers.28')}</label><input id="po_fx" inputMode="decimal" value={fm.fx} onChange={(e) => set({ fx: e.target.value })} className={IN + ' num'} /></div> : null}
        <div><label htmlFor="po_sh" className={LBL}>{t('suppliers.29')}{cur}{t('suppliers.30')}</label><input id="po_sh" inputMode="numeric" value={fm.shipping} onChange={(e) => set({ shipping: e.target.value })} className={IN + ' num'} /></div>
        <div><label htmlFor="po_fe" className={LBL}>{t('suppliers.31')}{cur}{t('suppliers.30')}</label><input id="po_fe" inputMode="numeric" value={fm.fees} onChange={(e) => set({ fees: e.target.value })} className={IN + ' num'} /></div>
        <div><label htmlFor="po_due" className={LBL}>{t('suppliers.32')}</label><input id="po_due" type="date" value={fm.due} onChange={(e) => set({ due: e.target.value })} className={IN + ' num'} /></div>
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className={LBL}>{t('suppliers.33')}</legend>
        {fm.lines.map((l, i) => (
          <div key={i} data-pl={i} className="grid grid-cols-2 items-end gap-2 md:grid-cols-[1fr_1fr_1fr_1fr_auto]">
            <div><label htmlFor={'pl_o' + i} className={LBL}>{t('suppliers.34')}</label><select id={'pl_o' + i} value={l.origin} onChange={(e) => setLine(i, { origin: e.target.value })} className={IN}>{orgs.map((x) => <option key={x}>{x}</option>)}</select></div>
            <div><label htmlFor={'pl_k' + i} className={LBL}>{t('suppliers.35')}</label><select id={'pl_k' + i} value={l.k} onChange={(e) => setLine(i, { k: Number(e.target.value) })} className={IN}>{CAR.map((c) => <option key={c} value={c}>{t('suppliers.4')} {c}</option>)}</select></div>
            <div><label htmlFor={'pl_w' + i} className={LBL}>{t('suppliers.36')}</label><input id={'pl_w' + i} inputMode="decimal" value={l.w} onChange={(e) => setLine(i, { w: e.target.value })} className={IN + ' num'} /></div>
            <div><label htmlFor={'pl_p' + i} className={LBL}>{t('suppliers.37')}</label><input id={'pl_p' + i} inputMode="decimal" value={l.price} onChange={(e) => setLine(i, { price: e.target.value })} className={IN + ' num'} /></div>
            {fm.lines.length > 1 ? <Button aria-label={t('suppliers.38') + ' ' + (i + 1)} onClick={() => set({ lines: fm.lines.filter((_, j) => j !== i) })} className="min-h-[46px]">✕</Button> : null}
          </div>
        ))}
        <button type="button" onClick={() => set({ lines: [...fm.lines, newLine(s)] })} className="self-start text-[13px] text-gold-ink underline">{t('suppliers.39')}</button>
      </fieldset>
      <div id="po_sum" className="flex flex-col gap-1 border-t border-dashed border-line pt-2">
        <div className={LINE}><span>{t('suppliers.40')}</span><span className="num">{g(k.w)} {t('suppliers.7')}</span></div>
        <div className={LINE}><span>{t('suppliers.41')}</span><span className="num">{money(s, k.value)}</span></div>
        <div className={LINE}><span>{t('suppliers.42')}</span><span className="num">{money(s, k.extra)}</span></div>
        <div className={LINE + ' font-extrabold text-gold-ink'}><span>{t('suppliers.43')}</span><span className="num">{k.perG === null ? '—' : money(s, k.perG)}</span></div>
      </div>
      <p className="text-[13px] text-muted">{t('suppliers.44')}</p>
      {err ? <p id="po_err" role="alert" className="text-[13px] text-bad">{err}</p> : null}
      <div className="flex gap-2"><Button write tone="primary" onClick={submit} aria-describedby={err ? 'po_err' : undefined}>{t('suppliers.45')}</Button><Button onClick={onClose}>{t('common.cancel')}</Button></div>
    </section>
  );
}

function Statement({ id, write, onDone, onClose }: { id: string; write: boolean; onDone: (text: string) => void; onClose: () => void }) {
  const s = useStored(), v = suppliersOf(s), st = statement(v, id), name = spName(v, id), store = String((s.st as { name?: string } | undefined)?.name || '');
  const [amt, setAmt] = useState(''), [nt, setNt] = useState(''), [err, setErr] = useState('');
  const pay = () => {
    try { paySupplier(localStorage, s, id, amt, nt); changed(); setAmt(''); setNt(''); onDone(t('suppliers.46')); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <section id="sp_st" aria-labelledby="sp_stt" className="print-area mt-2 flex flex-col gap-2 rounded-ctl border border-gold p-3">
      <p className="text-[13px] text-muted">{store} {t('suppliers.47')}</p>
      <h3 id="sp_stt" className="font-extrabold">{t('suppliers.48')} {name}</h3>
      {st.ev ? (
        <div id="st_tot" className="flex flex-col gap-1">
          <div className={LINE}><span>{t('suppliers.49')}</span><span className="num">{money(s, st.ev.payable)}</span></div>
          <div className={LINE}><span>{t('suppliers.50')}</span><span className="num">{money(s, st.ev.paid)}</span></div>
          <div className={LINE + ' font-extrabold'}><span>{t('suppliers.51')}</span><span className="num">{money(s, st.ev.balance)}</span></div>
        </div>
      ) : <Alert tone="warn">{t('suppliers.52')}</Alert>}
      {st.capped ? <Alert tone="warn">{t('suppliers.53')} {LIMITS.pos} {t('suppliers.54')}{LIMITS.receipts} {t('suppliers.55')}{LIMITS.payments} {t('suppliers.56')}</Alert> : null}
      <h4 className="font-bold">{t('suppliers.57')}</h4>
      <ul id="st_rc">{st.receipts.length ? st.receipts.map((r) => (
        <li key={r.id} className={LINE + ' border-b border-line py-1 last:border-0'}><span className="num">{dt(r.t)} · {r.no} · {g(r.w_total)}{t('suppliers.7')}</span><b className="num">{f(r.value_iqd)}</b></li>
      )) : <li className="text-muted">—</li>}</ul>
      <h4 className="font-bold">{t('suppliers.58')}</h4>
      <ul id="st_pay">{st.payments.length ? st.payments.map((p) => (
        <li key={p.id} className={LINE + ' border-b border-line py-1 last:border-0'}>
          <span className="num">{dt(p.t)} · {p.note || t('suppliers.59')}{p.pending ? <span className={TAG + ' ms-1 border-warn text-warn'}>{t('suppliers.60')}</span> : null}</span><b className="num">{f(p.amount)}</b>
        </li>
      )) : <li className="text-muted">—</li>}</ul>
      {write ? (
        <div className="no-print flex flex-col gap-1.5">
          <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
            <div><label htmlFor="sp_amt" className={LBL}>{t('suppliers.61')}{curOf(s)}{t('suppliers.30')}</label><input id="sp_amt" inputMode="numeric" value={amt} onChange={(e) => { setAmt(e.target.value); setErr(''); }} className={IN + ' num'} /></div>
            <div><label htmlFor="sp_nt" className={LBL}>{t('suppliers.21')}</label><input id="sp_nt" value={nt} onChange={(e) => { setNt(e.target.value); setErr(''); }} className={IN} /></div>
            <Button write tone="primary" onClick={pay} aria-describedby={err ? 'sp_perr' : undefined} className="min-h-[46px]">{t('suppliers.62')}</Button>
          </div>
          {err ? <p id="sp_perr" role="alert" className="text-[13px] text-bad">{err}</p> : null}
          <p className="text-[13px] text-muted">{t('suppliers.63')}</p>
        </div>
      ) : null}
      <div className="no-print flex gap-2"><Button onClick={() => print()}>{t('suppliers.64')}</Button><Button onClick={onClose}>{t('common.close')}</Button></div>
    </section>
  );
}

export function Suppliers() {
  const s = useStored(), role = s.auth?.user.role;
  const phase = useReadPhase(s); // U1: هيكل حتى أول قراءة، لا أصفار
  const { loading, read, after } = useOps();
  const [spOpen, setSpOpen] = useState(false), [poOpen, setPoOpen] = useState(false), [rv, setRv] = useState(''), [stm, setStm] = useState('');
  const [sn, setSn] = useState(''), [sp, setSp] = useState(''), [so, setSo] = useState(''), [sErr, setSErr] = useState(''), [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  if (!canReadOps(s)) return <AppShell section="inv"><h1 className="text-screen font-extrabold">{t('suppliers.65')}</h1><Alert>{t('suppliers.66')}</Alert></AppShell>;
  const v = suppliersOf(s), tv = Number(s._t_ops) || 0, e = String(s._e_ops || ''), read0 = !!s.ops;
  const write = role === 'owner' && hasRead(s) && read0;
  const evs = (v.eval.suppliers as SupEval[]) || [], evOf = (id: string) => evs.find((x) => x.id === id);
  const done = (text: string) => { setNote({ tone: 'ok', text }); setPoOpen(false); setRv(''); after(); };
  const waPo = (p: Po, kind: 'po_order' | 'po_late') => { // P4-U.4: من واتساب صاحب المحل إلى المورد
    const sp = v.suppliers.find((x) => x.id === p.supplier_id);
    if (!sp) { setNote({ tone: 'bad', text: t('suppliers.67') }); return; }
    const r = sendPartner(localStorage, s, kind, p, sp, poText(s, kind, p, sp));
    setNote({ tone: r.ok ? 'ok' : 'bad', text: r.message });
    if (r.ok) { changed(); after(); if (r.link) open(r.link, '_blank', 'noopener'); }
  };
  const saveSp = () => {
    try { saveSupplier(localStorage, s, sn, sp, so); changed(); setSn(''); setSp(''); setSo(''); setSpOpen(false); done(t('suppliers.68')); }
    catch (x) { setSErr((x as Error).message); }
  };
  return (
    <AppShell section="inv">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex-1 text-screen font-extrabold">{t('suppliers.65')}</h1>
        {write ? (
          <>
            <Button write aria-expanded={spOpen} aria-controls="sp_new" onClick={() => setSpOpen(!spOpen)} className="min-h-[44px]">{t('suppliers.69')}</Button>
            <Button write tone="primary" aria-expanded={poOpen} aria-controls="sp_po" onClick={() => setPoOpen(!poOpen)} className="min-h-[44px]">{t('suppliers.70')}</Button>
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
        <Button onClick={() => void read()} className="min-h-[40px]">{t('suppliers.71')}</Button>
        <span>{loading ? t('common.loading') : tv ? t('suppliers.72') + ' ' + tm(tv) : t('suppliers.73')}</span>
      </div>
      {e ? <Alert tone="bad">{t('suppliers.74')} {e}</Alert> : null}
      {v.eval_error ? <Alert tone="warn">{t('suppliers.75')}</Alert> : null}
      {phase === 'loading' ? <Skeleton kind="list" /> : <>
      {!hasRead(s) ? <Alert tone="warn">{t('suppliers.76')}</Alert> : null}
      {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}
      {write && spOpen ? (
        <section id="sp_new" aria-labelledby="sp_newt" className={CARD + ' flex flex-col gap-2'}>
          <h2 id="sp_newt" className="text-[18px] font-extrabold">{t('suppliers.77')}</h2>
          <div className="grid gap-2 md:grid-cols-3">
            <div><label htmlFor="sp_n" className={LBL}>{t('suppliers.78')}</label><input id="sp_n" value={sn} onChange={(x) => { setSn(x.target.value); setSErr(''); }} className={IN} /></div>
            <div><label htmlFor="sp_p" className={LBL}>{t('suppliers.79')}</label><input id="sp_p" inputMode="tel" dir="ltr" value={sp} onChange={(x) => { setSp(x.target.value); setSErr(''); }} className={IN + ' num text-end'} /></div>
            <div><label htmlFor="sp_o" className={LBL}>{t('suppliers.80')}</label><input id="sp_o" value={so} onChange={(x) => { setSo(x.target.value); setSErr(''); }} className={IN} /></div>
          </div>
          {sErr ? <p id="sp_err" role="alert" className="text-[13px] text-bad">{sErr}</p> : null}
          <Button write tone="primary" onClick={saveSp} aria-describedby={sErr ? 'sp_err' : undefined} className="self-start">{t('suppliers.81')}</Button>
        </section>
      ) : null}
      {write && poOpen ? <NewPo onDone={done} onClose={() => setPoOpen(false)} /> : null}
      <section aria-labelledby="sp_pt" className={CARD + ' py-1.5'}>
        <h2 id="sp_pt" className="mt-1.5 text-[16px] font-extrabold">{t('suppliers.82')}</h2>
        <ul>
          {v.pos.length ? v.pos.slice(0, 40).map((p) => {
            const open = p.status !== 'received';
            return (
              <li key={p.id} data-po={p.id} className="border-b border-line py-3 last:border-0">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="num">{p.no || t('suppliers.83')}</b><span>· {spName(v, p.supplier_id)}</span>
                  <span className={TAG + ' ' + (p.status === 'received' ? 'border-ok text-ok' : 'border-warn text-warn')}>{PO_ST[p.status] || p.status}</span>
                  {late(p) ? <span className={TAG + ' border-bad text-bad'}>{t('suppliers.84')}</span> : null}
                  {p.pending ? <span className={TAG + ' border-warn text-warn'}>{p.pending === 'create' ? t('suppliers.60') : t('suppliers.85')}</span> : null}
                </div>
                <p className="text-[13px] text-muted num">{p.lines.map((l) => t('suppliers.86', { origin: l.origin, k: l.k, v2: g(l.w) })).join(' · ')} · {p.currency}{p.currency !== 'IQD' ? ' @' + p.fx_rate : ''} {t('suppliers.16')} {g(got(v, p))}/{g(ordered(p))}{t('suppliers.87')} {p.due}</p>
                {write && open ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <Button write tone="primary" disabled={!!p.pending} aria-expanded={rv === p.id} aria-controls="sp_rv" onClick={() => setRv(rv === p.id ? '' : p.id)} className="min-h-[40px]">{t('suppliers.88')}</Button>
                    {offered(s, 'po_order', p) ? <Button write onClick={() => waPo(p, 'po_order')} className="min-h-[40px]">{t('suppliers.89')}</Button> : null}
                    {offered(s, 'po_late', p) ? <Button write onClick={() => waPo(p, 'po_late')} className="min-h-[40px]">{t('suppliers.90')}</Button> : null}
                  </div>
                ) : null}
                {write && rv === p.id && open ? <Receive key={p.id} po={p} onDone={done} onClose={() => setRv('')} /> : null}
              </li>
            );
          }) : <li className="py-3 text-muted">{t('suppliers.91')}</li>}
        </ul>
      </section>
      <section aria-labelledby="sp_st0" className={CARD + ' py-1.5'}>
        <h2 id="sp_st0" className="mt-1.5 text-[16px] font-extrabold">{t('suppliers.92')}{v.suppliers.length})</h2>
        <ul>
          {v.suppliers.length ? v.suppliers.map((x) => {
            const ev = evOf(x.id);
            return (
              <li key={x.id} data-sp={x.id} className="border-b border-line py-3 last:border-0">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="flex-1">{x.name}</b>
                  {x.phone ? <span className={TAG + ' border-line text-muted num'}>{x.phone}</span> : null}
                  {x.active ? null : <span className={TAG + ' border-bad text-bad'}>{t('suppliers.93')}</span>}
                  {x.pending ? <span className={TAG + ' border-warn text-warn'}>{t('suppliers.60')}</span> : null}
                  <Button aria-expanded={stm === x.id} aria-controls="sp_st" onClick={() => setStm(stm === x.id ? '' : x.id)} className="min-h-[40px]">{t('suppliers.94')}</Button>
                </div>
                <p className="text-[13px] text-muted num">{ev ? <>{t('suppliers.49')} {money(s, ev.payable)} {t('suppliers.95')} {money(s, ev.paid)} {t('suppliers.96')} <b className={ev.balance > 0 ? 'text-warn' : 'text-ok'}>{money(s, ev.balance)}</b></> : t('suppliers.97')}</p>
                {stm === x.id ? <Statement id={x.id} write={write} onDone={done} onClose={() => setStm('')} /> : null}
              </li>
            );
          }) : <li className="py-3 text-muted">{t('suppliers.98')}</li>}
        </ul>
        <p className="pb-2 text-[13px] text-muted">{t('suppliers.99')}</p>
      </section>
      <section aria-labelledby="sp_et" className={CARD + ' min-w-0'}>
        <h2 id="sp_et" className="mb-1 text-[16px] font-extrabold">{t('suppliers.100')}</h2>
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0 text-[14px]">
            <caption className="sr-only">{t('suppliers.101')}</caption>
            <thead><tr className="text-muted">{[t('suppliers.26'), t('suppliers.102'), t('suppliers.103'), t('suppliers.104'), t('suppliers.105'), t('suppliers.106'), t('suppliers.107'), t('suppliers.108')].map((h) => <th key={h} scope="col" className={TD + ' text-start font-bold'}>{h}</th>)}</tr></thead>
            <tbody>
              {evs.length ? evs.map((x) => {
                const prem = x.premium_pct as number | null | undefined, eff = x.eff_cost_g as number | null | undefined, alerts = Array.isArray(x.alerts) ? (x.alerts as string[]) : [];
                return (
                  <tr key={x.id}>
                    <th scope="row" className={TD + ' text-start font-bold'}>{x.name}</th>
                    <td className={TD + ' num'}>{String(x.shortage_pct ?? '')}%</td><td className={TD + ' num'}>{String(x.unstamped_pct ?? '')}%</td>
                    <td className={TD + ' num'}>{x.avg_days === null || x.avg_days === undefined ? '—' : String(x.avg_days)}</td>
                    <td className={TD + ' num'}>{String(x.late_pct ?? '')}%</td>
                    <td className={TD + ' num'}>{prem === null || prem === undefined ? '—' : (prem > 0 ? '+' : '') + prem + '%'}</td>
                    <td className={TD + ' num'}>{eff ? f(eff) : '—'}</td>
                    <td className={TD}>{alerts.map((a) => <span key={a} className={TAG + ' me-1 border-bad text-bad'}>{a}</span>)}</td>
                  </tr>
                );
              }) : <tr><td colSpan={8} className={TD + ' text-muted'}>{t('suppliers.109')}</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[13px] text-muted">{t('suppliers.110')}</p>
      </section>
      </>}
    </AppShell>
  );
}
