// M3.9.2 (خطة M3.9، القرار 4): الفروع /app/branches للمالك وحده، كما V.br في public/mods1.js وبعناصر التصاميم المعتمدة (لا تصميم لها):
// الفروع بعدد القطع ووزنها وقيمتها بسعر اليوم، و«+ فرع» برمز إنجليزي واسم، و«تعطيل»/«تفعيل» إلا الرئيسي، ونقل قطعة جديدة أو كسر بين
// الفروع. والقيمة بقاعدة الخزينة الجديدة، ويقال تحت الجدول إن لم تُحتسب قطع بلا سعر لعيارها. ومنطقها في branches.ts. ولا كتابة قبل
// القراءة الأولى (hasRead).
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { AppShell } from './AppShell.tsx';
import { branches, brName, canSee, MOVE_SHOWN, moveItem, moveLabel, movable, saveBranch, toggleBranch, worthBy } from './branches.ts';
import { f } from './format.ts';
import { g } from './items.ts';
import { changed, hasRead, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { cur as curOf } from './currency.ts';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const IN = 'min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3 text-ink';
const LBL = 'mb-0.5 block text-[13px] text-muted';
const TH = 'border-b border-line px-2.5 py-2 text-start font-bold', TD = 'border-b border-line px-2.5 py-2';
type Note = { tone: 'ok' | 'bad'; text: string };

export function Branches() {
  const s = useStored(), write = hasRead(s);
  const [adding, setAdding] = useState(false), [id, setId] = useState(''), [name, setName] = useState(''), [err, setErr] = useState('');
  const [q, setQ] = useState(''), [it, setIt] = useState(''), [to, setTo] = useState(''), [mErr, setMErr] = useState(''), [note, setNote] = useState<Note | null>(null);
  if (!canSee(s)) return <AppShell section="inv"><h1 className="text-screen font-extrabold">الفروع</h1><Alert>الفروع للمالك.</Alert></AppShell>;
  const br = branches(s), by = worthBy(s), cur = curOf(s);
  const missing = Object.values(by).reduce((a, b) => a + b.missing, 0), active = br.filter((b) => b.active);
  const list = movable(s, q), shown = list.slice(0, MOVE_SHOWN), pick = shown.some((i) => i.id === it) ? it : shown[0]?.id || '';
  const dest = active.some((b) => b.id === to) ? to : active[0]?.id || '';
  const done = (n: Note) => { changed(); requestSync(); setNote(n); };
  const add = () => {
    try { const b = saveBranch(localStorage, id, name); setAdding(false); setId(''); setName(''); setErr(''); done({ tone: 'ok', text: 'حُفظ الفرع ' + b.name }); }
    catch (e) { setErr((e as Error).message); }
  };
  const tog = (bid: string, a: boolean) => { try { toggleBranch(localStorage, s, bid, a); done({ tone: 'ok', text: (a ? 'فُعّل ' : 'عُطّل ') + brName(s, bid) }); } catch (e) { setNote({ tone: 'bad', text: (e as Error).message }); } };
  const move = () => {
    if (!pick || !dest) return;
    try { moveItem(localStorage, s, pick, dest); setMErr(''); done({ tone: 'ok', text: 'تم النقل إلى ' + brName(s, dest) }); }
    catch (e) { setMErr((e as Error).message); }
  };
  const exists = br.some((b) => b.id === id.trim());

  return (
    <AppShell section="inv">
      <div className="flex items-center gap-2.5">
        <h1 className="flex-1 text-screen font-extrabold">الفروع</h1>
        {write ? <Button write tone="primary" aria-expanded={adding} aria-controls="br_f" onClick={() => { setAdding(!adding); setErr(''); }} className="min-h-[44px]">+ فرع</Button> : null}
      </div>
      {!write ? <Alert tone="warn">لم تُقرأ بيانات المتجر على هذا الجهاز بعد: اتصل بالخادم مرة لتظهر الفروع.</Alert> : null}
      {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}
      {adding && write ? (
        <section id="br_f" aria-labelledby="br_ft" className={CARD + ' flex flex-col gap-2'}>
          <h2 id="br_ft" className="text-[18px] font-extrabold">فرع جديد</h2>
          <div className="grid gap-2 md:grid-cols-2">
            <div><label htmlFor="br_i" className={LBL}>رمز الفرع (إنجليزي)</label><input id="br_i" dir="ltr" placeholder="basra" maxLength={30} value={id} onChange={(e) => { setId(e.target.value); setErr(''); }} className={IN} /></div>
            <div><label htmlFor="br_n" className={LBL}>اسم الفرع</label><input id="br_n" maxLength={60} value={name} onChange={(e) => { setName(e.target.value); setErr(''); }} className={IN} /></div>
          </div>
          {exists ? <p className="text-[13px] text-warn">هذا الرمز موجود: الحفظ يغيّر اسمه ويفعّله.</p> : null}
          {err ? <p id="br_err" role="alert" className="text-[13px] text-bad">{err}</p> : null}
          <Button write tone="primary" onClick={add} aria-describedby={err ? 'br_err' : undefined} className="self-start">حفظ</Button>
        </section>
      ) : null}
      <section aria-label="الفروع" className={CARD + ' min-w-0'}>
        <div className="overflow-x-auto">
          <table aria-label="الفروع" className="w-full border-separate border-spacing-0 text-[14px]">
            <thead><tr className="text-muted"><th scope="col" className={TH}>الفرع</th><th scope="col" className={TH}>القطع</th><th scope="col" className={TH}>الوزن</th><th scope="col" className={TH}>القيمة بسعر اليوم</th><th scope="col" className={TH}><span className="sr-only">إجراء</span></th></tr></thead>
            <tbody>{br.map((b) => {
              const w = by[b.id] || { n: 0, w: 0, v: 0, missing: 0 };
              return (
                <tr key={b.id} data-br={b.id}>
                  <td className={TD}><b>{b.name}</b> <span className="num text-[12px] text-muted" dir="ltr">{b.id}</span>{b.active ? null : <span className="ms-1 inline-flex rounded-full border border-bad px-2 text-[12px] font-bold text-bad">معطَّل</span>}</td>
                  <td className={TD + ' num'}>{w.n}</td><td className={TD + ' num'}>{g(w.w)} غ</td><td className={TD + ' num font-bold'}>{f(w.v)} {cur}</td>
                  <td className={TD}>{write && b.id !== 'main' ? <Button write className="min-h-[40px] px-3" onClick={() => tog(b.id, !b.active)}>{b.active ? 'تعطيل' : 'تفعيل'}</Button> : null}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        {missing ? <p className="mt-2 text-[13px] text-warn num">{missing} قطعة بلا سعر لعيارها لا تُحتسب قيمتها ولا مصنعيتها، كما في الخزينة.</p> : null}
      </section>
      <section aria-labelledby="mv_t" className={CARD + ' flex flex-col gap-2'}>
        <h2 id="mv_t" className="text-[16px] font-extrabold">نقل قطعة بين الفروع</h2>
        {write ? (
          <>
            <div className="grid gap-2 md:grid-cols-3">
              <div><label htmlFor="mv_q" className={LBL}>بحث</label><input id="mv_q" type="search" placeholder="اسم أو باركود" value={q} onChange={(e) => { setQ(e.target.value); setMErr(''); }} className={IN} /></div>
              <div><label htmlFor="mv_it" className={LBL}>القطعة</label>
                <select id="mv_it" value={pick} onChange={(e) => { setIt(e.target.value); setMErr(''); }} className={IN}>{shown.map((i) => <option key={i.id} value={i.id}>{moveLabel(s, i)}</option>)}</select></div>
              <div><label htmlFor="mv_to" className={LBL}>إلى فرع</label>
                <select id="mv_to" value={dest} onChange={(e) => { setTo(e.target.value); setMErr(''); }} className={IN}>{active.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
            </div>
            {list.length > MOVE_SHOWN ? <p className="text-[13px] text-muted num">تُعرض أول {MOVE_SHOWN} قطعة من {list.length}: ابحث لتجد غيرها.</p> : null}
            {!list.length ? <p className="text-[13px] text-muted">لا قطعة جديدة أو كسر{q.trim() ? ' تطابق البحث' : ''}.</p> : null}
            {mErr ? <p id="mv_err" role="alert" className="text-[13px] text-bad">{mErr}</p> : null}
            <Button write tone="primary" disabled={!pick || !dest} onClick={move} aria-describedby={mErr ? 'mv_err' : undefined} className="self-start">نقل</Button>
          </>
        ) : null}
        <p className="text-[13px] text-muted">أسعار الغرام موحّدة لكل الفروع. بائع كل فرع يرى ويبيع قطع فرعه فقط (يُحدَّد فرع البائع عند إنشاء حسابه).</p>
      </section>
    </AppShell>
  );
}
