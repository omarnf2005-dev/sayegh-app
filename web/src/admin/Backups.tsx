// BK.4 (docs/migration-plan.md «15. BK»، موافقة المالك الصريحة 2026-12-30): قسم «النسخ الاحتياطي» لمالك المنصة وحده. القائمة من الخادم
// (الوقت والنوع والحجم)، والتنزيل ملفاً، والاستعادة بلوحة تأكيد: ما تفعله، وكتابة «استعادة»، ورمز التحقق الثنائي الحالي. وعلى PostgreSQL
// القائمة والتنزيل وحدهما. والخادم الحكم في كل فحص.
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { adminApi } from './useAdmin.ts';
import { dt } from './subs.ts';
import { useLoad } from './parts.tsx';
import { AdminApiError } from './api.ts';
import { CONFIRM_WORD, KIND, restoreReady, size, type Backup, type BackupsView } from './backups.ts';

function RestorePanel({ b, onClose, onDone }: { b: Backup; onClose: () => void; onDone: (safety: string) => void }) {
  const [word, setWord] = useState(''), [code, setCode] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    try { const r = await adminApi.call('POST', '/backups/' + encodeURIComponent(b.name) + '/restore', { confirm: word, code }); onDone(String(r.body.safety || '')); }
    catch (e) { setErr(e instanceof AdminApiError ? e.message : 'تعذّرت الاستعادة'); setBusy(false); }
  };
  return (
    <section aria-labelledby="bk_rt" className="flex flex-col gap-2.5 rounded-[16px] border-2 border-bad bg-card p-4">
      <h2 id="bk_rt" className="text-title font-extrabold">استعادة النسخة <span className="num" dir="ltr">{b.name}</span></h2>
      <p>تصير قاعدة البيانات كما كانت وقت هذه النسخة (<span className="num">{dt(b.t)}</span>). كل ما سُجّل بعدها يخرج من القاعدة الحية، ويبقى في نسخة تُؤخذ الآن قبل الاستعادة ولا تُحذف.</p>
      <p>تتوقف الطلبات لحظات أثناء الاستعادة، وتنتهي جلسات من ليسوا في النسخة، وقد تكون أنت منهم.</p>
      <Field id="bk_c" label={'اكتب «' + CONFIRM_WORD + '» للتأكيد'} value={word} onChange={(e) => setWord(e.target.value)} />
      <Field id="bk_code" label="رمز التحقق الثنائي" inputMode="numeric" autoComplete="one-time-code" dir="ltr" value={code} onChange={(e) => setCode(e.target.value.trim())} />
      {err ? <Alert tone="bad">{err}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button tone="danger" disabled={busy || !restoreReady(word, code)} onClick={go}>{busy ? 'جارٍ الاستعادة…' : 'استعادة'}</Button>
        <Button disabled={busy} onClick={onClose}>إلغاء</Button>
      </div>
    </section>
  );
}

// BK.5: رفع ملف نسخة من خارج الخادم (على SQLite وحدها)، والخادم يفحصه كما قبل الاستعادة قبل أن يظهر في القائمة
function UploadPanel({ onDone }: { onDone: (name: string) => void }) {
  const [f, setF] = useState<File | null>(null), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const go = async () => {
    if (!f) return;
    setBusy(true); setErr('');
    try { const r = await adminApi.upload('/backups/upload', f); onDone(String(r.body.name || '')); setF(null); }
    catch (e) { setErr(e instanceof AdminApiError ? e.message : 'تعذّر الرفع'); }
    setBusy(false);
  };
  return (
    <section aria-labelledby="bk_up" className="flex flex-col gap-2.5 rounded-[16px] border border-line bg-card p-4">
      <h2 id="bk_up" className="text-title font-extrabold">رفع نسخة من خارج الخادم</h2>
      <p>ارفع ملف نسخة نزّلته من هذا الخادم. يُفحص الملف قبل أن يظهر في القائمة: أنه قاعدة بيانات سليمة، وبمخطط هذا الإصدار نفسه، وبسرّ هذا الخادم. والرفع لا يغيّر شيئاً في البيانات، والاستعادة منه بعده بالتأكيد نفسه.</p>
      <div className="flex flex-col gap-1">
        <label htmlFor="bk_file" className="text-[13px] text-muted">ملف النسخة</label>
        <input id="bk_file" type="file" accept=".db,application/octet-stream" disabled={busy} onChange={(e) => { setErr(''); setF(e.target.files && e.target.files[0] ? e.target.files[0] : null); }} />
      </div>
      {err ? <Alert tone="bad">{err}</Alert> : null}
      <div><Button tone="primary" disabled={busy || !f} onClick={go}>{busy ? 'جارٍ الرفع…' : 'رفع النسخة'}</Button></div>
    </section>
  );
}

