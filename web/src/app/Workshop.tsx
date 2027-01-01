// M3.5.3 (خطة M3.5، القرارات 6 إلى 8): شاشة الورشة /app/workshop، بسلوك V.wk وwsSave وwoForm وwoCreate وwoStatus وwoRecv وrecvDraw
// وrvCalc وrvSubmit في public/mods2.js، ومنطقها في workshop.ts (M3.5.2). ولا تصميم معتمد للورشة، فتُبنى من عناصر تصميم الأمانات والمخزون
// وحدها (البطاقات والأسطر والوسوم والأزرار والجدول)، بلا عنصر ولا لون جديد (القرار 8). القراءة من /ops/overview (pullOps) عند الفتح وبعد
// كل مزامنة لعملياتها، وتعمل دون اتصال بآخر ما قُرئ. والكتابة للمالك وحده كما الخادم، بعد القراءة الأولى للمتجر ولبيانات الورشة. والمحاسب
// يرى الأوامر وتكلفتها بلا أزرار، والبائع لا يقرأ الورشة أصلاً (403) فلا شاشة له (القرار 6).
import { useEffect, useRef, useState } from 'react';
import { canReadOps, load, mine, pullOps } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { CAR, f, tm } from './format.ts';
import { activeOrigins, g, type Item } from './items.ts';
import { api } from './session.ts';
import { changed, hasRead, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { offered, sendPartner, woText } from './partner-wa.ts';
import {
  calc, candidates, createOrder, emptyOrder, inOf, late, newRow, OST, opsOf, receiveOrder, saveWorkshop, setOrderStatus, wasteMax, wsName,
  type Order, type OrderForm, type Row,
} from './workshop.ts';
import { cur as curOf } from './currency.ts';
import { t } from '../i18n/ar-workshop.ts';
import { useReadPhase } from './read-state.ts';
import { Skeleton } from '../ui/Skeleton.tsx';
import { vlabel } from '../i18n/values.ts'; // L.11.6: القيمة المخزّنة بتسميتها

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const IN = 'min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3 text-ink';
const LBL = 'mb-0.5 block text-[13px] text-muted';
const TAG = 'inline-flex whitespace-nowrap rounded-full border px-2.5 text-[12px] font-bold';
const TD = 'border-b border-line px-2.5 py-2';

/** يقرأ الورشة الآن، ثم بعد أن تُرسل عمليات الطابور كلها، كما ensure وafterSync في القديمة. وتستعمله شاشة الموردين أيضاً (M3.6.1). */
export function useOps() {
  const [loading, setLoading] = useState(false), alive = useRef(true);
  const read = async () => {
    setLoading(true);
    try { await pullOps(localStorage, api); } catch { /* دون اتصال: يبقى آخر ما قُرئ */ }
    if (alive.current) { setLoading(false); changed(); }
  };
  const after = () => {
    requestSync();
    let n = 0;
    const tv = setInterval(() => { n++; if (!mine(load(localStorage)).length || n > 40) { clearInterval(tv); void read(); } }, 400);
  };
  useEffect(() => { alive.current = true; void read(); return () => { alive.current = false; }; }, []);
  return { loading, read, after };
}

function Receive({ o, onDone, onClose }: { o: Order; onDone: (text: string) => void; onClose: () => void }) {
  const s = useStored(), v = opsOf(s), orgs = activeOrigins(s.orgs, s.wages);
  const [rows, setRows] = useState<Row[]>(() => [newRow(s)]), [fee, setFee] = useState(''), [err, setErr] = useState('');
  const k = calc(s, o, rows, fee), cur = curOf(s);
  const set = (i: number, x: Partial<Row>) => { setRows(rows.map((r, j) => (j === i ? { ...r, ...x } : r))); setErr(''); };
  const submit = () => {
    try { receiveOrder(localStorage, s, o, rows, fee); changed(); onDone(t('workshop.1')); }
    catch (e) { setErr((e as Error).message); }
  };
  const line = 'flex justify-between gap-3 text-[14px]';
  return (
    <section id="wk_rv" aria-labelledby="wk_rvt" className="mt-2 flex flex-col gap-2 rounded-ctl border border-gold p-3">
      <h3 id="wk_rvt" className="font-extrabold">{t('workshop.2')} {o.no} {t('workshop.3')} {wsName(v, o.workshop_id)}</h3>
      <p className="text-[13px] text-muted num">{t('workshop.4')} {g(o.w_in)}{t('workshop.5')} {o.k} {t('workshop.6')} {g(o.w_expected)}{t('workshop.7')}</p>
      {rows.map((r, i) => (
        <div key={r.id} data-row={i} className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <div><label htmlFor={'rv_n' + i} className={LBL}>{t('workshop.8')}</label><input id={'rv_n' + i} value={r.name} onChange={(e) => set(i, { name: e.target.value })} className={IN} /></div>
          <div><label htmlFor={'rv_w' + i} className={LBL}>{t('workshop.9')}</label><input id={'rv_w' + i} inputMode="decimal" value={r.w} onChange={(e) => set(i, { w: e.target.value })} className={IN + ' num'} /></div>
          <div><label htmlFor={'rv_o' + i} className={LBL}>{t('workshop.10')}</label><select id={'rv_o' + i} value={r.origin} onChange={(e) => set(i, { origin: e.target.value })} className={IN}>{orgs.map((x) => <option key={x}>{x}</option>)}</select></div>
          <div><label htmlFor={'rv_s' + i} className={LBL}>{t('workshop.11')}</label><select id={'rv_s' + i} value={r.stamped ? '1' : '0'} onChange={(e) => set(i, { stamped: e.target.value === '1' })} className={IN}><option value="1">{t('workshop.12')}</option><option value="0">{t('workshop.13')}</option></select></div>
        </div>
      ))}
      <button type="button" onClick={() => setRows([...rows, newRow(s)])} className="self-start text-[13px] text-gold-ink underline">{t('workshop.14')}</button>
      <div><label htmlFor="rv_fee" className={LBL}>{t('workshop.15')}{cur}{t('workshop.16')}</label><input id="rv_fee" inputMode="numeric" value={fee} onChange={(e) => { setFee(e.target.value); setErr(''); }} className={IN + ' num'} /></div>
      <div id="rv_sum" className="flex flex-col gap-1 border-t border-dashed border-line pt-2">
        <div className={line}><span>{t('workshop.17')}</span><span className="num">{g(k.out)} {t('workshop.7')}</span></div>
        <div className={line}><span>{t('workshop.18')}</span><span className={'num' + (k.over ? ' font-bold text-bad' : '')}>{g(k.loss)} {t('workshop.19')}{g(k.pct)}%){k.over ? ' ' + t('workshop.20') : ''}</span></div>
        <div className={line}><span>{t('workshop.21')}</span><span className="num">{f(k.gold)}</span></div>
        <div className={line + ' font-extrabold text-gold-ink'}><span>{t('workshop.22')}</span><span className="num">{f(k.total)} {cur}</span></div>
      </div>
      {k.exceeds ? <Alert tone="bad">{t('workshop.23')}</Alert> : null}
      {err ? <p id="rv_err" role="alert" className="text-[13px] text-bad">{err}</p> : null}
      <div className="flex gap-2"><Button write tone="primary" onClick={submit} aria-describedby={err ? 'rv_err' : undefined}>{t('workshop.24')}</Button><Button onClick={onClose}>{t('common.cancel')}</Button></div>
    </section>
  );
}

