// M3.4.1 (خطة M3.4): الإيصال كما show() في public/core.js، على تصميم الإيصال في «العمل دون اتصال» المعتمد: اسم المتجر، ونوع الفاتورة
// ورقمها أو «الرقم يُعطى عند المزامنة»، والوقت والبائع، وسطر لكل قطعة بسعر الغرام وتاريخه (وفي البيع المعدن والمصنعية والوسم)، والدفع
// والقبض، والزبون، والإجمالي، وأن السعر النهائي يعتمده الخادم. والرقم يُقرأ من التخزين، فيظهر حين تُزامَن الفاتورة.
// و«طباعة» تطبع الإيصال وحده (print-area في index.css، القرار 9).
// ومنذ INV.6 (docs/migration-plan.md «12. INV»، «الفاتورة المطبوعة») الفاتورة بالتخطيط المعتمد: الرأس من «معلومات الفاتورة»
// (web/src/invoice/info.ts) بما أُظهر وحده، و«فرع …» حين للمتجر أكثر من فرع، و«فاتورة بيع» أو «ورقة شراء كسر» برقمها أو «رقم مؤقت»
// قبل المزامنة، والتاريخ والساعة بتوقيت بغداد، والزبون بما كُتب منه، والبنود «مفصّلة» أو «مدموجة» كما اختيرت عند البيع (print_mode)،
// والبطاقة بالمصرف أو الجهاز وآخر 4 أرقام، وسطر سياسة الإرجاع إن أُظهر، وتوقيع البائع اختيارياً في ورقة الكسر.
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { waThanks } from './customers.ts';
import { f } from './format.ts';
import { infoOf, printed } from '../invoice/info.ts';
import { bdDate, bdTime, payLine, tempNo } from '../invoice/print.ts';
import { branches, brName } from './branches.ts';
import { g } from './items.ts';
import { changed, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { useCur } from './currency.ts';
import { t } from '../i18n/t.ts';
import { it } from '../invoice/lang.ts';
import { useInvLang } from './useInvLang.ts';
import { VerifyQr } from './VerifyQr.tsx';

type Line = { item: { id?: string; name: string; w: number; k: number; origin: string; note?: string }; gp: number; gp_t?: number; metal: number; wage: number; stamp: number; total: number };
export type Invoice = {
  op_id: string; no: string | null; type: 'sale' | 'scrap'; t: number; by: string; lines: Line[]; total: number;
  pay: string; card_no?: string; customer?: { name: string; id_no: string } | null; cust_id?: string | null;
  print_mode?: string; card_bank?: string | null; card_last4?: string | null; branch_id?: string | null;
  verify_token?: string | null; // L.13.3: رمز التحقق، من الجهاز أو من /invoices?op=1
  returns?: { no: string; t: number; total: number; items: string[]; verify_token?: string }[]; // INV.4: مع /invoices?op=1
};


export function Receipt({ inv, onClose, closeLabel = t('common.close') }: { inv: Invoice; onClose: () => void; closeLabel?: string }) {
  const CUR = useCur();
  const s = useStored(), st = (s.st || {}) as { name?: string; price_source?: string };
  const [sent, setSent] = useState<{ ok: boolean; message: string } | null>(null);
  const all = [...(Array.isArray(s.invL) ? s.invL : []), ...(Array.isArray(s.invS) ? s.invS : [])] as Invoice[];
  // رقم الفاتورة وثيقة قانونية فلا يُعرض بتخمين (مراجعة المنسّق على #225): من فاتورته في التخزين بمعرّف عمليتها وحده، المحلية أو فاتورة
  // الخادم (op_id في /invoices?op=1 منذ M3.4.4). وإن أُرسلت العملية ولم تُقرأ فاتورتها بعد فلا رقم: «يظهر الرقم في الفواتير».
  const no = inv.no || all.find((x) => x.op_id === inv.op_id && x.no)?.no || null, sc = inv.type === 'scrap';
  const queued = (Array.isArray(s.outbox) ? s.outbox : []).some((o) => o.op_id === inv.op_id);
  const vt = inv.verify_token || all.find((x) => x.op_id === inv.op_id && x.verify_token)?.verify_token || null; // L.13.3b
  // M3.4.2: «شكر عبر واتساب» لفاتورة بيع مرتبطة بزبون، لغير المحاسب، كما waThanks (القرار 10)، برقم الفاتورة الذي يعرضه الإيصال وحده.
  const thanks = !sc && !!inv.cust_id && s.auth?.user.role !== 'accountant';
  const thank = () => {
    const r = waThanks(localStorage, s, inv, no); setSent(r);
    if (r.ok) { changed(); requestSync(); if (r.link) open(r.link, '_blank', 'noopener'); }
  };
  const info0 = infoOf(localStorage), L = useInvLang(info0), T = (k: Parameters<typeof it>[1], v?: Parameters<typeof it>[2]) => it(L, k, v); // L.13.1: ما يُطبع بلغة الفاتورة
  const info = printed(info0, L), combined = !sc && inv.print_mode === 'combined';
  const saved = inv.cust_id ? ((Array.isArray(s.cu) ? s.cu : []) as { id: string; name?: string; phone?: string }[]).find((x) => x.id === inv.cust_id) : undefined;
  const cuName = inv.customer?.name || saved?.name || '', cuPhone = saved?.phone || '', cuId = inv.customer?.id_no || '';
  const branch = inv.branch_id && branches(s).length > 1 ? brName(s, inv.branch_id) : '';
  const row = 'flex justify-between gap-3 text-[14px]';
  return (
    <section aria-labelledby="rc_t" className={'print-area flex flex-col gap-1.5 rounded-[14px] border border-line bg-card p-4' + (L === 'ckb_ar' ? ' inv-ckb' : '')} data-inv-lang={L}>
      {info.logo ? <img id="rc_logo" src={info.logo} alt={t('invinfo.25')} className={'logo-doc mx-auto h-14 max-w-[220px] object-contain' + (info.grey ? ' logo-grey' : '')} /> : null}
      {info.stamp ? <img id="rc_stamp" src={info.stamp} alt={t('receipt.1')} className="mx-auto h-16 w-16 object-contain" /> : null}
      <p className="text-center font-brand text-[30px] leading-none text-gold-ink">{st.name || T('receipt.2')}</p>
      {branch ? <p id="rc_br" className="text-center text-[13px] text-muted">{T('receipt.3')} {branch}</p> : null}
      {info.lines.map((l, i) => <p key={i} data-head className="text-center text-[13px] text-muted">{l}</p>)}
      <h2 id="rc_t" className="mt-1 text-center font-extrabold">{sc ? T('receipt.4') : T('receipt.5')}</h2>
      <p id="rc_no" className="text-center font-bold num">{no ? T('receipt.6') + ' ' + no : T('receipt.7') + ' ' + tempNo(inv.op_id, L)}</p>
      {no ? null : <p className="whitespace-pre-line rounded-ctl border border-dashed border-gold px-2 py-1 text-center text-[14px] text-gold-ink">{queued ? T('receipt.8') : T('receipt.9')}</p>}
      <p className="text-center text-[13px] text-muted num">{T('receipt.10')} {bdDate(inv.t)} · {bdTime(inv.t)} {T('receipt.11')} {inv.by}</p>
      {cuName || cuPhone || cuId ? (
        <div id="rc_cu" className="flex flex-col border-t border-dashed border-line pt-2 text-[14px]">
          {cuName ? <span>{T('receipt.12')} {cuName}</span> : null}{cuPhone ? <span className="num">{T('receipt.13')} {cuPhone}</span> : null}{cuId ? <span className="num">{T('receipt.14')} {cuId}</span> : null}
        </div>
      ) : null}
      {inv.lines.map((l, i) => (
        <div key={i} data-line className="flex flex-col gap-0.5 border-t border-dashed border-line pt-2">
          <div className={row + ' font-bold'}><span>{sc ? T('receipt.15', { v0: g(l.item.w), k: l.item.k }) : T('receipt.16', { name: l.item.name, v1: g(l.item.w), k: l.item.k, origin: l.item.origin })}</span><span className="num">{sc ? null : f(l.total)}</span></div>
          {!sc && l.item.note ? <p className="text-[13px] text-muted">{l.item.note}</p> : null}
          {combined ? null : <div className={row + ' text-muted'}><span>{T('receipt.17')} {bdDate(l.gp_t || inv.t)})</span><span className="num">{f(l.gp)}</span></div>}
          {sc ? <div className={row + ' text-muted'}><span>{T('receipt.18')}</span><span className="num">{f(l.total)}</span></div> : combined ? null : (
            <>
              <div className={row + ' text-muted'}><span>{T('receipt.19')}</span><span className="num">{f(l.metal)}</span></div>
              <div className={row + ' text-muted'}><span>{T('receipt.20')}</span><span className="num">{f(l.wage)}</span></div>
              <div className={row + ' text-muted'}><span>{T('receipt.21')}</span><span className="num">{f(l.stamp)}</span></div>
            </>
          )}
        </div>
      ))}
      <div className={row + ' border-t border-dashed border-line pt-2'}><span>{T('receipt.22')}</span><span id="rc_pay" className="num">{payLine(inv, L)}</span></div>
      <div className="flex justify-between border-t border-dashed border-line pt-2 text-[22px] font-extrabold text-gold-ink"><span>{sc ? T('receipt.23') : T('receipt.24')}</span><span className="num">{f(inv.total)} {CUR}</span></div>
      {sc ? <p id="rc_sign" className="pt-3 text-[14px]">{T('receipt.25')}</p> : null}
      {info.policy ? <p id="rc_policy" className="text-[13px]">{info.policy}</p> : null}
      {no ? null : <p className="whitespace-pre-line text-[13px] text-muted">{T('receipt.26')}</p>}
      <p className="whitespace-pre-line text-[13px] text-muted">{T('receipt.27')}</p>
      {st.price_source === 'iqwealth' ? <p className="text-[13px] text-muted">{T('receipt.28')}</p> : null}
      {info0.qr ? <VerifyQr token={vt} l={L} /> : null}
      {sent ? <div className="no-print"><Alert tone={sent.ok ? 'ok' : 'bad'}>{sent.message}</Alert></div> : null}
      <div className="no-print mt-2 grid grid-cols-2 gap-2">
        <Button tone="primary" onClick={() => print()}>{t('receipt.29')}</Button>
        {thanks ? <Button onClick={thank}>{t('receipt.30')}</Button> : null}
        <Button onClick={onClose}>{closeLabel}</Button>
      </div>
    </section>
  );
}
