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
    try { receivePo(localStorage, s, po, fm); changed(); onDone('أُرسل الاستلام — تظهر القطع في المخزون بعد المزامنة'); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <section id="sp_rv" aria-labelledby="sp_rvt" className="mt-2 flex flex-col gap-2 rounded-ctl border border-gold p-3">
      <h3 id="sp_rvt" className="font-extrabold">استلام {po.no} — {spName(v, po.supplier_id)}</h3>
      {po.lines.map((l, i) => (
        <fieldset key={i} data-line={i} className="flex flex-col gap-1.5 rounded-ctl border border-line p-2.5">
          <legend className="px-1 font-bold">بند {i + 1}: {l.origin} عيار {l.k} <span className="text-[13px] font-normal text-muted num">مطلوب {g(l.w)}غ · مستلم سابقاً {g(prev[i] || 0)}غ</span></legend>
          {(fm.lines[i] || []).map((r, j) => (
            <div key={r.id} className="grid grid-cols-3 gap-2">
              <div><label htmlFor={`rc_n${i}_${j}`} className={LBL}>اسم القطعة</label><input id={`rc_n${i}_${j}`} value={r.name} onChange={(e) => setRow(i, j, { name: e.target.value })} className={IN} /></div>
              <div><label htmlFor={`rc_w${i}_${j}`} className={LBL}>الوزن بالميزان (غ)</label><input id={`rc_w${i}_${j}`} inputMode="decimal" value={r.w} onChange={(e) => setRow(i, j, { w: e.target.value })} className={IN + ' num'} /></div>
              <div><label htmlFor={`rc_s${i}_${j}`} className={LBL}>الوسم</label><select id={`rc_s${i}_${j}`} value={r.stamped ? '1' : '0'} onChange={(e) => setRow(i, j, { stamped: e.target.value === '1' })} className={IN}><option value="1">موسوم</option><option value="0">غير موسوم</option></select></div>
            </div>
          ))}
          <button type="button" onClick={() => set({ lines: fm.lines.map((rs, a) => (a === i ? [...rs, newRcRow()] : rs)) })} className="self-start text-[13px] text-gold-ink underline">+ قطعة</button>
        </fieldset>
      ))}
      <label className="flex min-h-[44px] items-center gap-2"><input id="rc_close" type="checkbox" checked={fm.close} onChange={(e) => set({ close: e.target.checked })} className="size-4" /> هذا آخر استلام (إغلاق الأمر ومقارنة الأوزان)</label>
      <div id="rc_sum" className="flex flex-col gap-1 border-t border-dashed border-line pt-2">
        {vr.map((x) => (
          <div key={x.i} className={LINE}>
            <span className="num">بند {x.i + 1}: مطلوب {g(x.ordered)} · مستلم {g(x.got)}</span>
            <b className={'num ' + (fm.close && x.over ? 'text-bad' : x.diff < 0 ? 'text-warn' : 'text-ok')}>{x.diff > 0 ? '+' : ''}{g(x.diff)}غ ({g(x.pct)}%)</b>
          </div>
        ))}
      </div>
      {confirm ? (
        <div role="alert" className="flex flex-col gap-2 rounded-ctl border border-bad p-2.5 text-bad">
          <p>فرق الوزن يتجاوز السماح ({tol}%) — أكّد وأضف ملاحظة لإغلاق الأمر.</p>
          <label className="flex items-center gap-2"><input id="rc_conf" type="checkbox" checked={fm.confirm} onChange={(e) => set({ confirm: e.target.checked })} className="size-4" /> أؤكد الفرق</label>
          <div><label htmlFor="rc_note" className={LBL}>ملاحظة</label><input id="rc_note" value={fm.note} onChange={(e) => set({ note: e.target.value })} className={IN} /></div>
        </div>
      ) : null}
      <p className="text-[13px] text-muted">قيمة كل قطعة = وزنها × سعر غرام بندها × سعر الصرف، مقرّبة إلى الدينار، ولها حصة من الشحن والرسوم بوزنها. يحسبها الخادم عند الاستلام.</p>
      {err ? <p id="rc_err" role="alert" className="text-[13px] text-bad">{err}</p> : null}
      <div className="flex gap-2"><Button write tone="primary" onClick={submit} aria-describedby={err ? 'rc_err' : undefined}>تأكيد الاستلام</Button><Button onClick={onClose}>إلغاء</Button></div>
    </section>
  );
}

