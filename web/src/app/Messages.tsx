// M3.9.1 (خطة M3.9، القرار 3): رسائل واتساب /app/messages للمالك وحده، كما V.wa في public/mods1.js وبعناصر التصاميم المعتمدة (لا تصميم
// لها، وتصميمها الجديد في P4): «كيف يعمل» ورقم المدير، ثم «جاهزة للإرسال» بـ «فتح واتساب» و«إهمال»، و«فُتحت وتنتظر تأكيد الإرسال»
// بـ «إعادة الفتح» و«تم الإرسال ✓»، و«تذكيرات أمانات مقترحة» بـ «تجهيز وفتح واتساب»، و«سجل الإرسال (آخر 15)». ومنطقها في messages.ts.
// ولا أزرار قبل القراءة الأولى (hasRead).
import { useState, type ReactNode } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { dt, tm } from './format.ts';
import { canSee, markWa, nameOf, openWa, prepare, SENT_SHOWN, suggestions, waGroups, type Wa } from './messages.ts';
import { changed, hasRead, useStored } from './store-hook.ts';
import { TPL_LBL } from './templates.ts';
import { requestSync } from './useSync.ts';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const TAG = 'inline-flex whitespace-nowrap rounded-full border px-2.5 text-[12px] font-bold ';
const ROW = 'flex flex-col gap-2 border-b border-line py-3 last:border-0 md:flex-row md:items-center';

function Card({ id, title, n, children, empty }: { id: string; title: string; n?: number; children: ReactNode[]; empty: string }) {
  return (
    <section aria-labelledby={id} className={CARD}>
      <h2 id={id} className="text-[16px] font-extrabold">{title}{n === undefined ? '' : ' (' + n + ')'}</h2>
      {children.length ? <ul>{children}</ul> : <p className="py-2 text-[13px] text-muted">{empty}</p>}
    </section>
  );
}
const Kind = ({ k, tone = 'border-line text-muted' }: { k: string; tone?: string }) => <span className={TAG + tone}>{TPL_LBL[k] || k}</span>;

export function Messages() {
  const s = useStored(), write = hasRead(s), [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  if (!canSee(s)) return <AppShell section="cu"><h1 className="text-screen font-extrabold">رسائل واتساب</h1><Alert>رسائل واتساب للمالك.</Alert></AppShell>;
  const g = waGroups(s), sg = suggestions(s), mgr = String(((s.st || {}) as { manager_wa?: string }).manager_wa || '');
  const done = () => { changed(); requestSync(); };
  const go = (w: Wa) => { const link = openWa(localStorage, s, w.id); done(); if (link) open(link, '_blank', 'noopener'); };
  const mark = (w: Wa, st: 'sent' | 'dismissed') => { markWa(localStorage, w.id, st); done(); };
  const who = (w: Wa) => <b>{nameOf(s, w)}</b>;

  return (
    <AppShell section="cu">
      <div className="flex items-center gap-2.5">
        <h1 className="flex-1 text-screen font-extrabold">رسائل واتساب</h1>
        <Link to="/customers" className="font-bold">الزبائن</Link>
      </div>
      <Alert>
        كيف يعمل: يضغط المدير «فتح واتساب» فيُفتح تطبيق واتساب على جهازه والرسالة مكتوبة وجاهزة، ويضغط هو زر الإرسال داخل واتساب فتصل الرسالة من رقمه الشخصي إلى رقم الزبون. لا يُرسل النظام شيئاً تلقائياً.
        <span className="mt-1 block">{mgr ? <>رقم المدير المعتمد: <b className="num">{mgr}</b> (يجب أن يكون واتساب هذا الرقم هو المفعّل على جهاز المدير).</> : <b className="text-warn">لم يُضبط رقم واتساب المدير بعد — أضفه من <Link to="/store-settings">إعدادات المتجر</Link>.</b>}</span>
      </Alert>
      {!write ? <Alert tone="warn">لم تُقرأ بيانات المتجر على هذا الجهاز بعد: اتصل بالخادم مرة لتظهر الرسائل.</Alert> : null}
      {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}
      <Card id="wa_q" title="جاهزة للإرسال" n={g.pending.length} empty="لا رسائل بانتظار الإرسال">
        {g.pending.map((w) => (
          <li key={w.id} data-wa={w.id} className={ROW}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">{who(w)} <Kind k={w.kind} /></div>
              <p className="whitespace-pre-wrap text-[13px] text-muted">{w.text}</p>
              <p className="num text-[12px] text-muted">جهّزها {w.by || ''} · {tm(w.t)}</p>
            </div>
            {write ? <div className="grid grid-cols-2 gap-1.5 md:flex"><Button write tone="primary" className="min-h-[44px]" onClick={() => go(w)}>فتح واتساب</Button><Button write className="min-h-[44px]" onClick={() => mark(w, 'dismissed')}>إهمال</Button></div> : null}
          </li>
        ))}
      </Card>
      <Card id="wa_o" title="فُتحت وتنتظر تأكيد الإرسال" n={g.opened.length} empty="—">
        {g.opened.map((w) => (
          <li key={w.id} data-wa={w.id} className={ROW}>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{who(w)} <Kind k={w.kind} /></div>
            {write ? <div className="grid grid-cols-2 gap-1.5 md:flex"><Button write className="min-h-[44px]" onClick={() => go(w)}>إعادة الفتح</Button><Button write tone="primary" className="min-h-[44px]" onClick={() => mark(w, 'sent')}>تم الإرسال ✓</Button></div> : null}
          </li>
        ))}
      </Card>
      <Card id="wa_s" title="تذكيرات أمانات مقترحة" n={sg.length} empty="لا تذكيرات مستحقة الآن (قبل 3 أيام · يوم الاستحقاق · بعد التأخير أسبوعاً)">
        {sg.map(({ a, k, ref }) => (
          <li key={ref} data-sg={a.item_id} className={ROW}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2"><b>{a.customer}</b> <Kind k={k} tone={k === 'amanat_late' ? 'border-bad text-bad' : 'border-warn text-warn'} /></div>
              <p className="num text-[13px] text-muted">{a.name ? a.name + ' · ' : ''}استحقاق {a.due}</p>
            </div>
            {write ? <Button write tone="primary" className="min-h-[44px]" onClick={() => {
              const r = prepare(localStorage, s, a); setNote({ tone: r.ok ? 'ok' : 'bad', text: r.message });
              if (r.ok) { done(); if (r.link) open(r.link, '_blank', 'noopener'); }
            }}>تجهيز وفتح واتساب</Button> : null}
          </li>
        ))}
      </Card>
      <Card id="wa_l" title={'سجل الإرسال (آخر ' + SENT_SHOWN + ')'} empty="لا سجل بعد">
        {g.sent.map((w) => (
          <li key={w.id} data-wa={w.id} className="flex justify-between gap-2 border-b border-line py-2 text-[14px] last:border-0">
            <span>{nameOf(s, w)} · {TPL_LBL[w.kind] || w.kind}</span><span className="num text-[13px] text-muted">{dt(w.t)} {tm(w.t)}</span>
          </li>
        ))}
      </Card>
    </AppShell>
  );
}
