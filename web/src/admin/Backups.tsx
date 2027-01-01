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
import { CONFIRM_WORD, KIND, codeReady, restoreReady, size, type Backup, type BackupsView } from './backups.ts';
import { t } from '../i18n/ar-admin.ts';

function RestorePanel({ b, onClose, onDone }: { b: Backup; onClose: () => void; onDone: (safety: string) => void }) {
  const [word, setWord] = useState(''), [code, setCode] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    try { const r = await adminApi.call('POST', '/backups/' + encodeURIComponent(b.name) + '/restore', { confirm: word, code }); onDone(String(r.body.safety || '')); }
    catch (e) { setErr(e instanceof AdminApiError ? e.message : t('adm_backups.1')); setBusy(false); }
  };
  return (
    <section aria-labelledby="bk_rt" className="flex flex-col gap-2.5 rounded-[16px] border-2 border-bad bg-card p-4">
      <h2 id="bk_rt" className="text-title font-extrabold">{t('adm_backups.2')} <span className="num" dir="ltr">{b.name}</span></h2>
      <p>{t('adm_backups.3')}<span className="num">{dt(b.t)}</span>{t('adm_backups.4')}</p>
      <p>{t('adm_backups.5')}</p>
      <Field id="bk_c" label={t('adm_backups.6') + CONFIRM_WORD + t('adm_backups.7')} value={word} onChange={(e) => setWord(e.target.value)} />
      <Field id="bk_code" label={t('adm_backups.8')} inputMode="numeric" autoComplete="one-time-code" dir="ltr" value={code} onChange={(e) => setCode(e.target.value.trim())} />
      {err ? <Alert tone="bad">{err}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button tone="danger" disabled={busy || !restoreReady(word, code)} onClick={go}>{busy ? t('adm_backups.9') : 'استعادة'}</Button>
        <Button disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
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
    catch (e) { setErr(e instanceof AdminApiError ? e.message : t('adm_backups.10')); }
    setBusy(false);
  };
  return (
    <section aria-labelledby="bk_up" className="flex flex-col gap-2.5 rounded-[16px] border border-line bg-card p-4">
      <h2 id="bk_up" className="text-title font-extrabold">{t('adm_backups.11')}</h2>
      <p>{t('adm_backups.12')}</p>
      <div className="flex flex-col gap-1">
        <label htmlFor="bk_file" className="text-[13px] text-muted">{t('adm_backups.13')}</label>
        <input id="bk_file" type="file" accept=".db,application/octet-stream" disabled={busy} onChange={(e) => { setErr(''); setF(e.target.files && e.target.files[0] ? e.target.files[0] : null); }} />
      </div>
      {err ? <Alert tone="bad">{err}</Alert> : null}
      <div><Button tone="primary" disabled={busy || !f} onClick={go}>{busy ? t('adm_backups.14') : t('adm_backups.15')}</Button></div>
    </section>
  );
}

// L3 (المراجعة الهندسية 2027-01-01): التنزيل برمز التحقق الثنائي الحالي كالاستعادة، بنصوص الاستعادة نفسها
function DownloadPanel({ b, onClose }: { b: Backup; onClose: () => void }) {
  const [code, setCode] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    try {
      const blob = await adminApi.file('/backups/' + encodeURIComponent(b.name), t('adm_backups.16'), { 'x-totp': code });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = b.name; a.click(); onClose();
    } catch (e) { setErr(e instanceof Error ? e.message : t('adm_backups.16')); setBusy(false); }
  };
  return (
    <section aria-labelledby="bk_dl" className="flex flex-col gap-2.5 rounded-[16px] border border-line bg-card p-4">
      <h2 id="bk_dl" className="text-title font-extrabold">{t('adm_backups.27')} <span className="num" dir="ltr">{b.name}</span></h2>
      <Field id="bk_dlcode" label={t('adm_backups.8')} inputMode="numeric" autoComplete="one-time-code" dir="ltr" value={code} onChange={(e) => setCode(e.target.value.trim())} />
      {err ? <Alert tone="bad">{err}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button tone="primary" disabled={busy || !codeReady(code)} onClick={go}>{t('adm_backups.27')}</Button>
        <Button disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
      </div>
    </section>
  );
}

export function Backups() {
  const [n, setN] = useState(0), [pick, setPick] = useState<Backup | null>(null), [done, setDone] = useState(''), [dl, setDl] = useState<Backup | null>(null), [up, setUp] = useState('');
  const { data: r, error } = useLoad(async () => (await adminApi.call('GET', '/backups')).body as unknown as BackupsView, [n]);
  return (
    <main className="flex flex-col gap-3">
      <h1 className="text-[24px] font-extrabold">{t('adm_backups.17')}</h1>
      <p className="text-muted">{t('adm_backups.18')}</p>
      <Alert tone="warn">{t('adm_backups.19')}</Alert>
      {r && !r.restore ? <Alert tone="info">{t('adm_backups.20')}</Alert> : null}
      {up ? <Alert tone="ok">{t('adm_backups.21') + ' ' + up + '.'}</Alert> : null}
      {done ? <Alert tone="ok">{t('adm_backups.22') + ' ' + done + '.'}</Alert> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!r && !error ? <p>{t('common.loading')}</p> : null}
      {dl ? <DownloadPanel key={dl.name} b={dl} onClose={() => setDl(null)} /> : null}
      {pick ? <RestorePanel b={pick} onClose={() => setPick(null)} onDone={(safety) => { setPick(null); setDone(safety); setN(n + 1); }} /> : null}
      {r && r.restore ? <UploadPanel onDone={(name) => { setDone(''); setUp(name); setN(n + 1); }} /> : null}
      {r ? (
        <section aria-label={t('adm_backups.23')} className="overflow-x-auto rounded-[16px] border border-line bg-card">
          <table className="w-full text-[14px]">
            <thead className="bg-bg text-muted"><tr>{[t('adm_backups.24'), t('adm_backups.25'), t('adm_backups.26'), ''].map((h, i) => <th key={i} scope="col" className="whitespace-nowrap p-2.5 text-start">{h}</th>)}</tr></thead>
            <tbody>
              {r.backups.length ? r.backups.map((b) => (
                <tr key={b.name} className="border-t border-line">
                  <td className="num whitespace-nowrap p-2.5">{dt(b.t)}</td>
                  <td className="p-2.5">{KIND[b.kind] || b.kind}</td>
                  <td className="num whitespace-nowrap p-2.5">{size(b.size)}</td>
                  <td className="p-2.5"><div className="flex flex-wrap gap-2">
                    <Button onClick={() => { setPick(null); setDl(b); }}>{t('adm_backups.27')}</Button>
                    {r.restore ? <Button tone="danger" onClick={() => { setDone(''); setUp(''); setDl(null); setPick(b); }}>{t('adm_backups.28')}</Button> : null}
                  </div></td>
                </tr>
              )) : <tr><td colSpan={4} className="p-2.5 text-muted">{t('adm_backups.29')}</td></tr>}
            </tbody>
          </table>
        </section>
      ) : null}
    </main>
  );
}
