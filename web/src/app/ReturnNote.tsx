// INV.6 (جزء المرتجع، نص المالك المعتمد 2026-12-30 في مستند نصوص المرتجع، البند 16): ورقة مرتجع البيع المطبوعة، من وسم المرتجع في
// /app/invoices بعد ترقيمه. بالرأس نفسه الذي في فاتورة البيع (الختم واسم المتجر والفرع و«معلومات الفاتورة»)، ثم «مرتجع بيع» برقمه
// و«عن الفاتورة {رقمها}» والتاريخ بتوقيت بغداد، وكل قطعة مرتجعة بمبلغها كما بيعت، و«المبلغ المردود نقداً»، وسطر المالك المعتمد،
// و«نسخة رقمية غير قابلة للتعديل.». ولا ورقة قبل أن يُعطى المرتجع رقمه، لأن الرقم وثيقة قانونية.
import { Button } from '../ui/Button.tsx';
import { f } from './format.ts';
import { infoOf, printed } from '../invoice/info.ts';
import { bdDate, bdTime } from '../invoice/print.ts';
import { branches, brName } from './branches.ts';
import { g } from './items.ts';
import type { Invoice } from './Receipt.tsx';
import { lineId, type InvRet } from './returns.ts';
import { useStored } from './store-hook.ts';
import { useCur } from './currency.ts';
import { t } from '../i18n/t.ts';
import { it } from '../invoice/lang.ts';
import { useInvLang } from './useInvLang.ts';
import { VerifyQr } from './VerifyQr.tsx';

export function ReturnNote({ inv, ret, onClose }: { inv: Invoice; ret: InvRet; onClose: () => void }) {
  const CUR = useCur();
  const s = useStored(), st = (s.st || {}) as { name?: string };
  const info0 = infoOf(localStorage), L = useInvLang(info0), T = (k: Parameters<typeof it>[1]) => it(L, k); // L.13.1: ما يُطبع بلغة الفاتورة
  const info = printed(info0, L);
  const branch = inv.branch_id && branches(s).length > 1 ? brName(s, inv.branch_id) : '';
  const back = (Array.isArray(inv.lines) ? inv.lines : []).filter((l) => ret.items.includes(lineId(l)));
  const row = 'flex justify-between gap-3 text-[14px]';
  return (
    <section aria-labelledby="rn_t" className={'print-area flex flex-col gap-1.5 rounded-[14px] border border-line bg-card p-4' + (L === 'ckb_ar' ? ' inv-ckb' : '')} data-inv-lang={L}>
      {info.logo ? <img id="rn_logo" src={info.logo} alt={t('invinfo.25')} className={'logo-doc mx-auto h-14 max-w-[220px] object-contain' + (info.grey ? ' logo-grey' : '')} /> : null}
      {info.stamp ? <img src={info.stamp} alt={t('retnote.2')} className="mx-auto h-16 w-16 object-contain" /> : null}
      <p className="text-center font-brand text-[30px] leading-none text-gold-ink">{st.name || T('retnote.3')}</p>
      {branch ? <p className="text-center text-[13px] text-muted">{T('retnote.4')} {branch}</p> : null}
      {info.lines.map((l, i) => <p key={i} data-head className="text-center text-[13px] text-muted">{l}</p>)}
      <h2 id="rn_t" className="mt-1 text-center font-extrabold">{T('retnote.5')}</h2>
      <p id="rn_no" className="text-center font-bold num">{T('retnote.6')} {ret.no}</p>
      <p id="rn_inv" className="text-center text-[14px] num">{T('retnote.7')} {inv.no}</p>
      <p className="text-center text-[13px] text-muted num">{T('retnote.8')} {bdDate(ret.t)} · {bdTime(ret.t)}</p>
      {back.map((l, i) => (
        <div key={i} data-line className={row + ' border-t border-dashed border-line pt-2 font-bold'}>
          <span>{l.item.name} · {g(l.item.w)} {T('retnote.9')} {l.item.k} · {l.item.origin}</span><span className="num">{f(l.total)}</span>
        </div>
      ))}
      <div className="flex justify-between border-t border-dashed border-line pt-2 text-[22px] font-extrabold text-gold-ink"><span>{T('retnote.10')}</span><span className="num">{f(ret.total)} {CUR}</span></div>
      <p id="rn_line" className="whitespace-pre-line text-[13px]">{T('retnote.1')}</p>
      <p className="whitespace-pre-line text-[13px] text-muted">{T('retnote.11')}</p>
      {info0.qr ? <VerifyQr token={ret.verify_token} l={L} /> : null}
      <div className="no-print mt-2 grid grid-cols-2 gap-2">
        <Button tone="primary" onClick={() => print()}>{t('retnote.12')}</Button>
        <Button onClick={onClose}>{t('retnote.13')}</Button>
      </div>
    </section>
  );
}
