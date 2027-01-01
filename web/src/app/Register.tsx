// M3.1.2 (خطة M3.1): متجر جديد، بسلوك registerSubmit وgoogleCb (reg) وlegalChk في public/core.js، وبإطار شاشة الدخول نفسه:
// اسم المتجر واسمك والبريد (اختياري) وكلمة المرور بقوتها وتأكيدها، والموافقة على المستندات القانونية المنشورة (/legal/current) حين توجد،
// وGoogle (يشترط اسم المتجر والموافقة أولاً). ثم الدخول إلى المتجر الجديد كما finishLogin، والعودة إلى /.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, type LoginResult } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { PasswordField } from '../ui/PasswordField.tsx';
import { AuthLayout } from './AuthLayout.tsx';
import { googleButton } from './google.ts';
import { api, enter, finish, googleClientId, msg, openApp } from './session.ts';
import { t } from '../i18n/t.ts';

type Doc = { kind: string; title: string; version: number; published_at: number; text: string };
const KINDS = ['terms', 'privacy'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** قوة كلمة المرور كما pwScore في core.js: من 0 إلى 4. */
export function pwScore(p: string): number {
  let s = 0;
  if (p.length >= 8) s++;
  if (p.length >= 12) s++;
  if (/[a-z]/.test(p) && /[A-Z]/.test(p)) s++;
  if (/\d/.test(p)) s++;
  if (/[^\w\s]/.test(p)) s++;
  return Math.min(4, s);
}
const LABEL = [t('reg.pw0'), t('reg.pw1'), t('reg.pw2'), t('reg.pw3'), t('reg.pw4')];
const TONE = ['text-bad', 'text-bad', 'text-warn', 'text-ok', 'text-ok'];

/** نص المستند كما mdLite في core.js: **غامق**، و«- » في أول السطر نقطة، وكل سطر سطر. */
function md(text: string): ReactNode[] {
  return text.split('\n').map((line, i) => {
    const l = line.replace(/^- /, '• ');
    return <span key={i}>{l.split(/\*\*(.+?)\*\*/).map((part, j) => (j % 2 ? <b key={j}>{part}</b> : part))}<br /></span>;
  });
}

async function loadDocs(): Promise<Doc[]> {
  const all = await Promise.all(KINDS.map((k) => fetch('/legal/current?kind=' + k).then((r) => (r.ok ? r.json() : null)).catch(() => null)));
  return all.filter(Boolean) as Doc[];
}

export function Register() {
  const [store, setStore] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [agree, setAgree] = useState(false);
  const [open, setOpen] = useState<Doc | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [gid, setGid] = useState<string | null>(null);
  const [gDone, setGDone] = useState(false);
  const goEl = useRef<HTMLButtonElement>(null);
  const gEl = useRef<HTMLDivElement>(null);
  const closeEl = useRef<HTMLButtonElement>(null);
  // يقرأ أحدث قيم الحقول من داخل زر Google، لأن Google يحفظ الدالة الأولى
  const now = useRef({ store, docs, agree });
  now.current = { store, docs, agree };

  useEffect(() => { void loadDocs().then(setDocs); void googleClientId().then(setGid); }, []);
  useEffect(() => { if (open) closeEl.current?.focus(); }, [open]);
  useEffect(() => { if (gDone) goEl.current?.focus(); }, [gDone]);

  const legalOk = (d: Doc[] | null, ok: boolean) => {
    if (!d || !d.length || ok) return true;
    setErr(t('reg.must_agree', { docs: d.map((x) => x.title).join(' ' + t('common.and')) }));
    return false;
  };
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try { await fn(); } catch (x) {
      if (x instanceof ApiError && x.code === 'LEGAL_REQUIRED') { setAgree(false); void loadDocs().then(setDocs); }
      setErr(msg(x));
    } finally { setBusy(false); }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const st = store.trim(), nm = name.trim(), em = email.trim();
    if (st.length < 2) return setErr(t('reg.store_min'));
    if (nm.length < 2) return setErr(t('reg.name_min'));
    if (em && (em.length > 254 || !EMAIL.test(em))) return setErr(t('reg.email_bad')); // M7: الطول أولاً
    if (pw.length < 8) return setErr(t('reg.pw_min'));
    if (pw !== pw2) return setErr(t('reg.pw_mismatch'));
    if (!legalOk(docs, agree)) return;
    setErr('');
    void run(async () => {
      const accept = docs && docs.length ? true : undefined;
      const { body: reg } = await api('POST', '/auth/register', { store_name: st, name: nm, email: em || undefined, password: pw, password_confirm: pw2, accept_legal: accept });
      const { body } = await api('POST', '/auth/login', { store_id: reg.store_id, name: nm, password: pw });
      await finish(body as unknown as LoginResult);
    });
  }

  function google(credential: string) {
    const { store: s, docs: d, agree: ok } = now.current, st = s.trim();
    if (st.length < 2) { setErr(t('reg.store_first')); return; }
    if (!legalOk(d, ok)) return;
    setErr('');
    void run(async () => {
      const { body } = await api('POST', '/auth/google/register', { credential, store_name: st, accept_legal: d && d.length ? true : undefined });
      // حساب Google بلا كلمة مرور: يعرف المستخدم أنه يستطيع تعيينها قبل أن يفتح التطبيق (رسالة googleCb في core.js، مراجعة #203)
      await enter(body as unknown as LoginResult);
      setGDone(true);
    });
  }
  useEffect(() => {
    if (!gid || !gEl.current) return;
    googleButton(gEl.current, gid, google, 'signup_with').catch(() => setErr(t('auth.google_fail')));
  }, [gid]);

  const score = pwScore(pw);
  if (gDone) return (
    <AuthLayout tab="reg" title={t('reg.title')}>
      <Alert tone="ok">{t('reg.google_done')}</Alert>
      <Button ref={goEl} tone="primary" onClick={openApp} className="min-h-[52px] text-[17px]">{t('reg.continue')}</Button>
    </AuthLayout>
  );
  return (
    <AuthLayout tab="reg" title={t('reg.title')}>
      <p className="text-muted">{t('reg.intro')}</p>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3.5">
        <Field id="rs" label={t('reg.store')} autoComplete="organization" placeholder={t('reg.store_ph')} value={store} onChange={(e) => setStore(e.target.value)} />
        <Field id="rn" label={t('reg.name')} autoComplete="username" value={name} onChange={(e) => setName(e.target.value)} />
        <Field id="re" label={t('reg.email')} type="email" dir="ltr" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <div className="flex flex-col gap-1">
          <PasswordField id="rp" label={t('reg.pw')} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
          {pw ? (
            <div aria-live="polite" id="rpm">
              <div className="h-1.5 rounded-full bg-line"><div className={'h-1.5 rounded-full bg-current ' + TONE[score]} style={{ width: (score + 1) * 20 + '%' }} /></div>
              <span className={'text-[13px] ' + TONE[score]}>{t('reg.strength', { s: LABEL[score] ?? '' })}{pw.length < 8 ? t('reg.min8_suffix') : ''}</span>
            </div>
          ) : null}
        </div>
        <div className="flex flex-col gap-1">
          <PasswordField id="rp2" label={t('reg.pw2_label')} autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
          {pw2 ? (
            <span id="rpc" aria-live="polite" className={'text-[13px] ' + (pw === pw2 ? 'text-ok' : 'text-bad')}>
              {pw === pw2 ? t('reg.pw_same') : t('reg.pw_diff')}
            </span>
          ) : null}
        </div>
        {docs && docs.length ? (
          <div className="flex items-start gap-2">
            <input id="rlegal" type="checkbox" className="mt-1.5 size-5 shrink-0" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <label htmlFor="rlegal">{t('reg.agree')}{' '}
              {docs.map((d, i) => (
                <span key={d.kind}>{i ? ' ' + t('common.and') : ''}<button type="button" className="text-gold-ink underline" onClick={() => setOpen(d)}>{d.title}</button></span>
              ))}
            </label>
          </div>
        ) : null}
        {err ? <Alert tone="bad">{err}</Alert> : null}
        <Button type="submit" tone="primary" disabled={busy} className="min-h-[52px] text-[17px]">{t('reg.create')}</Button>
      </form>
      {gid ? (
        <>
          <p className="text-center text-[13px] text-muted">{t('common.or')}</p>
          <div ref={gEl} className="flex min-h-[46px] justify-center" />
        </>
      ) : null}
      {open ? (
        <div role="dialog" aria-modal="true" aria-labelledby="ldt" className="fixed inset-0 z-10 flex items-center justify-center bg-black/50 p-4"
          onKeyDown={(e) => { if (e.key === 'Escape') setOpen(null); }}>
          <div className="flex max-h-[85dvh] w-full max-w-xl flex-col gap-2 rounded-[14px] bg-card p-5">
            <h2 id="ldt" className="text-title font-bold">{open.title}</h2>
            <p className="num text-[13px] text-muted">{t('reg.version', { v: open.version, d: new Date(open.published_at).toLocaleDateString('en-GB') })}</p>
            <div className="overflow-auto leading-[1.9]">{md(open.text)}</div>
            <Button ref={closeEl} onClick={() => setOpen(null)}>{t('common.close')}</Button>
          </div>
        </div>
      ) : null}
    </AuthLayout>
  );
}