function NewOrder({ onDone, onClose }: { onDone: (text: string) => void; onClose: () => void }) {
  const s = useStored(), v = opsOf(s), list = candidates(s);
  const [form, setForm] = useState<OrderForm>(() => emptyOrder(s)), [err, setErr] = useState('');
  const set = (x: Partial<OrderForm>) => { setForm({ ...form, ...x }); setErr(''); };
  const pick = (id: string) => set({ item_ids: form.item_ids.includes(id) ? form.item_ids.filter((x) => x !== id) : [...form.item_ids, id] });
  const sel = inOf(s, form);
  const submit = () => {
    try { createOrder(localStorage, s, form); changed(); onDone(t('workshop.25')); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <section id="wk_no" aria-labelledby="wk_not" className={CARD + ' flex flex-col gap-2'}>
      <h2 id="wk_not" className="text-[18px] font-extrabold">{t('workshop.26')}</h2>
      <div className="grid gap-2 md:grid-cols-3">
        <div><label htmlFor="wo_ws" className={LBL}>{t('workshop.27')}</label><select id="wo_ws" value={form.workshop_id} onChange={(e) => set({ workshop_id: e.target.value })} className={IN}>
          {v.workshops.filter((w) => w.active).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
        <div><label htmlFor="wo_due" className={LBL}>{t('workshop.28')}</label><input id="wo_due" type="date" value={form.due} onChange={(e) => set({ due: e.target.value })} className={IN + ' num'} /></div>
        <div><label htmlFor="wo_ex" className={LBL}>{t('workshop.29')}</label><input id="wo_ex" inputMode="decimal" value={form.w_expected} onChange={(e) => set({ w_expected: e.target.value })} className={IN + ' num'} /></div>
      </div>
      <fieldset className="flex flex-col gap-1">
        <legend className={LBL}>{t('workshop.30')}</legend>
        <ul className="max-h-[170px] overflow-auto rounded-ctl border border-line px-2.5 py-1">
          {list.length ? list.map((i: Item) => (
            <li key={i.id}><label className="flex min-h-[36px] items-center gap-2"><input type="checkbox" checked={form.item_ids.includes(i.id)} onChange={() => pick(i.id)} className="size-4" />
              <span className="num">{i.name} · {g(i.w)}{t('workshop.31')}{i.k} · {i.origin} · {vlabel(i.status)}</span></label></li>
          )) : <li className="py-1 text-muted">{t('workshop.32')}</li>}
        </ul>
      </fieldset>
      {form.item_ids.length ? <p className="text-[13px] text-muted num">{t('workshop.33')} {form.item_ids.length} {t('workshop.34')} {g(sel.w_in)} {t('workshop.7')}</p> : (
        <div className="grid grid-cols-2 gap-2">
          <div><label htmlFor="wo_win" className={LBL}>{t('workshop.35')}</label><input id="wo_win" inputMode="decimal" value={form.w_in} onChange={(e) => set({ w_in: e.target.value })} className={IN + ' num'} /></div>
          <div><label htmlFor="wo_k" className={LBL}>{t('workshop.36')}</label><select id="wo_k" value={form.k} onChange={(e) => set({ k: Number(e.target.value) })} className={IN}>{CAR.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
        </div>
      )}
      <div><label htmlFor="wo_d" className={LBL}>{t('workshop.37')}</label><input id="wo_d" placeholder={t('workshop.38')} value={form.descr} onChange={(e) => set({ descr: e.target.value })} className={IN} /></div>
      {err ? <p id="wo_err" role="alert" className="text-[13px] text-bad">{err}</p> : null}
      <div className="flex gap-2"><Button write tone="primary" onClick={submit} aria-describedby={err ? 'wo_err' : undefined}>{t('workshop.39')}</Button><Button onClick={onClose}>{t('common.cancel')}</Button></div>
      <p className="text-[13px] text-muted">{t('workshop.40')}</p>
    </section>
  );
}

export function Workshop() {
  const s = useStored(), role = s.auth?.user.role;
  const phase = useReadPhase(s); // U1: هيكل حتى أول قراءة، لا أصفار
  const { loading, read, after } = useOps();
  const [wsOpen, setWsOpen] = useState(false), [woOpen, setWoOpen] = useState(false), [rv, setRv] = useState('');
  const [wn, setWn] = useState(''), [wp, setWp] = useState(''), [wErr, setWErr] = useState(''), [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  if (!canReadOps(s)) return <AppShell section="inv"><h1 className="text-screen font-extrabold">{t('workshop.41')}</h1><Alert>{t('workshop.42')}</Alert></AppShell>;
  const v = opsOf(s), tv = Number(s._t_ops) || 0, e = String(s._e_ops || ''), read0 = !!s.ops;
  const write = role === 'owner' && hasRead(s) && read0, max = wasteMax(s), cur = curOf(s);
  const items = Array.isArray(s.items) ? (s.items as Item[]) : [];
  const done = (text: string) => { setNote({ tone: 'ok', text }); setWoOpen(false); setRv(''); requestSync(); after(); };
  const saveWs = () => {
    try { saveWorkshop(localStorage, s, wn, wp); changed(); setWn(''); setWp(''); setWsOpen(false); done(t('workshop.43')); }
    catch (x) { setWErr((x as Error).message); }
  };
  const waWo = (o: Order, kind: 'wo_order' | 'wo_late', pieces: string[]) => { // P4-U.4: من واتساب صاحب المحل إلى الورشة
    const ws = v.workshops.find((x) => x.id === o.workshop_id);
    if (!ws) { setNote({ tone: 'bad', text: t('workshop.44') }); return; }
    const r = sendPartner(localStorage, s, kind, o, ws, woText(s, kind, o, ws, pieces));
    setNote({ tone: r.ok ? 'ok' : 'bad', text: r.message });
    if (r.ok) { changed(); requestSync(); after(); if (r.link) open(r.link, '_blank', 'noopener'); }
  };
  const status = (o: Order, st: 'in_production' | 'ready') => { setOrderStatus(localStorage, o, st); changed(); requestSync(); after(); };
  const copy = async (token: string) => {
    const link = location.origin + '/w/' + token;
    try { await navigator.clipboard.writeText(link); setNote({ tone: 'ok', text: t('workshop.45') }); } catch { prompt(t('workshop.46'), link); }
  };

  return (
    <AppShell section="inv">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex-1 text-screen font-extrabold">{t('workshop.41')}</h1>
        {write ? (
          <>
            <Button write aria-expanded={wsOpen} aria-controls="wk_ws" onClick={() => setWsOpen(!wsOpen)} className="min-h-[44px]">{t('workshop.47')}</Button>
            <Button write tone="primary" aria-expanded={woOpen} aria-controls="wk_no" onClick={() => setWoOpen(!woOpen)} className="min-h-[44px]">{t('workshop.48')}</Button>
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
        <Button onClick={() => void read()} className="min-h-[40px]">{t('workshop.49')}</Button>
        <span>{loading ? t('common.loading') : tv ? t('workshop.50') + ' ' + tm(tv) : t('workshop.51')}</span>
      </div>
      {e ? <Alert tone="bad">{t('workshop.52')} {e}</Alert> : null}
      {v.eval_error ? <Alert tone="warn">{t('workshop.53')}</Alert> : null}
      {phase === 'loading' ? <Skeleton kind="list" /> : <>
      {!hasRead(s) ? <Alert tone="warn">{t('workshop.54')}</Alert> : null}
      {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}
      {write && wsOpen ? (
        <section id="wk_ws" aria-labelledby="wk_wst" className={CARD + ' flex flex-col gap-2'}>
          <h2 id="wk_wst" className="text-[18px] font-extrabold">{t('workshop.55')}</h2>
          <div className="grid gap-2 md:grid-cols-2">
            <div><label htmlFor="ws_n" className={LBL}>{t('workshop.56')}</label><input id="ws_n" value={wn} onChange={(x) => { setWn(x.target.value); setWErr(''); }} className={IN} /></div>
            <div><label htmlFor="ws_p" className={LBL}>{t('workshop.57')}</label><input id="ws_p" inputMode="tel" dir="ltr" value={wp} onChange={(x) => { setWp(x.target.value); setWErr(''); }} className={IN + ' num text-end'} /></div>
          </div>
          {wErr ? <p id="ws_err" role="alert" className="text-[13px] text-bad">{wErr}</p> : null}
          <Button write tone="primary" onClick={saveWs} aria-describedby={wErr ? 'ws_err' : undefined} className="self-start">{t('workshop.58')}</Button>
        </section>
      ) : null}
      {write && woOpen ? <NewOrder onDone={done} onClose={() => setWoOpen(false)} /> : null}
      <section aria-labelledby="wk_wt" className={CARD + ' py-1.5'}>
        <h2 id="wk_wt" className="mt-1.5 text-[16px] font-extrabold">{t('workshop.59')}{v.workshops.length})</h2>
        <ul>
          {v.workshops.length ? v.workshops.map((w) => (
            <li key={w.id} data-ws={w.id} className="flex flex-wrap items-center gap-2 border-b border-line py-3 last:border-0">
              <b className="flex-1">{w.name}</b>
              {w.phone ? <span className={TAG + ' border-line text-muted num'}>{w.phone}</span> : null}
              {w.active ? null : <span className={TAG + ' border-bad text-bad'}>{t('workshop.60')}</span>}
              {w.pending ? <span className={TAG + ' border-warn text-warn'}>{t('workshop.61')}</span> : null}
              {role === 'owner' && w.token ? <Button onClick={() => void copy(w.token!)} className="min-h-[40px]">{t('workshop.62')}</Button> : null}
            </li>
          )) : <li className="py-3 text-muted">{t('workshop.63')}</li>}
        </ul>
        <p className="pb-2 text-[13px] text-muted">{t('workshop.64')}</p>
      </section>
      <section aria-labelledby="wk_ot" className={CARD + ' py-1.5'}>
        <h2 id="wk_ot" className="mt-1.5 text-[16px] font-extrabold">{t('workshop.65')}</h2>
        <ul>
          {v.orders.length ? v.orders.slice(0, 40).map((o) => {
            const pieces = (o.item_ids || []).map((id) => items.find((i) => i.id === id)).filter((i): i is Item => !!i);
            const busy = !!o.pending, open = o.status !== 'received';
            return (
              <li key={o.id} data-wo={o.id} className="border-b border-line py-3 last:border-0">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="num">{o.no || t('workshop.66')}</b><span>· {wsName(v, o.workshop_id)}</span>
                  <span className={TAG + ' ' + (o.status === 'ready' || o.status === 'received' ? 'border-ok text-ok' : 'border-warn text-warn')}>{OST[o.status] || o.status}</span>
                  {late(o) ? <span className={TAG + ' border-bad text-bad'}>{t('workshop.67')}</span> : null}
                  {o.pending ? <span className={TAG + ' border-warn text-warn'}>{o.pending === 'create' ? t('workshop.61') : t('workshop.68')}</span> : null}
                </div>
                <p className="text-[13px] text-muted num">{t('workshop.4')} {g(o.w_in)}{t('workshop.69')}{o.k} {t('workshop.6')} {g(o.w_expected)}{t('workshop.70')} {o.due}{o.descr ? ' ' + o.descr : ''}</p>
                {pieces.length ? <p className="text-[13px] text-muted">{t('workshop.71')} {pieces.map((i, j) => <span key={i.id}>{j ? '، ' : ''}<Link to={'/inventory?id=' + encodeURIComponent(i.id)} className="text-muted">{i.name}</Link></span>)}</p> : null}
                {o.status === 'received' ? (
                  <p className="text-[13px] text-muted num">{t('workshop.72')} {g(Number(o.w_out))}{t('workshop.73')} {g(Number(o.loss_g))}{t('workshop.19')}{o.loss_pct}%){Number(o.loss_pct) > max ? <span className={TAG + ' ms-1 border-bad text-bad'}>{t('workshop.74')}</span> : null} {t('workshop.75')} {f(Number(o.fee))} {t('workshop.76')} {f(Number(o.total_cost))} {cur}{o.late_days ? ' ' + t('workshop.77') + ' ' + o.late_days + ' ' + t('workshop.78') : ''}</p>
                ) : null}
                {write && open ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <Button write disabled={busy} onClick={() => status(o, 'in_production')} className="min-h-[40px]">{t('workshop.79')}</Button>
                    <Button write disabled={busy} onClick={() => status(o, 'ready')} className="min-h-[40px]">{t('workshop.80')}</Button>
                    <Button write tone="primary" disabled={busy} aria-expanded={rv === o.id} aria-controls="wk_rv" onClick={() => setRv(rv === o.id ? '' : o.id)} className="min-h-[40px]">{t('workshop.2')}</Button>
                    {offered(s, 'wo_order', o) ? <Button write onClick={() => waWo(o, 'wo_order', pieces.map((i) => i.name))} className="min-h-[40px]">{t('workshop.81')}</Button> : null}
                    {offered(s, 'wo_late', o) ? <Button write onClick={() => waWo(o, 'wo_late', pieces.map((i) => i.name))} className="min-h-[40px]">{t('workshop.82')}</Button> : null}
                  </div>
                ) : null}
                {write && rv === o.id && open ? <Receive key={o.id} o={o} onDone={done} onClose={() => setRv('')} /> : null}
              </li>
            );
          }) : <li className="py-3 text-muted">{t('workshop.83')}</li>}
        </ul>
      </section>
      <section aria-labelledby="wk_et" className={CARD + ' min-w-0'}>
        <h2 id="wk_et" className="mb-1 text-[16px] font-extrabold">{t('workshop.84')}</h2>
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0 text-[14px]">
            <caption className="sr-only">{t('workshop.85')}</caption>
            <thead><tr className="text-muted">{[t('workshop.27'), t('workshop.86'), t('workshop.87'), t('workshop.88'), t('workshop.89'), t('workshop.90'), ''].map((h, i) => <th key={i} scope="col" className={TD + ' text-start font-bold'}>{h}</th>)}</tr></thead>
            <tbody>
              {v.eval.workshops.length ? (v.eval.workshops as Record<string, unknown>[]).map((w, i) => (
                <tr key={String(w.id ?? i)}>
                  <th scope="row" className={TD + ' text-start font-bold'}>{String(w.name ?? '')}</th>
                  <td className={TD + ' num'}>{String(w.orders ?? '')}</td><td className={TD + ' num'}>{String(w.done ?? '')}</td>
                  <td className={TD + ' num'}>{w.avg_loss_pct === null || w.avg_loss_pct === undefined ? '—' : w.avg_loss_pct + '%'}</td>
                  <td className={TD + ' num'}>{String(w.loss_g ?? '')}</td>
                  <td className={TD + ' num'}>{w.late_pct === null || w.late_pct === undefined ? '—' : w.late_pct + '%'}</td>
                  <td className={TD}>{w.alert ? <span className={TAG + ' border-bad text-bad'}>{t('workshop.91')}</span> : null}</td>
                </tr>
              )) : <tr><td colSpan={7} className={TD + ' text-muted'}>{t('workshop.92')}</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[13px] text-muted">{t('workshop.93')} {max}{t('workshop.94')}</p>
      </section>
      </>}
    </AppShell>
  );
}
