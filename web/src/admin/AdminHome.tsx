// M3.8.2: الرئيسية في لوحة المنصة كـ homeView في public/admin.html، على التصميم المعتمد: شريط الحالات (رابط إلى المشتركين مصفّين)، وطوابير
// القرار (الإيصالات والاسترداد للمالك والمالية، وما ينتهي خلال 7 أيام)، والقوائم الثلاث من /overview (أول 20 لكلٍّ، ويُقال ذلك عند الحد)،
// وكل صف يفتح تفاصيل المشترك في المشتركين.
import { Alert } from '../ui/Alert.tsx';
import { Link } from '../ui/Link.tsx';
import type { Admin } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { CAP, CAPPED, dd, left, queues } from './subs.ts';
import { Queues, StatusStrip, StatusTag, useLoad } from './parts.tsx';

type Row = { store_id: string; name: string; plan_name?: string; status: string; days_left: number | null; access_ends_at: number | null };
type Overview = { total: number; by_status: Record<string, number>; expiring_paid: Row[]; ending_trials: Row[]; recently_lapsed: Row[]; pending_payments: number; pending_refunds: number };

function List({ id, title, rows }: { id: string; title: string; rows: Row[] }) {
  return (
    <section aria-labelledby={id} className="rounded-[16px] border border-line bg-card p-4">
      <h2 id={id} className="mb-2 text-[17px] font-extrabold">{title}</h2>
      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-[14px]">
            <thead><tr className="text-muted"><th scope="col" className="p-2 text-start">المحل</th><th scope="col" className="p-2 text-start">الباقة</th><th scope="col" className="p-2 text-start">الحالة</th><th scope="col" className="p-2 text-start">المتبقي</th><th scope="col" className="p-2 text-start">ينتهي</th></tr></thead>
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
      ) : <p className="text-[13px] text-muted">لا شيء</p>}
    </section>
  );
}

export function AdminHome({ admin }: { admin: Admin }) {
  const { data: o, error } = useLoad(async () => (await adminApi.call('GET', '/overview')).body as unknown as Overview, []);
  return (
    <main className="flex flex-col gap-3">
      <div><h1 className="text-[24px] font-extrabold">الرئيسية</h1>{o ? <p className="text-[13px] text-muted"><span className="num">{o.total}</span> متجراً</p> : null}</div>
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!o && !error ? <p>جارٍ التحميل…</p> : null}
      {o ? (
        <>
          <StatusStrip by={o.by_status} total={o.total} />
          <Queues items={queues(o, admin)} />
          <List id="h_exp" title="اشتراكات تنتهي خلال 7 أيام" rows={o.expiring_paid} />
          <List id="h_trial" title="تجارب تنتهي خلال 3 أيام" rows={o.ending_trials} />
          <List id="h_lapsed" title="انتهت مؤخراً (آخر 7 أيام)" rows={o.recently_lapsed} />
        </>
      ) : null}
    </main>
  );
}
