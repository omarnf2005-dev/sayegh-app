// M3.8.2: قطع مشتركة بين شاشات لوحة المنصة بعناصر التصميم المعتمد: وسم الحالة بلونه، وشريط الحالات، وطوابير القرار، والقراءة من الخادم
// (useLoad: تحميل ورسالة الخطأ وإعادة القراءة).
import { useCallback, useEffect, useState } from 'react';
import { Link } from '../ui/Link.tsx';
import { Button } from '../ui/Button.tsx';
import { SL } from './labels.ts';
import { strip, type Queue } from './subs.ts';
import { navigate } from '../app/route.ts';
import { t } from '../i18n/ar-admin.ts';

const TONE: Record<string, string> = {
  active: 'text-ok border-ok', trial: 'text-muted border-line', grace: 'text-warn border-warn', readonly: 'text-warn border-warn',
  expired: 'text-bad border-bad', suspended: 'text-ink border-line', cancelled_pending: 'text-warn border-warn',
};
/** وسم بلون حالة اشتراك (tone) ونصّ آخر، لحالات الدفع والاسترداد والطرق (M3.8.3). وهو inline-block بارتفاع سطر صريح (20 بكسل)، لأن
 *  inline-flex كان يُنزل الوسم تحت إطاره في صور اللوحة على Chromium (ملاحظة المنسّق، 2026-12-25). */
export function Tag({ tone, children }: { tone: string; children: React.ReactNode }) {
  return <span className={'inline-block whitespace-nowrap rounded-full border px-2.5 align-middle text-[12px] font-bold leading-5 ' + (TONE[tone] || 'text-ink border-line')}>{children}</span>;
}
export function StatusTag({ status }: { status: string }) {
  return <Tag tone={status}>{SL[status] || status}</Tag>;
}
const COUNT: Record<string, string> = { active: 'text-ok', grace: 'text-warn', readonly: 'text-warn', expired: 'text-bad', cancelled_pending: 'text-warn' };

/** شريط الحالات. في الرئيسية كل حالة رابط إلى المشتركين مصفّين بها، وفي المشتركين (onPick) زر يصفّي الجدول، والحالية مُعلَّمة. */
export function StatusStrip({ by, total, current, onPick }: { by: Record<string, number>; total: number; current?: string; onPick?: (status: string) => void }) {
  const box = (on: boolean) => 'rounded-[14px] border bg-card px-3 py-2.5 text-start text-ink no-underline ' + (on ? 'border-gold outline outline-2 outline-gold' : 'border-line');
  const body = (x: { label: string; status: string; count: number }) => (<>
    <span className="block text-[13px] text-muted">{x.label}</span>
    <span className={'num block text-[20px] font-extrabold ' + (x.count ? COUNT[x.status] || '' : '')}>{x.count}</span>
  </>);
  return (
    <nav aria-label={t('adm_parts.1')} className="m-stagger grid grid-cols-3 gap-2 md:grid-cols-7">
      {strip(by, total).map((x) => onPick ? (
        <button key={x.status || 'all'} type="button" aria-pressed={current === x.status} onClick={() => onPick(x.status)} className={box(current === x.status)}>{body(x)}</button>
      ) : (
        <Link key={x.status || 'all'} to={'/admin/subs' + (x.status ? '?status=' + x.status : '')} className={box(false)}>{body(x)}</Link>
      ))}
    </nav>
  );
}

/** طوابير القرار أعلى الصفحة. */
export function Queues({ items }: { items: Queue[] }) {
  return (
    <div className="m-stagger grid gap-2.5 md:grid-cols-3">
      {items.map((q) => (
        <section key={q.key} aria-label={q.title} className="flex items-center gap-2.5 rounded-[16px] border border-line bg-card px-3.5 py-3">
          <div className="flex-1"><b>{q.title}</b><p className="text-[13px] text-muted">{q.note}</p></div>
          <Button tone={q.key === 'payments' ? 'primary' : 'plain'} onClick={() => navigate(q.to)}>{q.action}</Button>
        </section>
      ))}
    </div>
  );
}

/** قراءة من الخادم: القيمة أو رسالة الخطأ، وreload لإعادتها. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | null; error: string; reload: () => void } {
  const [data, setData] = useState<T | null>(null), [error, setError] = useState(''), [n, setN] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps);
  useEffect(() => {
    let live = true;
    run().then((d) => { if (live) { setData(d); setError(''); } }, (e) => { if (live) setError(e instanceof Error ? e.message : t('common.error')); });
    return () => { live = false; };
  }, [run, n]);
  return { data, error, reload: () => setN((x) => x + 1) };
}
