// M3.8.4: الإعدادات في لوحة المنصة كـ settingsView وsaveSettings في public/admin.html: الحقول العددية (SF) وأيام التنبيه وباقة التجربة، للجميع
// قراءةً والتعديل للمالك وحده (والخادم الحكم). ولا نموذج قبل أن تُقرأ القيم من الخادم. والكسر يُرفض قبل الطلب إلا سعر الدولار (settingsBody).
// ومنذ P5-U.3 «أوزان درجة الصحة» (health_weights): الإشارات الست أعداداً صحيحة من 0 إلى 100 مجموعها 100، بحفظ وحدها، والفحص قبل الطلب كالخادم.
import { useEffect, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { can, type Admin } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { SF, settingsBody } from './bodies.ts';
import { settingsFormOf, type Settings as S } from './catalog.ts';
import { useLoad } from './parts.tsx';
import { SIGNALS, weightsForm, weightsOf, weightsProblem, weightsSum } from './analytics.ts';

type Read = { settings: S; plans: { code: string; name: string; internal?: boolean | number }[] };

export function Settings({ admin }: { admin: Admin }) {
  const { data: r, error, reload } = useLoad(async () => (await adminApi.call('GET', '/settings')).body as unknown as Read, []);
  const [form, setForm] = useState<ReturnType<typeof settingsFormOf> | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (r) setForm(settingsFormOf(r.settings)); }, [r]);
  const [wf, setWf] = useState<Record<string, string> | null>(null), [wmsg, setWmsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  useEffect(() => { if (r) setWf(weightsForm(r.settings.health_weights as Record<string, unknown>)); }, [r]);
  const ed = can(admin, 'owner');
  const saveW = async () => {
    if (!wf) return;
    const w = weightsOf(wf), p = weightsProblem(w);
    if (p) { setWmsg({ tone: 'bad', text: p }); return; }
    setBusy(true); setWmsg(null);
    try { await adminApi.call('POST', '/settings', { settings: { health_weights: w } }); setWmsg({ tone: 'ok', text: 'تم حفظ الأوزان' }); reload(); }
    catch (e) { setWmsg({ tone: 'bad', text: e instanceof Error ? e.message : 'خطأ' }); }
    setBusy(false);
  };
  const sum = wf ? weightsSum(wf) : null;
  const save = async () => {
    if (!form) return;
    const b = settingsBody(form.values, form.notice, form.trial);
    if (b.error !== undefined) { setMsg({ tone: 'bad', text: b.error }); return; }
    setBusy(true); setMsg(null);
    try { await adminApi.call('POST', '/settings', b.body); setMsg({ tone: 'ok', text: 'تم حفظ الإعدادات' }); reload(); }
    catch (e) { setMsg({ tone: 'bad', text: e instanceof Error ? e.message : 'خطأ' }); }
    setBusy(false);
  };
  return (
    <main className="flex flex-col gap-3">
      <h1 className="text-[24px] font-extrabold">الإعدادات</h1>
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!form && !error ? <p>جارٍ التحميل…</p> : null}
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      {form && r ? (
        <section aria-label="إعدادات المنصة" className="flex flex-col gap-3 rounded-[16px] border border-line bg-card p-4">
          <div className="grid gap-2.5 md:grid-cols-3">
            {SF.map(([k, l]) => (
              <Field key={k} id={'st_' + k} label={l} inputMode={k === 'usd_rate' ? 'decimal' : 'numeric'} disabled={!ed} value={form.values[k] ?? ''}
                onChange={(e) => setForm({ ...form, values: { ...form.values, [k]: e.target.value } })} />
            ))}
          </div>
          <div className="grid gap-2.5 md:grid-cols-2">
            <Field id="st_notice" label="أيام التنبيه قبل الانتهاء (مفصولة بفاصلة)" disabled={!ed} value={form.notice} onChange={(e) => setForm({ ...form, notice: e.target.value })} />
            <label className="flex flex-col gap-1 text-[13px] text-muted">باقة التجربة
              <select id="st_trial" disabled={!ed} className="min-h-[46px] rounded-ctl border border-line bg-bg px-3 text-ink" value={form.trial} onChange={(e) => setForm({ ...form, trial: e.target.value })}>
                {r.plans.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
              </select>
            </label>
          </div>
          {ed ? <div><Button tone="primary" disabled={busy} onClick={save}>حفظ الإعدادات</Button></div> : null}
        </section>
      ) : null}
      {wf ? (
        <section aria-labelledby="hw_h" className="flex flex-col gap-3 rounded-[16px] border border-line bg-card p-4">
          <h2 id="hw_h" className="text-[18px] font-extrabold">أوزان درجة الصحة</h2>
          <p className="text-[13px] text-muted">تُحسب درجة كل متجر في «التحليلات» من ست إشارات بهذه الأوزان. أعداد صحيحة من 0 إلى 100، ومجموعها 100.</p>
          {wmsg ? <Alert tone={wmsg.tone}>{wmsg.text}</Alert> : null}
          <div className="grid gap-2.5 md:grid-cols-3">
            {Object.entries(SIGNALS).map(([k, l]) => <Field key={k} id={'hw_' + k} label={l} inputMode="numeric" disabled={!ed} value={wf[k] ?? ''} onChange={(e) => setWf({ ...wf, [k]: e.target.value })} />)}
          </div>
          <p aria-live="polite" className={'text-[14px] ' + (sum === 100 ? 'text-ok' : 'text-warn')}>المجموع: <span className="num">{sum == null ? '—' : sum}</span> من 100</p>
          {ed ? <div><Button tone="primary" disabled={busy} onClick={saveW}>حفظ الأوزان</Button></div> : null}
        </section>
      ) : null}
    </main>
  );
}
