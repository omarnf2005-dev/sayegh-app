// C.2 (docs/migration-plan.md «9. P6» و«18»؛ قرار المالك 2027-01-01): قسم «الكوبونات» في لوحة المنصة. الجدول للجميع، والنموذج والإيقاف
// للمالك وحده (والخادم الحكم، lib/api/admin.ts). بعد أول حجز تُقفل الشروط (الرمز والنوع والقيمة والباقات والمدد) وتظهر للقراءة مع سببها،
// ويبقى التفعيل والانتهاء ورفع الحدّ والملاحظة. ولا حذف (D6). وسجل الاستعمال عبر المتاجر في النافذة.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { can, PL, type Admin } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { money } from './subs.ts';
import { Tag, useLoad } from './parts.tsx';
import { bodyOf, discountText, formOf, periodsText, plansText, usesText, USE_STATUS, type Coupon, type CouponForm, type CouponUse } from './coupons.ts';
import type { Plan } from './catalog.ts';
import { t } from '../i18n/ar-admin.ts';

const dt = (ms: number) => new Date(ms).toLocaleDateString('en-GB');

function CouponDialog({ coupon, owner, plans, max, onClose, onSaved }: { coupon: Coupon | null; owner: boolean; plans: Plan[]; max: number; onClose: () => void; onSaved: () => void }) {
  const [cur, setCur] = useState<Coupon | null>(coupon), [f, setF] = useState<CouponForm>(() => formOf(coupon)), [uses, setUses] = useState<CouponUse[] | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null), [busy, setBusy] = useState(false), [reason, setReason] = useState('');
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { close.current?.focus(); }, []);
  useLayoutEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  const id = cur?.id || '';
  useEffect(() => {
    if (!id) return;
    let live = true;
    adminApi.call('GET', '/coupons/' + encodeURIComponent(id)).then((r) => { if (live) { const c = r.body.coupon as Coupon & { uses: CouponUse[] }; setUses(c.uses); } }, () => { if (live) setUses([]); });
    return () => { live = false; };
  }, [id]);
  const send = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true); setMsg(null);
    try {
      const r = await adminApi.call('POST', id ? '/coupons/' + encodeURIComponent(id) : '/coupons', body);
      const c = r.body.coupon as Coupon; setCur(c); setF(formOf(c)); setReason(''); setMsg({ tone: 'ok', text: ok }); onSaved();
    } catch (e) { setMsg({ tone: 'bad', text: e instanceof Error ? e.message : t('common.error') }); }
    setBusy(false);
  };
  const locked = !!cur?.locked, ro = !owner || locked;
  const set = (k: 'code' | 'value' | 'max_uses' | 'expires_on' | 'note') => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const pick = (k: 'plan_ids' | 'periods', v: string, on: boolean) => setF({ ...f, [k]: on ? [...f[k], v] : f[k].filter((x) => x !== v) });
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="cp_t" className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/50 px-2.5 py-6">
      <div className="flex w-full max-w-[820px] flex-col gap-3 rounded-[16px] border border-line bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 id="cp_t" className="text-[20px] font-extrabold">{id ? (owner ? t('adm_coupons.3') : cur?.code) : t('adm_coupons.2')}</h2>
          <Button ref={close} onClick={onClose}>{t('common.close')}</Button>
        </div>
        {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
        {locked && owner ? <p className="text-[13px] text-muted" id="cp_lock">{t('adm_coupons.36')}</p> : null}
        <div className="grid gap-2.5 md:grid-cols-3">
          <Field id="cc" label={t('adm_coupons.4')} dir="ltr" autoCapitalize="characters" disabled={ro} value={f.code} onChange={set('code')} />
          <fieldset className="flex flex-col gap-1.5" disabled={ro}>
            <legend className="text-[13px] text-muted">{t('adm_coupons.5')}</legend>
            <label className="flex min-h-[32px] items-center gap-2"><input type="radio" name="ck" id="ck_p" checked={f.kind === 'percent'} onChange={() => setF({ ...f, kind: 'percent' })} /> {t('adm_coupons.6')}</label>
            <label className="flex min-h-[32px] items-center gap-2"><input type="radio" name="ck" id="ck_f" checked={f.kind === 'fixed'} onChange={() => setF({ ...f, kind: 'fixed' })} /> {t('adm_coupons.7')}</label>
          </fieldset>
          <Field id="cv" label={t('adm_coupons.8') + (f.kind === 'percent' ? ' (%)' : '')} inputMode="numeric" dir="ltr" disabled={ro} value={f.value} onChange={set('value')} hint={t('adm_coupons.37') + ' ' + max + t('adm_coupons.38')} />
        </div>
        <div className="grid gap-2.5 md:grid-cols-2">
          <Field id="cm" label={t('adm_coupons.9')} inputMode="numeric" dir="ltr" disabled={!owner} value={f.max_uses} onChange={set('max_uses')} />
          <Field id="ce" label={t('adm_coupons.10')} type="date" disabled={!owner} value={f.expires_on} onChange={set('expires_on')} />
        </div>
        <fieldset className="flex flex-col gap-1.5" disabled={ro}>
          <legend className="text-[13px] text-muted">{t('adm_coupons.11')}</legend>
          <label className="flex min-h-[32px] items-center gap-2"><input type="checkbox" id="cp_all" checked={f.all_plans} onChange={(e) => setF({ ...f, all_plans: e.target.checked })} /> {t('adm_coupons.12')}</label>
          {!f.all_plans ? (
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {plans.filter((p) => !p.internal).map((p) => <label key={p.id} className="flex min-h-[32px] items-center gap-2"><input type="checkbox" id={'cp_' + p.id} checked={f.plan_ids.includes(p.id)} onChange={(e) => pick('plan_ids', p.id, e.target.checked)} /> {p.name}</label>)}
            </div>
          ) : null}
        </fieldset>
        <fieldset className="flex flex-col gap-1.5" disabled={ro}>
          <legend className="text-[13px] text-muted">{t('adm_coupons.13')}</legend>
          <label className="flex min-h-[32px] items-center gap-2"><input type="checkbox" id="cd_all" checked={f.all_periods} onChange={(e) => setF({ ...f, all_periods: e.target.checked })} /> {t('adm_coupons.14')}</label>
          {!f.all_periods ? (
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {Object.keys(PL).map((p) => <label key={p} className="flex min-h-[32px] items-center gap-2"><input type="checkbox" id={'cd_' + p} checked={f.periods.includes(p)} onChange={(e) => pick('periods', p, e.target.checked)} /> {PL[p]}</label>)}
            </div>
          ) : null}
        </fieldset>
        <Field id="cn" label={t('adm_coupons.15')} disabled={!owner} value={f.note} onChange={set('note')} />
        {owner ? (
          <div className="flex flex-wrap items-end gap-2">
            {!id ? <label className="flex min-h-[44px] items-center gap-2"><input type="checkbox" id="c_active" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> {t('adm_coupons.16')}</label> : null}
            <Button tone="primary" disabled={busy} onClick={() => send(bodyOf(id ? { ...f, active: !!cur?.active } : f, cur), t('adm_coupons.19'))}>{t('adm_coupons.18')}</Button>
          </div>
        ) : null}
        {owner && id && cur ? (
          <div className="flex flex-wrap items-end gap-2 border-t border-line pt-3">
            <div className="min-w-[240px] flex-1"><Field id="c_reason" label={t('adm_coupons.22')} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
            <Button disabled={busy} onClick={() => send({ active: !cur.active, reason }, t('adm_coupons.19'))}>{cur.active ? t('adm_coupons.20') : t('adm_coupons.21')}</Button>
          </div>
        ) : null}
        {id ? (
          <section aria-labelledby="cu_t" className="flex flex-col gap-2">
            <h3 id="cu_t" className="text-[16px] font-extrabold">{t('adm_coupons.26')}</h3>
            {!uses ? <p>{t('common.loading')}</p> : !uses.length ? <p className="text-[13px] text-muted">{t('adm_coupons.43')}</p> : (
              <div className="overflow-x-auto rounded-[12px] border border-line">
                <table className="w-full text-[14px]">
                  <thead className="bg-bg text-muted"><tr>{[t('adm_coupons.28'), t('adm_coupons.30'), t('adm_coupons.31'), t('adm_coupons.32')].map((h) => <th key={h} className="p-2.5 text-start font-bold">{h}</th>)}</tr></thead>
                  <tbody>{uses.map((u) => (
                    <tr key={u.order_id} className="border-t border-line">
                      <td className="p-2.5">{u.store_name}</td><td className="p-2.5">{USE_STATUS[u.status] || u.status}</td>
                      <td className="num p-2.5">{money(u.discount_iqd)}</td><td className="num p-2.5">{dt(u.created_at)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </section>
        ) : null}
      </div>
    </div>
  );
}

export function Coupons({ admin }: { admin: Admin }) {
  const [open, setOpen] = useState<Coupon | 'new' | null>(null);
  const { data, error, reload } = useLoad(async () => {
    const [c, p] = await Promise.all([adminApi.all('/coupons', ['coupons']), adminApi.all('/plans', ['plans'])]);
    return { coupons: (c.coupons as Coupon[]) || [], max: Number(c.max_discount_pct) || 90, plans: (p.plans as Plan[]) || [] };
  }, []);
  const owner = can(admin, 'owner'), names = Object.fromEntries((data?.plans || []).map((p) => [p.id, p.name]));
  return (
    <main className="flex flex-col gap-3">
      <h1 className="text-[24px] font-extrabold">{t('adm_coupons.1')}</h1>
      {owner ? <div><Button tone="primary" onClick={() => setOpen('new')}>{t('adm_coupons.2')}</Button></div> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!data && !error ? <p>{t('common.loading')}</p> : null}
      {data && !data.coupons.length ? <p className="rounded-[16px] border border-line bg-card p-4 text-muted">{t('adm_coupons.27')}</p> : null}
      {data && data.coupons.length ? (
        <section aria-label={t('adm_coupons.1')} className="overflow-x-auto rounded-[16px] border border-line bg-card">
          <table className="w-full text-[14px]">
            <thead className="bg-bg text-muted"><tr>{[t('adm_coupons.4'), t('adm_coupons.31'), t('adm_coupons.11'), t('adm_coupons.13'), t('adm_coupons.39'), t('adm_coupons.40'), t('adm_coupons.30')].map((h) => <th key={h} className="p-2.5 text-start font-bold">{h}</th>)}</tr></thead>
            <tbody>
              {data.coupons.map((c) => (
                <tr key={c.id} className="border-t border-line">
                  <td className="p-2.5" dir="ltr"><button type="button" className="min-h-[32px] font-bold text-gold-ink underline" onClick={() => setOpen(c)}>{c.code}</button></td>
                  <td className="num p-2.5">{discountText(c)}</td>
                  <td className="p-2.5 text-[13px]">{plansText(c.plan_ids, names)}</td>
                  <td className="p-2.5 text-[13px]">{periodsText(c.periods)}</td>
                  <td className="num p-2.5">{usesText(c)}</td>
                  <td className="num p-2.5">{c.expires_on || t('adm_coupons.41')}</td>
                  <td className="p-2.5">{c.active ? <Tag tone="active">{t('adm_coupons.16')}</Tag> : <Tag tone="readonly">{t('adm_coupons.17')}</Tag>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      <p className="text-[13px] text-muted">{t('adm_coupons.44')}</p>
      {open && data ? <CouponDialog coupon={open === 'new' ? null : open} owner={owner} plans={data.plans} max={data.max} onClose={() => setOpen(null)} onSaved={reload} /> : null}
    </main>
  );
}
