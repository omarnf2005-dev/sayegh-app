// M3.1.2: ما تشترك فيه شاشتا الدخول ومتجر جديد: طلبات الخادم، ورسالة الخطأ بالعربية، وإنهاء الدخول كما finishLogin في core.js
// (applyLogin)، ثم إرسال طابور المتجر (وفشله لا يمنع الدخول: ترسله الواجهة القديمة لاحقاً)، ثم فتح التطبيق (منذ M4.0.1 داخله، بلا إعادة تحميل).
import { ApiError, applyLogin, createApi, load, pushAll, type LoginResult } from '../client/index.ts';
import { navigate } from './route.ts';
import { changed } from './store-hook.ts';
import { t } from '../i18n/t.ts';

export const api = createApi((u, i) => fetch(u, i), () => load(localStorage).auth?.token ?? null);
export const NET = t('session.net');
export const msg = (x: unknown): string => (x instanceof ApiError ? (x.net ? NET : x.message) : t('session.unexpected'));

/** يكتب الدخول ويرسل الطابور، بلا انتقال (لمن يعرض رسالة قبل فتح التطبيق). */
export async function enter(r: LoginResult): Promise<void> {
  applyLogin(localStorage, r);
  try { await pushAll(localStorage, api); } catch { /* يبقى في الطابور */ }
}
// M4.0.1 (خطة M4.0، القرار 7): / صار الواجهة الجديدة، فيُفتح التطبيق داخلها بلا إعادة تحميل، والشاشات تقرأ الدخول من التخزين.
export const openApp = (): void => { changed(); navigate('/'); };

export async function finish(r: LoginResult): Promise<void> {
  await enter(r);
  openApp();
}

/** ENG-M9: مفتاح موقع Turnstile من /auth/config، أو null حين لا يكون مفعّلاً أو لا يصل الخادم. */
export async function turnstileSiteKey(): Promise<string | null> {
  try {
    const { body } = await api('GET', '/auth/config');
    return typeof body.turnstile_site_key === 'string' && body.turnstile_site_key ? body.turnstile_site_key : null;
  } catch { return null; }
}

/** معرّف Google من /auth/config، أو null حين لا يضبطه الخادم أو لا يصل. */
export async function googleClientId(): Promise<string | null> {
  try {
    const { body } = await api('GET', '/auth/config');
    return typeof body.google_client_id === 'string' && body.google_client_id ? body.google_client_id : null;
  } catch { return null; }
}
