// M3.8.3: مراجعة طلب الدفع كـ payOpen في public/admin.html، في نافذة تملأ الشاشة على الهاتف (التصميم المعتمد: واحداً واحداً):
// الحالة والمطلوب والمُدّعى (بلون المخالفة) وحالة المحل الآن، وأعلام المراجعة، والطريقة والمرجع والتواريخ والإيصال، والإيصال المرفق من الخادم
// بالرمز (صورة للصور الثلاث، ورابط PDF يُبنى بنوع application/pdf، وغيرهما «نوع ملف غير مدعوم» بلا رابط، proofKind؛ ورابط blob يُلغى
// عند الإغلاق أو الانتقال، القرار 8)، ثم القرار لما ينتظر المراجعة:
// «قبول وتفعيل» بتأكيد القديمة، و«رفض مع سبب» بسبب إلزامي قبل الطلب (decideBody، والخادم يشترط 3 أحرف)، و«التالي» إلى ما بعده بانتظار
// المراجعة في القائمة (nextOf). وبعد القرار رسالته، وتُقرأ التفاصيل والقائمة من جديد.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { FLG, KL, PL, PS } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { decideBody } from './bodies.ts';
import { dt, money } from './subs.ts';
import { claimedDiffers, nextOf, PCOL, proofKind, UNSUPPORTED } from './pay.ts';
import { StatusTag, Tag, useLoad } from './parts.tsx';
import { t } from '../i18n/ar-admin.ts';

export type OrderRow = {
  id: string; store_name: string; kind: string; plan_name?: string; period: string; amount_iqd: number; status: string; created_at: number;
  list_price_iqd?: number; discount_iqd?: number; coupon_code?: string; // C.2: the coupon, when the order has one
  decision_reason?: string | null; receipt_no?: string | null; method: string | null; reference_no: string | null; paid_at: number | null; amount_claimed: number | null; flags: string[];
};
type Detail = {
  order: OrderRow; submission: { proof_mime: string } | null; expected: { amount_iqd: number };
  store: { status: string }; other_orders: { id: string; kind: string; status: string; amount_iqd: number }[];
};
type Proof = { url: string; image: boolean } | { error: string } | null;

const Stat = ({ children, k }: { children: React.ReactNode; k: string }) => (
  <div className="rounded-[14px] border border-line bg-bg px-3 py-2.5">{children}<span className="block text-[13px] text-muted">{k}</span></div>
);

