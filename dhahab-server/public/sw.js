// يخزّن قشرة التطبيق فقط ليُفتح بلا إنترنت. لا يخزّن أي طلب API إطلاقاً (البيانات الحية تمرّ عبر طابور المزامنة).
const V = 'dhahab-shell-v1', SHELL = ['/', '/icon.svg', '/manifest.webmanifest'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== V && x.startsWith('dhahab-')).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const shell = u.origin === location.origin && SHELL.includes(u.pathname), font = /(^|\.)fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if (!shell && !font) return;
  e.respondWith(fetch(e.request).then((r) => { const c = r.clone(); caches.open(V).then((x) => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
