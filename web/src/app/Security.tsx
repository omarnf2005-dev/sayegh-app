// M3.1.3 (خطة M3.1): التحقق الثنائي في الإعدادات، بسلوك totpSetup وtotpEnable وtotpDisable في public/mods1.js، وبما يقبله الخادم اليوم:
// الإعداد يعيد مفتاحاً ورابط otpauth، والتفعيل برمز من تطبيق المصادقة، والإيقاف بكلمة المرور ورمز التحقق الحالي معاً (منذ FX.1، جزء SEC-6). والحالة من /state (totp وme.has_pw)، وتُكتب totp في التخزين المشترك كما تحفظها القديمة، فتعرضها حين تُفتح.
// ومنذ M3.2.0 داخل هيكل التطبيق (قسم «الإدارة»)، والهيكل يشترط الدخول.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, load, update } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { Link } from '../ui/Link.tsx';
import { PasswordField } from '../ui/PasswordField.tsx';
import { api, msg } from './session.ts';
import { AppShell } from './AppShell.tsx';
import { changed } from './store-hook.ts';

type Setup = { secret: string; uri: string };
const remember = (on: boolean) => { update(localStorage, (s) => { s.totp = on; }); changed(); };

export function Security() {
  const auth = load(localStorage).auth;
  const [on, setOn] = useState<boolean | null>(null);
  const [hasPw, setHasPw] = useState(true);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState('');
  const [off, setOff] = useState(false);
  const [pw, setPw] = useState('');
  const [offCode, setOffCode] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const codeEl = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!auth) return;
    api('GET', '/state').then(({ body }) => {
      const me = (body.me && typeof body.me === 'object' ? body.me : {}) as { has_pw?: boolean };
      setOn(!!body.totp); setHasPw(me.has_pw !== false); remember(!!body.totp);
    }, (x) => setErr(msg(x)));
  }, []);
  useEffect(() => { if (setup) codeEl.current?.focus(); }, [setup]);

  async function run(fn: () => Promise<void>) {
    setErr(''); setDone(''); setBusy(true);
    try { await fn(); } catch (x) { setErr(msg(x)); if (x instanceof ApiError && x.code === 'TOTP_REQUIRED') { setOn(true); remember(true); } } finally { setBusy(false); }
  }
  const start = () => run(async () => { const { body } = await api('POST', '/auth/totp/setup', {}); setSetup(body as unknown as Setup); setCode(''); setCopied(false); });
  const enable = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api('POST', '/auth/totp/enable', { code: code.trim() });
      setOn(true); remember(true); setSetup(null); setDone('تم تفعيل التحقق الثنائي');
    });
  };
  const disable = (e: FormEvent) => {
    e.preventDefault();
    if (!pw) { setErr('أدخل كلمة المرور لإيقاف التحقق الثنائي'); return; }
    if (!offCode.trim()) { setErr('أدخل رمز التحقق الثنائي الحالي لإيقافه'); return; }
    void run(async () => {
      await api('POST', '/auth/totp/disable', { password: pw, code: offCode.trim() });
      setOn(false); remember(false); setOff(false); setPw(''); setOffCode(''); setDone('أُوقف التحقق الثنائي');
    });
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(setup!.secret); setCopied(true); } catch { setErr('تعذّر النسخ: انسخ المفتاح يدوياً'); }
  };

  return (
    <AppShell section="admin">
      <p><Link to="/settings">الإدارة</Link></p>
      <h1 className="text-screen font-extrabold">التحقق الثنائي</h1>
      {!auth ? (
        null
      ) : (
        <section aria-labelledby="t2" className="flex flex-col gap-3 rounded-[14px] border border-line bg-card p-5">
          <h2 id="t2" className="text-title font-bold">{auth.user.name}</h2>
          {on === null && !err ? <p className="text-muted">جارٍ التحميل…</p> : null}
          {on === true ? <p><b className="text-ok">مفعَّل ✓</b> يُطلب رمز من تطبيق المصادقة عند الدخول.</p> : null}
          {on === false && !setup ? <p className="text-muted">غير مفعَّل. يُنصح به للمالك والمدير: يحمي الحساب حتى لو سُرّبت كلمة المرور.</p> : null}
          {done ? <Alert tone="ok">{done}</Alert> : null}
          {err ? <Alert tone="bad">{err}</Alert> : null}

          {on === false && !setup ? <Button tone="primary" disabled={busy} onClick={() => void start()}>تفعيل</Button> : null}
          {setup ? (
            <form noValidate onSubmit={enable} className="flex flex-col gap-3">
              <ol className="flex list-decimal flex-col gap-2 ps-5">
                <li>افتح Google Authenticator أو Microsoft Authenticator واختر «إضافة حساب» ثم «إدخال مفتاح الإعداد».</li>
                <li>
                  الصق المفتاح التالي (النوع: مبني على الوقت):
                  <code id="tsec" dir="ltr" className="num mt-1 block break-all rounded-ctl border border-line bg-bg p-3 text-start">{setup.secret}</code>
                  <span className="mt-2 flex flex-wrap gap-2">
                    <Button onClick={() => void copy()}>{copied ? 'نُسخ ✓' : 'نسخ المفتاح'}</Button>
                    <a href={setup.uri} className="flex min-h-[46px] items-center rounded-ctl border border-line px-5 font-bold text-gold-ink">فتح في تطبيق المصادقة</a>
                  </span>
                </li>
                <li>أدخل الرمز المكوَّن من 6 أرقام الظاهر في التطبيق للتأكيد:</li>
              </ol>
              <Field ref={codeEl} id="tcode" label="رمز التحقق (6 أرقام)" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="num"
                value={code} onChange={(e) => setCode(e.target.value)} />
              <div className="flex gap-2">
                <Button type="submit" tone="primary" disabled={busy}>تأكيد وتفعيل</Button>
                <Button onClick={() => setSetup(null)}>إلغاء</Button>
              </div>
            </form>
          ) : null}

          {on === true && !hasPw ? (
            <Alert tone="warn">حسابك بلا كلمة مرور (أُنشئ بحساب Google)، والإيقاف يطلب كلمة المرور: عيّن كلمة مرور أولاً من الإعدادات في التطبيق.</Alert>
          ) : null}
          {on === true && hasPw && !off ? <Button disabled={busy} onClick={() => { setOff(true); setDone(''); }}>إيقاف</Button> : null}
          {on === true && hasPw && off ? (
            <form noValidate onSubmit={disable} className="flex flex-col gap-3">
              <PasswordField id="tpw" label="كلمة المرور لإيقاف التحقق الثنائي" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />
              <Field id="toff" label="رمز التحقق الحالي (6 أرقام)" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="num"
                value={offCode} onChange={(e) => setOffCode(e.target.value)} />
              <div className="flex gap-2">
                <Button type="submit" tone="danger" disabled={busy}>تأكيد الإيقاف</Button>
                <Button onClick={() => { setOff(false); setPw(''); setOffCode(''); setErr(''); }}>إلغاء</Button>
              </div>
            </form>
          ) : null}
        </section>
      )}
    </AppShell>
  );
}
