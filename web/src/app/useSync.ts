// M3.2.0 (خطة M3.2): المزامنة في هيكل التطبيق كما core.js: الاتصال يُقاس بالوصول إلى الخادم (/health، أربع ثوانٍ) لا بـ navigator.onLine،
// وعند الفتح وعودة الاتصال وظهور الصفحة يُفحص ثم يُزامَن (syncAll: الطابور ثم القراءة)، وكل 30 ثانية مزامنة ما دام الاتصال، وكل 8 ثوانٍ
// فحص ما دام الانقطاع. ورفض الخادم للجلسة (401) ينهيها كما expire() ويفتح الدخول، والطابور يبقى.
import { useEffect, useRef, useState } from 'react';
import { ApiError, expire, syncAll } from '../client/index.ts';
import { navigate } from './route.ts';
import { api } from './session.ts';
import { changed } from './store-hook.ts';

async function ping(): Promise<boolean> {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 4000);
  try { const r = await fetch('/health', { cache: 'no-store', signal: c.signal }); return r.ok; } catch { return false; } finally { clearTimeout(t); }
}

export function useSync(): { online: boolean; syncing: boolean; now: () => void } {
  const [online, setOnline] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const busy = useRef(false), on = useRef(true);

  async function run() {
    if (busy.current) return;
    busy.current = true; setSyncing(true);
    try { await syncAll(localStorage, api); on.current = true; setOnline(true); } catch (x) {
      if (x instanceof ApiError && x.status === 401) { expire(localStorage); changed(); navigate('/login', true); }
      else if (x instanceof ApiError && x.net) { on.current = false; setOnline(false); }
    } finally { busy.current = false; setSyncing(false); changed(); }
  }
  async function check() {
    const ok = await ping();
    on.current = ok; setOnline(ok);
    if (ok) await run();
  }

  useEffect(() => {
    void check();
    const c = () => { void check(); }, vis = () => { if (!document.hidden) void check(); };
    addEventListener('online', c); addEventListener('offline', c); document.addEventListener('visibilitychange', vis);
    const a = setInterval(() => { if (on.current) void run(); }, 30000), b = setInterval(() => { if (!on.current) void check(); }, 8000);
    return () => {
      removeEventListener('online', c); removeEventListener('offline', c); document.removeEventListener('visibilitychange', vis);
      clearInterval(a); clearInterval(b);
    };
  }, []);
  return { online, syncing, now: () => { void check(); } };
}
