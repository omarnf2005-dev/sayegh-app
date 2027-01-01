// P3-U.4 (docs/migration-plan.md «P3-U: PR plan»): الدفع في صفحة الاشتراك. مبلغ الخادم (/payments/quote) ثم طلب الدفع، ثم طريقة الاستلام
// وزر «نسخ»، ثم إثبات الدفع (طريقة الدفع ورقم العملية ووقت الدفع والمبلغ والإيصال) وخانة الإقرار بسياسة الاسترداد، يعلّمها المالك
// بنفسه ولا تُعلَّم مسبقاً أبداً (شرط المنسّق)، ولا يُرسل الطلب قبلها. ثم حالة الطلب. والطلبات والإيصالات والاسترداد في Orders.
// والخادم هو الحكم: كل رفض برسالته، وما يُفحص قبل الطلب برسائل submitProof نفسها.
import { useEffect, useState, type FormEvent } from 'react';
import { uid } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { api, msg } from './session.ts';
import { IQD as DINAR } from './currency.ts';
import { bgdt } from './subbar.ts';
import { IQD, KIND, ORDER, PERIOD, REFUND_REASON, REFUND_STATUS, proofProblem, type Method, type Order, type Refund } from './subscription.ts';
import { t } from '../i18n/t.ts';

const BOX = 'flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4';
type Note = { bad: boolean; text: string } | null;
export type PayReq = { kind: 'subscribe' | 'renew' | 'upgrade'; plan_id: string; plan: string; period: string };
type Quote = { kind: string; amount_iqd: number; period: string; new_period_end: number | null; plan: { name: string }; list_price_iqd?: number; discount_iqd?: number; coupon?: { code: string } };

const readData = (f: File): Promise<string> => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(f); });
/** وقت الجهاز المحلي للحقل datetime-local (YYYY-MM-DDTHH:mm). */
const localNow = (): string => { const d = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4); return d.toISOString().slice(0, 16); };

function Methods({ onNote }: { onNote: (n: Note) => void }) {
  const [list, setList] = useState<Method[] | null>(null), [err, setErr] = useState('');
  useEffect(() => { void (async () => { try { setList(((await api('GET', '/payments/methods')).body.methods || []) as Method[]); } catch (e) { setErr(msg(e)); } })(); }, []);
  const copy = async (tv: string) => { try { await navigator.clipboard.writeText(tv); onNote({ bad: false, text: t('subpay.1') }); } catch { onNote({ bad: true, text: t('subpay.2') }); } };
  if (err) return <p className="text-muted">{err}</p>;
  if (!list) return <p className="text-muted">{t('common.loading')}</p>;
  return (
    <ul id="sb_methods" aria-label={t('subpay.3')} className="flex flex-col gap-2">
      {list.map((m) => (
        <li key={m.id} className="flex flex-col gap-1 rounded-ctl border border-line p-3">
          <b>{m.label} <span className="text-[13px] text-muted">({m.kind_label})</span></b>
          {m.account_holder ? <span className="text-[13px]">{t('subpay.4')} {m.account_holder}</span> : null}
          {m.account_ref ? <span className="flex flex-wrap items-center gap-2"><code dir="ltr" className="num">{m.account_ref}</code><Button type="button" onClick={() => void copy(m.account_ref!)}>{t('subpay.5')}</Button></span> : null}
          {m.instructions ? <span className="whitespace-pre-wrap text-[13px] text-muted">{m.instructions}</span> : null}
        </li>
      ))}
    </ul>
  );
}

