// M3.9.3 (خطة M3.9، القرار 5): «المراجعة» /app/review للمالك والبائع، كما V.rv في public/core.js وبعناصر التصاميم المعتمدة (لا تصميم لها):
// العمليات التي رُفضت أو تعارضت عند المزامنة و«تمت المراجعة» (من التخزين المشترك، فتختفي في الواجهتين)، وتعارضات الخادم المفتوحة للمالك
// و«تمت المعالجة» و«عرض المزيد»، وسجل المزامنة (آخر 25). في قسم «الإدارة» كما في القديمة. ومنطقها في review.ts.
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { AppShell } from './AppShell.tsx';
import { dt, tm } from './format.ts';
import { branchOnly } from './branches.ts';
import { canSee, cfOf, seesCf, cfType, moreCf, rejOf, rejTag, resolve, reviewed, slOf, slTag, type Rej } from './review.ts';
import { api } from './session.ts';
import { changed, useStored } from './store-hook.ts';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const TAG = 'inline-block whitespace-nowrap rounded-full border px-2.5 align-middle text-[12px] font-bold leading-5 ';
const tone = (st: string) => (st === 'applied' ? 'border-line text-muted' : st === 'conflict' ? 'border-warn text-warn' : 'border-bad text-bad');
const ROW = 'flex flex-col gap-2 border-b border-line py-3 last:border-0 md:flex-row md:items-center';

export function Review() {
  const s = useStored(), mgr = s.auth?.user.role === 'manager', cfs = seesCf(s), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  if (!canSee(s)) return <AppShell section="admin"><h1 className="text-screen font-extrabold">المراجعة</h1><Alert>المراجعة للمالك ومدير الفرع والبائع.</Alert></AppShell>;
  const rej = rejOf(s), cf = cfOf(s), sl = slOf(s), allSl = Array.isArray(s.sl) ? s.sl.length : 0;
  const done = (r: Rej, i: number) => { reviewed(localStorage, r, i); changed(); };
  const run = async (fn: () => Promise<string | null>) => { setBusy(true); setErr(''); const e = await fn(); setErr(e || ''); setBusy(false); changed(); };

  return (
    <AppShell section="admin">
      <h1 className="text-screen font-extrabold">المراجعة</h1>
      {mgr ? <p className="text-[13px] text-muted">{branchOnly(s)}</p> : null}
      <section aria-labelledby="rv_r" className={CARD}>
        <h2 id="rv_r" className="text-[16px] font-extrabold">عمليات رُفضت أو تعارضت عند المزامنة{rej.length ? ' (' + rej.length + ')' : ''}</h2>
        {rej.length ? <ul>{rej.map((r, i) => (
          <li key={i + ':' + r.t} data-rej={i} className={ROW}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2"><b>{r.type}</b> <span className={TAG + tone(r.status)}>{rejTag(r)}</span></div>
              <p className="text-[13px] text-muted">{r.msg || ''}</p>
            </div>
            <Button className="min-h-[44px]" onClick={() => done(r, i)}>تمت المراجعة</Button>
          </li>
        ))}</ul> : <Alert tone="ok">لا شيء بحاجة لمراجعة ✓</Alert>}
        <p className="mt-2 text-[13px] text-muted">العملية المرفوضة لا أثر لها في المخزون ولا في الفواتير. إن كنت قد سلّمت القطعة أو قبضت مبلغاً فعلياً فبلّغ المالك.</p>
      </section>
      {cfs ? (
        <section aria-labelledby="rv_c" className={CARD}>
          <h2 id="rv_c" className="text-[16px] font-extrabold">تعارضات المزامنة المفتوحة {mgr ? '(لمدير الفرع)' : '(للمالك)'}</h2>
          {err ? <Alert tone="bad">{err}</Alert> : null}
          {cf.length ? <ul>{cf.map((c) => (
            <li key={c.id} data-cf={c.id} className={ROW}>
              <div className="min-w-0 flex-1">{cfType(c)} · {c.reason}<p className="num text-[13px] text-muted">{dt(c.t)} {tm(c.t)}</p></div>
              <Button className="min-h-[44px]" disabled={busy} onClick={() => void run(() => resolve(localStorage, api, c.id))}>تمت المعالجة</Button>
            </li>
          ))}</ul> : <p className="py-2 text-[13px] text-muted">لا تعارضات</p>}
          {s._n_cf ? <Button className="mt-2" disabled={busy} onClick={() => void run(() => moreCf(localStorage, api))}>عرض المزيد</Button> : null}
        </section>
      ) : null}
      <section aria-labelledby="rv_s" className={CARD}>
        <h2 id="rv_s" className="text-[16px] font-extrabold">سجل المزامنة (آخر {Math.min(allSl, 25)})</h2>
        {sl.length ? <ul>{sl.map((x, i) => (
          <li key={i + ':' + x.t} data-sl={i} className="flex justify-between gap-2 border-b border-line py-2 text-[14px] last:border-0">
            <span><span className={TAG + tone(x.status)}>{slTag(x)}</span> {x.type}{x.msg ? ' · ' + x.msg : ''}</span>
            <span className="num shrink-0 text-[13px] text-muted">{dt(x.t)} {tm(x.t)}</span>
          </li>
        ))}</ul> : <p className="py-2 text-[13px] text-muted">لا عمليات مزامنة بعد</p>}
      </section>
    </AppShell>
  );
}
