// M3.8.1: جلسة مدير المنصة في React. تُقرأ من sessionStorage (session.ts) وتُعاد قراءتها حين تكتبها اللوحة (حدث خاص، لأن sessionStorage
// لكل تبويب وحده). وطلبات /admin/api بـ createAdminApi، و401 يمحو الجلسة ويترك رسالة «انتهت الجلسة» لشاشة الدخول.
import { useEffect, useState } from 'react';
import { createAdminApi, EXPIRED, type AdminApi, type AdminFetch } from './api.ts';
import { clearSession, readSession, saveSession, type Session } from './session.ts';

const EV = 'dhahab:admin-session';
let notice = '';
const changed = (): void => { dispatchEvent(new Event(EV)); };

/** رسالة لشاشة الدخول (انتهاء الجلسة)، تُقرأ مرة. */
export const takeNotice = (): string => { const n = notice; notice = ''; return n; };
export const signIn = (x: Session): void => { saveSession(sessionStorage, x); changed(); };
export const signOut = (): void => { clearSession(sessionStorage); changed(); };

export const adminApi: AdminApi = createAdminApi((u, i) => fetch(u, i) as ReturnType<AdminFetch>, sessionStorage, () => { notice = EXPIRED; changed(); });

export function useSession(): Session | null {
  const [s, set] = useState<Session | null>(() => readSession(sessionStorage));
  useEffect(() => {
    const on = () => set(readSession(sessionStorage));
    addEventListener(EV, on);
    return () => removeEventListener(EV, on);
  }, []);
  return s;
}
