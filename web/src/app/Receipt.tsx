// M3.4.1 (خطة M3.4): الإيصال كما show() في public/core.js، على تصميم الإيصال في «العمل دون اتصال» المعتمد: اسم المتجر، ونوع الفاتورة
// ورقمها أو «الرقم يُعطى عند المزامنة»، والوقت والبائع، وسطر لكل قطعة بسعر الغرام وتاريخه (وفي البيع المعدن والمصنعية والوسم)، والدفع
// والقبض، والزبون، والإجمالي، وأن السعر النهائي يعتمده الخادم. والرقم يُقرأ من التخزين، فيظهر حين تُزامَن الفاتورة.
// و«طباعة» تطبع الإيصال وحده (print-area في index.css، القرار 9).
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { waThanks } from './customers.ts';
import { dt, f, tm } from './format.ts';
import { g } from './items.ts';
import { changed, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';

type Line = { item: { name: string; w: number; k: number; origin: string }; gp: number; gp_t?: number; metal: number; wage: number; stamp: number; total: number };
export type Invoice = {
  op_id: string; no: string | null; type: 'sale' | 'scrap'; t: number; by: string; lines: Line[]; total: number;
  pay: string; card_no?: string; customer?: { name: string; id_no: string } | null; cust_id?: string | null;
};

export function Receipt({ inv, onClose, closeLabel = 'إغلاق' }: { inv: Invoice; onClose: () => void; closeLabel?: string }) {
  const s = useStored(), st = (s.st || {}) as { name?: string; price_source?: string };
  const [sent, setSent] = useState<{ ok: boolean; message: string } | null>(null);
  const all = [...(Array.isArray(s.invL) ? s.invL : []), ...(Array.isArray(s.invS) ? s.invS : [])] as Invoice[];
  // رقم الفاتورة وثيقة قانونية فلا يُعرض بتخمين (مراجعة المنسّق على #225): من الفاتورة المحلية بمعرّف عمليتها، وإلا من فاتورة الخادم
  // (بلا معرّف العملية حتى M3.4.4) بنوعها ووقتها (وقت العملية، ما لم يسبق وقت الخادم) والبائع والإجمالي، إن طابقت فاتورة واحدة بالضبط.
  // وإن طابقت أكثر من واحدة، أو أُرسلت العملية ولم تُقرأ فاتورتها بعد، فلا رقم: «يظهر الرقم في الفواتير».
  const local = all.find((x) => x.op_id === inv.op_id && x.no);
  const rows = all.filter((x) => !x.op_id && x.type === inv.type && x.t === inv.t && x.by === inv.by && x.total === inv.total);
  const no = inv.no || local?.no || (rows.length === 1 ? rows[0]!.no : null), sc = inv.type === 'scrap';
  const queued = (Array.isArray(s.outbox) ? s.outbox : []).some((o) => o.op_id === inv.op_id);
  // M3.4.2: «شكر عبر واتساب» لفاتورة بيع مرتبطة بزبون، لغير المحاسب، كما waThanks (القرار 10)، برقم الفاتورة الذي يعرضه الإيصال وحده.
  const thanks = !sc && !!inv.cust_id && s.auth?.user.role !== 'accountant';
  const thank = () => {
    const r = waThanks(localStorage, s, inv, no); setSent(r);
    if (r.ok) { changed(); requestSync(); if (r.link) open(r.link, '_blank', 'noopener'); }
  };
  const row = 'flex justify-between gap-3 text-[14px]';
  return (
    <section aria-labelledby="rc_t" className="print-area flex flex-col gap-1.5 rounded-[14px] border border-line bg-card p-4">
      <p className="text-center font-brand text-[30px] leading-none text-gold-ink">{st.name || 'ذَهَب'}</p>
      <h2 id="rc_t" className="text-center font-extrabold">فاتورة {sc ? 'شراء كسر' : 'بيع'}{no ? ' ' + no : ''}</h2>
      {no ? null : <p className="rounded-ctl border border-dashed border-gold px-2 py-1 text-center text-[14px] text-gold-ink">{queued ? 'الرقم يُعطى عند المزامنة' : 'يظهر الرقم في الفواتير'}</p>}
      <p className="text-center text-[13px] text-muted num">{dt(inv.t)} · {tm(inv.t)} · البائع: {inv.by}</p>
      {inv.lines.map((l, i) => (
        <div key={i} className="flex flex-col gap-0.5 border-t border-dashed border-line pt-2">
          <div className={row + ' font-bold'}><span>{l.item.name} {g(l.item.w)} غ · عيار {l.item.k} · {l.item.origin}</span><span className="num">{f(l.total)}</span></div>
          <div className={row + ' text-muted'}><span>سعر الغرام (بتاريخ {dt(l.gp_t || inv.t)})</span><span className="num">{f(l.gp)}</span></div>
          {sc ? null : (
            <>
              <div className={row + ' text-muted'}><span>معدن</span><span className="num">{f(l.metal)}</span></div>
              <div className={row + ' text-muted'}><span>مصنعية</span><span className="num">{f(l.wage)}</span></div>
              <div className={row + ' text-muted'}><span>وسم</span><span className="num">{f(l.stamp)}</span></div>
            </>
          )}
        </div>
      ))}
      <div className={row + ' border-t border-dashed border-line pt-2'}><span>الدفع</span><span>{inv.pay === 'card' ? 'POS #' + (inv.card_no || '') : 'نقدي'} · القبض مؤكد ✓</span></div>
      {inv.customer ? <div className={row}><span>الزبون</span><span>{inv.customer.name} · {inv.customer.id_no}</span></div> : null}
      <div className="flex justify-between border-t border-dashed border-line pt-2 text-[22px] font-extrabold text-gold-ink"><span>{sc ? 'المدفوع للزبون' : 'الإجمالي'}</span><span className="num">{f(inv.total)} د.ع</span></div>
      <p className="text-[13px] text-muted">السعر النهائي يعتمده الخادم عند المزامنة. نسخة رقمية غير قابلة للتعديل.</p>
      {st.price_source === 'iqwealth' ? <p className="text-[13px] text-muted">أسعار الذهب: IQWealth — iraqsm.com</p> : null}
      {sent ? <div className="no-print"><Alert tone={sent.ok ? 'ok' : 'bad'}>{sent.message}</Alert></div> : null}
      <div className="no-print mt-2 grid grid-cols-2 gap-2">
        <Button tone="primary" onClick={() => print()}>طباعة</Button>
        {thanks ? <Button onClick={thank}>شكر عبر واتساب</Button> : null}
        <Button onClick={onClose}>{closeLabel}</Button>
      </div>
    </section>
  );
}
