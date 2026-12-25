// M3.8.4: الإعدادات في لوحة المنصة كـ settingsView وsaveSettings في public/admin.html: الحقول العددية (SF) وأيام التنبيه وباقة التجربة، للجميع
// قراءةً والتعديل للمالك وحده (والخادم الحكم). ولا نموذج قبل أن تُقرأ القيم من الخادم. والكسر يُرفض قبل الطلب إلا سعر الدولار (settingsBody).
import { useEffect, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { can, type Admin } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { SF, settingsBody } from './bodies.ts';
import { settingsFormOf, type Settings as S } from './catalog.ts';
import { useLoad } from './parts.tsx';

type Read = { settings: S; plans: { code: string; name: string; internal?: boolean | number }[] };

export function Settings({ admin }: { admin: Admin }) {
  const { data: r, error, reload } = useLoad(async () => (await adminApi.call('GET', '/settings')).body as unknown as Read, []);
  const [form, setForm] = useState<ReturnType<typeof settingsFormOf> | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (r) setForm(settingsFormOf(r.settings)); }, [r]);
  const ed = can(admin, 'owner');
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
    </main>
  );
}
