// M3.2.5 (خطة M3.2): حسابي، بسلوك بطاقات «حساب Google» و«حسابي» في V.st وpwModal وpwSave وpinSet في public/core.js وmods1.js، لكل
// الأدوار: تغيير كلمة المرور أو تعيينها لحساب Google بلا كلمة مرور (/auth/password)، وربط حساب Google (/auth/google/link بزر Google
// الرسمي)، ورمز قفل التطبيق المحلي (pinh في التخزين المشترك، فيقفل الواجهتين)، ورابط التحقق الثنائي. وكلمة المرور والربط طلبات مباشرة
// لا تعمل دون اتصال كما القديمة، والرمز محلي. والقديمة تسأل عن الرمز بنوافذ prompt، والجديدة بحقول في الصفحة.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { pullState, update } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { Link } from '../ui/Link.tsx';
import { PasswordField } from '../ui/PasswordField.tsx';
import { AppShell } from './AppShell.tsx';
import { googleButton } from './google.ts';
import { setTheme, themeOf, type Theme } from './display.ts';
import { PIN_RE, pinHash } from './lock.ts';
import { api, googleClientId, msg } from './session.ts';
import { changed, useStored } from './store-hook.ts';
import { t } from '../i18n/t.ts';
import { chooseLang, lang, type Lang } from '../i18n/lang.ts';

type Me = { name?: string; email?: string; google?: boolean; has_pw?: boolean };
type Note = { bad: boolean; text: string } | null;
const BOX = 'flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4';

