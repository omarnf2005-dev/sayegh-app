// ENG-M9 (المراجعة الهندسية 2027-01-01؛ قرار المالك «2أ»): أداة Cloudflare Turnstile في شاشة الدخول، كزر Google في google.ts: يُحمَّل
// سكربتها مرة واحدة حين يطلب الخادم التحقق (CAPTCHA_REQUIRED) بعد محاولات فاشلة، وتُرسم في العنصر، وتعيد رمزاً يُرسل مع الدخول مرة واحدة.
type Ts = { render(el: HTMLElement, o: Record<string, unknown>): string; reset(id?: string): void };
declare global { interface Window { turnstile?: Ts } }

const SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading: Promise<Ts> | null = null;

function load(): Promise<Ts> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  loading = new Promise<Ts>((ok, fail) => {
    const s = document.createElement('script');
    s.src = SRC; s.async = true;
    s.onload = () => (window.turnstile ? ok(window.turnstile) : fail(new Error('turnstile')));
    s.onerror = () => { s.remove(); loading = null; fail(new Error('turnstile')); };
    document.head.appendChild(s);
  });
  return loading;
}

/** يرسم الأداة في el، ويستدعي cb بالرمز عند النجاح وبـ '' عند انتهاء صلاحيته. ويعيد دالة تعيدها إلى البداية (الرمز لمرة واحدة). */
export async function turnstileWidget(el: HTMLElement, siteKey: string, cb: (token: string) => void): Promise<() => void> {
  const ts = await load();
  el.innerHTML = '';
  const id = ts.render(el, { sitekey: siteKey, language: 'ar', callback: (tok: string) => cb(tok), 'expired-callback': () => cb(''), 'error-callback': () => cb('') });
  return () => { cb(''); ts.reset(id); };
}
