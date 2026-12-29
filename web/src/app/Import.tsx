// M3.9.5 (خطة M3.9، القرار 7): «استيراد البيانات» /app/import للمالك وحده، كما V.imp في public/mods1.js وبعناصر التصاميم المعتمدة (لا
// تصميم لها): ملف CSV للمخزون وآخر للزبائن، والتحقق سطراً بسطر (أول 8 أخطاء وعددها)، ثم «استيراد N سجل» إلى الطابور فيُزامَن. ولا
// قراءة لملف قبل أن يقرأ الجهاز حالة المتجر (المناشئ المفعّلة). والمعاينة في حالة الشاشة وحدها كـ IM_. ومنطقها في import.ts.
import { useRef, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { canSee, done, ERRS_SHOWN, HEAD, importRows, readRows, summary, type Kind, type Read } from './import.ts';
import { changed, hasRead, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';

const BOX = 'flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4';

function Block({ kind, ready, onDone }: { kind: Kind; ready: boolean; onDone: (text: string) => void }) {
  const s = useStored(), [d, setD] = useState<Read | null>(null), [err, setErr] = useState(''), input = useRef<HTMLInputElement>(null), h = HEAD[kind];
  const read = (f: File | undefined) => {
    setErr(''); if (!f) return;
    const r = new FileReader();
    r.onload = () => setD(readRows(s, kind, String(r.result || '')));
    r.onerror = () => setErr('تعذّرت قراءة الملف');
    r.readAsText(f, 'utf-8');
  };
  const go = () => {
    if (!d || !d.rows.length) return;
    const n = importRows(localStorage, kind, d.rows); changed(); requestSync();
    setD(null); if (input.current) input.current.value = '';
    onDone(done(n));
  };
  return (
    <section aria-labelledby={'im_' + kind} className={BOX}>
      <h2 id={'im_' + kind} className="text-title font-bold">{h.title}</h2>
      <p className="text-[13px] text-muted">ملف CSV (يمكن حفظ Excel بصيغة CSV). الأعمدة بالترتيب: <b>{h.cols}</b><br />مثال: <span dir="auto">{h.ex}</span></p>
      <label htmlFor={'imf_' + kind} className="text-[13px] text-muted">ملف {h.title}</label>
      <input ref={input} id={'imf_' + kind} type="file" accept=".csv,.txt,.tsv" disabled={!ready} onChange={(e) => read(e.target.files?.[0])} className="min-h-[46px]" />
      {err ? <Alert tone="bad">{err}</Alert> : null}
      {d ? <>
        <Alert tone={d.errs.length ? 'warn' : 'ok'}>{summary(d)}</Alert>
        {d.errs.length ? <ul className="text-[13px] text-muted">{d.errs.slice(0, ERRS_SHOWN).map((e, i) => <li key={i}>• {e}</li>)}</ul> : null}
        {d.rows.length ? <Button write type="button" tone="primary" className="self-start" onClick={go}>استيراد {d.rows.length} سجل</Button> : null}
      </> : null}
    </section>
  );
}

export function ImportData() {
  const s = useStored(), [note, setNote] = useState('');
  const head = <><p><Link to="/settings">الإدارة</Link></p><h1 className="text-screen font-extrabold">استيراد البيانات من الورق/Excel</h1></>;
  if (!canSee(s)) return <AppShell section="admin">{head}<p className="text-muted">المالك وحده يستورد البيانات.</p></AppShell>;
  const ready = hasRead(s);
  return (
    <AppShell section="admin">
      {head}
      {note ? <Alert tone="ok">{note}</Alert> : null}
      {ready ? null : <Alert>تُقرأ حالة المتجر أولاً، ثم يمكن اختيار الملف.</Alert>}
      <Block kind="inv" ready={ready} onDone={setNote} />
      <Block kind="cu" ready={ready} onDone={setNote} />
      <Alert>ننصح بتشغيل النظام بالتوازي مع الدفتر الورقي أسبوعين ثم إيقاف الدفتر. المنشأ يجب أن يكون معرَّفاً ومفعَّلاً في الأسعار والأجور.</Alert>
    </AppShell>
  );
}
