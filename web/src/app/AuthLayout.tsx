// M3.1.2: إطار شاشتي الدخول ومتجر جديد من تصميم «تسجيل الدخول»: اللوحة الداكنة على الحاسوب، والشعار على الهاتف، والتبويبان
// (رابطان حقيقيان بين الشاشتين، والحالي aria-current)، ثم محتوى الشاشة وتنبيه العمليات غير المرسلة على الجهاز.
// M4.1.1b: ومعه «حذف العمليات المعلّقة» كما discardPending في public/core.js: التأكيد بنصه وعدد العمليات، ثم يُفرغ الطابور والفواتير
// والتدقيق المحلية (outbox وinvL وauL) فلا يُرسل منها شيء.
import { useEffect, useState, type ReactNode } from 'react';
import { load, update } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { changed } from './store-hook.ts';

const Check = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#d8b440" strokeWidth="2" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
);
const TAB = 'flex min-h-[42px] flex-1 items-center justify-center rounded-ctl font-bold';

export function AuthLayout({ tab, title, children }: { tab: 'in' | 'reg'; title: string; children: ReactNode }) {
  const [pending, setPending] = useState(() => load(localStorage).outbox.length), [gone, setGone] = useState(false);
  useEffect(() => {
    const on = () => setPending(load(localStorage).outbox.length);
    addEventListener('storage', on);
    return () => removeEventListener('storage', on);
  }, []);
  const discard = () => {
    const n = load(localStorage).outbox.length;
    if (!n || !confirm('سيتم حذف ' + n + ' عملية معلّقة نهائياً ولن تُرسل للخادم. هل أنت متأكد؟')) return;
    update(localStorage, (x) => { x.outbox = []; x.invL = []; x.auL = []; });
    changed(); setPending(0); setGone(true);
  };
  const item = (t: 'in' | 'reg', label: string, to: string) =>
    tab === t
      ? <span aria-current="page" className={TAB + ' bg-gold text-[#1c1912]'}>{label}</span>
      : <Link to={to} className={TAB + ' text-ink no-underline'}>{label}</Link>;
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
          <h1 className="sr-only">{title}</h1>
          <nav aria-label="الدخول أو متجر جديد" className="flex rounded-[14px] bg-line/50 p-1">
            {item('in', 'تسجيل الدخول', '/login')}
            {item('reg', 'متجر جديد', '/register')}
          </nav>
          {children}
          {pending ? (
            <Alert tone="warn">
              على هذا الجهاز <b className="num">{pending} عملية</b> لم تُرسل بعد. ستُرسل تلقائياً بعد دخولك لمتجرها.
              <Button onClick={discard} className="mt-2 block">حذف العمليات المعلّقة</Button>
            </Alert>
          ) : gone ? <Alert tone="ok">حُذفت العمليات المعلّقة</Alert> : null}
        </div>
      </main>
    </div>
  );
}
