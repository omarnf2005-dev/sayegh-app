// M3.1.2: ما تشترك فيه شاشتا الدخول ومتجر جديد: طلبات الخادم، ورسالة الخطأ بالعربية، وإنهاء الدخول كما finishLogin في core.js
// (applyLogin)، ثم إرسال طابور المتجر (وفشله لا يمنع الدخول: ترسله الواجهة القديمة لاحقاً)، ثم فتح التطبيق على / لأن بقية الشاشات قديمة.
import { ApiError, applyLogin, createApi, load, pushAll, type LoginResult } from '../client/index.ts';

export const api = createApi((u, i) => fetch(u, i), () => load(localStorage).auth?.token ?? null);
export const NET = 'لا اتصال بالخادم: تأكد أنه يعمل ثم حاول مرة أخرى';
export const msg = (x: unknown): string => (x instanceof ApiError ? (x.net ? NET : x.message) : 'حدث خطأ غير متوقع، حاول مرة أخرى');

export async function finish(r: LoginResult): Promise<void> {
  applyLogin(localStorage, r);
  try { await pushAll(localStorage, api); } catch { /* يبقى في الطابور */ }
  location.assign('/');
}

/** معرّف Google من /auth/config، أو null حين لا يضبطه الخادم أو لا يصل. */
export async function googleClientId(): Promise<string | null> {
  try {
    const { body } = await api('GET', '/auth/config');
    return typeof body.google_client_id === 'string' && body.google_client_id ? body.google_client_id : null;
  } catch { return null; }
}
