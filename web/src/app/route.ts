// M3.1.0: موجّه صغير بـ History API، بلا حزمة موجّه (خطة M3.1). المسار داخل التطبيق هو ما بعد /app، والخادم يعيد index.html لكل
// مسار شاشة تحت /app/ (lib/api/router.ts)، فالرابط المباشر يعمل. والرجوع في المتصفح (popstate) يعيد رسم الشاشة.
import { useSyncExternalStore } from 'react';

export const BASE = '/app';
const listeners = new Set<() => void>();
/** M4.1.1b: حدث على window بعد كل تنقّل داخل التطبيق بلا إعادة تحميل، تسمعه طبقة العرض (display.ts) لتعرف دخول لوحة المنصة والخروج منها. */
export const ROUTE_EV = 'dhahab:route';

/** المسار داخل التطبيق: /app أو /app/ هو /، و/app/login هو /login. */
export function current(): string {
  const p = location.pathname;
  if (p !== BASE && !p.startsWith(BASE + '/')) return '/';
  const rest = p.slice(BASE.length);
  return rest === '' ? '/' : rest;
}
export const href = (to: string): string => BASE + (to.startsWith('/') ? to : '/' + to);

export function navigate(to: string, replace = false): void {
  const url = href(to);
  if (location.pathname !== url) { if (replace) history.replaceState(null, '', url); else history.pushState(null, '', url); }
  for (const l of listeners) l();
  dispatchEvent(new Event(ROUTE_EV));
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  addEventListener('popstate', cb);
  return () => { listeners.delete(cb); removeEventListener('popstate', cb); };
}
export const useRoute = (): string => useSyncExternalStore(subscribe, current, current);
