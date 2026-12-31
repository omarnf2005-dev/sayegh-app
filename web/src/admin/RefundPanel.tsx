// M3.8.3: طلب الاسترداد كـ refundOpen في public/admin.html: السبب والدفعة والإيصال والتاريخ، وشرح المحل، وأعلامه (refundFlag)، ثم القرار للجديد:
// المبلغ (افتراضيه مبلغ الدفعة، وعدد صحيح قبل الطلب، والخادم يحدّه بمبلغها) والطريقة والمرجع وأثره على الاشتراك والسبب، و«اعتماد الاسترداد»
// و«رفض» (السبب إلزامي، refundBody). وللمقضيّ فيه سطر القرار. وبعد القرار رسالته، ويُقرأ الطلب والقائمة من جديد.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { RR } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { refundBody } from './bodies.ts';
import { dt, money } from './subs.ts';
import { refundFlag, RX, type RefundFlag } from './pay.ts';
import { useLoad } from './parts.tsx';
import { t } from '../i18n/ar-admin.ts';

type Refund = {
  id: string; store_name: string; reason: string; details: string; status: string; created_at: number; order_amount: number; receipt_no: string | null; flags: RefundFlag[];
  refund_amount: number | null; refund_method: string | null; refund_ref: string | null; decision_reason: string | null; decided_by: string | null;
};

export function RefundPanel({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { data: x, error, reload } = useLoad(async () => (await adminApi.call('GET', '/refunds/' + encodeURIComponent(id))).body.refund as Refund, [id]);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null), [busy, setBusy] = useState(false);
  const [f, setF] = useState({ amount: '', method: '', ref: '', action: RX[0]![0] }), [reason, setReason] = useState('');
  const seeded = useRef(false), close = useRef<HTMLButtonElement>(null);
  useEffect(() => { close.current?.focus(); }, []);
  useEffect(() => { if (x && !seeded.current) { seeded.current = true; setF((v) => ({ ...v, amount: String(x.order_amount) })); } }, [x]);
  useLayoutEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  const decide = async (decision: 'approve' | 'reject') => {
    const b = refundBody(decision, reason, f);
    if (b.error !== undefined) { setMsg({ tone: 'bad', text: b.error }); return; }
    setBusy(true); setMsg(null);
    try { await adminApi.call('POST', '/refunds/' + encodeURIComponent(id) + '/decide', b.body); setMsg({ tone: 'ok', text: decision === 'approve' ? t('adm_refundpanel.1') : t('adm_refundpanel.2') }); reload(); onChanged(); }
    catch (e) { setMsg({ tone: 'bad', text: e instanceof Error ? e.message : t('common.error') }); }
    setBusy(false);
  };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="rp_t" className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/50 px-2.5 py-6">
      <div className="flex w-full max-w-[860px] flex-col gap-3 rounded-[16px] border border-line bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 id="rp_t" className="text-[20px] font-extrabold">{x ? t('adm_refundpanel.3') + ' ' + x.store_name : t('adm_refundpanel.4')}</h2>
          <Button ref={close} onClick={onClose}>{t('common.close')}</Button>
        </div>
        {error ? <Alert tone="bad">{error}</Alert> : null}
        {!x && !error ? <p>{t('common.loading')}</p> : null}
        {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
        {x ? (
          <>
            <p className="text-[13px] text-muted">{t('adm_refundpanel.5')} <b>{RR[x.reason] || x.reason}</b> {t('adm_refundpanel.6')} <span className="num">{money(x.order_amount)}</span> {t('adm_refundpanel.7')} <span className="num">{x.receipt_no || ''}</span> · <span className="num">{dt(x.created_at)}</span></p>
            <p className="rounded-[14px] border border-line p-3.5">{x.details}</p>
            {x.flags.map((g, i) => <Alert key={i} tone="info">{refundFlag(g)}</Alert>)}
            {x.status === 'new' ? (
              <section aria-label={t('adm_refundpanel.8')} className="flex flex-col gap-2.5 rounded-[14px] border border-line p-3.5">
                <h3 className="font-extrabold">{t('adm_refundpanel.8')}</h3>
                <div className="grid gap-2.5 md:grid-cols-4">
                  <Field id="ra" label={t('adm_refundpanel.9') + ' ' + money(x.order_amount) + ')'} inputMode="numeric" value={f.amount} onChange={set('amount')} />
                  <Field id="rm" label={t('adm_refundpanel.10')} value={f.method} onChange={set('method')} />
                  <Field id="rr" label={t('adm_refundpanel.11')} value={f.ref} onChange={set('ref')} />
                  <label className="flex flex-col gap-1 text-[13px] text-muted">{t('adm_refundpanel.12')}
                    <select id="rx" className="min-h-[46px] rounded-ctl border border-line bg-bg px-3 text-ink" value={f.action} onChange={set('action')}>
                      {RX.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </label>
                </div>
                <Field id="rn" label={t('adm_refundpanel.13')} value={reason} onChange={(e) => setReason(e.target.value)} />
                <div className="flex flex-wrap gap-2">
                  <Button tone="primary" disabled={busy} onClick={() => decide('approve')}>{t('adm_refundpanel.14')}</Button>
                  <Button tone="danger" disabled={busy} onClick={() => decide('reject')}>{t('adm_refundpanel.15')}</Button>
                </div>
              </section>
            ) : (
              <p className="text-[13px] text-muted">{t('adm_refundpanel.16')} {x.status === 'approved' ? <>{t('adm_refundpanel.17')} <span className="num">{money(x.refund_amount)}</span> {t('adm_refundpanel.18')} {x.refund_method} ({x.refund_ref})</> : t('adm_refundpanel.19')} · {x.decision_reason || ''} · {x.decided_by || ''}</p>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
