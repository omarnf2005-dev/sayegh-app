// M3.1.1 (خطة M3.1): شاشة الدخول على تصميم «تسجيل الدخول» المعتمد، بسلوك loginSubmit وgoogleCb في public/core.js:
// المتجر (اسمه أو رمزه) واسم المستخدم وكلمة المرور، ثم رمز التحقق الثنائي خطوةً ثانية حين يطلبه الخادم (TOTP_REQUIRED)، واختيار
// المتجر حين يعيد choose، وGoogle حين يضبطه /auth/config. ويتذكّر الجهاز آخر متجر ومستخدم، وتظهر العمليات غير المرسلة قبل الدخول.
// والدخول يكتب ما يكتبه finishLogin (applyLogin)، ثم يرسل طابور المتجر، ثم يعود إلى / لأن بقية الشاشات ما زالت في الواجهة القديمة.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, ROLE, applyLogin, createApi, load, pushAll, type LoginResult, type StoreChoice } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { PasswordField } from '../ui/PasswordField.tsx';
import { googleButton } from './google.ts';

const api = createApi((u, i) => fetch(u, i), () => load(localStorage).auth?.token ?? null);
const NET = 'لا اتصال بالخادم: تأكد أنه يعمل ثم حاول مرة أخرى';
const msg = (x: unknown) => (x instanceof ApiError ? (x.net ? NET : x.message) : 'حدث خطأ غير متوقع، حاول مرة أخرى');

/** بعد الدخول: يرسل طابور المتجر (وفشل الإرسال لا يمنع الدخول: ترسله الواجهة القديمة لاحقاً)، ثم يفتح التطبيق. */
async function finish(r: LoginResult) {
  applyLogin(localStorage, r);
  try { await pushAll(localStorage, api); } catch { /* يبقى في الطابور */ }
  location.assign('/');
}

const Check = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#d8b440" strokeWidth="2" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
);

