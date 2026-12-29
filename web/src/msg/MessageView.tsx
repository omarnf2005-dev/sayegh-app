// P4-U.1 (docs/migration-plan.md «P4-U: PR plan»): رسالة المنصة كما يراها المتجر، يستعملها المتجر (الشريط والقائمة) ومعاينة اللوحة نفسها،
// كما يطلب phase-4.md («المعاينة كما يراها المتجر، بالمكوّن نفسه»). والنص قطع من text.ts عناصر React، بلا HTML. ولا يستورد من app ولا admin.
import type { ReactNode } from 'react';
import { KIND_LABEL, KIND_MARK, KIND_TONE, kindOf } from './kinds.ts';
import { pieces } from './text.ts';

export type Shown = { id?: string; title: string; body: string; kind: string; starts_at?: number | null };

const BGDT = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', year: 'numeric' });
/** التاريخ بتوقيت بغداد يوماً/شهراً/سنة. */
export const bgDay = (t: number): string => BGDT.format(new Date(t));

export function Body({ text }: { text: string }) {
  return <>{pieces(text).map((p, i) => (p.t === 'br' ? <br key={i} /> : p.t === 'bold' ? <strong key={i}>{p.v}</strong> : <span key={i}>{p.v}</span>))}</>;
}

/** رأس الرسالة ونصها. compact للشريط: العنوان والنص في سطر يلتف. */
export function MessageView({ m, compact = false, actions }: { m: Shown; compact?: boolean; actions?: ReactNode }) {
  const k = kindOf(m.kind);
  return (
    <article data-msg={m.id || ''} data-kind={k} aria-labelledby={m.id ? 'msg_t_' + m.id : undefined}
      className={'flex flex-col gap-1 rounded-ctl border bg-card p-3 ' + KIND_TONE[k] + (compact ? ' text-[14px]' : '')}>
      <div className="flex flex-wrap items-center gap-2">
        <span aria-hidden="true" className="inline-flex min-w-6 justify-center rounded-full border px-1 text-[12px] font-bold">{KIND_MARK[k]}</span>
        <span className="rounded-full border px-2 text-[12px]">{KIND_LABEL[k]}</span>
        <h3 id={m.id ? 'msg_t_' + m.id : undefined} className="flex-1 font-bold text-ink">{m.title}</h3>
        {!compact && m.starts_at ? <span className="num text-[12px] text-muted">{bgDay(m.starts_at)}</span> : null}
        {actions}
      </div>
      <div className="leading-[1.8] text-ink"><Body text={m.body} /></div>
    </article>
  );
}
