// M3.8.5: المديرون في لوحة المنصة كـ adminsView في public/admin.html، للمالك وحده (والخادم الحكم): إضافة مدير بالاسم وكلمة المرور والدور،
// والجدول بالدور والحالة وآخر دخول، و«تعطيل»/«تفعيل»، و«تصفير التحقق الثنائي» بتأكيد القديمة. وسر التحقق الثنائي ورابط otpauth للمدير الجديد
// أو المصفَّر يُعرضان مرة واحدة كالقديمة، ومعهما رمز QR من web/src/labels/qr.ts (القرار 8): في حالة الشاشة وحدها، لا في أي تخزين ولا سجل،
// ويختفيان عند «تم» أو الإغلاق. ورسالة الخادم كما هي (ومنها «يجب أن يبقى مالك واحد فعّال على الأقل»).
// BM.6 (موافقة المالك الصريحة 2026-12-29، خطة BM): «تغيير الاسم» لكل مدير بتأكيد يذكر الاسمين، وتغيير اسمه هو يكتب الاسم الجديد في الجلسة.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { RL, type Admin, type Role } from './labels.ts';
import { adminApi, signIn } from './useAdmin.ts';
import { readSession } from './session.ts';
import { dt } from './subs.ts';
import { qrPath, RESET_CONFIRM, ROLES } from './admins.ts';
import { Tag, useLoad } from './parts.tsx';
import { t } from '../i18n/ar-admin.ts';

type Row = { id: string; name: string; role: Role; active: number | boolean; last_login: number | null };
type Secret = { title: string; note?: string; name: string; totp_secret: string; otpauth: string };

/** رمز QR لرابط otpauth، أسود على أبيض ليُقرأ في كل تطبيق. */
function Qr({ text }: { text: string }) {
  const q = qrPath(text);
  if (!q) return null;
  return (
    <svg role="img" aria-label={t('adm_admins.1')} viewBox={'0 0 ' + q.size + ' ' + q.size} width="220" height="220" shapeRendering="crispEdges" className="rounded-[8px]">
      <rect width={q.size} height={q.size} fill="#fff" />
      <path d={q.d} fill="#000" />
    </svg>
  );
}

/** السر ورابطه ورمزه، مرة واحدة. */
function SecretDialog({ s, onDone }: { s: Secret; onDone: () => void }) {
  const done = useRef<HTMLButtonElement>(null);
  useEffect(() => { done.current?.focus(); }, []);
  useLayoutEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onDone(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onDone]);
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="ad_t" className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/50 px-2.5 py-6">
      <div className="flex w-full max-w-[620px] flex-col gap-3 rounded-[16px] border border-line bg-card p-4">
        <h2 id="ad_t" className="text-[20px] font-extrabold">{s.title}</h2>
        <Alert tone="info">{s.note || t('adm_admins.2')}</Alert>
        <p className="text-[13px] text-muted">{t('adm_admins.3')} <b>{s.name}</b>{t('adm_admins.4')}</p>
        <div className="flex justify-center"><Qr text={s.otpauth} /></div>
        <div className="flex flex-col gap-1"><span className="text-[13px] text-muted">{t('adm_admins.5')}</span><code dir="ltr" className="select-all break-all rounded-ctl border border-line bg-bg px-3 py-2">{s.totp_secret}</code></div>
        <div className="flex flex-col gap-1"><span className="text-[13px] text-muted">{t('adm_admins.6')}</span><code dir="ltr" className="select-all break-all rounded-ctl border border-line bg-bg px-3 py-2 text-[13px]">{s.otpauth}</code></div>
        <div><Button ref={done} tone="primary" onClick={onDone}>{t('adm_admins.7')}</Button></div>
      </div>
    </div>
  );
}