export function Login() {
  const first = load(localStorage);
  const [store, setStore] = useState(String(first.lastStore || ''));
  const [user, setUser] = useState(String(first.lastUser || ''));
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [needCode, setNeedCode] = useState(false);
  const [changing, setChanging] = useState(!(first.lastStore && first.lastUser));
  const [choose, setChoose] = useState<{ list: StoreChoice[]; pick: (id: string) => void } | null>(null);
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(first.outbox.length);
  const [gid, setGid] = useState<string | null>(null);
  const gEl = useRef<HTMLDivElement>(null);
  const codeEl = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const on = () => setPending(load(localStorage).outbox.length);
    addEventListener('storage', on);
    return () => removeEventListener('storage', on);
  }, []);
  useEffect(() => {
    api('GET', '/auth/config').then(({ body }) => setGid(typeof body.google_client_id === 'string' && body.google_client_id ? body.google_client_id : null), () => setGid(null));
  }, []);
  useEffect(() => { if (needCode) codeEl.current?.focus(); }, [needCode]);

  async function run(fn: () => Promise<void>) {
    setErr(''); setBusy(true);
    try { await fn(); } catch (x) {
      if (x instanceof ApiError && x.code === 'TOTP_REQUIRED') { setNeedCode(true); setInfo(x.message); } else setErr(msg(x));
    } finally { setBusy(false); }
  }

  function login(pick?: string) {
    const s = store.trim(), n = user.trim();
    if (!s || !n || !pw) { setChanging(true); setErr('أكمل اسم المتجر واسم المستخدم وكلمة المرور'); return; }
    return run(async () => {
      const { body } = await api('POST', '/auth/login', { store_id: s, name: n, password: pw, code: code.trim() || undefined, pick });
      if (Array.isArray(body.choose)) { setChoose({ list: body.choose as StoreChoice[], pick: (id) => { setChoose(null); void login(id); } }); return; }
      await finish(body as unknown as LoginResult);
    });
  }

  function google(credential: string, pick?: string) {
    return run(async () => {
      const { body } = await api('POST', '/auth/google/login', { credential, store_id: pick });
      if (Array.isArray(body.choose)) { setChoose({ list: body.choose as StoreChoice[], pick: (id) => { setChoose(null); void google(credential, id); } }); return; }
      await finish(body as unknown as LoginResult);
    });
  }

  useEffect(() => {
    if (!gid || !gEl.current) return;
    googleButton(gEl.current, gid, (c) => { void google(c); }).catch(() => setErr('تعذّر تحميل خدمة Google: تحقق من اتصال الإنترنت'));
  }, [gid]);

  const submit = (e: FormEvent) => { e.preventDefault(); void login(); };
  const remembered = !changing;

  return (
    <div className="flex min-h-dvh">
      <aside className="hidden w-[520px] shrink-0 flex-col justify-between bg-[#17140d] p-14 text-[#f4edda] md:flex">
        <div>
          <p className="font-brand text-[72px] leading-tight text-[#d8b440]">ذَهَب</p>
          <p className="mt-2 text-[22px] font-bold">إدارة متاجر المصوغات الذهبية</p>
        </div>
        <ul className="flex flex-col gap-[18px] text-[16px] text-[#d6cdb4]">
          <li className="flex items-center gap-3"><Check />يعمل دون إنترنت ويرسل عند عودة الاتصال</li>
          <li className="flex items-center gap-3"><Check />بيع بالتقابض فقط وفق الضوابط الشرعية</li>
          <li className="flex items-center gap-3"><Check />فواتير مرقّمة لا تُعدَّل ولا تُحذف</li>
        </ul>
        <span />
      </aside>
      <main className="flex flex-1 items-center justify-center px-[22px] py-10">
        <div className="flex w-full max-w-[420px] flex-col gap-3.5">
          <div className="text-center md:hidden">
            <p className="font-brand text-[56px] leading-tight text-gold-ink">ذَهَب</p>
            <p className="text-[14px] text-muted">إدارة متاجر المصوغات الذهبية</p>
          </div>
          <h1 className="sr-only">تسجيل الدخول</h1>
          <nav aria-label="الدخول أو متجر جديد" className="flex rounded-[14px] bg-line/50 p-1">
            <span aria-current="page" className="flex min-h-[42px] flex-1 items-center justify-center rounded-ctl bg-gold font-bold text-[#1c1912]">تسجيل الدخول</span>
            <a href="/" className="flex min-h-[42px] flex-1 items-center justify-center rounded-ctl font-bold text-ink">متجر جديد</a>
          </nav>
          {first.expired ? <Alert tone="warn">انتهت جلستك، سجّل الدخول من جديد.</Alert> : null}
          {choose ? (
            <section aria-labelledby="ch" className="flex flex-col gap-2.5">
              <h2 id="ch" className="text-card font-bold">اختر المتجر</h2>
              <p className="text-muted">وُجد أكثر من متجر بالاسم وكلمة المرور نفسيهما:</p>
              <ul className="flex flex-col gap-2">
                {choose.list.map((c) => (
                  <li key={c.store_id} className="flex items-center gap-3 rounded-[14px] border border-line bg-card px-3.5 py-2.5">
                    <div className="flex-1"><b>{c.store_name}</b><div className="text-[13px] text-muted">{c.role ? ROLE[c.role] ?? '' : ''}</div></div>
                    <Button tone="primary" aria-label={'دخول إلى ' + c.store_name} disabled={busy} onClick={() => choose.pick(c.store_id)}>دخول</Button>
                  </li>
                ))}
              </ul>
              <Button onClick={() => setChoose(null)}>إلغاء</Button>
            </section>
          ) : (
            <form noValidate onSubmit={submit} className="flex flex-col gap-3.5">
              {remembered ? (
                <div className="flex items-center gap-3 rounded-[14px] border border-line bg-card px-3.5 py-2.5 md:hidden">
                  <div aria-hidden="true" className="flex size-10 items-center justify-center rounded-full bg-gold/20 text-[17px] font-extrabold text-gold-ink">{user.trim().slice(0, 1)}</div>
                  <div className="flex-1"><div className="font-bold">{user}</div><div className="text-[13px] text-muted">{store}</div></div>
                  <button type="button" className="text-[13px] text-gold-ink underline" onClick={() => setChanging(true)}>تغيير</button>
                </div>
              ) : null}
              {/* على الهاتف يكفي البطاقة حين يتذكّر الجهاز المتجر والمستخدم، وعلى الحاسوب الحقلان معبّآن كما في التصميم */}
              <div className={(remembered ? 'hidden md:flex' : 'flex') + ' flex-col gap-3.5'}>
                <Field id="ls" label="المتجر (اسمه أو رمزه)" autoComplete="organization" value={store} onChange={(e) => setStore(e.target.value)} />
                <Field id="ln" label="اسم المستخدم" autoComplete="username" value={user} onChange={(e) => setUser(e.target.value)} />
              </div>
              <PasswordField id="lp" label="كلمة المرور" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />
              {needCode ? (
                <Field ref={codeEl} id="lc" label="رمز التحقق الثنائي (6 أرقام من تطبيق المصادقة)" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                  value={code} onChange={(e) => setCode(e.target.value)} className="num" />
              ) : null}
              {info && !err ? <Alert tone="info">{info}</Alert> : null}
              {err ? <Alert tone="bad">{err}</Alert> : null}
              <Button type="submit" tone="primary" disabled={busy} className="min-h-[52px] text-[17px]">دخول</Button>
            </form>
          )}
          {gid && !choose ? (
            <>
              <p className="text-center text-[13px] text-muted">أو</p>
              <div ref={gEl} className="flex min-h-[46px] justify-center" />
            </>
          ) : null}
          {pending ? (
            <Alert tone="warn">على هذا الجهاز <b className="num">{pending} عملية</b> لم تُرسل بعد. ستُرسل تلقائياً بعد دخولك لمتجرها.</Alert>
          ) : null}
        </div>
      </main>
    </div>
  );
}