export function Account() {
  const s = useStored();
  const me = (s.me || null) as Me | null, hasPw = !me || me.has_pw !== false, pinh = String(s.pinh || '');
  const [pw0, setPw0] = useState(''), [pw1, setPw1] = useState(''), [pw2, setPw2] = useState('');
  const [pwNote, setPwNote] = useState<Note>(null), [busy, setBusy] = useState(false);
  const [gid, setGid] = useState<string | null | undefined>(undefined), [gNote, setGNote] = useState<Note>(null);
  const gEl = useRef<HTMLDivElement>(null);
  // H3: الربط وفكّه بكلمة المرور الحالية، ورمز التحقق الثنائي حين يكون مفعّلاً (الحقلان بنصوص موجودة: login.password وlogin.code)
  const [gPw, setGPw] = useState(''), [gCode, setGCode] = useState('');
  const gAuth = () => ({ password: gPw || undefined, code: s.totp ? gCode.trim() || undefined : undefined });
  const [theme, setTh] = useState<Theme>(() => themeOf(sessionStorage));
  const [pinCur, setPinCur] = useState(''), [pinNew, setPinNew] = useState(''), [pinNote, setPinNote] = useState<Note>(null);

  useEffect(() => { void googleClientId().then(setGid); }, []);
  useEffect(() => {
    if (!gid || !gEl.current) return; // مربوط: لا عنصر للزر
    googleButton(gEl.current, gid, (cred) => void linkRef.current(cred), 'continue_with').catch(() => setGNote({ bad: true, text: t('account.1') }));
  }, [gid, me?.google]);

  async function link(credential: string) {
    setGNote(null);
    try {
      const { body } = await api('POST', '/auth/google/link', { credential, ...gAuth() });
      setGPw(''); setGCode(''); await pullState(localStorage, api); changed();
      setGNote({ bad: false, text: t('account.2') + ' ' + String(body.email || '') });
    } catch (x) { setGNote({ bad: true, text: msg(x) }); }
  }

  const linkRef = useRef(link); linkRef.current = link; // زر Google يُنشأ مرة، فيقرأ كلمة المرور والرمز كما هما عند الضغط

  async function unlink() {
    setGNote(null); setBusy(true);
    try {
      await api('POST', '/auth/google/unlink', gAuth());
      setGPw(''); setGCode(''); await pullState(localStorage, api); changed();
      setGNote({ bad: false, text: t('account.50') });
    } catch (x) { setGNote({ bad: true, text: msg(x) }); } finally { setBusy(false); }
  }

  async function savePw(e: FormEvent) {
    e.preventDefault(); setPwNote(null);
    if (hasPw && !pw0) { setPwNote({ bad: true, text: t('account.3') }); return; }
    if (pw1.length < 8) { setPwNote({ bad: true, text: t('account.4') }); return; }
    if (pw1 !== pw2) { setPwNote({ bad: true, text: t('account.5') }); return; }
    setBusy(true);
    try {
      await api('POST', '/auth/password', { old: hasPw ? pw0 : undefined, new: pw1 });
      update(localStorage, (x) => { if (x.me) (x.me as Me).has_pw = true; }); changed();
      setPw0(''); setPw1(''); setPw2(''); setPwNote({ bad: false, text: t('account.6') });
    } catch (x) { setPwNote({ bad: true, text: msg(x) }); } finally { setBusy(false); }
  }

  function savePin(e: FormEvent) {
    e.preventDefault(); setPinNote(null);
    if (pinh && pinHash(pinCur) !== pinh) { setPinNote({ bad: true, text: t('account.7') }); return; }
    if (pinNew === '') {
      if (!pinh) { setPinNote({ bad: true, text: t('account.8') }); return; }
      update(localStorage, (x) => { x.pinh = ''; }); changed(); setPinCur(''); setPinNote({ bad: false, text: t('account.9') }); return;
    }
    if (!PIN_RE.test(pinNew)) { setPinNote({ bad: true, text: t('account.8') }); return; }
    update(localStorage, (x) => { x.pinh = pinHash(pinNew); }); changed(); setPinCur(''); setPinNew(''); setPinNote({ bad: false, text: t('account.10') });
  }

  const flag = (k: 'dig' | 'hc', v: boolean) => { update(localStorage, (x) => { x[k] = v ? 1 : 0; }); changed(); };
  const pickTheme = (x: Theme) => { setTheme(x); setTh(x); };
  // L.12.22: اللغة لهذا الجهاز، ويُعاد فتح الصفحة لتُحمَّل قواميسها وخطها قبل أول رسم
  const pickLang = (x: Lang) => { if (x === lang()) return; chooseLang(localStorage, x); window.location.reload(); };

  return (
    <AppShell section="admin">
      <p><Link to="/settings">{t('account.11')}</Link></p>
      <h1 className="text-screen font-extrabold">{t('account.12')}</h1>
      {me?.name ? <p className="text-muted">{me.name}{me.email ? ' · ' + me.email : ''}</p> : null}

      <form noValidate onSubmit={savePw} className={BOX} aria-labelledby="h_pw">
        <h2 id="h_pw" className="text-title font-bold">{hasPw ? t('account.13') : t('account.14')}</h2>
        {hasPw ? <PasswordField id="pw0" label={t('account.15')} autoComplete="current-password" value={pw0} onChange={(e) => setPw0(e.target.value)} />
          : <p className="text-[13px] text-muted">{t('account.16')}</p>}
        <PasswordField id="pw1" label={t('account.17')} autoComplete="new-password" value={pw1} onChange={(e) => setPw1(e.target.value)} />
        <PasswordField id="pw2" label={t('account.18')} autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
        {pwNote ? <Alert tone={pwNote.bad ? 'bad' : 'ok'}>{pwNote.text}</Alert> : null}
        <Button type="submit" tone="primary" className="self-start" disabled={busy}>{t('account.19')}</Button>
        <p className="text-[13px] text-muted">{t('account.20')}</p>
      </form>

      <section aria-labelledby="h_g" className={BOX}>
        <h2 id="h_g" className="text-title font-bold">{t('account.21')}</h2>
        {me?.google ? <p><b className="text-ok">{t('account.22')}</b> <span dir="ltr">{me.email || ''}</span></p>
          : gid ? <p className="text-[13px] text-muted">{t('account.23')}</p>
          : gid === null ? <p className="text-[13px] text-muted">{t('account.24')}</p> : null}
        {(me?.google && hasPw) || (!me?.google && gid) ? <>
          {hasPw ? <PasswordField id="g_pw" label={t('login.password')} autoComplete="current-password" value={gPw} onChange={(e) => setGPw(e.target.value)} /> : null}
          {s.totp ? <Field id="g_code" label={t('login.code')} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={gCode} onChange={(e) => setGCode(e.target.value)} className="num" /> : null}
        </> : null}
        {me?.google ? (hasPw ? <Button className="self-start" disabled={busy} onClick={() => void unlink()}>{t('account.49')}</Button> : null)
          : gid ? <div ref={gEl} /> : null}
        {gNote ? <Alert tone={gNote.bad ? 'bad' : 'ok'}>{gNote.text}</Alert> : null}
      </section>

      <form noValidate onSubmit={savePin} className={BOX} aria-labelledby="h_pin">
        <h2 id="h_pin" className="text-title font-bold">{t('account.25')}</h2>
        <p className="text-[13px] text-muted">{t('account.26')}{pinh ? ' ' + t('account.27') : ''}</p>
        {pinh ? <Field id="pin0" type="password" inputMode="numeric" autoComplete="off" label={t('account.28')} value={pinCur} onChange={(e) => setPinCur(e.target.value)} /> : null}
        <Field id="pin1" type="password" inputMode="numeric" autoComplete="off" label={pinh ? t('account.29') : t('account.30')} value={pinNew} onChange={(e) => setPinNew(e.target.value)} />
        {pinNote ? <Alert tone={pinNote.bad ? 'bad' : 'ok'}>{pinNote.text}</Alert> : null}
        <Button type="submit" className="self-start">{pinh ? t('account.31') : t('account.32')}</Button>
      </form>

      <section aria-labelledby="h_2fa" className={BOX}>
        <h2 id="h_2fa" className="text-title font-bold">{t('account.33')}</h2>
        <p className="text-[13px] text-muted">{s.totp ? t('account.34') : t('account.35')}</p>
        <p><Link to="/security">{t('account.36')}</Link></p>
      </section>
      <section aria-labelledby="h_view" className={BOX}>
        <h2 id="h_view" className="text-title font-bold">{t('account.37')}</h2>
        <label className="flex items-center gap-2"><input id="v_dig" type="checkbox" role="switch" checked={!!s.dig} onChange={(e) => flag('dig', e.target.checked)} /> {t('account.38')}</label>
        <label className="flex items-center gap-2"><input id="v_hc" type="checkbox" role="switch" checked={!!s.hc} onChange={(e) => flag('hc', e.target.checked)} /> {t('account.39')}</label>
        <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <legend className="mb-1">{t('account.40')}</legend>
          {([['auto', t('account.41')], ['light', t('account.42')], ['dark', t('account.43')]] as const).map(([v, l]) => (
            <label key={v} className="flex items-center gap-2"><input type="radio" name="v_theme" value={v} checked={theme === v} onChange={() => pickTheme(v)} /> {l}</label>
          ))}
        </fieldset>
        <p className="text-[13px] text-muted">{t('account.44')}</p>
        <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <legend className="mb-1">{t('account.45')}</legend>
          {([['ar', t('account.46')], ['ckb', t('account.47')]] as const).map(([v, l]) => (
            <label key={v} className="flex items-center gap-2"><input type="radio" name="v_lang" value={v} checked={lang() === v} onChange={() => pickLang(v)} /> <span lang={v}>{l}</span></label>
          ))}
        </fieldset>
        <p className="text-[13px] text-muted">{t('account.48')}</p>
      </section>
    </AppShell>
  );
}
