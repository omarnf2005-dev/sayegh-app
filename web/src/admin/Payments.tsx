// M3.8.3: المدفوعات في لوحة المنصة كـ paymentsView في public/admin.html، للمالك والمالية (والخادم الحكم):
//  - طلبات الدفع: الحالة بعددها، والبحث (المحل أو رقم العملية أو الإيصال)، والجدول بأعمدة القديمة وأعلامه، والصفحات. والصف يفتح المراجعة
//    (PayPanel)، ومنها «التالي» إلى ما بعده بانتظار المراجعة (واحداً واحداً، التصميم المعتمد على الهاتف).
//  - الاسترداد: الجدول، والصف يفتح القرار (RefundPanel).
//  - طرق الاستلام: الجدول بآخر 4 أرقام كما يعيدها الخادم، والإضافة والتعديل للمالك (MethodForm).
// و?tab= يفتح التبويب، و?status= يبدأ به تصفية الطلبات.
import { useState, type FormEvent } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { can, FLG, KL, PL, PS, RR, type Admin } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { dt, money } from './subs.ts';
import { PAY_DEFAULT, PCOL, payQuery, RCOL, RS, tabOf, TABS, type PayFilter, type PayTab } from './pay.ts';
import { Tag, useLoad } from './parts.tsx';
import { PayPanel, type OrderRow } from './PayPanel.tsx';
import { RefundPanel } from './RefundPanel.tsx';
import { MethodForm, type Method, type Kind } from './MethodForm.tsx';
import { t } from '../i18n/ar-admin.ts';

type Orders = { rows: OrderRow[]; page: number; pages: number; counts: Record<string, number> };
type RefundRow = { id: string; created_at: number; store_name: string; reason: string; order_amount: number; receipt_no: string | null; status: string; refund_amount: number | null };
const SELECT = 'min-h-[46px] rounded-ctl border border-line bg-bg px-3 text-ink';
const TH = 'whitespace-nowrap p-2.5 text-start';
const Table = ({ label, head, children }: { label: string; head: string[]; children: React.ReactNode }) => (
  <section aria-label={label} className="overflow-x-auto rounded-[16px] border border-line bg-card">
    <table className="w-full text-[14px]">
      <thead className="bg-bg text-muted"><tr>{head.map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </section>
);
const Open = ({ onClick, children }: { onClick: () => void; children: React.ReactNode }) => (
  <button type="button" className="font-bold text-gold-ink underline" onClick={onClick}>{children}</button>
);

function fromUrl(): PayFilter {
  const st = new URLSearchParams(location.search).get('status') || '';
  return { ...PAY_DEFAULT, status: st === 'all' || st in PS ? st : PAY_DEFAULT.status };
}

function OrdersTab() {
  const [f, setF] = useState<PayFilter>(fromUrl), [q, setQ] = useState(''), [open, setOpen] = useState<string | null>(null), [order, setOrder] = useState<string[]>([]);
  const { data: r, error, reload } = useLoad(async () => (await adminApi.call('GET', '/payments?' + payQuery(f))).body as unknown as Orders, [f]);
  const search = (e: FormEvent) => { e.preventDefault(); setF({ ...f, q: q.trim(), page: 1 }); };
  return (
    <>
      <form onSubmit={search} className="flex flex-wrap items-end gap-2.5 rounded-[16px] border border-line bg-card p-4">
        <label className="flex flex-col gap-1 text-[13px] text-muted">{t('adm_payments.1')}<select id="pst" className={SELECT} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value, page: 1 })}>
          {[['all', t('adm_payments.2')] as const, ...Object.entries(PS)].map(([k, v]) => <option key={k} value={k}>{v}{r?.counts[k] ? ' (' + r.counts[k] + ')' : ''}</option>)}</select></label>
        <div className="min-w-[220px] flex-1"><Field id="pq" label={t('adm_payments.3')} value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <Button type="submit" tone="primary">{t('adm_payments.4')}</Button>
      </form>
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!r && !error ? <p>{t('common.loading')}</p> : null}
      {r ? (
        <Table label={t('adm_payments.5')} head={[t('adm_payments.6'), t('adm_payments.7'), t('adm_payments.8'), t('adm_payments.9'), t('adm_payments.10'), t('adm_payments.11'), t('adm_payments.12'), t('adm_payments.1')]}>
          {r.rows.length ? r.rows.map((x) => (
            <tr key={x.id} className="border-t border-line">
              <td className="num whitespace-nowrap p-2.5">{dt(x.created_at)}</td>
              <td className="p-2.5"><Open onClick={() => { setOrder(r.rows.map((y) => y.id)); setOpen(x.id); }}>{x.store_name}</Open></td>
              <td className="p-2.5">{KL[x.kind]} · {x.plan_name || ''} · {PL[x.period]}</td>
              <td className="num p-2.5">{money(x.amount_iqd)}{x.discount_iqd ? <span className="block text-[13px] text-muted" dir="ltr">{x.coupon_code} −{money(x.discount_iqd)}</span> : null}</td><td className="num p-2.5">{x.amount_claimed == null ? '—' : money(x.amount_claimed)}</td>
              <td className="p-2.5">{x.method || '—'} <span dir="ltr">{x.reference_no || ''}</span></td>
              <td className="p-2.5"><span className="flex flex-wrap gap-1">{x.flags.map((g) => <Tag key={g} tone="grace">{FLG[g] || g}</Tag>)}</span></td>
              <td className="p-2.5"><Tag tone={PCOL[x.status] || ''}>{PS[x.status] || x.status}</Tag></td>
            </tr>
          )) : <tr><td colSpan={8} className="p-2.5 text-muted">{t('adm_payments.13')}</td></tr>}
        </Table>
      ) : null}
      {r ? (
        <div className="flex items-center justify-center gap-2">
          <Button disabled={r.page <= 1} onClick={() => setF({ ...f, page: r.page - 1 })}>{t('adm_payments.14')}</Button>
          <span className="text-[13px] text-muted">{t('adm_payments.15')} <span className="num">{r.page}</span> {t('adm_payments.16')} <span className="num">{r.pages}</span></span>
          <Button disabled={r.page >= r.pages} onClick={() => setF({ ...f, page: r.page + 1 })}>{t('adm_payments.17')}</Button>
        </div>
      ) : null}
      {open ? <PayPanel id={open} order={order} rows={r?.rows || []} onOpen={setOpen} onClose={() => setOpen(null)} onChanged={reload} /> : null}
    </>
  );
}

