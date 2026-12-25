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
  const [theme, setTh] = useState<Theme>(() => themeOf(sessionStorage));
  const [pinCur, setPinCur] = useState(''), [pinNew, setPinNew] = useState(''), [pinNote, setPinNote] = useState<Note>(null);

  useEffect(() => { void googleClientId().then(setGid); }, []);
  useEffect(() => {
    if (!gid || !gEl.current) return; // مربوط: لا عنصر للزر
    googleButton(gEl.current, gid, (cred) => void link(cred), 'continue_with').catch(() => setGNote({ bad: true, text: 'تعذّر تحميل خدمة Google: تحقق من اتصال الإنترنت' }));
  }, [gid, me?.google]);

  async function link(credential: string) {
    setGNote(null);
    try {
      const { body } = await api('POST', '/auth/google/link', { credential });
      await pullState(localStorage, api); changed();
      setGNote({ bad: false, text: 'تم ربط حساب Google: ' + String(body.email || '') });
    } catch (x) { setGNote({ bad: true, text: msg(x) }); }
  }

  async function savePw(e: FormEvent) {
    e.preventDefault(); setPwNote(null);
    if (hasPw && !pw0) { setPwNote({ bad: true, text: 'اكتب كلمة المرور الحالية' }); return; }
    if (pw1.length < 8) { setPwNote({ bad: true, text: 'كلمة المرور الجديدة 8 أحرف على الأقل' }); return; }
    if (pw1 !== pw2) { setPwNote({ bad: true, text: 'تأكيد كلمة المرور لا يطابق' }); return; }
    setBusy(true);
    try {
      await api('POST', '/auth/password', { old: hasPw ? pw0 : undefined, new: pw1 });
      update(localStorage, (x) => { if (x.me) (x.me as Me).has_pw = true; }); changed();
      setPw0(''); setPw1(''); setPw2(''); setPwNote({ bad: false, text: 'تم حفظ كلمة المرور' });
    } catch (x) { setPwNote({ bad: true, text: msg(x) }); } finally { setBusy(false); }
  }

  function savePin(e: FormEvent) {
    e.preventDefault(); setPinNote(null);
    if (pinh && pinHash(pinCur) !== pinh) { setPinNote({ bad: true, text: 'الرمز الحالي غير صحيح' }); return; }
    if (pinNew === '') {
      if (!pinh) { setPinNote({ bad: true, text: 'الرمز 4–8 أرقام' }); return; }
      update(localStorage, (x) => { x.pinh = ''; }); changed(); setPinCur(''); setPinNote({ bad: false, text: 'أُزيل القفل' }); return;
    }
    if (!PIN_RE.test(pinNew)) { setPinNote({ bad: true, text: 'الرمز 4–8 أرقام' }); return; }
    update(localStorage, (x) => { x.pinh = pinHash(pinNew); }); changed(); setPinCur(''); setPinNew(''); setPinNote({ bad: false, text: 'تم تعيين رمز القفل' });
  }

  const flag = (k: 'dig' | 'hc', v: boolean) => { update(localStorage, (x) => { x[k] = v ? 1 : 0; }); changed(); };
  const pickTheme = (t: Theme) => { setTheme(t); setTh(t); };

  return (
    <AppShell section="admin">
      <p><Link to="/settings">الإدارة</Link></p>
      <h1 className="text-screen font-extrabold">حسابي</h1>
      {me?.name ? <p className="text-muted">{me.name}{me.email ? ' · ' + me.email : ''}</p> : null}

      <form noValidate onSubmit={savePw} className={BOX} aria-labelledby="h_pw">
        <h2 id="h_pw" className="text-title font-bold">{hasPw ? 'تغيير كلمة المرور' : 'تعيين كلمة مرور لحسابك'}</h2>
        {hasPw ? <PasswordField id="pw0" label="الحالية" autoComplete="current-password" value={pw0} onChange={(e) => setPw0(e.target.value)} />
          : <p className="text-[13px] text-muted">حسابك أُنشئ عبر Google ولا كلمة مرور له. عيّن واحدة لتتمكن من الدخول بها أيضاً.</p>}
        <PasswordField id="pw1" label="الجديدة (8 أحرف على الأقل)" autoComplete="new-password" value={pw1} onChange={(e) => setPw1(e.target.value)} />
        <PasswordField id="pw2" label="تأكيد الجديدة" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
        {pwNote ? <Alert tone={pwNote.bad ? 'bad' : 'ok'}>{pwNote.text}</Alert> : null}
        <Button type="submit" tone="primary" className="self-start" disabled={busy}>حفظ كلمة المرور</Button>
        <p className="text-[13px] text-muted">يتطلب اتصالاً بالإنترنت.</p>
      </form>

      <section aria-labelledby="h_g" className={BOX}>
        <h2 id="h_g" className="text-title font-bold">حساب Google</h2>
        {me?.google ? <p><b className="text-ok">مرتبط ✓</b> <span dir="ltr">{me.email || ''}</span></p>
          : gid ? <><p className="text-[13px] text-muted">اربط حسابك في Google لتسجيل الدخول به لاحقاً بضغطة واحدة.</p><div ref={gEl} /></>
          : gid === null ? <p className="text-[13px] text-muted">غير مفعّل على هذا الخادم (يتطلب ضبط GOOGLE_CLIENT_ID).</p> : null}
        {gNote ? <Alert tone={gNote.bad ? 'bad' : 'ok'}>{gNote.text}</Alert> : null}
      </section>

      <form noValidate onSubmit={savePin} className={BOX} aria-labelledby="h_pin">
        <h2 id="h_pin" className="text-title font-bold">رمز قفل التطبيق على هذا الجهاز</h2>
        <p className="text-[13px] text-muted">رمز القفل محلي لهذا الجهاز فقط (يُطلب بعد 5 دقائق خمول). هو لراحتك وليس بديلاً عن كلمة المرور.{pinh ? ' الرمز معيَّن الآن.' : ''}</p>
        {pinh ? <Field id="pin0" type="password" inputMode="numeric" autoComplete="off" label="الرمز الحالي" value={pinCur} onChange={(e) => setPinCur(e.target.value)} /> : null}
        <Field id="pin1" type="password" inputMode="numeric" autoComplete="off" label={pinh ? 'رمز جديد (4–8 أرقام). اتركه فارغاً لإزالة القفل' : 'رمز جديد (4–8 أرقام)'} value={pinNew} onChange={(e) => setPinNew(e.target.value)} />
        {pinNote ? <Alert tone={pinNote.bad ? 'bad' : 'ok'}>{pinNote.text}</Alert> : null}
        <Button type="submit" className="self-start">{pinh ? 'تغيير أو إزالة الرمز' : 'تعيين الرمز'}</Button>
      </form>

      <section aria-labelledby="h_2fa" className={BOX}>
        <h2 id="h_2fa" className="text-title font-bold">التحقق الثنائي</h2>
        <p className="text-[13px] text-muted">{s.totp ? 'مفعَّل ✓ — يُطلب رمز من تطبيق المصادقة عند الدخول.' : 'غير مفعَّل. يُنصح به للمالك والمدير: يحمي الحساب حتى لو سُرّبت كلمة المرور.'}</p>
        <p><Link to="/security">إعداد التحقق الثنائي</Link></p>
      </section>
      <section aria-labelledby="h_view" className={BOX}>
        <h2 id="h_view" className="text-title font-bold">العرض</h2>
        <label className="flex items-center gap-2"><input id="v_dig" type="checkbox" role="switch" checked={!!s.dig} onChange={(e) => flag('dig', e.target.checked)} /> الأرقام العربية الهندية (٠١٢٣)</label>
        <label className="flex items-center gap-2"><input id="v_hc" type="checkbox" role="switch" checked={!!s.hc} onChange={(e) => flag('hc', e.target.checked)} /> التباين العالي</label>
        <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <legend className="mb-1">الوضع الليلي</legend>
          {([['auto', 'حسب الجهاز'], ['light', 'فاتح'], ['dark', 'داكن']] as const).map(([v, l]) => (
            <label key={v} className="flex items-center gap-2"><input type="radio" name="v_theme" value={v} checked={theme === v} onChange={() => pickTheme(v)} /> {l}</label>
          ))}
        </fieldset>
        <p className="text-[13px] text-muted">الأرقام والتباين لهذا الجهاز، والوضع الليلي لهذه الجلسة. العرض وحده يتغيّر، ولا يتغيّر أي رقم محسوب أو محفوظ.</p>
      </section>
    </AppShell>
  );
}
