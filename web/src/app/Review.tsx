// M3.9.3 (خطة M3.9، القرار 5): «المراجعة» /app/review للمالك والبائع، كما V.rv في public/core.js وبعناصر التصاميم المعتمدة (لا تصميم لها):
// العمليات التي رُفضت أو تعارضت عند المزامنة و«تمت المراجعة» (من التخزين المشترك، فتختفي في الواجهتين)، وتعارضات الخادم المفتوحة للمالك
// و«تمت المعالجة» و«عرض المزيد»، وسجل المزامنة (آخر 25). في قسم «الإدارة» كما في القديمة. ومنطقها في review.ts.
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { AppShell } from './AppShell.tsx';
import { dt, f, tm } from './format.ts';
import { g } from './items.ts';
import { cur } from './currency.ts';
import { branchOnly } from './branches.ts';
import { canSee, cfOf, seesCf, cfText, moreCf, rejOf, rejTag, resolve, reviewed, slOf, slTag, type Rej } from './review.ts';
import { api } from './session.ts';
import { changed, useStored } from './store-hook.ts';
import { t } from '../i18n/t.ts';
import { srvText } from '../i18n/srv.ts';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const TAG = 'inline-block whitespace-nowrap rounded-full border px-2.5 align-middle text-[12px] font-bold leading-5 ';
const tone = (st: string) => (st === 'applied' ? 'border-line text-muted' : st === 'conflict' ? 'border-warn text-warn' : 'border-bad text-bad');
const ROW = 'flex flex-col gap-2 border-b border-line py-3 last:border-0 md:flex-row md:items-center';

export function Review() {
  const s = useStored(), mgr = s.auth?.user.role === 'manager', cfs = seesCf(s), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  if (!canSee(s)) return <AppShell section="admin"><h1 className="text-screen font-extrabold">{t('review.1')}</h1><Alert>{t('review.2')}</Alert></AppShell>;
  const cu = cur(s), rej = rejOf(s), cf = cfOf(s), sl = slOf(s), allSl = Array.isArray(s.sl) ? s.sl.length : 0;
  const done = (r: Rej, i: number) => { reviewed(localStorage, r, i); changed(); };
  const run = async (fn: () => Promise<string | null>) => { setBusy(true); setErr(''); const e = await fn(); setErr(e || ''); setBusy(false); changed(); };

  return (
    <AppShell section="admin">
      <h1 className="text-screen font-extrabold">{t('review.1')}</h1>
      {mgr ? <p className="text-[13px] text-muted">{branchOnly(s)}</p> : null}
      <section aria-labelledby="rv_r" className={CARD}>
        <h2 id="rv_r" className="text-[16px] font-extrabold">{t('review.3')}{rej.length ? ' (' + rej.length + ')' : ''}</h2>
        {rej.length ? <ul>{rej.map((r, i) => (
          <li key={i + ':' + r.t} data-rej={i} className={ROW}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2"><b>{r.type}</b> <span className={TAG + tone(r.status)}>{rejTag(r)}</span></div>
              <p className="text-[13px] text-muted">{srvText(r.msg || '', r.key, r.vars)}</p>
              {r.inv && r.inv.lines.length ? ( // تفاصيل البيع المرفوض من فاتورته المحلية، بنصوص موجودة: الوزن بـ «غ» والعيار والإجمالي
                <div data-rej-inv className="mt-1 text-[13px]">
                  <div className="num">{r.inv.lines.map((l, j) => <p key={j}>{l.name} · {g(l.w)} {t('inv.40')} · {t('psrc.39')} {l.k} · {f(l.total)} {cu}</p>)}</div>
                  <p className="num"><b>{t('sale.48')}: {f(r.inv.total)} {cu}</b></p>
                </div>
              ) : null}
            </div>
            <Button className="min-h-[44px]" onClick={() => done(r, i)}>{t('review.4')}</Button>
          </li>
        ))}</ul> : <Alert tone="ok">{t('review.5')}</Alert>}
        <p className="mt-2 text-[13px] text-muted">{t('review.6')}</p>
      </section>
      {cfs ? (
        <section aria-labelledby="rv_c" className={CARD}>
          <h2 id="rv_c" className="text-[16px] font-extrabold">{t('review.7')} {mgr ? t('review.8') : t('review.9')}</h2>
          {err ? <Alert tone="bad">{err}</Alert> : null}
          {cf.length ? <ul>{cf.map((c) => (
            <li key={c.id} data-cf={c.id} className={ROW}>
              <div className="min-w-0 flex-1">{cfText(c, (n) => f(n) + ' ' + cu)}<p className="num text-[13px] text-muted">{dt(c.t)} {tm(c.t)}</p></div>
              <Button className="min-h-[44px]" disabled={busy} onClick={() => void run(() => resolve(localStorage, api, c.id))}>{t('review.10')}</Button>
            </li>
          ))}</ul> : <p className="py-2 text-[13px] text-muted">{t('review.11')}</p>}
          {s._n_cf ? <Button className="mt-2" disabled={busy} onClick={() => void run(() => moreCf(localStorage, api))}>{t('review.12')}</Button> : null}
        </section>
      ) : null}
      <section aria-labelledby="rv_s" className={CARD}>
        <h2 id="rv_s" className="text-[16px] font-extrabold">{t('review.13')} {Math.min(allSl, 25)})</h2>
        {sl.length ? <ul>{sl.map((x, i) => (
          <li key={i + ':' + x.t} data-sl={i} className="flex justify-between gap-2 border-b border-line py-2 text-[14px] last:border-0">
            <span><span className={TAG + tone(x.status)}>{slTag(x)}</span> {x.type}{x.msg ? ' · ' + srvText(x.msg, x.key, x.vars) : ''}</span>
            <span className="num shrink-0 text-[13px] text-muted">{dt(x.t)} {tm(x.t)}</span>
          </li>
        ))}</ul> : <p className="py-2 text-[13px] text-muted">{t('review.14')}</p>}
      </section>
    </AppShell>
  );
}
