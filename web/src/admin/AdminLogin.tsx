// M3.8.1: دخول مدير المنصة (/app/admin/login) كـ loginView في public/admin.html: اسم المدير وكلمة المرور ورمز التحقق الثنائي إلى
// POST /admin/api/login، ورسالة الخادم كما هي (ومنها «محاولات كثيرة، انتظر دقيقة»). والحقول الثلاثة تُفحص قبل الإرسال. والجلسة في
// sessionStorage (القرار 2)، ثم الرئيسية. ورسالة «انتهت الجلسة» حين يعود المدير إليها بعد 401.
import { useEffect, useState, type FormEvent } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { PasswordField } from '../ui/PasswordField.tsx';
import { navigate } from '../app/route.ts';
import { adminApi, signIn, takeNotice, useSession } from './useAdmin.ts';
import type { Admin } from './labels.ts';

export const MISSING = 'أكمل اسم المدير وكلمة المرور ورمز التحقق';
export const BAD_CODE = 'رمز التحقق 6 أرقام';

export function AdminLogin() {
  const session = useSession();
  const [name, setName] = useState(''), [password, setPassword] = useState(''), [code, setCode] = useState('');
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [info] = useState(takeNotice);
  useEffect(() => { if (session) navigate('/admin', true); }, [session]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !password || !code.trim()) { setError(MISSING); return; }
    if (!/^\d{6}$/.test(code.trim())) { setError(BAD_CODE); return; }
    setBusy(true); setError('');
    try {
      const r = await adminApi.call('POST', '/login', { name: name.trim(), password, code: code.trim() });
      signIn({ token: String(r.body.token), admin: r.body.admin as Admin });
    } catch (x) {
      setError(x instanceof Error ? x.message : 'خطأ');
      setBusy(false);
    }
  };
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#17140d] px-[22px] py-10">
      <form onSubmit={submit} noValidate className="flex w-full max-w-[400px] flex-col gap-3.5 rounded-[16px] border border-line bg-card p-6">
        <div className="text-center">
          <p className="font-brand text-[48px] leading-tight text-gold-ink">ذَهَب</p>
          <h1 className="text-[20px] font-extrabold">دخول مدير المنصة</h1>
          <p className="text-[13px] text-muted">لوحة المنصة منفصلة عن حسابات المتاجر.</p>
        </div>
        {info ? <Alert tone="warn">{info}</Alert> : null}
        <Field id="ln" label="اسم المدير" autoComplete="username" value={name} onChange={(e) => setName(e.target.value)} />
        <PasswordField id="lp" label="كلمة المرور" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <Field id="lc" label="رمز التحقق الثنائي (6 أرقام)" inputMode="numeric" autoComplete="one-time-code" dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} />
        {error ? <Alert tone="bad">{error}</Alert> : null}
        <Button type="submit" tone="primary" disabled={busy}>{busy ? 'جارٍ الدخول…' : 'دخول'}</Button>
      </form>
    </main>
  );
}
