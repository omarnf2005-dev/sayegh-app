// M3.8.4: الباقات في لوحة المنصة كـ plansView وplanForm في public/admin.html: الجدول للجميع بأعمدة القديمة، والنموذج للمالك وحده (والخادم
// الحكم): الرمز للباقة الجديدة وحدها ولا يتغير، والاسم والترتيب والوصف والحدود (الفارغ بلا حد) والأسعار الثلاثة (الفارغ بلا سعر) والميزات والحالة.
// والكسر والنص يُرفضان قبل الطلب بلا تقريب (planBody، القرار 7). وتغيير السعر يسري على الاشتراكات الجديدة فقط، ولا حذف لباقة.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { can, FL, type Admin } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { planBody, type PlanForm } from './bodies.ts';
import { money } from './subs.ts';
import { featureText, lim, planFormOf, type Plan } from './catalog.ts';
import { Tag, useLoad } from './parts.tsx';
import { t } from '../i18n/ar-admin.ts';

function PlanDialog({ plan, onClose, onSaved }: { plan: Plan | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<PlanForm>(() => planFormOf(plan)), [id, setId] = useState(plan?.id || '');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null), [busy, setBusy] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { close.current?.focus(); }, []);
  useLayoutEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  const save = async () => {
    const b = planBody(f, !id);
    if (b.error !== undefined) { setMsg({ tone: 'bad', text: b.error }); return; }
    setBusy(true); setMsg(null);
    try {
      const r = await adminApi.call('POST', id ? '/plans/' + encodeURIComponent(id) : '/plans', b.body);
      setId((r.body.plan as Plan).id); setMsg({ tone: 'ok', text: t('adm_plans.1') }); onSaved();
    } catch (e) { setMsg({ tone: 'bad', text: e instanceof Error ? e.message : t('common.error') }); }
    setBusy(false);
  };
  const set = (k: Exclude<keyof PlanForm, 'features' | 'active' | 'visible' | 'trial_eligible'>) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const check = (k: 'active' | 'visible' | 'trial_eligible', id: string, label: string) => (
    <label className="flex items-center gap-2"><input type="checkbox" id={id} checked={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.checked })} /> {label}</label>
  );
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="pl_t" className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/50 px-2.5 py-6">
      <div className="flex w-full max-w-[820px] flex-col gap-3 rounded-[16px] border border-line bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 id="pl_t" className="text-[20px] font-extrabold">{id ? t('adm_plans.2') : t('adm_plans.3')}</h2>
          <Button ref={close} onClick={onClose}>{t('common.close')}</Button>
        </div>
        {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
        <div className="grid gap-2.5 md:grid-cols-3">
          <Field id="pc" label={t('adm_plans.4')} dir="ltr" disabled={!!id} value={f.code} onChange={set('code')} />
          <Field id="pn" label={t('adm_plans.5')} value={f.name} onChange={set('name')} />
          <Field id="ps" label={t('adm_plans.6')} inputMode="numeric" value={f.sort} onChange={set('sort')} />
        </div>
        <Field id="pd" label={t('adm_plans.7')} value={f.description} onChange={set('description')} />
        <div className="grid gap-2.5 md:grid-cols-2">
          <Field id="pb" label={t('adm_plans.8')} inputMode="numeric" value={f.max_branches} onChange={set('max_branches')} />
          <Field id="pu" label={t('adm_plans.9')} inputMode="numeric" value={f.max_users} onChange={set('max_users')} />
        </div>
        <div className="grid gap-2.5 md:grid-cols-3">
          <Field id="p1" label={t('adm_plans.10')} inputMode="numeric" value={f.month} onChange={set('month')} />
          <Field id="p3" label={t('adm_plans.11')} inputMode="numeric" value={f.quarter} onChange={set('quarter')} />
          <Field id="p12" label={t('adm_plans.12')} inputMode="numeric" value={f.year} onChange={set('year')} />
        </div>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-[13px] text-muted">{t('adm_plans.13')}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {Object.entries(FL).map(([k, v]) => (
              <label key={k} className="flex items-center gap-2"><input type="checkbox" id={'pf_' + k} checked={!!f.features[k]} onChange={(e) => setF({ ...f, features: { ...f.features, [k]: e.target.checked } })} /> {v}</label>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">{check('active', 'pa', t('adm_plans.14'))}{check('visible', 'pv', t('adm_plans.15'))}{check('trial_eligible', 'pt', t('adm_plans.16'))}</div>
        <div><Button tone="primary" disabled={busy} onClick={save}>{t('adm_plans.17')}</Button></div>
      </div>
    </div>
  );
}

export function Plans({ admin }: { admin: Admin }) {
  const [open, setOpen] = useState<Plan | 'new' | null>(null);
  const { data: plans, error, reload } = useLoad(async () => ((await adminApi.all('/plans', ['plans'])).plans as Plan[]) || [], []);
  const owner = can(admin, 'owner');
  return (
    <main className="flex flex-col gap-3">
      <h1 className="text-[24px] font-extrabold">{t('adm_plans.18')}</h1>
      {owner ? <div><Button tone="primary" onClick={() => setOpen('new')}>{t('adm_plans.19')}</Button></div> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!plans && !error ? <p>{t('common.loading')}</p> : null}
      {plans ? (
        <section aria-label={t('adm_plans.20')} className="overflow-x-auto rounded-[16px] border border-line bg-card">
          <table className="w-full text-[14px]">
            <thead className="bg-bg text-muted"><tr>{[t('adm_plans.5'), t('adm_plans.21'), t('adm_plans.22'), t('adm_plans.23'), t('adm_plans.24'), t('adm_plans.25'), t('adm_plans.26'), t('adm_plans.13'), t('adm_plans.27'), t('adm_plans.28')].map((h) => <th key={h} scope="col" className="whitespace-nowrap p-2.5 text-start">{h}</th>)}</tr></thead>
            <tbody>
              {plans.map((p) => (
                <tr key={p.id} className="border-t border-line">
                  <td className="p-2.5">{owner ? <button type="button" className="font-bold text-gold-ink underline" onClick={() => setOpen(p)}>{p.name}</button> : p.name}{p.internal ? <span className="text-[13px] text-muted"> {t('adm_plans.29')}</span> : null}</td>
                  <td className="p-2.5" dir="ltr">{p.code}</td>
                  <td className="num p-2.5">{money(p.prices.month)}</td><td className="num p-2.5">{money(p.prices.quarter)}</td><td className="num p-2.5">{money(p.prices.year)}</td>
                  <td className="num p-2.5">{lim(p.max_branches)}</td><td className="num p-2.5">{lim(p.max_users)}</td>
                  <td className="p-2.5 text-[13px] text-muted">{featureText(p.features)}</td><td className="num p-2.5">{p.subscribers}</td>
                  <td className="p-2.5"><span className="flex flex-wrap items-center gap-1">{p.active ? <Tag tone="active">{t('adm_plans.14')}</Tag> : <Tag tone="readonly">{t('adm_plans.30')}</Tag>}{p.visible ? null : <span className="text-[13px] text-muted">{t('adm_plans.31')}</span>}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      <p className="text-[13px] text-muted">{t('adm_plans.32')}</p>
      {open ? <PlanDialog plan={open === 'new' ? null : open} onClose={() => setOpen(null)} onSaved={reload} /> : null}
    </main>
  );
}
