// M3.8.2: المشتركون في لوحة المنصة كـ subsView في public/admin.html، على التصميم المعتمد: شريط الحالات للتصفية وطوابير القرار، ثم التصفية
// (البحث بالاسم أو بداية الرمز، والحالة والباقة و«ينتهي خلال» والترتيب) و«تطبيق» و«تصدير CSV» (الملف نفسه من الخادم بالتصفية بلا الصفحة)،
// والجدول بأعمدة القديمة (آخر نشاط بدل «آخر مزامنة» في التصميم، القرار 6) والصفحات. والصف يفتح التفاصيل (SubPanel)، و?id= يفتحها مباشرة،
// و?status= و?expiring= تبدأ بها التصفية.
import { useState, type FormEvent } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { SL, type Admin } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { subQuery, SUB_DEFAULT, type SubFilter } from './bodies.ts';
import { dt, EXPIRING, EXPIRING_NOTE, left, queues, SORTS } from './subs.ts';
import { Queues, StatusStrip, StatusTag, useLoad } from './parts.tsx';
import { SubPanel } from './SubPanel.tsx';
import { t } from '../i18n/ar-admin.ts';

type Row = { store_id: string; name: string; plan_name?: string; status: string; days_left: number | null; branches: number; users: number; invoices_30d: number; last_activity: number | null; governorate: string };
type Page = { rows: Row[]; total: number; page: number; pages: number; plans: { code: string; name: string }[] };
type Overview = { total: number; by_status: Record<string, number>; expiring_paid: unknown[]; pending_payments: number; pending_refunds: number };

const SELECT = 'min-h-[46px] rounded-ctl border border-line bg-bg px-3 text-ink';
/** التصفية الأولى من عنوان الصفحة (?status= و?expiring= و?q=). */
function fromUrl(): SubFilter {
  const p = new URLSearchParams(location.search), f = { ...SUB_DEFAULT };
  const st = p.get('status') || '';
  if (st in SL && st !== 'none') f.status = st;
  const ex = p.get('expiring') || '';
  if (EXPIRING.some(([k]) => k === ex)) f.expiring = ex;
  f.q = (p.get('q') || '').slice(0, 80);
  return f;
}