function RefundsTab() {
  const [open, setOpen] = useState<string | null>(null);
  const { data: r, error, reload } = useLoad(async () => ((await adminApi.call('GET', '/refunds')).body.rows as RefundRow[]) || [], []);
  return (
    <>
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!r && !error ? <p>{t('common.loading')}</p> : null}
      {r ? (
        <Table label={t('adm_payments.18')} head={[t('adm_payments.6'), t('adm_payments.7'), t('adm_payments.19'), t('adm_payments.20'), t('adm_payments.1'), t('adm_payments.21')]}>
          {r.length ? r.map((x) => (
            <tr key={x.id} className="border-t border-line">
              <td className="num whitespace-nowrap p-2.5">{dt(x.created_at)}</td>
              <td className="p-2.5"><Open onClick={() => setOpen(x.id)}>{x.store_name}</Open></td>
              <td className="p-2.5">{RR[x.reason] || x.reason}</td>
              <td className="p-2.5"><span className="num">{money(x.order_amount)}</span> <span className="num text-[13px] text-muted">{x.receipt_no || ''}</span></td>
              <td className="p-2.5"><Tag tone={RCOL[x.status] || ''}>{RS[x.status] || x.status}</Tag></td>
              <td className="num p-2.5">{x.refund_amount == null ? '—' : money(x.refund_amount)}</td>
            </tr>
          )) : <tr><td colSpan={6} className="p-2.5 text-muted">{t('adm_payments.22')}</td></tr>}
        </Table>
      ) : null}
      {open ? <RefundPanel id={open} onClose={() => setOpen(null)} onChanged={reload} /> : null}
    </>
  );
}

function MethodsTab({ admin }: { admin: Admin }) {
  const [open, setOpen] = useState<Method | 'new' | null>(null);
  const { data: r, error, reload } = useLoad(async () => (await adminApi.all('/payment-methods', ['methods'])) as { methods: Method[]; kinds: Kind[] }, []);
  const owner = can(admin, 'owner');
  return (
    <>
      {owner ? <div><Button tone="primary" onClick={() => setOpen('new')}>{t('adm_payments.23')}</Button></div> : null}
      <Alert tone="info">{t('adm_payments.24')} <b>{t('adm_payments.25')}</b></Alert>
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!r && !error ? <p>{t('common.loading')}</p> : null}
      {r ? (
        <Table label={t('adm_payments.26')} head={[t('adm_payments.27'), t('adm_payments.28'), t('adm_payments.29'), t('adm_payments.30'), t('adm_payments.1')]}>
          {r.methods.length ? r.methods.map((m) => (
            <tr key={m.id} className="border-t border-line">
              <td className="p-2.5">{owner ? <Open onClick={() => setOpen(m)}>{m.label}</Open> : m.label}</td>
              <td className="p-2.5">{m.kind_label}</td><td className="num p-2.5" dir="ltr">{m.account_hint || '—'}</td><td className="p-2.5">{m.account_holder}</td>
              <td className="p-2.5">{m.active ? <Tag tone="active">{t('adm_payments.31')}</Tag> : <Tag tone="readonly">{t('adm_payments.32')}</Tag>}</td>
            </tr>
          )) : <tr><td colSpan={5} className="p-2.5 text-muted">{t('adm_payments.33')}</td></tr>}
        </Table>
      ) : null}
      {open && r ? <MethodForm method={open === 'new' ? null : open} kinds={r.kinds} onClose={() => setOpen(null)} onSaved={reload} /> : null}
    </>
  );
}

export function Payments({ admin }: { admin: Admin }) {
  const [tab, setTab] = useState<PayTab>(() => tabOf(new URLSearchParams(location.search).get('tab')));
  return (
    <main className="flex flex-col gap-3">
      <h1 className="text-[24px] font-extrabold">{t('adm_payments.34')}</h1>
      <nav aria-label={t('adm_payments.35')} className="flex flex-wrap gap-1.5">
        {TABS.map(([k, l]) => <Button key={k} tone={tab === k ? 'primary' : 'plain'} aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</Button>)}
      </nav>
      {tab === 'orders' ? <OrdersTab /> : tab === 'refunds' ? <RefundsTab /> : <MethodsTab admin={admin} />}
    </main>
  );
}