export function Admins({ admin }: { admin: Admin }) {
  const { data: rows, error, reload } = useLoad(async () => ((await adminApi.all('/admins', ['admins'])).admins as Row[]) || [], []);
  const [name, setName] = useState(''), [pw, setPw] = useState(''), [role, setRole] = useState<string>(ROLES[0]![0]);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null), [busy, setBusy] = useState(false), [secret, setSecret] = useState<Secret | null>(null);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setMsg(null);
    try { await fn(); } catch (e) { setMsg({ tone: 'bad', text: e instanceof Error ? e.message : t('common.error') }); }
    setBusy(false);
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    act(async () => {
      const r = (await adminApi.call('POST', '/admins', { name, password: pw, role })).body as { admin: { name: string }; totp_secret: string; otpauth: string; note: string };
      setPw(''); setName(''); setMsg({ tone: 'ok', text: t('adm_admins.8') + ' ' + r.admin.name }); reload();
      setSecret({ title: t('adm_admins.8'), note: r.note, name: r.admin.name, totp_secret: r.totp_secret, otpauth: r.otpauth });
    });
  };
  const [renameFor, setRenameFor] = useState<string | null>(null), [newName, setNewName] = useState('');
  const rename = (e: FormEvent, a: Row) => {
    e.preventDefault();
    const nn = newName.trim();
    if (nn && nn !== a.name && !confirm(t('adm_admins.9') + ' ' + a.name + ' ' + t('adm_admins.10') + ' ' + nn + t('adm_admins.11'))) return;
    act(async () => {
      await adminApi.call('POST', '/admins/' + encodeURIComponent(a.id), { name: nn });
      const cur = readSession(sessionStorage);
      if (a.id === admin.id && cur) signIn({ token: cur.token, admin: { ...cur.admin, name: nn } });
      setRenameFor(null); setNewName(''); setMsg({ tone: 'ok', text: t('adm_admins.12') + ' ' + nn + '.' }); reload();
    });
  };
  const toggle = (a: Row) => act(async () => { await adminApi.call('POST', '/admins/' + encodeURIComponent(a.id), { active: !a.active }); setMsg({ tone: 'ok', text: a.active ? t('adm_admins.13') + ' ' + a.name : t('adm_admins.14') + ' ' + a.name }); reload(); });
  const reset = (a: Row) => {
    if (!confirm(RESET_CONFIRM)) return;
    act(async () => {
      const r = (await adminApi.call('POST', '/admins/' + encodeURIComponent(a.id), { reset_totp: true })).body as { totp_secret: string; otpauth: string };
      setSecret({ title: t('adm_admins.15'), name: a.name, totp_secret: r.totp_secret, otpauth: r.otpauth });
    });
  };
  return (
    <main className="flex flex-col gap-3">
      <h1 className="text-[24px] font-extrabold">{t('adm_admins.16')}</h1>
      <form onSubmit={add} aria-label={t('adm_admins.17')} className="flex flex-col gap-2.5 rounded-[16px] border border-line bg-card p-4">
        <h2 className="text-[18px] font-extrabold">{t('adm_admins.17')}</h2>
        <div className="grid gap-2.5 md:grid-cols-3">
          <Field id="an" label={t('adm_admins.18')} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
          <Field id="ap" label={t('adm_admins.19')} type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
          <label className="flex flex-col gap-1 text-[13px] text-muted">{t('adm_admins.20')}
            <select id="ar" className="min-h-[46px] rounded-ctl border border-line bg-bg px-3 text-ink" value={role} onChange={(e) => setRole(e.target.value)}>
              {ROLES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
        </div>
        <div><Button type="submit" tone="primary" disabled={busy}>{t('adm_admins.21')}</Button></div>
      </form>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!rows && !error ? <p>{t('common.loading')}</p> : null}
      {rows ? (
        <section aria-label={t('adm_admins.22')} className="overflow-x-auto rounded-[16px] border border-line bg-card">
          <table className="w-full text-[14px]">
            <thead className="bg-bg text-muted"><tr>{[t('adm_admins.18'), t('adm_admins.20'), t('adm_admins.23'), t('adm_admins.24'), ''].map((h, i) => <th key={i} scope="col" className="whitespace-nowrap p-2.5 text-start">{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id} className="border-t border-line">
                  <td className="p-2.5">{a.name}{a.id === admin.id ? <span className="text-[13px] text-muted"> {t('adm_admins.25')}</span> : null}</td>
                  <td className="p-2.5">{RL[a.role] || a.role}</td>
                  <td className="p-2.5">{a.active ? <Tag tone="active">{t('adm_admins.26')}</Tag> : <Tag tone="readonly">{t('adm_admins.27')}</Tag>}</td>
                  <td className="num whitespace-nowrap p-2.5">{dt(a.last_login)}</td>
                  <td className="p-2.5"><span className="flex flex-wrap gap-1.5">
                    <Button disabled={busy} onClick={() => toggle(a)}>{a.active ? t('adm_admins.28') : t('adm_admins.29')}</Button>
                    <Button disabled={busy} onClick={() => reset(a)}>{t('adm_admins.30')}</Button>
                    <Button disabled={busy} onClick={() => { setRenameFor(renameFor === a.id ? null : a.id); setNewName(a.name); }}>{t('adm_admins.31')}</Button>
                  </span>
                  {renameFor === a.id ? (
                    <form noValidate onSubmit={(e) => rename(e, a)} className="mt-2 flex flex-wrap items-end gap-2">
                      <Field id={'an_' + a.id} label={t('adm_admins.32')} autoComplete="off" value={newName} onChange={(e) => setNewName(e.target.value)} />
                      <Button type="submit" tone="primary" disabled={busy}>{t('adm_admins.33')}</Button>
                    </form>
                  ) : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      {secret ? <SecretDialog s={secret} onDone={() => setSecret(null)} /> : null}
    </main>
  );
}
