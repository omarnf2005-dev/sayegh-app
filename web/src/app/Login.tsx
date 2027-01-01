// M3.1.1 (خطة M3.1): شاشة الدخول على تصميم «تسجيل الدخول» المعتمد، بسلوك loginSubmit وgoogleCb في public/core.js:
// المتجر (اسمه أو رمزه) واسم المستخدم وكلمة المرور، ثم رمز التحقق الثنائي خطوةً ثانية حين يطلبه الخادم (TOTP_REQUIRED)، واختيار
// المتجر حين يعيد choose، وGoogle حين يضبطه /auth/config. ويتذكّر الجهاز آخر متجر ومستخدم، وتظهر العمليات غير المرسلة قبل الدخول.
// والدخول يكتب ما يكتبه finishLogin (applyLogin)، ثم يرسل طابور المتجر، ثم يعود إلى / لأن بقية الشاشات ما زالت في الواجهة القديمة.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, ROLE, load, type LoginResult, type StoreChoice } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { PasswordField } from '../ui/PasswordField.tsx';
import { googleButton } from './google.ts';
import { AuthLayout } from './AuthLayout.tsx';
import { api, finish, googleClientId, msg, turnstileSiteKey } from './session.ts';
import { turnstileWidget } from './turnstile.ts';
import { Link } from '../ui/Link.tsx';
import { t } from '../i18n/t.ts';

