// INV.7 (docs/migration-plan.md «12. INV»): شاشة مرتجع البيع من الفاتورة في /app/invoices، للمالك ولمدير الفرع في فرعه (returns.ts).
// تختار القطع التي يعيدها الزبون، وتعرض المبلغ المردود نقداً كما بيعت، و«اعتماد المرتجع» بتأكيد يذكر المبلغ وعدد القطع، ثم sale.return في
// الطابور ومزامنة. والقطعة التي أُرجعت تظهر برقم مرتجعها ولا تُختار. والرقم R يُعطى عند المزامنة، والقطع تعود «جديد» من القراءة التالية.
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { enqueue } from '../client/index.ts';
import { f } from './format.ts';
import { g } from './items.ts';
import type { Invoice } from './Receipt.tsx';
import { lineId, refundOf, RETURN_OP, returned, returnPayload, returnProblem } from './returns.ts';
import { changed } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { useCur } from './currency.ts';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const TAG = 'inline-flex whitespace-nowrap rounded-full border border-line bg-card px-2.5 text-[12px] font-bold text-muted';

export function ReturnPanel({ inv, onClose }: { inv: Invoice; onClose: () => void }) {
  const CUR = useCur();
  const [ids, setIds] = useState<string[]>([]), [err, setErr] = useState(''), [done, setDone] = useState(false);
  const back = returned(inv), list = Array.isArray(inv.lines) ? inv.lines : [], total = refundOf(inv, ids);
  const toggle = (id: string) => { setErr(''); setIds(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]); };
  const go = () => {
    const e = returnProblem(inv, ids);
    if (e) { setErr(e); return; }
    if (!confirm('سيُردّ ' + f(total) + ' ' + CUR + ' نقداً، وتعود ' + ids.length + ' قطعة إلى المخزون. لا يُلغى المرتجع بعد اعتماده.')) return;
    try {
      enqueue(localStorage, RETURN_OP, returnPayload(inv, ids), undefined, (inv.no || '') + ' · ' + ids.length + ' قطعة · ' + total);
    } catch (x) { setErr(x instanceof Error ? x.message : String(x)); return; }
    setDone(true); changed(); requestSync();
  };
  return (
    <section aria-labelledby="rt_h" className={CARD + ' flex max-w-[640px] flex-col gap-3'}>
      <h2 id="rt_h" className="text-[18px] font-extrabold">مرتجع من الفاتورة <span className="num">{inv.no}</span></h2>
      {done ? (
        <Alert tone="ok">سُجّل المرتجع. يُعطى رقمه عند المزامنة، ويظهر في الفاتورة.</Alert>
      ) : (
        <>
          <p className="text-[14px] text-muted">اختر القطع التي يعيدها الزبون. يُردّ ما بيعت به نقداً، وتعود القطع إلى المخزون «جديد».</p>
          <ul className="flex flex-col">
            {list.map((l, i) => {
              const id = lineId(l), no = back.get(id);
              return (
                <li key={id || i} data-item={id} className="flex flex-wrap items-center gap-3 border-b border-line py-2 last:border-b-0">
                  <label className="flex min-w-0 flex-1 items-center gap-2">
                    <input type="checkbox" checked={ids.includes(id)} disabled={!!no || !id} onChange={() => toggle(id)} className="h-5 w-5" />
                    <span className="min-w-0">{l.item.name} <span className="num text-[13px] text-muted">{g(l.item.w)} غ · عيار {l.item.k}</span></span>
                  </label>
                  {no ? <span className={TAG}>أُرجعت (<span className="num">{no}</span>)</span> : null}
                  <b className="num">{f(l.total)}</b>
                </li>
              );
            })}
          </ul>
          <div className="flex justify-between gap-3 border-t border-line pt-2 font-extrabold"><span>المبلغ المردود نقداً</span><span className="num">{f(total)} {CUR}</span></div>
          {err ? <Alert tone="bad">{err}</Alert> : null}
          <div className="flex flex-wrap gap-2"><Button tone="primary" write onClick={go}>اعتماد المرتجع</Button></div>
        </>
      )}
      <div><Button onClick={onClose}>رجوع إلى الفواتير</Button></div>
    </section>
  );
}