/** الإيصال المرفق من الخادم، ورابطه يُلغى حين تُغلق النافذة أو يُفتح طلب آخر. */
function useProof(id: string, has: boolean): Proof {
  const [p, setP] = useState<Proof>(null);
  useEffect(() => {
    if (!has) return;
    let live = true, url = '';
    setP(null);
    adminApi.file('/payments/' + encodeURIComponent(id) + '/proof', t('adm_paypanel.1')).then(
      (b) => {
        if (!live) return;
        const kind = proofKind(b.type);
        if (!kind) { setP({ error: UNSUPPORTED }); return; }
        url = URL.createObjectURL(kind === 'pdf' ? new Blob([b], { type: 'application/pdf' }) : b);
        setP({ url, image: kind === 'image' });
      },
      (e) => { if (live) setP({ error: e instanceof Error ? e.message : t('adm_paypanel.1') }); },
    );
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [id, has]);
  return p;
}

export function PayPanel({ id, order, rows, onOpen, onClose, onChanged }: { id: string; order: readonly string[]; rows: ReadonlyArray<{ id: string; status: string }>; onOpen: (id: string) => void; onClose: () => void; onChanged: () => void }) {
  const { data: d, error, reload } = useLoad(async () => (await adminApi.call('GET', '/payments/' + encodeURIComponent(id))).body as unknown as Detail, [id]);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null), [busy, setBusy] = useState(false);
  const [note, setNote] = useState(''), [reason, setReason] = useState('');
  const close = useRef<HTMLButtonElement>(null);
  const proof = useProof(id, !!d?.submission);
  useEffect(() => { setMsg(null); setNote(''); setReason(''); close.current?.focus(); }, [id]);
  useLayoutEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  const decide = async (act: 'approve' | 'reject') => {
    const b = decideBody(act, note, reason);
    if (b.error !== undefined) { setMsg({ tone: 'bad', text: b.error }); return; }
    if (act === 'approve' && !confirm(t('adm_paypanel.2'))) return;
    setBusy(true); setMsg(null);
    try {
      const r = await adminApi.call('POST', '/payments/' + encodeURIComponent(id) + '/' + act, b.body);
      setMsg({ tone: 'ok', text: act === 'approve' ? t('adm_paypanel.3') + ' ' + String(r.body.receipt_no) : t('adm_paypanel.4') }); reload(); onChanged();
    } catch (x) { setMsg({ tone: 'bad', text: x instanceof Error ? x.message : t('common.error') }); }
    setBusy(false);
  };
  const next = nextOf(order, rows, id), o = d && d.order.id === id ? d.order : null, open = o?.status === 'submitted';
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="pp_t" className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/50 md:px-2.5 md:py-6">
      <div className="flex min-h-full w-full max-w-[860px] flex-col gap-3 border-line bg-card p-4 md:min-h-0 md:rounded-[16px] md:border">
        <div className="flex items-center justify-between gap-2">
          <h2 id="pp_t" className="text-[20px] font-extrabold">{o ? (KL[o.kind] || o.kind) + ' — ' + o.store_name : t('adm_paypanel.5')}</h2>
          <Button ref={close} onClick={onClose}>{t('common.close')}</Button>
        </div>
        {error ? <Alert tone="bad">{error}</Alert> : null}
        {!o && !error ? <p>{t('common.loading')}</p> : null}
        {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
        {o && d ? (
          <>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <Stat k={(o.plan_name || '') + ' · ' + (PL[o.period] || o.period)}><Tag tone={PCOL[o.status] || ''}>{PS[o.status] || o.status}</Tag></Stat>
              <Stat k={t('adm_paypanel.6')}><b className="num block text-[18px]">{money(d.expected.amount_iqd)}</b></Stat>
              <Stat k={t('adm_paypanel.7')}><b className={'num block text-[18px]' + (claimedDiffers(o) ? ' text-bad' : '')}>{o.amount_claimed == null ? '—' : money(o.amount_claimed)}</b></Stat>
              <Stat k={t('adm_paypanel.8')}><StatusTag status={d.store.status} /></Stat>
            </div>
            {o.discount_iqd ? <p id="pp_coupon" className="text-[14px]">{t('adm_coupons.45')} <b className="num">{money(o.list_price_iqd)}</b> · {t('adm_coupons.46')} <b dir="ltr">{o.coupon_code}</b> <b className="num">−{money(o.discount_iqd)}</b></p> : null}
            {o.flags.length ? <Alert tone="bad">{t('adm_paypanel.9')} {o.flags.map((g) => FLG[g] || g).join('، ')}</Alert> : null}
            <p className="text-[13px] text-muted">
              {t('adm_paypanel.10')} {o.method || '—'} {t('adm_paypanel.11')} <b dir="ltr">{o.reference_no || '—'}</b> {t('adm_paypanel.12')} <span className="num">{dt(o.paid_at)}</span> {t('adm_paypanel.13')} <span className="num">{dt(o.created_at)}</span>
              {o.receipt_no ? <> {t('adm_paypanel.14')} <b className="num">{o.receipt_no}</b></> : null}{o.decision_reason ? <> {t('adm_paypanel.15')} {o.decision_reason}</> : null}
            </p>
            {d.submission ? (
              <section aria-label={t('adm_paypanel.16')} className="flex flex-col gap-2 rounded-[14px] border border-line p-3.5">
                <h3 className="font-extrabold">{t('adm_paypanel.16')}</h3>
                {!proof ? <p className="text-[13px] text-muted">{t('common.loading')}</p> : 'error' in proof ? <Alert tone="bad">{proof.error}</Alert>
                  : proof.image ? <img src={proof.url} alt={t('adm_paypanel.17')} className="max-h-[420px] max-w-full rounded-[8px] border border-line" />
                  : <a className="font-bold text-gold-ink underline" href={proof.url} target="_blank" rel="noopener">{t('adm_paypanel.18')}</a>}
              </section>
            ) : <p className="text-[13px] text-muted">{t('adm_paypanel.19')}</p>}
            {open ? (
              <section aria-label={t('adm_paypanel.20')} className="flex flex-col gap-2.5 rounded-[14px] border border-line p-3.5">
                <h3 className="font-extrabold">{t('adm_paypanel.20')}</h3>
                <Field id="pnote" label={t('adm_paypanel.21')} value={note} onChange={(e) => setNote(e.target.value)} />
                <Field id="prej" label={t('adm_paypanel.22')} value={reason} onChange={(e) => setReason(e.target.value)} />
                <div className="flex flex-wrap gap-2">
                  <Button tone="primary" disabled={busy} onClick={() => decide('approve')}>{t('adm_paypanel.23')}</Button>
                  <Button tone="danger" disabled={busy} onClick={() => decide('reject')}>{t('adm_paypanel.24')}</Button>
                </div>
              </section>
            ) : null}
            {d.other_orders.length ? <p className="text-[13px] text-muted">{t('adm_paypanel.25')} {d.other_orders.map((x) => (KL[x.kind] || x.kind) + ' ' + money(x.amount_iqd) + ' (' + (PS[x.status] || x.status) + ')').join(' · ')}</p> : null}
          </>
        ) : null}
        <div className="flex justify-end">
          <Button disabled={!next || busy} onClick={() => next && onOpen(next)}>{next ? t('adm_paypanel.26') : t('adm_paypanel.27')}</Button>
        </div>
      </div>
    </div>
  );
}
