// P3-U.4 (docs/migration-plan.md «P3-U: PR plan»): معالج إلغاء الاشتراك. لنهاية الفترة المدفوعة وحدها (د1، موافقة المالك الصريحة
// 2026-12-25)، بلا خيار «الآن»، ولا إلغاء في السماح (د2): الزر من capabilities() وحدها، والممنوع معطّل برسالة الخادم. العواقب، ثم
// سياسة الاسترداد من /legal/current (قيمها من الإعدادات في الخادم)، ثم السبب، ثم اسم المتجر مكتوباً حرفاً بحرف (شرط المنسّق)، ثم
// التأكيد. و«التراجع عن الإلغاء» ما دامت الفترة قائمة.
import { useState, type FormEvent } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { api, msg } from './session.ts';
import { bgdt } from './subbar.ts';
import { nameMatches, reasonOk, type View } from './subscription.ts';

export function Cancel({ v, storeName, onView }: { v: View; storeName: string; onView: (v: View) => void }) {
  const [open, setOpen] = useState(false), [policy, setPolicy] = useState<string | null>(null), [reason, setReason] = useState(''), [note2, setNote2] = useState('');
  const [typed, setTyped] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const cap = v.capabilities.cancel, undo = v.capabilities.undo_cancel, sub = v.subscription;
  async function start() {
    setOpen(true); setErr(''); setPolicy(null);
    try { setPolicy(String((await api('GET', '/legal/current?kind=refund')).body.text || '')); } catch (e) { setPolicy(''); setErr(msg(e)); }
  }
  async function send(e: FormEvent) {
    e.preventDefault(); setErr('');
    if (!reasonOk(reason)) { setErr('السبب إلزامي (3 أحرف على الأقل)'); return; }
    if (!nameMatches(typed, storeName)) { setErr('اكتب اسم المتجر كما هو للتأكيد'); return; }
    setBusy(true);
    try { onView((await api('POST', '/subscription/cancel', { reason: reason.trim(), note: note2.trim() })).body as unknown as View); setOpen(false); setTyped(''); setReason(''); setNote2(''); }
    catch (x) { setErr(msg(x)); } finally { setBusy(false); }
  }
  async function undoIt() {
    setBusy(true); setErr('');
    try { onView((await api('POST', '/subscription/cancel/undo')).body as unknown as View); } catch (x) { setErr(msg(x)); } finally { setBusy(false); }
  }
  return (
    <section id="sb_cancel" aria-labelledby="sb_cancel_t" className="flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4">
      <h2 id="sb_cancel_t" className="text-title font-bold">إلغاء الاشتراك</h2>
      {err ? <Alert tone="bad">{err}</Alert> : null}
      {v.cancel ? (
        <div className="flex flex-col gap-2">
          <p id="sb_cancelled">طلبت الإلغاء{v.cancel.requested_at ? ' ' + bgdt(v.cancel.requested_at) : ''}، ويبقى الاشتراك فعّالاً حتى {bgdt(Number(sub.period_end))}.</p>
          <Button type="button" className="self-start" disabled={busy || !undo?.ok} onClick={() => void undoIt()}>التراجع عن الإلغاء</Button>
          {undo && !undo.ok ? <p className="text-[13px] text-muted">{undo.message}</p> : null}
        </div>
      ) : !open ? (
        <div className="flex flex-col gap-2">
          <Button type="button" tone="danger" className="self-start" disabled={!cap?.ok} onClick={() => void start()}>إلغاء الاشتراك</Button>
          {cap && !cap.ok ? <p id="sb_cancel_no" className="text-[13px] text-muted">{cap.message}</p> : null}
        </div>
      ) : (
        <form id="sb_wizard" noValidate onSubmit={send} className="flex flex-col gap-3">
          <p id="sb_conseq">يبقى الاشتراك فعّالاً حتى نهاية الفترة المدفوعة في {bgdt(Number(sub.period_end))}، ثم يصير المتجر للقراءة فقط. بياناتك لا تُحذف، ويمكنك تصديرها في أي وقت، والتراجع عن الإلغاء قبل نهاية الفترة.</p>
          <div className="flex flex-col gap-1">
            <b>سياسة الاسترداد</b>
            {policy === null ? <p className="text-muted">جارٍ التحميل…</p> : <div id="sb_policy" className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-ctl border border-line p-3 text-[14px]">{policy}</div>}
          </div>
          <Field id="cn_r" label="سبب الإلغاء" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Field id="cn_n" label="ملاحظة (اختياري)" value={note2} onChange={(e) => setNote2(e.target.value)} />
          <Field id="cn_name" label={'اكتب اسم المتجر للتأكيد: ' + storeName} autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" tone="danger" disabled={busy || !nameMatches(typed, storeName) || !reasonOk(reason)}>تأكيد الإلغاء</Button>
            <Button type="button" onClick={() => { setOpen(false); setTyped(''); }}>تراجع</Button>
          </div>
        </form>
      )}
    </section>
  );
}
