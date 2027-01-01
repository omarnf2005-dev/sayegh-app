// M3.8.2: الرئيسية في لوحة المنصة كـ homeView في public/admin.html، على التصميم المعتمد: شريط الحالات (رابط إلى المشتركين مصفّين)، وطوابير
// القرار (الإيصالات والاسترداد للمالك والمالية، وما ينتهي خلال 7 أيام)، والقوائم الثلاث من /overview (أول 20 لكلٍّ، ويُقال ذلك عند الحد)،
// وكل صف يفتح تفاصيل المشترك في المشتركين.
import { Alert } from '../ui/Alert.tsx';
import { Link } from '../ui/Link.tsx';
import type { Admin } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { CAP, CAPPED, dd, left, queues } from './subs.ts';
import { Queues, StatusStrip, StatusTag, useLoad } from './parts.tsx';
import { t } from '../i18n/ar-admin.ts';

type Row = { store_id: string; name: string; plan_name?: string; status: string; days_left: number | null; access_ends_at: number | null };
type Overview = { total: number; by_status: Record<string, number>; expiring_paid: Row[]; ending_trials: Row[]; recently_lapsed: Row[]; pending_payments: number; pending_refunds: number };

function List({ id, title, rows }: { id: string; title: string; rows: Row[] }) {
  return (
    <section aria-labelledby={id} className="rounded-[16px] border border-line bg-card p-4">
      <h2 id={id} className="mb-2 text-[17px] font-extrabold">{title}</h2>
      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-[14px]">
            <thead><tr className="text-muted"><th scope="col" className="p-2 text-start">{t('adm_adminhome.1')}</th><th scope="col" className="p-2 text-start">{t('adm_adminhome.2')}</th><th scope="col" className="p-2 text-start">{t('adm_adminhome.3')}</th><th scope="col" className="p-2 text-start">{t('adm_adminhome.4')}</th><th scope="col" className="p-2 text-start">{t('adm_adminhome.5')}</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.store_id} className="border-t border-line">
                  <td className="p-2"><Link to={'/admin/subs?id=' + encodeURIComponent(r.store_id)} className="font-bold">{r.name}</Link></td>
                  <td className="p-2">{r.plan_name || ''}</td><td className="p-2"><StatusTag status={r.status} /></td>
                  <td className="num p-2">{left(r.days_left)}</td><td className="num p-2">{dd(r.access_ends_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length >= CAP ? <p className="mt-2 text-[13px] text-muted">{CAPPED}</p> : null}
        </div>
      ) : <p className="text-[13px] text-muted">{t('adm_adminhome.6')}</p>}
    </section>
  );
}

type DbSize = { bytes: number; limit: number; pct: number; level: 'ok' | 'warn' | 'full' };
const mb = (b: number) => Math.round(b / 1048576) + ' MB';

export function AdminHome({ admin }: { admin: Admin }) {
  const { data: o, error } = useLoad(async () => (await adminApi.call('GET', '/overview')).body as unknown as Overview, []);
  // M1 (المراجعة الهندسية 2027-01-01؛ نصّا التنبيه بموافقة المالك 2027-01-01): حجم القاعدة مقابل حدّ الاستضافة، لمالك المنصة وحده
  const { data: sz } = useLoad(async () => (admin.role === 'owner' ? (await adminApi.call('GET', '/db-size')).body as unknown as DbSize : null), [admin.role]);
  return (
    <main className="flex flex-col gap-3">
      <div><h1 className="text-[24px] font-extrabold">{t('adm_adminhome.7')}</h1>{o ? <p className="text-[13px] text-muted"><span className="num">{o.total}</span> {t('adm_adminhome.8')}</p> : null}</div>
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {sz && sz.level !== 'ok' ? <Alert tone={sz.level === 'full' ? 'bad' : 'warn'}>{t(sz.level === 'full' ? 'adm_adminhome.13' : 'adm_adminhome.12', { pct: sz.pct, used: mb(sz.bytes), limit: mb(sz.limit) })}</Alert> : null}
      {!o && !error ? <p>{t('common.loading')}</p> : null}
      {o ? (
        <>
          <StatusStrip by={o.by_status} total={o.total} />
          <Queues items={queues(o, admin)} />
          <List id="h_exp" title={t('adm_adminhome.9')} rows={o.expiring_paid} />
          <List id="h_trial" title={t('adm_adminhome.10')} rows={o.ending_trials} />
          <List id="h_lapsed" title={t('adm_adminhome.11')} rows={o.recently_lapsed} />
        </>
      ) : null}
    </main>
  );
}
