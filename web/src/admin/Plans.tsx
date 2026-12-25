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
      setId((r.body.plan as Plan).id); setMsg({ tone: 'ok', text: 'تم حفظ الباقة' }); onSaved();
    } catch (e) { setMsg({ tone: 'bad', text: e instanceof Error ? e.message : 'خطأ' }); }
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
          <h2 id="pl_t" className="text-[20px] font-extrabold">{id ? 'تعديل باقة' : 'باقة جديدة'}</h2>
          <Button ref={close} onClick={onClose}>إغلاق</Button>
        </div>
        {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
        <div className="grid gap-2.5 md:grid-cols-3">
          <Field id="pc" label="الرمز (إنجليزي، لا يتغير)" dir="ltr" disabled={!!id} value={f.code} onChange={set('code')} />
          <Field id="pn" label="الاسم" value={f.name} onChange={set('name')} />
          <Field id="ps" label="الترتيب" inputMode="numeric" value={f.sort} onChange={set('sort')} />
        </div>
        <Field id="pd" label="الوصف" value={f.description} onChange={set('description')} />
        <div className="grid gap-2.5 md:grid-cols-2">
          <Field id="pb" label="حد الفروع (فارغ = بلا حد)" inputMode="numeric" value={f.max_branches} onChange={set('max_branches')} />
          <Field id="pu" label="حد المستخدمين (فارغ = بلا حد)" inputMode="numeric" value={f.max_users} onChange={set('max_users')} />
        </div>
        <div className="grid gap-2.5 md:grid-cols-3">
          <Field id="p1" label="سعر شهري (د.ع)" inputMode="numeric" value={f.month} onChange={set('month')} />
          <Field id="p3" label="سعر 3 أشهر" inputMode="numeric" value={f.quarter} onChange={set('quarter')} />
          <Field id="p12" label="سعر سنوي" inputMode="numeric" value={f.year} onChange={set('year')} />
        </div>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-[13px] text-muted">الميزات</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {Object.entries(FL).map(([k, v]) => (
              <label key={k} className="flex items-center gap-2"><input type="checkbox" id={'pf_' + k} checked={!!f.features[k]} onChange={(e) => setF({ ...f, features: { ...f.features, [k]: e.target.checked } })} /> {v}</label>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">{check('active', 'pa', 'مفعّلة')}{check('visible', 'pv', 'ظاهرة للمحلات')}{check('trial_eligible', 'pt', 'تسمح بالتجربة')}</div>
        <div><Button tone="primary" disabled={busy} onClick={save}>حفظ</Button></div>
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
      <h1 className="text-[24px] font-extrabold">الباقات</h1>
      {owner ? <div><Button tone="primary" onClick={() => setOpen('new')}>+ باقة جديدة</Button></div> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!plans && !error ? <p>جارٍ التحميل…</p> : null}
      {plans ? (
        <section aria-label="جدول الباقات" className="overflow-x-auto rounded-[16px] border border-line bg-card">
          <table className="w-full text-[14px]">
            <thead className="bg-bg text-muted"><tr>{['الاسم', 'الرمز', 'شهري', '3 أشهر', 'سنوي', 'فروع', 'مستخدمون', 'الميزات', 'مشتركون', 'حالة'].map((h) => <th key={h} scope="col" className="whitespace-nowrap p-2.5 text-start">{h}</th>)}</tr></thead>
            <tbody>
              {plans.map((p) => (
                <tr key={p.id} className="border-t border-line">
                  <td className="p-2.5">{owner ? <button type="button" className="font-bold text-gold-ink underline" onClick={() => setOpen(p)}>{p.name}</button> : p.name}{p.internal ? <span className="text-[13px] text-muted"> (داخلية)</span> : null}</td>
                  <td className="p-2.5" dir="ltr">{p.code}</td>
                  <td className="num p-2.5">{money(p.prices.month)}</td><td className="num p-2.5">{money(p.prices.quarter)}</td><td className="num p-2.5">{money(p.prices.year)}</td>
                  <td className="num p-2.5">{lim(p.max_branches)}</td><td className="num p-2.5">{lim(p.max_users)}</td>
                  <td className="p-2.5 text-[13px] text-muted">{featureText(p.features)}</td><td className="num p-2.5">{p.subscribers}</td>
                  <td className="p-2.5"><span className="flex flex-wrap items-center gap-1">{p.active ? <Tag tone="active">مفعّلة</Tag> : <Tag tone="readonly">معطّلة</Tag>}{p.visible ? null : <span className="text-[13px] text-muted">مخفية</span>}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      <p className="text-[13px] text-muted">تغيير السعر يسري على الاشتراكات الجديدة فقط؛ المشتركون الحاليون يبقون على سعرهم. لا يمكن حذف باقة، يمكن تعطيلها فقط.</p>
      {open ? <PlanDialog plan={open === 'new' ? null : open} onClose={() => setOpen(null)} onSaved={reload} /> : null}
    </main>
  );
}
