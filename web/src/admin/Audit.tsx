// M3.8.5: سجل تدقيق المنصة كـ auditView في public/admin.html، للمالك والمالية (والخادم الحكم): للإضافة فقط، وتصفية ببداية اسم الإجراء،
// والجدول (الوقت والمدير بدوره والإجراء بتسميته AL والهدف والسبب وIP)، والصفحات كما يعيدها الخادم.
import { useState, type FormEvent } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { AL, RL, type Role } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { dt } from './subs.ts';
import { auditQuery, type AuditFilter } from './admins.ts';
import { useLoad } from './parts.tsx';
import { BK_AL } from './backups.ts';
import { t } from '../i18n/ar-admin.ts';

type Row = { id: number; t: number; admin_name: string; role: Role; action: string; store_id: string | null; target: string | null; reason: string | null; ip: string | null };
type Page = { rows: Row[]; page: number; pages: number };

export function Audit() {
  const [f, setF] = useState<AuditFilter>({ page: 1, action: '' }), [draft, setDraft] = useState('');
  const { data: r, error } = useLoad(async () => (await adminApi.call('GET', '/audit?' + auditQuery(f))).body as unknown as Page, [f]);
  const apply = (e: FormEvent) => { e.preventDefault(); setF({ page: 1, action: draft.trim() }); };
  return (
    <main className="flex flex-col gap-3">
      <h1 className="text-[24px] font-extrabold">{t('adm_audit.1')} <span className="text-[13px] font-normal text-muted">{t('adm_audit.2')}</span></h1>
      <form onSubmit={apply} className="flex flex-wrap items-end gap-2.5 rounded-[16px] border border-line bg-card p-4">
        <div className="min-w-[220px] flex-1"><Field id="aa" label={t('adm_audit.3')} dir="ltr" placeholder="payment." value={draft} onChange={(e) => setDraft(e.target.value)} /></div>
        <Button type="submit" tone="primary">{t('adm_audit.4')}</Button>
      </form>
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!r && !error ? <p>{t('common.loading')}</p> : null}
      {r ? (
        <section aria-label={t('adm_audit.1')} className="overflow-x-auto rounded-[16px] border border-line bg-card">
          <table className="w-full text-[14px]">
            <thead className="bg-bg text-muted"><tr>{[t('adm_audit.5'), t('adm_audit.6'), t('adm_audit.7'), t('adm_audit.8'), t('adm_audit.9'), 'IP'].map((h) => <th key={h} scope="col" className="whitespace-nowrap p-2.5 text-start">{h}</th>)}</tr></thead>
            <tbody>
              {r.rows.length ? r.rows.map((x) => (
                <tr key={x.id} className="border-t border-line">
                  <td className="num whitespace-nowrap p-2.5">{dt(x.t)}</td>
                  <td className="p-2.5">{x.admin_name} <span className="text-[13px] text-muted">{RL[x.role] || x.role}</span></td>
                  <td className="p-2.5">{AL[x.action] || BK_AL[x.action] || x.action}</td>
                  <td className="p-2.5">{x.target || x.store_id || ''}</td>
                  <td className="p-2.5">{x.reason || ''}</td>
                  <td className="num p-2.5 text-[13px] text-muted" dir="ltr">{x.ip || ''}</td>
                </tr>
              )) : <tr><td colSpan={6} className="p-2.5 text-muted">{t('adm_audit.10')}</td></tr>}
            </tbody>
          </table>
        </section>
      ) : null}
      {r ? (
        <div className="flex items-center justify-center gap-2">
          <Button disabled={r.page <= 1} onClick={() => setF({ ...f, page: r.page - 1 })}>{t('adm_audit.11')}</Button>
          <span className="text-[13px] text-muted">{t('adm_audit.12')} <span className="num">{r.page}</span> {t('adm_audit.13')} <span className="num">{r.pages}</span></span>
          <Button disabled={r.page >= r.pages} onClick={() => setF({ ...f, page: r.page + 1 })}>{t('adm_audit.14')}</Button>
        </div>
      ) : null}
    </main>
  );
}
