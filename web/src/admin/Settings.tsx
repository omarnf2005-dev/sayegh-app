// M3.8.4: الإعدادات في لوحة المنصة كـ settingsView وsaveSettings في public/admin.html: الحقول العددية (SF) وأيام التنبيه وباقة التجربة، للجميع
// قراءةً والتعديل للمالك وحده (والخادم الحكم). ولا نموذج قبل أن تُقرأ القيم من الخادم. والكسر يُرفض قبل الطلب إلا سعر الدولار (settingsBody).
// ومنذ P4-U.3 «حد الرسائل الترويجية» في الحقول العددية و«نصوص الرسائل التلقائية» (lifecycle_texts) تحفظ وحدها. ومنذ P5-U.3 «أوزان درجة الصحة» (health_weights): الإشارات الست أعداداً صحيحة من 0 إلى 100 مجموعها 100، بحفظ وحدها، والفحص قبل الطلب كالخادم.
import { useEffect, useRef, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { can, type Admin } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { SF_ALL, settingsBody } from './bodies.ts';
import { settingsFormOf, type Settings as S } from './catalog.ts';
import { useLoad } from './parts.tsx';
import { SIGNALS, weightsForm, weightsOf, weightsProblem, weightsSum } from './analytics.ts';
import { LIFE, lifeProblem } from './messages.ts';
import { t } from '../i18n/ar-admin.ts';

type Read = { settings: S; plans: { code: string; name: string; internal?: boolean | number }[] };

export function Settings({ admin }: { admin: Admin }) {
  const { data: r, error, reload } = useLoad(async () => (await adminApi.call('GET', '/settings')).body as unknown as Read, []);
  // بعد حفظ قسم تُعاد القراءة، ولا يُعاد ملء إلا القسم الذي حُفظ، فلا يضيع ما كُتب في قسم آخر ولم يُحفظ
  const only = useRef<null | 's' | 'w' | 'l'>(null);
  const reloadOnly = (k: 's' | 'w' | 'l') => { only.current = k; reload(); };
  const [form, setForm] = useState<ReturnType<typeof settingsFormOf> | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (r && (only.current ?? 's') === 's') setForm(settingsFormOf(r.settings)); }, [r]);
  const [wf, setWf] = useState<Record<string, string> | null>(null), [wmsg, setWmsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  useEffect(() => { if (r && (only.current ?? 'w') === 'w') setWf(weightsForm(r.settings.health_weights as Record<string, unknown>)); }, [r]);
  const [lf, setLf] = useState<Record<string, string> | null>(null), [lmsg, setLmsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  // L.12.19: النصوص بالكردية (lifecycle_texts_ckb) مع العربية، تُحفظ معاً
  const [lk, setLk] = useState<Record<string, string> | null>(null);
  useEffect(() => { if (r && (only.current ?? 'l') === 'l') { setLf({ ...(r.settings.lifecycle_texts as Record<string, string>) }); setLk({ ...(r.settings.lifecycle_texts_ckb as Record<string, string>) }); } }, [r]);
  const LIFE_CKB = Object.fromEntries(Object.entries(LIFE).map(([k, l]) => [k, l + ' · ' + t('adm_settings.17')]));
  useEffect(() => { if (r) only.current = null; }, [r]);
  const ed = can(admin, 'owner');
  const saveL = async () => { // P4-U.3: نصوص الرسائل التلقائية (lifecycle_texts)، تغيّر ما يُكتب بعدها وحده
    if (!lf || !lk) return;
    const p = lifeProblem(lf) || lifeProblem(lk, LIFE_CKB);
    if (p) { setLmsg({ tone: 'bad', text: p }); return; }
    setBusy(true); setLmsg(null);
    try { await adminApi.call('POST', '/settings', { settings: { lifecycle_texts: Object.fromEntries(Object.keys(LIFE).map((k) => [k, (lf[k] ?? '').trim()])), lifecycle_texts_ckb: Object.fromEntries(Object.keys(LIFE).map((k) => [k, (lk[k] ?? '').trim()])) } }); setLmsg({ tone: 'ok', text: t('adm_settings.1') }); reloadOnly('l'); }
    catch (e) { setLmsg({ tone: 'bad', text: e instanceof Error ? e.message : t('common.error') }); }
    setBusy(false);
  };
  const saveW = async () => {
    if (!wf) return;
    const w = weightsOf(wf), p = weightsProblem(w);
    if (p) { setWmsg({ tone: 'bad', text: p }); return; }
    setBusy(true); setWmsg(null);
    try { await adminApi.call('POST', '/settings', { settings: { health_weights: w } }); setWmsg({ tone: 'ok', text: t('adm_settings.2') }); reloadOnly('w'); }
    catch (e) { setWmsg({ tone: 'bad', text: e instanceof Error ? e.message : t('common.error') }); }
    setBusy(false);
  };
  const sum = wf ? weightsSum(wf) : null;
  const save = async () => {
    if (!form) return;
    const b = settingsBody(form.values, form.notice, form.trial);
    if (b.error !== undefined) { setMsg({ tone: 'bad', text: b.error }); return; }
    setBusy(true); setMsg(null);
    try { await adminApi.call('POST', '/settings', b.body); setMsg({ tone: 'ok', text: t('adm_settings.3') }); reloadOnly('s'); }
    catch (e) { setMsg({ tone: 'bad', text: e instanceof Error ? e.message : t('common.error') }); }
    setBusy(false);
  };
  return (
    <main className="flex flex-col gap-3">
      <h1 className="text-[24px] font-extrabold">{t('adm_settings.4')}</h1>
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!form && !error ? <p>{t('common.loading')}</p> : null}
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      {form && r ? (
        <section aria-label={t('adm_settings.5')} className="flex flex-col gap-3 rounded-[16px] border border-line bg-card p-4">
          <div className="grid gap-2.5 md:grid-cols-3">
            {SF_ALL.map(([k, l]) => (
              <Field key={k} id={'st_' + k} label={l} inputMode={k === 'usd_rate' ? 'decimal' : 'numeric'} disabled={!ed} value={form.values[k] ?? ''}
                onChange={(e) => setForm({ ...form, values: { ...form.values, [k]: e.target.value } })} />
            ))}
          </div>
          <div className="grid gap-2.5 md:grid-cols-2">
            <Field id="st_notice" label={t('adm_settings.6')} disabled={!ed} value={form.notice} onChange={(e) => setForm({ ...form, notice: e.target.value })} />
            <label className="flex flex-col gap-1 text-[13px] text-muted">{t('adm_settings.7')}
              <select id="st_trial" disabled={!ed} className="min-h-[46px] rounded-ctl border border-line bg-bg px-3 text-ink" value={form.trial} onChange={(e) => setForm({ ...form, trial: e.target.value })}>
                {r.plans.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
              </select>
            </label>
          </div>
          {ed ? <div><Button tone="primary" disabled={busy} onClick={save}>{t('adm_settings.8')}</Button></div> : null}
        </section>
      ) : null}
      {wf ? (
        <section aria-labelledby="hw_h" className="flex flex-col gap-3 rounded-[16px] border border-line bg-card p-4">
          <h2 id="hw_h" className="text-[18px] font-extrabold">{t('adm_settings.9')}</h2>
          <p className="text-[13px] text-muted">{t('adm_settings.10')}</p>
          {wmsg ? <Alert tone={wmsg.tone}>{wmsg.text}</Alert> : null}
          <div className="grid gap-2.5 md:grid-cols-3">
            {Object.entries(SIGNALS).map(([k, l]) => <Field key={k} id={'hw_' + k} label={l} inputMode="numeric" disabled={!ed} value={wf[k] ?? ''} onChange={(e) => setWf({ ...wf, [k]: e.target.value })} />)}
          </div>
          <p aria-live="polite" className={'text-[14px] ' + (sum === 100 ? 'text-ok' : 'text-warn')}>{t('adm_settings.11')} <span className="num">{sum == null ? '—' : sum}</span> {t('adm_settings.12')}</p>
          {ed ? <div><Button tone="primary" disabled={busy} onClick={saveW}>{t('adm_settings.13')}</Button></div> : null}
        </section>
      ) : null}
      {lf ? (
        <section aria-labelledby="lt_h" className="flex flex-col gap-3 rounded-[16px] border border-line bg-card p-4">
          <h2 id="lt_h" className="text-[18px] font-extrabold">{t('adm_settings.14')}</h2>
          <p className="text-[13px] text-muted">{t('adm_settings.15')}</p>
          {lmsg ? <Alert tone={lmsg.tone}>{lmsg.text}</Alert> : null}
          <div className="grid gap-2.5 md:grid-cols-2">
            {Object.entries(LIFE).map(([k, l]) => <Field key={k} id={'lt_' + k} label={l} disabled={!ed} value={lf[k] ?? ''} onChange={(e) => setLf({ ...lf, [k]: e.target.value })} />)}
          </div>
          {lk ? (
            <>
              <h3 id="lk_h" className="text-[16px] font-extrabold">{t('adm_settings.17')}</h3>
              <p className="text-[13px] text-muted">{t('adm_settings.18')}</p>
              <div className="grid gap-2.5 md:grid-cols-2" lang="ckb">
                {Object.entries(LIFE_CKB).map(([k, l]) => <Field key={k} id={'lk_' + k} label={l} disabled={!ed} value={lk[k] ?? ''} onChange={(e) => setLk({ ...lk, [k]: e.target.value })} />)}
              </div>
            </>
          ) : null}
          {ed ? <div><Button tone="primary" disabled={busy} onClick={saveL}>{t('adm_settings.16')}</Button></div> : null}
        </section>
      ) : null}
    </main>
  );
}