export function Backups() {
  const [n, setN] = useState(0), [pick, setPick] = useState<Backup | null>(null), [done, setDone] = useState(''), [dlErr, setDlErr] = useState(''), [up, setUp] = useState('');
  const { data: r, error } = useLoad(async () => (await adminApi.call('GET', '/backups')).body as unknown as BackupsView, [n]);
  const download = async (b: Backup) => {
    setDlErr('');
    try { const blob = await adminApi.file('/backups/' + encodeURIComponent(b.name), 'تعذّر التنزيل'); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = b.name; a.click(); }
    catch (e) { setDlErr(e instanceof Error ? e.message : 'تعذّر التنزيل'); }
  };
  return (
    <main className="flex flex-col gap-3">
      <h1 className="text-[24px] font-extrabold">النسخ الاحتياطي</h1>
      <p className="text-muted">يأخذ الخادم نسخة كاملة من قاعدة البيانات كل 6 ساعات، ويحتفظ بآخر 14 نسخة يومية. ونسخ ما قبل الاستعادة لا تُحذف.</p>
      <Alert tone="warn">النسخة فيها كل بيانات المحلات، ومنها صور الهويات. احفظ الملف في مكان آمن.</Alert>
      {r && !r.restore ? <Alert tone="info">قاعدة البيانات على PostgreSQL، فالاستعادة من خارج التطبيق. هنا القائمة والتنزيل وحدهما.</Alert> : null}
      {up ? <Alert tone="ok">{'رُفعت النسخة وظهرت في القائمة: ' + up + '.'}</Alert> : null}
      {done ? <Alert tone="ok">{'استُعيدت النسخة. نسخة ما قبل الاستعادة: ' + done + '.'}</Alert> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {dlErr ? <Alert tone="bad">{dlErr}</Alert> : null}
      {!r && !error ? <p>جارٍ التحميل…</p> : null}
      {pick ? <RestorePanel b={pick} onClose={() => setPick(null)} onDone={(safety) => { setPick(null); setDone(safety); setN(n + 1); }} /> : null}
      {r && r.restore ? <UploadPanel onDone={(name) => { setDone(''); setUp(name); setN(n + 1); }} /> : null}
      {r ? (
        <section aria-label="النسخ الاحتياطية" className="overflow-x-auto rounded-[16px] border border-line bg-card">
          <table className="w-full text-[14px]">
            <thead className="bg-bg text-muted"><tr>{['الوقت', 'النوع', 'الحجم', ''].map((h, i) => <th key={i} scope="col" className="whitespace-nowrap p-2.5 text-start">{h}</th>)}</tr></thead>
            <tbody>
              {r.backups.length ? r.backups.map((b) => (
                <tr key={b.name} className="border-t border-line">
                  <td className="num whitespace-nowrap p-2.5">{dt(b.t)}</td>
                  <td className="p-2.5">{KIND[b.kind] || b.kind}</td>
                  <td className="num whitespace-nowrap p-2.5">{size(b.size)}</td>
                  <td className="p-2.5"><div className="flex flex-wrap gap-2">
                    <Button onClick={() => download(b)}>تنزيل</Button>
                    {r.restore ? <Button tone="danger" onClick={() => { setDone(''); setUp(''); setPick(b); }}>استعادة</Button> : null}
                  </div></td>
                </tr>
              )) : <tr><td colSpan={4} className="p-2.5 text-muted">لا نسخ في المجلد بعد.</td></tr>}
            </tbody>
          </table>
        </section>
      ) : null}
    </main>
  );
}