export function Subscribers({ admin }: { admin: Admin }) {
  const [f, setF] = useState<SubFilter>(fromUrl), [draft, setDraft] = useState<SubFilter>(f);
  const [open, setOpen] = useState<string | null>(() => new URLSearchParams(location.search).get('id'));
  const [csvError, setCsvError] = useState('');
  const { data: r, error, reload } = useLoad(async () => (await adminApi.call('GET', '/subscribers?' + subQuery(f))).body as unknown as Page, [f]);
  const { data: o } = useLoad(async () => (await adminApi.call('GET', '/overview')).body as unknown as Overview, []);
  const apply = (e: FormEvent) => { e.preventDefault(); setF({ ...draft, q: draft.q.trim(), page: 1 }); };
  const go = (page: number) => setF({ ...f, page });
  const byStatus = (status: string) => { const n = { ...f, status, page: 1 }; setF(n); setDraft(n); };
  const csv = async () => {
    setCsvError('');
    try {
      const b = await adminApi.file('/subscribers.csv?' + subQuery(f, false), t('adm_subscribers.1'));
      const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'subscribers.csv'; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (x) { setCsvError(x instanceof Error ? x.message : t('adm_subscribers.1')); }
  };
  const set = (k: keyof SubFilter) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value });
  return (
    <main className="flex flex-col gap-3">
      <div><h1 className="text-[24px] font-extrabold">{t('adm_subscribers.2')}</h1>{r ? <p className="text-[13px] text-muted"><span className="num">{r.total}</span> {t('adm_subscribers.3')}</p> : null}</div>
      {o ? (
        <>
          <StatusStrip by={o.by_status} total={o.total} current={f.status} onPick={byStatus} />
          <Queues items={queues(o, admin)} />
        </>
      ) : null}
      <form onSubmit={apply} className="flex flex-wrap items-end gap-2.5 rounded-[16px] border border-line bg-card p-4">
        <div className="min-w-[220px] flex-1"><Field id="fq" label={t('adm_subscribers.4')} placeholder={t('adm_subscribers.5')} value={draft.q} onChange={set('q')} /></div>
        <label className="flex flex-col gap-1 text-[13px] text-muted">{t('adm_subscribers.6')}<select id="fs" className={SELECT} value={draft.status} onChange={set('status')}>
          <option value="">{t('adm_subscribers.7')}</option>{Object.entries(SL).filter(([k]) => k !== 'none').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="flex flex-col gap-1 text-[13px] text-muted">{t('adm_subscribers.8')}<select id="fp" className={SELECT} value={draft.plan} onChange={set('plan')}>
          <option value="">{t('adm_subscribers.7')}</option>{(r?.plans || []).map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</select></label>
        <label className="flex flex-col gap-1 text-[13px] text-muted">{t('adm_subscribers.9')}<select id="fe" className={SELECT} value={draft.expiring} onChange={set('expiring')}>
          {EXPIRING.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="flex flex-col gap-1 text-[13px] text-muted">{t('adm_subscribers.10')}<select id="fo" className={SELECT} value={draft.sort} onChange={set('sort')}>
          {SORTS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <Button type="submit" tone="primary">{t('adm_subscribers.11')}</Button>
        <Button onClick={csv}>{t('adm_subscribers.12')}</Button>
      </form>
      {csvError ? <Alert tone="bad">{csvError}</Alert> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!r && !error ? <p>{t('common.loading')}</p> : null}
      {r ? (
        <section aria-label={t('adm_subscribers.13')} className="overflow-x-auto rounded-[16px] border border-line bg-card">
          <table className="w-full text-[14px]">
            <thead className="bg-bg text-muted"><tr>{[t('adm_subscribers.14'), t('adm_subscribers.8'), t('adm_subscribers.6'), t('adm_subscribers.15'), t('adm_subscribers.16'), t('adm_subscribers.17'), t('adm_subscribers.18'), t('adm_subscribers.19'), t('adm_subscribers.20')].map((h) => <th key={h} scope="col" className="whitespace-nowrap p-2.5 text-start">{h}</th>)}</tr></thead>
            <tbody>
              {r.rows.length ? r.rows.map((x) => (
                <tr key={x.store_id} className="border-t border-line">
                  <td className="p-2.5"><button type="button" className="font-bold text-gold-ink underline" onClick={() => setOpen(x.store_id)}>{x.name}</button></td>
                  <td className="p-2.5">{x.plan_name || ''}</td><td className="p-2.5"><StatusTag status={x.status} /></td><td className="num p-2.5">{left(x.days_left)}</td>
                  <td className="num p-2.5">{x.branches}</td><td className="num p-2.5">{x.users}</td><td className="num p-2.5">{x.invoices_30d}</td>
                  <td className="num whitespace-nowrap p-2.5">{dt(x.last_activity)}</td><td className="p-2.5">{x.governorate}</td>
                </tr>
              )) : <tr><td colSpan={9} className="p-2.5 text-muted">{t('adm_subscribers.21')}</td></tr>}
            </tbody>
          </table>
        </section>
      ) : null}
      {r ? (
        <div className="flex items-center justify-center gap-2">
          <Button disabled={r.page <= 1} onClick={() => go(r.page - 1)}>{t('adm_subscribers.22')}</Button>
          <span className="text-[13px] text-muted">{t('adm_subscribers.23')} <span className="num">{r.page}</span> {t('adm_subscribers.24')} <span className="num">{r.pages}</span></span>
          <Button disabled={r.page >= r.pages} onClick={() => go(r.page + 1)}>{t('adm_subscribers.25')}</Button>
        </div>
      ) : null}
      {f.expiring ? <p className="text-[13px] text-muted">{EXPIRING_NOTE}</p> : null}
      {open ? <SubPanel id={open} admin={admin} onClose={() => setOpen(null)} onChanged={reload} /> : null}
    </main>
  );
}
