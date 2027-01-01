// M3.2.0 (خطة M3.2): المزامنة في هيكل التطبيق كما core.js: الاتصال يُقاس بالوصول إلى الخادم (/health، أربع ثوانٍ) لا بـ navigator.onLine،
// وعند الفتح وعودة الاتصال وظهور الصفحة يُفحص ثم يُزامَن (syncAll: الطابور ثم القراءة)، وكل 30 ثانية مزامنة ما دام الاتصال، وكل 8 ثوانٍ
// فحص ما دام الانقطاع. ورفض الخادم للجلسة (401) ينهيها كما expire() ويفتح الدخول، والطابور يبقى. ومنذ M3.2.1 تطلب الشاشة
// مزامنة بعد أن تضيف عملية (requestSync)، كما enq في core.js (setTimeout(sync,60)).
export const requestSync = (): void => { setTimeout(() => dispatchEvent(new Event('dhahab:sync')), 60); };
import { useEffect, useRef, useState } from 'react';
import { ApiError, expire, onSim, simulating, syncAll } from '../client/index.ts';
import { navigate } from './route.ts';
import { api } from './session.ts';
import { pullLabels } from '../labels/state.ts';
import { infoOf, pullInvoiceInfo } from '../invoice/info.ts';
import { loadInvCkb } from '../invoice/lang.ts';
import { changed } from './store-hook.ts';
import { readBegin, readEnd } from './read-state.ts';

async function ping(): Promise<boolean> {
  if (simulating()) return false; // M3.9.6: كـ ping() في core.js
  const c = new AbortController(), t = setTimeout(() => c.abort(), 4000);
  try { const r = await fetch('/health', { cache: 'no-store', signal: c.signal }); return r.ok; } catch { return false; } finally { clearTimeout(t); }
}

export function useSync(): { online: boolean; syncing: boolean; sim: boolean; now: () => void } {
  const [online, setOnline] = useState(true);
  const [syncing, setSyncing] = useState(false), [sim, setSimState] = useState(simulating());
  // M4.1.1b: gen يزيد كلما وُجد الخادم غير متاح، فمزامنة بدأت قبل ذلك ونجحت بعده لا تُظهر «متصل» فوق فحص أحدث منها. وكانت تفعل
  // حين ينقطع الاتصال والمزامنة في منتصفها (سبب الفشل المتقطّع في فحص الانقطاع بـ e2e/app-frame.js، المسجَّل في CLAUDE.md).
  const busy = useRef(false), on = useRef(true), gen = useRef(0);

  async function run() {
    if (busy.current) return;
    busy.current = true; setSyncing(true);
    const g = gen.current;
    try { await syncAll(localStorage, api); if (gen.current === g) { on.current = true; setOnline(true); } } catch (x) {
      if (x instanceof ApiError && x.status === 401) { expire(localStorage); changed(); navigate('/login', true); }
      else if (x instanceof ApiError && x.net) { on.current = false; setOnline(false); }
      busy.current = false; setSyncing(false); changed(); return;
    }
    // M3.4c.2: وبعد المزامنة إعداد الملصقات وما طُبع (GET /labels)، ليعرف الجهاز ما فعّله المالك على جهاز آخر. وفشله لا يُفشل المزامنة
    // ولا يُظهر خطأ، ويبقى آخر إعداد محفوظ (مراجعة المنسّق على #242).
    try { await pullLabels(localStorage, api); } catch { /* يبقى آخر ما قُرئ */ }
    try { await pullInvoiceInfo(localStorage, api); } catch { /* INV.5: يبقى آخر ما قُرئ */ }
    try { if (infoOf(localStorage).kurdistan) void loadInvCkb(document); } catch { /* L.13.1: الفاتورة الكردية تُطبع دون اتصال بعد أول مزامنة، وفشل التحميل يبقيها عربية */ }
    dispatchEvent(new Event('dhahab:synced')); // P4-U.2: رسائل المنصة تُقرأ بعد المزامنة الناجحة (useNotices.ts)، ولا تؤخّرها
    busy.current = false; setSyncing(false); changed();
  }
  // U1: wait=true لمحاولة ينتظرها الهيكل (الفتح، وعودة الاتصال، وظهور الصفحة، و«إعادة المحاولة»)، لا للفحص الدوري أثناء الانقطاع.
  async function check(wait = false) {
    if (wait) readBegin();
    try { await check0(); } finally { if (wait) readEnd(); }
  }
  async function check0() {
    const ok = await ping();
    if (!ok) gen.current++;
    on.current = ok; setOnline(ok);
    if (ok) await run();
  }

  useEffect(() => {
    void check(true);
    const c = () => { void check(true); }, vis = () => { if (!document.hidden) void check(true); };
    const req = () => { if (on.current) void run(); };
    const retry = () => { void check(true); }; // U1: «إعادة المحاولة» تحت الهيكل
    addEventListener('online', c); addEventListener('offline', c); document.addEventListener('visibilitychange', vis); addEventListener('dhahab:sync', req); addEventListener('dhahab:check', retry);
    // M3.9.6: المحاكاة انقطاع فوراً، وإيقافها فحص ومزامنة كـ toggleSim في core.js
    const off = onSim(() => { setSimState(simulating()); if (simulating()) { gen.current++; on.current = false; setOnline(false); readEnd(); } else void check(); });
    const a = setInterval(() => { if (on.current) void run(); }, 30000), b = setInterval(() => { if (!on.current) void check(); }, 8000);
    return () => {
      removeEventListener('online', c); removeEventListener('offline', c); document.removeEventListener('visibilitychange', vis); removeEventListener('dhahab:sync', req); removeEventListener('dhahab:check', retry);
      clearInterval(a); clearInterval(b); off();
    };
  }, []);
  return { online, syncing, sim, now: () => { void check(); } };
}