/** نموذج أمر الشراء. والتحليلات (M3.7b.1) تفتحه بافتراضيات أمر مقترح (init) وعنوانه وإصداره (submit)، فلا نموذج ثانٍ للأمر. */
export function NewPo({ onDone, onClose, init, title = 'أمر شراء جديد', submit: send }: {
  onDone: (text: string) => void; onClose: () => void; init?: PoForm; title?: string; submit?: (fm: PoForm) => void;
}) {
  const s = useStored(), v = suppliersOf(s), orgs = activeOrigins(s.orgs, s.wages);
  const [fm, setFm] = useState<PoForm>(() => init || emptyPo(s)), [err, setErr] = useState('');
  const set = (x: Partial<PoForm>) => { setFm({ ...fm, ...x }); setErr(''); };
  const setLine = (i: number, x: Partial<PoForm['lines'][number]>) => set({ lines: fm.lines.map((l, j) => (j === i ? { ...l, ...x } : l)) });
  const k = poCalc(fm), cur = curOf(s);
  const submit = () => {
    try { if (send) send(fm); else createPo(localStorage, s, fm); changed(); onDone('أُصدر الأمر'); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <section id="sp_po" aria-labelledby="sp_pot" className={CARD + ' flex flex-col gap-2'}>
      <h2 id="sp_pot" className="text-[18px] font-extrabold">{title}</h2>
      <div className="grid gap-2 md:grid-cols-3">
        <div><label htmlFor="po_s" className={LBL}>المورد</label><select id="po_s" value={fm.supplier_id} onChange={(e) => set({ supplier_id: e.target.value })} className={IN}>
          {v.suppliers.filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div><label htmlFor="po_c" className={LBL}>العملة</label><select id="po_c" value={fm.currency} onChange={(e) => set({ currency: e.target.value })} className={IN}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></div>
        {fm.currency !== 'IQD' ? <div><label htmlFor="po_fx" className={LBL}>سعر الصرف إلى الدينار</label><input id="po_fx" inputMode="decimal" value={fm.fx} onChange={(e) => set({ fx: e.target.value })} className={IN + ' num'} /></div> : null}
        <div><label htmlFor="po_sh" className={LBL}>الشحن ({cur}، عدد صحيح)</label><input id="po_sh" inputMode="numeric" value={fm.shipping} onChange={(e) => set({ shipping: e.target.value })} className={IN + ' num'} /></div>
        <div><label htmlFor="po_fe" className={LBL}>رسوم/جمارك ({cur}، عدد صحيح)</label><input id="po_fe" inputMode="numeric" value={fm.fees} onChange={(e) => set({ fees: e.target.value })} className={IN + ' num'} /></div>
        <div><label htmlFor="po_due" className={LBL}>تاريخ التسليم</label><input id="po_due" type="date" value={fm.due} onChange={(e) => set({ due: e.target.value })} className={IN + ' num'} /></div>
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className={LBL}>البنود (وزن × عيار × منشأ) — السعر بعملة الأمر</legend>
        {fm.lines.map((l, i) => (
          <div key={i} data-pl={i} className="grid grid-cols-2 items-end gap-2 md:grid-cols-[1fr_1fr_1fr_1fr_auto]">
            <div><label htmlFor={'pl_o' + i} className={LBL}>المنشأ</label><select id={'pl_o' + i} value={l.origin} onChange={(e) => setLine(i, { origin: e.target.value })} className={IN}>{orgs.map((x) => <option key={x}>{x}</option>)}</select></div>
            <div><label htmlFor={'pl_k' + i} className={LBL}>العيار</label><select id={'pl_k' + i} value={l.k} onChange={(e) => setLine(i, { k: Number(e.target.value) })} className={IN}>{CAR.map((c) => <option key={c} value={c}>عيار {c}</option>)}</select></div>
            <div><label htmlFor={'pl_w' + i} className={LBL}>الوزن (غ)</label><input id={'pl_w' + i} inputMode="decimal" value={l.w} onChange={(e) => setLine(i, { w: e.target.value })} className={IN + ' num'} /></div>
            <div><label htmlFor={'pl_p' + i} className={LBL}>سعر الغرام</label><input id={'pl_p' + i} inputMode="decimal" value={l.price} onChange={(e) => setLine(i, { price: e.target.value })} className={IN + ' num'} /></div>
            {fm.lines.length > 1 ? <Button aria-label={'حذف البند ' + (i + 1)} onClick={() => set({ lines: fm.lines.filter((_, j) => j !== i) })} className="min-h-[46px]">✕</Button> : null}
          </div>
        ))}
        <button type="button" onClick={() => set({ lines: [...fm.lines, newLine(s)] })} className="self-start text-[13px] text-gold-ink underline">+ بند</button>
      </fieldset>
      <div id="po_sum" className="flex flex-col gap-1 border-t border-dashed border-line pt-2">
        <div className={LINE}><span>إجمالي الوزن</span><span className="num">{g(k.w)} غ</span></div>
        <div className={LINE}><span>قيمة البضاعة</span><span className="num">{money(s, k.value)}</span></div>
        <div className={LINE}><span>شحن ورسوم</span><span className="num">{money(s, k.extra)}</span></div>
        <div className={LINE + ' font-extrabold text-gold-ink'}><span>تكلفة الغرام الواصلة</span><span className="num">{k.perG === null ? '—' : money(s, k.perG)}</span></div>
      </div>
      <p className="text-[13px] text-muted">تقدير قبل الإرسال: القيمة الملزمة يحسبها الخادم لكل قطعة عند الاستلام.</p>
      {err ? <p id="po_err" role="alert" className="text-[13px] text-bad">{err}</p> : null}
      <div className="flex gap-2"><Button write tone="primary" onClick={submit} aria-describedby={err ? 'po_err' : undefined}>إصدار الأمر</Button><Button onClick={onClose}>إلغاء</Button></div>
    </section>
  );
}

function Statement({ id, write, onDone, onClose }: { id: string; write: boolean; onDone: (text: string) => void; onClose: () => void }) {
  const s = useStored(), v = suppliersOf(s), st = statement(v, id), name = spName(v, id), store = String((s.st as { name?: string } | undefined)?.name || '');
  const [amt, setAmt] = useState(''), [nt, setNt] = useState(''), [err, setErr] = useState('');
  const pay = () => {
    try { paySupplier(localStorage, s, id, amt, nt); changed(); setAmt(''); setNt(''); onDone('سُجّلت الدفعة'); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <section id="sp_st" aria-labelledby="sp_stt" className="print-area mt-2 flex flex-col gap-2 rounded-ctl border border-gold p-3">
      <p className="text-[13px] text-muted">{store} — كشف حساب مورد</p>
      <h3 id="sp_stt" className="font-extrabold">كشف حساب: {name}</h3>
      {st.ev ? (
        <div id="st_tot" className="flex flex-col gap-1">
          <div className={LINE}><span>المستحق</span><span className="num">{money(s, st.ev.payable)}</span></div>
          <div className={LINE}><span>المدفوع</span><span className="num">{money(s, st.ev.paid)}</span></div>
          <div className={LINE + ' font-extrabold'}><span>الرصيد</span><span className="num">{money(s, st.ev.balance)}</span></div>
        </div>
      ) : <Alert tone="warn">لا تقييم لهذا المورد من الخادم بعد: تظهر المجاميع بعد القراءة التالية.</Alert>}
      {st.capped ? <Alert tone="warn">يعرض الكشف أحدث الحركات فقط (آخر {LIMITS.pos} أمر شراء و{LIMITS.receipts} استلام و{LIMITS.payments} دفعة في المتجر)، والمستحق والمدفوع والرصيد من الخادم.</Alert> : null}
      <h4 className="font-bold">المستلمات</h4>
      <ul id="st_rc">{st.receipts.length ? st.receipts.map((r) => (
        <li key={r.id} className={LINE + ' border-b border-line py-1 last:border-0'}><span className="num">{dt(r.t)} · {r.no} · {g(r.w_total)}غ</span><b className="num">{f(r.value_iqd)}</b></li>
      )) : <li className="text-muted">—</li>}</ul>
      <h4 className="font-bold">الدفعات</h4>
      <ul id="st_pay">{st.payments.length ? st.payments.map((p) => (
        <li key={p.id} className={LINE + ' border-b border-line py-1 last:border-0'}>
          <span className="num">{dt(p.t)} · {p.note || 'دفعة'}{p.pending ? <span className={TAG + ' ms-1 border-warn text-warn'}>بانتظار المزامنة</span> : null}</span><b className="num">{f(p.amount)}</b>
        </li>
      )) : <li className="text-muted">—</li>}</ul>
      {write ? (
        <div className="no-print flex flex-col gap-1.5">
          <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
            <div><label htmlFor="sp_amt" className={LBL}>تسجيل دفعة ({curOf(s)}، عدد صحيح)</label><input id="sp_amt" inputMode="numeric" value={amt} onChange={(e) => { setAmt(e.target.value); setErr(''); }} className={IN + ' num'} /></div>
            <div><label htmlFor="sp_nt" className={LBL}>ملاحظة</label><input id="sp_nt" value={nt} onChange={(e) => { setNt(e.target.value); setErr(''); }} className={IN} /></div>
            <Button write tone="primary" onClick={pay} aria-describedby={err ? 'sp_perr' : undefined} className="min-h-[46px]">تسجيل</Button>
          </div>
          {err ? <p id="sp_perr" role="alert" className="text-[13px] text-bad">{err}</p> : null}
          <p className="text-[13px] text-muted">الدفعة غير المرسلة تظهر «بانتظار المزامنة»، والرصيد رصيد الخادم حتى القراءة التالية.</p>
        </div>
      ) : null}
      <div className="no-print flex gap-2"><Button onClick={() => print()}>طباعة</Button><Button onClick={onClose}>إغلاق</Button></div>
    </section>
  );
}

export function Suppliers() {
  const s = useStored(), role = s.auth?.user.role;
  const { loading, read, after } = useOps();
  const [spOpen, setSpOpen] = useState(false), [poOpen, setPoOpen] = useState(false), [rv, setRv] = useState(''), [stm, setStm] = useState('');
  const [sn, setSn] = useState(''), [sp, setSp] = useState(''), [so, setSo] = useState(''), [sErr, setSErr] = useState(''), [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  if (!canReadOps(s)) return <AppShell section="inv"><h1 className="text-screen font-extrabold">الموردون والمشتريات</h1><Alert>الموردون والمشتريات للمالك والمحاسب.</Alert></AppShell>;
  const v = suppliersOf(s), t = Number(s._t_ops) || 0, e = String(s._e_ops || ''), read0 = !!s.ops;
  const write = role === 'owner' && hasRead(s) && read0;
  const evs = (v.eval.suppliers as SupEval[]) || [], evOf = (id: string) => evs.find((x) => x.id === id);
  const done = (text: string) => { setNote({ tone: 'ok', text }); setPoOpen(false); setRv(''); after(); };
  const waPo = (p: Po, kind: 'po_order' | 'po_late') => { // P4-U.4: من واتساب صاحب المحل إلى المورد
    const sp = v.suppliers.find((x) => x.id === p.supplier_id);
    if (!sp) { setNote({ tone: 'bad', text: 'المورد غير موجود على هذا الجهاز' }); return; }
    const r = sendPartner(localStorage, s, kind, p, sp, poText(s, kind, p, sp));
    setNote({ tone: r.ok ? 'ok' : 'bad', text: r.message });
    if (r.ok) { changed(); after(); if (r.link) open(r.link, '_blank', 'noopener'); }
  };
  const saveSp = () => {
    try { saveSupplier(localStorage, s, sn, sp, so); changed(); setSn(''); setSp(''); setSo(''); setSpOpen(false); done('تم حفظ المورد'); }
    catch (x) { setSErr((x as Error).message); }
  };
  return (
    <AppShell section="inv">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex-1 text-screen font-extrabold">الموردون والمشتريات</h1>
        {write ? (
          <>
            <Button write aria-expanded={spOpen} aria-controls="sp_new" onClick={() => setSpOpen(!spOpen)} className="min-h-[44px]">+ مورد</Button>
            <Button write tone="primary" aria-expanded={poOpen} aria-controls="sp_po" onClick={() => setPoOpen(!poOpen)} className="min-h-[44px]">+ أمر شراء</Button>
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
        <Button onClick={() => void read()} className="min-h-[40px]">↻ تحديث</Button>
        <span>{loading ? 'جارٍ التحميل…' : t ? 'آخر تحديث ' + tm(t) : 'لم تُحمَّل البيانات بعد'}</span>
      </div>
      {e ? <Alert tone="bad">تعذّر التحميل: {e}</Alert> : null}
      {v.eval_error ? <Alert tone="warn">تعذّر حساب التقييم (القوائم سليمة)</Alert> : null}
      {!hasRead(s) ? <Alert tone="warn">لم تُقرأ بيانات المتجر على هذا الجهاز بعد: اتصل بالخادم مرة لتظهر المشتريات.</Alert> : null}
      {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}
      {write && spOpen ? (
        <section id="sp_new" aria-labelledby="sp_newt" className={CARD + ' flex flex-col gap-2'}>
          <h2 id="sp_newt" className="text-[18px] font-extrabold">مورد جديد</h2>
          <div className="grid gap-2 md:grid-cols-3">
            <div><label htmlFor="sp_n" className={LBL}>الاسم</label><input id="sp_n" value={sn} onChange={(x) => { setSn(x.target.value); setSErr(''); }} className={IN} /></div>
            <div><label htmlFor="sp_p" className={LBL}>هاتف</label><input id="sp_p" inputMode="tel" dir="ltr" value={sp} onChange={(x) => { setSp(x.target.value); setSErr(''); }} className={IN + ' num text-end'} /></div>
            <div><label htmlFor="sp_o" className={LBL}>ملاحظات</label><input id="sp_o" value={so} onChange={(x) => { setSo(x.target.value); setSErr(''); }} className={IN} /></div>
          </div>
          {sErr ? <p id="sp_err" role="alert" className="text-[13px] text-bad">{sErr}</p> : null}
          <Button write tone="primary" onClick={saveSp} aria-describedby={sErr ? 'sp_err' : undefined} className="self-start">حفظ</Button>
        </section>
      ) : null}
      {write && poOpen ? <NewPo onDone={done} onClose={() => setPoOpen(false)} /> : null}
      <section aria-labelledby="sp_pt" className={CARD + ' py-1.5'}>
        <h2 id="sp_pt" className="mt-1.5 text-[16px] font-extrabold">أوامر الشراء</h2>
        <ul>
          {v.pos.length ? v.pos.slice(0, 40).map((p) => {
            const open = p.status !== 'received';
            return (
              <li key={p.id} data-po={p.id} className="border-b border-line py-3 last:border-0">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="num">{p.no || 'بانتظار الترقيم'}</b><span>· {spName(v, p.supplier_id)}</span>
                  <span className={TAG + ' ' + (p.status === 'received' ? 'border-ok text-ok' : 'border-warn text-warn')}>{PO_ST[p.status] || p.status}</span>
                  {late(p) ? <span className={TAG + ' border-bad text-bad'}>متأخر</span> : null}
                  {p.pending ? <span className={TAG + ' border-warn text-warn'}>{p.pending === 'create' ? 'بانتظار المزامنة' : 'الاستلام بانتظار المزامنة'}</span> : null}
                </div>
                <p className="text-[13px] text-muted num">{p.lines.map((l) => `${l.origin} ع${l.k} ${g(l.w)}غ`).join(' · ')} · {p.currency}{p.currency !== 'IQD' ? ' @' + p.fx_rate : ''} · مستلم {g(got(v, p))}/{g(ordered(p))}غ · تسليم {p.due}</p>
                {write && open ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <Button write tone="primary" disabled={!!p.pending} aria-expanded={rv === p.id} aria-controls="sp_rv" onClick={() => setRv(rv === p.id ? '' : p.id)} className="min-h-[40px]">استلام بالوزن</Button>
                    {offered(s, 'po_order', p) ? <Button write onClick={() => waPo(p, 'po_order')} className="min-h-[40px]">إرسال الأمر عبر واتساب</Button> : null}
                    {offered(s, 'po_late', p) ? <Button write onClick={() => waPo(p, 'po_late')} className="min-h-[40px]">تذكير المورد عبر واتساب</Button> : null}
                  </div>
                ) : null}
                {write && rv === p.id && open ? <Receive key={p.id} po={p} onDone={done} onClose={() => setRv('')} /> : null}
              </li>
            );
          }) : <li className="py-3 text-muted">لا أوامر</li>}
        </ul>
      </section>
      <section aria-labelledby="sp_st0" className={CARD + ' py-1.5'}>
        <h2 id="sp_st0" className="mt-1.5 text-[16px] font-extrabold">الموردون وكشف الحساب ({v.suppliers.length})</h2>
        <ul>
          {v.suppliers.length ? v.suppliers.map((x) => {
            const ev = evOf(x.id);
            return (
              <li key={x.id} data-sp={x.id} className="border-b border-line py-3 last:border-0">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="flex-1">{x.name}</b>
                  {x.phone ? <span className={TAG + ' border-line text-muted num'}>{x.phone}</span> : null}
                  {x.active ? null : <span className={TAG + ' border-bad text-bad'}>معطَّل</span>}
                  {x.pending ? <span className={TAG + ' border-warn text-warn'}>بانتظار المزامنة</span> : null}
                  <Button aria-expanded={stm === x.id} aria-controls="sp_st" onClick={() => setStm(stm === x.id ? '' : x.id)} className="min-h-[40px]">كشف حساب</Button>
                </div>
                <p className="text-[13px] text-muted num">{ev ? <>المستحق {money(s, ev.payable)} · المدفوع {money(s, ev.paid)} · الرصيد <b className={ev.balance > 0 ? 'text-warn' : 'text-ok'}>{money(s, ev.balance)}</b></> : 'المجاميع بعد القراءة التالية'}</p>
                {stm === x.id ? <Statement id={x.id} write={write} onDone={done} onClose={() => setStm('')} /> : null}
              </li>
            );
          }) : <li className="py-3 text-muted">لا موردين بعد</li>}
        </ul>
        <p className="pb-2 text-[13px] text-muted">المستحق = قيمة البضاعة المستلمة بالدينار. الشحن والرسوم تدخل في تكلفة القطعة ولا تُحسب ديناً على المورد.</p>
      </section>
      <section aria-labelledby="sp_et" className={CARD + ' min-w-0'}>
        <h2 id="sp_et" className="mb-1 text-[16px] font-extrabold">تقييم الموردين (الأقل تكلفة فعلية أولاً)</h2>
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0 text-[14px]">
            <caption className="sr-only">تقييم الموردين</caption>
            <thead><tr className="text-muted">{['المورد', 'نقص الوزن', 'بلا وسم', 'متوسط أيام التوريد', 'تأخر', 'فرق السعر عن السوق', 'التكلفة الفعلية/غ', 'تنبيه'].map((h) => <th key={h} scope="col" className={TD + ' text-start font-bold'}>{h}</th>)}</tr></thead>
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
              }) : <tr><td colSpan={8} className={TD + ' text-muted'}>لا تقييم بعد</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[13px] text-muted">التكلفة الفعلية للغرام = (قيمة + شحن/رسوم) ÷ الغرامات المستلمة، مع احتساب نسبة النقص. هذا ما يجعل مورداً «رخيصاً» أغلى فعلياً.</p>
      </section>
    </AppShell>
  );
}