/** إثبات الدفع لطلب قائم بانتظار الدفع. */
export function Proof({ order, onDone }: { order: Order; onDone: (o: Order) => void }) {
  const [methods, setMethods] = useState<Method[]>([]), [method, setMethod] = useState(''), [ref, setRef] = useState(''), [paid, setPaid] = useState(localNow());
  const [amount, setAmount] = useState(String(order.amount_iqd)), [file, setFile] = useState<File | null>(null), [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false), [note, setNote] = useState<Note>(null);
  useEffect(() => { void (async () => { try { setMethods(((await api('GET', '/payments/methods')).body.methods || []) as Method[]); } catch { /* الخادم يرفض برسالته */ } })(); }, []);
  async function send(e: FormEvent) {
    e.preventDefault(); setNote(null);
    const p = proofProblem({ ack, method, ref, amount, file: file ? { size: file.size, type: file.type } : null });
    if (p) { setNote({ bad: true, text: p }); return; }
    const at = new Date(paid).getTime();
    if (!Number.isSafeInteger(at)) { setNote({ bad: true, text: t('subpay.6') }); return; }
    setBusy(true);
    try {
      const body = { order_id: order.id, method_id: method, reference_no: ref.trim().toUpperCase(), paid_at: at, amount: +amount, proof: { data: await readData(file!) }, ack_refund_policy: ack };
      onDone((await api('POST', '/payments/orders/submit', body)).body.order as Order);
    } catch (x) { setNote({ bad: true, text: msg(x) }); } finally { setBusy(false); }
  }
  return (
    <form id="sb_proof" noValidate onSubmit={send} aria-labelledby="sb_proof_t" className="flex flex-col gap-3 rounded-ctl border border-line p-3">
      <h3 id="sb_proof_t" className="font-bold">{t('subpay.7')} {KIND[order.kind] ?? order.kind} {order.plan_name} · {IQD(order.amount_iqd)}</h3>
      {note ? <Alert tone={note.bad ? 'bad' : 'ok'}>{note.text}</Alert> : null}
      <div className="flex flex-col gap-1">
        <label htmlFor="pf_m" className="text-[13px] text-muted">{t('subpay.8')}</label>
        <select id="pf_m" value={method} onChange={(e) => setMethod(e.target.value)} className="min-h-[46px] rounded-ctl border border-line bg-bg px-3">
          <option value="">{t('subpay.9')}</option>{methods.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        <Field id="pf_ref" label={t('subpay.10')} dir="ltr" value={ref} onChange={(e) => setRef(e.target.value)} />
        <Field id="pf_at" label={t('subpay.11')} type="datetime-local" value={paid} onChange={(e) => setPaid(e.target.value)} />
        <Field id="pf_amt" label={t('subpay.12') + DINAR + ')'} inputMode="numeric" className="num" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="pf_file" className="text-[13px] text-muted">{t('subpay.13')}</label>
        <input id="pf_file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
      </div>
      <label className="flex min-h-[44px] items-center gap-2">
        <input id="pf_ack" type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="size-5" />
        <span>{t('subpay.14')}</span>
      </label>
      <Button type="submit" tone="primary" className="self-start" disabled={busy}>{t('subpay.15')}</Button>
    </form>
  );
}

/** الدفع لباقة ومدة: مبلغ الخادم، ثم طلب الدفع، ثم طرق الاستلام والإثبات. */
export function Pay({ req, onClose, onChanged }: { req: PayReq; onClose: () => void; onChanged: () => void }) {
  const [q, setQ] = useState<Quote | null>(null), [order, setOrder] = useState<Order | null>(null), [note, setNote] = useState<Note>(null), [busy, setBusy] = useState(false);
  const [key, setKey] = useState(uid);
  // C.3: الكوبون اختياري للاشتراك الجديد (الترقية لا تقبله، والخادم الحكم): «تطبيق» يعيد المبلغ من الخادم بالرمز، والرفض تحت الحقل
  // والمبلغ بلا خصم يبقى، و«إزالة» تعيده بلا رمز. والرمز المطبَّق يُرسل مع الطلب، فالطلب بمبلغ العرض نفسه.
  const [code, setCode] = useState(''), [applied, setApplied] = useState(''), [codeErr, setCodeErr] = useState(''), [checking, setChecking] = useState(false);
  const quoteUrl = (c: string) => '/payments/quote?kind=' + req.kind + '&plan_id=' + encodeURIComponent(req.plan_id) + '&period=' + req.period + (c ? '&coupon=' + encodeURIComponent(c) : '');
  useEffect(() => {
    setQ(null); setOrder(null); setNote(null); setApplied(''); setCodeErr('');
    void (async () => {
      try { setQ((await api('GET', quoteUrl(''))).body as unknown as Quote); }
      catch (e) { setNote({ bad: true, text: msg(e) }); }
    })();
  }, [req.kind, req.plan_id, req.period]);
  async function apply(c: string) {
    setChecking(true); setCodeErr('');
    try { setQ((await api('GET', quoteUrl(c))).body as unknown as Quote); setApplied(c); setKey(uid()); }
    catch (e) { setCodeErr(msg(e)); } finally { setChecking(false); }
  }
  async function create() {
    setBusy(true); setNote(null);
    try { setOrder((await api('POST', '/payments/orders', { kind: req.kind, plan_id: req.plan_id, period: req.period, idempotency_key: key, ...(applied ? { coupon: applied } : {}) })).body.order as Order); onChanged(); }
    catch (e) { setNote({ bad: true, text: msg(e) }); } finally { setBusy(false); }
  }
  return (
    <section id="sb_pay" aria-labelledby="sb_pay_t" className={BOX}>
      <h2 id="sb_pay_t" className="text-title font-bold">{t('subpay.16')} {KIND[req.kind]} {req.plan} ({PERIOD[req.period] ?? req.period})</h2>
      {note ? <Alert tone={note.bad ? 'bad' : 'ok'}>{note.text}</Alert> : null}
      {q && !order ? (
        <div className="flex flex-col gap-2">
          {q.discount_iqd && q.coupon ? (
            <div id="sb_discount" className="flex flex-col gap-0.5">
              <span>{t('subpay.53')} <span className="num">{IQD(q.list_price_iqd ?? 0)}</span></span>
              <span>{t('subpay.54', { code: q.coupon.code })} <span className="num">−{IQD(q.discount_iqd ?? 0)}</span></span>
            </div>
          ) : null}
          <p id="sb_amount">{q.discount_iqd ? t('subpay.55') : t('subpay.17')} <b className="num">{IQD(q.amount_iqd)}</b>{q.new_period_end ? t('subpay.18') + ' ' + bgdt(q.new_period_end) : ''}.</p>
          {req.kind !== 'upgrade' ? (
            <form id="sb_coupon_f" noValidate className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (code.trim()) void apply(code.trim()); }}>
              <div className="min-w-[200px] flex-1"><Field id="sb_coupon" label={t('subpay.50')} dir="ltr" autoCapitalize="characters" autoComplete="off" value={code} error={codeErr} disabled={!!applied} onChange={(e) => setCode(e.target.value)} /></div>
              {applied
                ? <Button type="button" onClick={() => { setApplied(''); setCode(''); setKey(uid()); void apply(''); }}>{t('subpay.52')}</Button>
                : <Button type="submit" disabled={checking || !code.trim()}>{t('subpay.51')}</Button>}
            </form>
          ) : null}
          <div className="flex flex-wrap gap-2"><Button type="button" tone="primary" disabled={busy} onClick={() => void create()}>{t('subpay.19')}</Button><Button type="button" onClick={onClose}>{t('common.close')}</Button></div>
        </div>
      ) : null}
      {order && order.status === 'pending' ? (
        <>
          <p id="sb_order">{t('subpay.20')} {bgdt(order.expires_at)}{t('subpay.21')} {IQD(order.amount_iqd)} {t('subpay.22')}</p>
          <Methods onNote={setNote} />
          <Proof order={order} onDone={(o) => { setOrder(o); onChanged(); }} />
        </>
      ) : null}
      {order && order.status !== 'pending' ? (
        <div className="flex flex-col gap-2">
          <p id="sb_sent" role="status">{t('subpay.23')} {ORDER[order.status] ?? order.status}{t('subpay.24')}</p>
          <Button type="button" className="self-start" onClick={onClose}>{t('common.close')}</Button>
        </div>
      ) : null}
    </section>
  );
}

