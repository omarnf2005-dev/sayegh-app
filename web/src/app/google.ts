// M3.1.1: زر Google كما gLoad وgButtons في core.js: يُحمَّل سكربت Google Identity Services مرة واحدة، ويُرسم زره الرسمي في العنصر
// (Google يشترط زره هو، فلا زر مرسوم بأيدينا)، وبالنقر يعيد رمز الهوية (credential) إلى cb. وفشل التحميل رسالة بالعربية.
type Gis = { accounts: { id: {
  initialize(o: { client_id: string; callback: (r: { credential?: string }) => void; auto_select: boolean; ux_mode: string }): void;
  renderButton(el: HTMLElement, o: Record<string, unknown>): void;
} } };
declare global { interface Window { google?: Gis } }

const SRC = 'https://accounts.google.com/gsi/client';
let loading: Promise<Gis> | null = null;

function load(): Promise<Gis> {
  if (window.google?.accounts?.id) return Promise.resolve(window.google);
  if (loading) return loading;
  loading = new Promise<Gis>((ok, fail) => {
    const s = document.createElement('script');
    s.src = SRC; s.async = true;
    s.onload = () => (window.google?.accounts?.id ? ok(window.google) : fail(new Error('gis')));
    s.onerror = () => { s.remove(); loading = null; fail(new Error('gis')); };
    document.head.appendChild(s);
  });
  return loading;
}

export async function googleButton(el: HTMLElement, clientId: string, cb: (credential: string) => void, text = 'signin_with'): Promise<void> {
  const g = await load();
  g.accounts.id.initialize({ client_id: clientId, callback: (r) => { if (r && r.credential) cb(r.credential); }, auto_select: false, ux_mode: 'popup' });
  el.innerHTML = '';
  g.accounts.id.renderButton(el, { theme: 'outline', size: 'large', text, locale: 'ar', width: 320 });
}