export function Login() {
  const first = load(localStorage);
  const [store, setStore] = useState(String(first.lastStore || ''));
  const [user, setUser] = useState(String(first.lastUser || ''));
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  // H3: اعتماد Google الذي طلب له الخادم رمز التحقق الثنائي، فيُرسل مرة ثانية مع الرمز من النموذج نفسه (والمتجر المختار إن وُجد)
  const [gPend, setGPend] = useState<{ credential: string; pick?: string } | null>(null);
  const [needCode, setNeedCode] = useState(false);
  const [changing, setChanging] = useState(!(first.lastStore && first.lastUser));
  const [choose, setChoose] = useState<{ list: StoreChoice[]; pick: (id: string) => void } | null>(null);
  const [err, setErr] = useState('');
  const [noAcct, setNoAcct] = useState(false);
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [gid, setGid] = useState<string | null>(null);
  const gEl = useRef<HTMLDivElement>(null);
  const codeEl = useRef<HTMLInputElement>(null);
  // ENG-M9: Turnstile حين يطلبه الخادم بعد محاولات فاشلة: الأداة ورمزها (لمرة واحدة) ودالة إعادتها
  const [captchaKey, setCaptchaKey] = useState<string | null>(null);
  const [captcha, setCaptcha] = useState('');
  const tsEl = useRef<HTMLDivElement>(null), tsReset = useRef<(() => void) | null>(null);

  useEffect(() => { void googleClientId().then(setGid); }, []);
  useEffect(() => { if (needCode) codeEl.current?.focus(); }, [needCode]);

  async function run(fn: () => Promise<void>) {
    setErr(''); setNoAcct(false); setBusy(true);
    try { await fn(); } catch (x) {
      if (x instanceof ApiError && x.code === 'TOTP_REQUIRED') { setNeedCode(true); setInfo(x.message); }
      else if (x instanceof ApiError && (x.code === 'CAPTCHA_REQUIRED' || x.code === 'CAPTCHA_INVALID')) { setInfo(x.message); if (!captchaKey) setCaptchaKey(await turnstileSiteKey()); } // ENG-M9
      else { setErr(msg(x)); setNoAcct(x instanceof ApiError && x.code === 'NO_ACCOUNT'); if (!(x instanceof ApiError && (x.code === 'AUTH' || x.code === 'LOCKED'))) setGPend(null); } // H3: يبقى اعتماد Google لرمز خاطئ
    } finally { setBusy(false); if (tsReset.current) tsReset.current(); } // ENG-M9: الرمز لمرة واحدة
  }

  function login(pick?: string) {
    if (gPend) { void google(gPend.credential, gPend.pick); return; }
    const s = store.trim(), n = user.trim();
    if (!s || !n || !pw) { setChanging(true); setErr(t('login.fill')); return; }
    return run(async () => {
      const { body } = await api('POST', '/auth/login', { store_id: s, name: n, password: pw, code: code.trim() || undefined, pick, captcha: captcha || undefined });
      if (Array.isArray(body.choose)) { setChoose({ list: body.choose as StoreChoice[], pick: (id) => { setChoose(null); void login(id); } }); return; }
      await finish(body as unknown as LoginResult);
    });
  }

  function google(credential: string, pick?: string) {
    setGPend(pick === undefined ? { credential } : { credential, pick }); // يبقى حتى ينجح الدخول أو يُطلب غيره، فيرسل «دخول» الرمز معه
    return run(async () => {
      const { body } = await api('POST', '/auth/google/login', { credential, store_id: pick, code: code.trim() || undefined });
      if (Array.isArray(body.choose)) { setChoose({ list: body.choose as StoreChoice[], pick: (id) => { setChoose(null); void google(credential, id); } }); return; }
      await finish(body as unknown as LoginResult);
    });
  }

  useEffect(() => {
    if (!gid || !gEl.current) return;
    googleButton(gEl.current, gid, (c) => { void google(c); }).catch(() => setErr(t('auth.google_fail')));
  }, [gid]);

  useEffect(() => { // ENG-M9
    if (!captchaKey || !tsEl.current) return;
    turnstileWidget(tsEl.current, captchaKey, setCaptcha).then((r) => { tsReset.current = r; }).catch(() => setErr(t('auth.turnstile_fail')));
  }, [captchaKey]);

  const submit = (e: FormEvent) => { e.preventDefault(); void login(); };
  const remembered = !changing;

  return (
    <AuthLayout tab="in" title={t('login.title')}>
          {first.expired ? <Alert tone="warn">{t('login.expired')}</Alert> : null}
          {choose ? (
            <section aria-labelledby="ch" className="flex flex-col gap-2.5">
              <h2 id="ch" className="text-title font-bold">{t('login.choose')}</h2>
              <p className="text-muted">{t('login.choose_note')}</p>
              <ul className="flex flex-col gap-2">
                {choose.list.map((c) => (
                  <li key={c.store_id} className="flex items-center gap-3 rounded-[14px] border border-line bg-card px-3.5 py-2.5">
                    <div className="flex-1"><b>{c.store_name}</b><div className="text-[13px] text-muted">{c.role ? ROLE[c.role] ?? '' : ''}</div></div>
                    <Button tone="primary" aria-label={t('login.enter_store', { store: c.store_name })} disabled={busy} onClick={() => choose.pick(c.store_id)}>{t('login.enter')}</Button>
                  </li>
                ))}
              </ul>
              <Button onClick={() => setChoose(null)}>{t('common.cancel')}</Button>
            </section>
          ) : (
            <form noValidate onSubmit={submit} className="flex flex-col gap-3.5">
              {remembered ? (
                <div className="flex items-center gap-3 rounded-[14px] border border-line bg-card px-3.5 py-2.5 md:hidden">
                  <div aria-hidden="true" className="flex size-10 items-center justify-center rounded-full bg-gold/20 text-[17px] font-extrabold text-gold-ink">{user.trim().slice(0, 1)}</div>
                  <div className="flex-1"><div className="font-bold">{user}</div><div className="text-[13px] text-muted">{store}</div></div>
                  <button type="button" className="text-[13px] text-gold-ink underline" onClick={() => setChanging(true)}>{t('login.change')}</button>
                </div>
              ) : null}
              {/* على الهاتف يكفي البطاقة حين يتذكّر الجهاز المتجر والمستخدم، وعلى الحاسوب الحقلان معبّآن كما في التصميم */}
              <div className={(remembered ? 'hidden md:flex' : 'flex') + ' flex-col gap-3.5'}>
                <Field id="ls" label={t('login.store')} autoComplete="organization" value={store} onChange={(e) => setStore(e.target.value)} />
                <Field id="ln" label={t('login.user')} autoComplete="username" value={user} onChange={(e) => setUser(e.target.value)} />
              </div>
              {gPend && needCode ? null : <PasswordField id="lp" label={t('login.password')} autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />}
              {needCode ? (
                <Field ref={codeEl} id="lc" label={t('login.code')} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                  value={code} onChange={(e) => setCode(e.target.value)} className="num" />
              ) : null}
              {captchaKey ? <div ref={tsEl} className="flex justify-center" /> : null}
              {info && !err ? <Alert tone="info">{info}</Alert> : null}
              {err ? <Alert tone="bad">{err}</Alert> : null}
              <Button type="submit" tone="primary" disabled={busy} className="min-h-[52px] text-[17px]">{t('login.enter')}</Button>
            </form>
          )}
          {gid && !choose ? (
            <>
              <p className="text-center text-[13px] text-muted">{t('common.or')}</p>
              <div ref={gEl} className="flex min-h-[46px] justify-center" />
            </>
          ) : null}
          {noAcct ? <p className="text-center"><Link to="/register">{t('login.google_new')}</Link></p> : null}
    </AuthLayout>
  );
}
