// M3.2.2 (خطة M3.2): أجور المصنعية والمنشأ، بسلوك جدول الأجور في V.pr وsetW وaddO وtogO في public/core.js. أجرة لكل منشأ وعيار
// (دينار / مثقال)، وصف «كسر» خام بلا أجرة، والمنشأ المعطَّل باهت بوسمه، وزر تفعيله أو تعطيله (origin.set)، وإضافة منشأ (wage.set بأجرة 0
// لكل عيار)، وآخر تعديل للأجور من التدقيق. وللمالك وحده، كما قسم «الإدارة» في القديمة والخادم (wage.set وorigin.set للمالك وحده).
// وفرقان عن القديمة (القرار 36، لا تقريب): setW يقرّب الأجرة بصمت ويتجاهل غير الصالحة بلا رسالة، والجديدة ترفض ما ليس عدداً صحيحاً
// آمناً غير سالب برسالة وتعيد الخانة إلى قيمتها، والخانة الفارغة لا تُحفظ صفراً.
import { useState, type FocusEvent, type FormEvent, type KeyboardEvent } from 'react';
import { enqueue, update } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { CAR, dt, tm } from './format.ts';
import { changed, hasRead, NOT_READ, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { useCur } from './currency.ts';
import { t } from '../i18n/t.ts';

type Org = { name: string; active: boolean };
type Wages = Record<string, Record<string, number>>;

export function Wages() {
  const CUR = useCur();
  const s = useStored();
  const wages = (s.wages || {}) as Wages, orgsS = (Array.isArray(s.orgs) ? s.orgs : []) as Org[];
  const orgs = orgsS.length ? orgsS : Object.keys(wages).map((n) => ({ name: n, active: true }));
  const lw = ((Array.isArray(s.au) ? s.au : []) as { t: number; type: string; user: string; det: string }[]).find((a) => a.type === 'تعديل أجور');
  const owner = s.auth?.user.role === 'owner';
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const fee = (o: string, c: number) => (wages[o] || {})[c] ?? 0;
  const done = (text: string) => { changed(); requestSync(); setMsg({ bad: false, text }); };

  function commit(o: string, c: number, raw: string) {
    const id = o + '|' + c, old = fee(o, c);
    setEdit((e) => { const n = { ...e }; delete n[id]; return n; });
    if (raw.trim() === String(old)) return;
    const v = +raw;
    if (raw.trim() === '' || !Number.isSafeInteger(v) || v < 0) { setMsg({ bad: true, text: t('wages.1', { o, c }) }); return; }
    enqueue(localStorage, 'wage.set', { origin: o, k: c, fee: v }, undefined, t('wages.2', { o, c, old, v }));
    update(localStorage, (x) => { const w = x.wages as Wages; (w[o] = w[o] || {})[c] = v; });
    done(t('wages.3'));
  }

  function add(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n || wages[n] || n === 'كسر' || n === 'غير محدد') { setMsg({ bad: true, text: t('wages.4') }); return; }
    for (const c of CAR) enqueue(localStorage, 'wage.set', { origin: n, k: c, fee: 0 }, undefined, t('wages.5') + ' ' + n);
    update(localStorage, (x) => {
      const w = x.wages as Wages; w[n] = {}; CAR.forEach((c) => { w[n]![c] = 0; });
      (x.orgs as Org[]).push({ name: n, active: true });
    });
    setName(''); done(t('wages.6') + ' ' + n);
  }

  function toggle(n: string, a: boolean) {
    enqueue(localStorage, 'origin.set', { name: n, active: a }, undefined, `${n}: ${a ? t('wages.7') : t('wages.8')}`);
    update(localStorage, (x) => { const o = (x.orgs as Org[]).find((y) => y.name === n); if (o) o.active = a; });
    done((a ? t('wages.9') + ' ' : t('wages.10') + ' ') + n);
  }

  if (!owner) return (
    <AppShell section="admin">
      <p><Link to="/settings">{t('wages.11')}</Link></p>
      <h1 className="text-screen font-extrabold">{t('wages.12')}</h1>
      <p className="text-muted">{t('wages.13')}</p>
    </AppShell>
  );

  // قبل القراءة لا منشأ معروفاً: إضافة منشأ موجود عندها ترسل أجرة 0 لكل عيار فوق أجوره
  if (!hasRead(s)) return (
    <AppShell section="admin">
      <p><Link to="/settings">{t('wages.11')}</Link></p>
      <h1 className="text-screen font-extrabold">{t('wages.12')}</h1>
      <Alert tone="warn">{NOT_READ}</Alert>
    </AppShell>
  );
  const cell = 'border-b border-line px-2 py-2';
  return (
    <AppShell section="admin">
      <p><Link to="/settings">{t('wages.11')}</Link></p>
      <h1 className="text-screen font-extrabold">{t('wages.12')}</h1>
      <p className="text-[13px] text-muted">{t('wages.14')}</p>
      {msg ? <Alert tone={msg.bad ? 'bad' : 'ok'}>{msg.text}</Alert> : null}
      <div className="overflow-x-auto rounded-[14px] border border-line bg-card">
        <table className="w-full min-w-[640px] border-collapse text-start">
          <caption className="sr-only">{t('wages.15')}{CUR} {t('wages.16')}</caption>
          <thead><tr><th scope="col" className={cell + ' text-start'}>{t('wages.17')}</th>{CAR.map((c) => <th key={c} scope="col" className={cell}>{t('wages.18')} {c}</th>)}<th className={cell}><span className="sr-only">{t('wages.19')}</span></th></tr></thead>
          <tbody>
            {orgs.map((o) => (
              <tr key={o.name} className={o.active ? '' : 'opacity-50'}>
                <th scope="row" className={cell + ' text-start font-bold'}>{o.name}{o.active ? null : <span className="ms-2 rounded-full bg-bad/10 px-2 text-[12px] text-bad">{t('wages.20')}</span>}</th>
                {CAR.map((c) => {
                  const id = o.name + '|' + c;
                  return (
                    <td key={c} className={cell}>
                      <input type="number" inputMode="numeric" min={0} aria-label={t('wages.21', { name: o.name, c })} className="num min-h-[40px] w-24 rounded-ctl border border-line bg-bg px-2"
                        value={edit[id] ?? String(fee(o.name, c))} onChange={(e) => { const v = e.target.value; setEdit((x) => ({ ...x, [id]: v })); }}
                        onBlur={(e: FocusEvent<HTMLInputElement>) => commit(o.name, c, e.target.value)}
                        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') commit(o.name, c, (e.target as HTMLInputElement).value); }} />
                    </td>
                  );
                })}
                <td className={cell}><Button write type="button" onClick={() => toggle(o.name, !o.active)}>{o.active ? t('wages.8') : t('wages.7')}</Button></td>
              </tr>
            ))}
            <tr><th scope="row" className={cell + ' text-start font-bold'}>{t('wages.22')}</th>{CAR.map((c) => <td key={c} className={cell + ' text-[13px] text-muted'}>{t('wages.23')}</td>)}<td className={cell} /></tr>
          </tbody>
        </table>
      </div>
      <form noValidate onSubmit={add} className="flex flex-wrap items-end gap-2">
        <Field id="no" label={t('wages.24')} value={name} onChange={(e) => setName(e.target.value)} className="max-w-[220px]" />
        <Button write type="submit">{t('wages.25')}</Button>
      </form>
      <p className="text-[13px] text-muted">{lw ? t('wages.26', { v0: dt(lw.t), v1: tm(lw.t), user: lw.user, det: lw.det }) : t('wages.27')}</p>
    </AppShell>
  );
}