type Receipt = { no: string; issued_at: number; amount_iqd: number; store_name?: string; plan_name?: string; period?: string; kind?: string; method?: string; reference_no?: string | null; period_start?: number; period_end?: number; list_price_iqd?: number; discount_iqd?: number; coupon_code?: string };
const REASONS = Object.keys(REFUND_REASON);

/** الطلبات بحالتها، وإكمال الدفع وإلغاء الطلب، والإيصال، وطلب الاسترداد للمعتمدة وحدها، وطلبات الاسترداد. */
export function Orders({ rev, onChanged }: { rev: number; onChanged: () => void }) {
  const [orders, setOrders] = useState<Order[] | null>(null), [refunds, setRefunds] = useState<Refund[]>([]), [err, setErr] = useState('');
  const [open, setOpen] = useState<{ id: string; what: 'proof' | 'receipt' | 'refund' } | null>(null), [rc, setRc] = useState<Receipt | null>(null);
  const [reason, setReason] = useState(''), [details, setDetails] = useState(''), [note, setNote] = useState<Note>(null), [busy, setBusy] = useState(false);
  async function read() {
    try {
      setOrders(((await api('GET', '/payments/orders')).body.orders || []) as Order[]);
      setRefunds(((await api('GET', '/refunds')).body.refunds || []) as Refund[]); setErr('');
    } catch (e) { setErr(msg(e)); }
  }
  useEffect(() => { void read(); }, [rev]);
  const done = async (text: string) => { setNote({ bad: false, text }); setOpen(null); await read(); onChanged(); };
  async function cancel(o: Order) {
    if (!confirm(t('subpay.25'))) return;
    setBusy(true); try { await api('POST', '/payments/orders/cancel', { id: o.id }); await done(t('subpay.26')); } catch (e) { setNote({ bad: true, text: msg(e) }); } finally { setBusy(false); }
  }
  async function receipt(o: Order) {
    setNote(null); setRc(null); setOpen({ id: o.id, what: 'receipt' });
    try { setRc((await api('GET', '/payments/receipt?no=' + encodeURIComponent(String(o.receipt_no)))).body.receipt as Receipt); } catch (e) { setNote({ bad: true, text: msg(e) }); }
  }
  async function refund(e: FormEvent, o: Order) {
    e.preventDefault(); setNote(null);
    if (!REASONS.includes(reason)) { setNote({ bad: true, text: t('subpay.27') }); return; }
    if (details.trim().length < 5 || details.trim().length > 1000) { setNote({ bad: true, text: t('subpay.28') }); return; }
    setBusy(true);
    try { await api('POST', '/refunds', { order_id: o.id, reason, details: details.trim() }); setReason(''); setDetails(''); await done(t('subpay.29')); }
    catch (x) { setNote({ bad: true, text: msg(x) }); } finally { setBusy(false); }
  }
  const refundOf = (o: Order) => refunds.find((r) => r.order_id === o.id && r.status !== 'rejected');
  return (
    <section id="sb_orders" aria-labelledby="sb_orders_t" className={BOX}>
      <h2 id="sb_orders_t" className="text-title font-bold">{t('subpay.30')}</h2>
      {note ? <Alert tone={note.bad ? 'bad' : 'ok'}>{note.text}</Alert> : null}
      {err ? <p className="text-muted">{err}</p> : orders === null ? <p className="text-muted">{t('common.loading')}</p> : !orders.length ? <p className="text-muted">{t('subpay.31')}</p> : (
        <ul className="flex flex-col">
          {orders.map((o) => {
            const rf = refundOf(o);
            return (
              <li key={o.id} aria-label={t('subpay.32') + ' ' + bgdt(o.created_at)} className="flex flex-col gap-2 border-b border-line py-2.5 last:border-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span><b>{KIND[o.kind] ?? o.kind} {o.plan_name}</b> ({PERIOD[o.period] ?? o.period}) · <span className="num">{IQD(o.amount_iqd)}</span> · {bgdt(o.created_at)}</span>
                  <span className="rounded-full border border-line px-2 text-[12px]">{ORDER[o.status] ?? o.status}</span>
                </div>
                {o.status === 'rejected' && o.decision_reason ? <p className="text-[13px] text-bad">{t('subpay.33')} {o.decision_reason}</p> : null}
                {rf ? <p className="text-[13px]">{t('subpay.34')} {REFUND_REASON[rf.reason] ?? rf.reason} · {REFUND_STATUS[rf.status] ?? rf.status}{rf.decision_reason ? ' · ' + rf.decision_reason : ''}</p> : null}
                <div className="flex flex-wrap gap-2">
                  {o.status === 'pending' ? <><Button type="button" disabled={busy} onClick={() => setOpen({ id: o.id, what: 'proof' })}>{t('subpay.35')}</Button><Button type="button" tone="danger" disabled={busy} onClick={() => void cancel(o)}>{t('subpay.36')}</Button></> : null}
                  {o.status === 'approved' && o.receipt_no ? <Button type="button" onClick={() => void receipt(o)}>{t('subpay.37')}</Button> : null}
                  {o.status === 'approved' && !rf ? <Button type="button" onClick={() => { setOpen({ id: o.id, what: 'refund' }); setNote(null); }}>{t('subpay.38')}</Button> : null}
                </div>
                {open?.id === o.id && open.what === 'proof' ? <Proof order={o} onDone={() => void done(t('subpay.39'))} /> : null}
                {open?.id === o.id && open.what === 'receipt' && rc ? (
                  <article id="sb_receipt" aria-label={t('subpay.40') + ' ' + rc.no} className="flex flex-col gap-1 rounded-ctl border border-line p-3">
                    <b>{t('subpay.41')} <span className="num">{rc.no}</span></b>
                    <span>{rc.store_name} · {rc.plan_name} ({PERIOD[String(rc.period)] ?? rc.period}) · {KIND[String(rc.kind)] ?? rc.kind}</span>
                    {rc.discount_iqd && rc.coupon_code ? <span id="sb_rc_price">{t('subpay.53')} <span className="num">{IQD(rc.list_price_iqd ?? 0)}</span> · {t('subpay.54', { code: rc.coupon_code })} <span className="num">−{IQD(rc.discount_iqd ?? 0)}</span></span> : null}
                    <span>{rc.discount_iqd ? t('subpay.56') : t('subpay.17')} <b className="num">{IQD(rc.amount_iqd)}</b> {t('subpay.42')} {bgdt(rc.issued_at)}</span>
                    {rc.period_start && rc.period_end ? <span>{t('subpay.43')} {bgdt(rc.period_start)} {t('subpay.44')} {bgdt(rc.period_end)}</span> : null}
                    {rc.reference_no ? <span>{t('subpay.45')} <code dir="ltr">{rc.reference_no}</code></span> : null}
                    <Button type="button" className="self-start" onClick={() => print()}>{t('subpay.46')}</Button>
                  </article>
                ) : null}
                {open?.id === o.id && open.what === 'refund' ? (
                  <form id="sb_refund" noValidate onSubmit={(e) => void refund(e, o)} className="flex flex-col gap-2 rounded-ctl border border-line p-3">
                    <label htmlFor="rf_r" className="text-[13px] text-muted">{t('subpay.47')}</label>
                    <select id="rf_r" value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-[46px] rounded-ctl border border-line bg-bg px-3">
                      <option value="">{t('subpay.9')}</option>{REASONS.map((r) => <option key={r} value={r}>{REFUND_REASON[r]}</option>)}
                    </select>
                    <label htmlFor="rf_d" className="text-[13px] text-muted">{t('subpay.48')}</label>
                    <textarea id="rf_d" rows={3} value={details} onChange={(e) => setDetails(e.target.value)} className="rounded-ctl border border-line bg-bg p-3" />
                    <Button type="submit" className="self-start" disabled={busy}>{t('subpay.49')}</Button>
                  </form>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
