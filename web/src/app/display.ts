// M4.1.1b (docs/migration-plan.md «M4.1: PR plan»): إعدادات العرض التي كانت في ترويسة الواجهة القديمة، كما toggleDig وtoggleHc وth
// وdigs في public/core.js، وصارت في قسم «العرض» بـ «حسابي» (قرار المنسّق بتفويض المالك العام، على #302):
// - الأرقام العربية الهندية: dig في التخزين المشترك (0 أو 1). تُبدَّل الأرقام في نصوص الصفحة وحدها عند العرض، كما digs، فلا يتغيّر رقم
//   محسوب ولا مخزَّن ولا مُرسَل، ولا قيمة حقل يكتب فيه المستخدم. ولا تُبدَّل في code وpre وkbd وsamp وما عليه data-raw (مفتاح API والسر
//   ورابط otpauth تُنسخ كما هي)، ولا في لوحة مالك المنصة (/app/admin)، كما لم تفعل admin.html. ويُعاد الحكم عند كل تنقّل داخل
//   التطبيق (navigate() وحدث ROUTE_EV، والرجوع والتقدّم بـ popstate)، فالانتقال إلى اللوحة يوقفهما والعودة منها تعيدهما.
// - التباين العالي: hc في التخزين المشترك، صنف hc على html.
// - الوضع الليلي: «حسب الجهاز» (الافتراضي) أو «فاتح» أو «داكن»، للجلسة وحدها كما th() (في sessionStorage)، data-theme على html.
import { load } from '../client/index.ts';
import { ROUTE_EV } from './route.ts';

export const AR = '٠١٢٣٤٥٦٧٨٩';
export const arDigits = (v: string): string => v.replace(/[0-9]/g, (d) => AR.charAt(Number(d)));
export type Theme = 'auto' | 'light' | 'dark';
export const THEME_KEY = 'dhahab_theme';
const SKIP = 'script,style,textarea,code,pre,kbd,samp,[data-raw]';
const EV = 'dhahab:store';

export function themeOf(ss: Pick<Storage, 'getItem'>): Theme {
  let v: string | null = null;
  try { v = ss.getItem(THEME_KEY); } catch { v = null; }
  return v === 'light' || v === 'dark' ? v : 'auto';
}
export function setTheme(tv: Theme): void {
  try { if (tv === 'auto') sessionStorage.removeItem(THEME_KEY); else sessionStorage.setItem(THEME_KEY, tv); } catch { /* تخزين الجلسة ممنوع: للصفحة وحدها */ }
  applyTheme(document, tv);
}
function applyTheme(doc: Document, tv: Theme): void {
  if (tv === 'auto') doc.documentElement.removeAttribute('data-theme'); else doc.documentElement.dataset.theme = tv;
}

const admin = (loc: Location): boolean => /^\/app\/admin(\/|$)/.test(loc.pathname);

/** يبدأ طبقة العرض على المستند: يطبّق dig وhc والوضع، ويتابع تغيّرها من هذا التبويب (changed()) ومن غيره (storage)، ويبدّل
 *  أرقام كل نص يُضاف أو يتغيّر ما دامت dig مفعّلة. ويعيد دالة الإيقاف (للاختبارات). */
export function startDisplay(doc: Document = document): () => void {
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  if (!win) return () => {};
  const orig = new WeakMap<Text, string>();
  let on = false;
  const ok = (n: Text): boolean => { const p = n.parentElement; return !!p && !p.closest(SKIP); };
  const conv = (n: Text): void => {
    const v = n.nodeValue || '';
    if (!/[0-9]/.test(v) || !ok(n)) return;
    orig.set(n, v); n.nodeValue = arDigits(v);
  };
  const walk = (root: Node, fn: (n: Text) => void): void => {
    if (root.nodeType === 3) { fn(root as Text); return; }
    const w = doc.createTreeWalker(root, 4); let n: Node | null;
    while ((n = w.nextNode())) fn(n as Text);
  };
  const mo = new win.MutationObserver((ms) => {
    if (!on || !doc.defaultView) return; // الصفحة أُغلقت
    mo.disconnect();
    for (const m of ms) {
      if (m.type === 'characterData') conv(m.target as Text);
      else m.addedNodes.forEach((a) => walk(a, conv));
    }
    watch();
  });
  const watch = (): void => { if (doc.defaultView && doc.body) mo.observe(doc.body, { childList: true, subtree: true, characterData: true }); };
  const restore = (): void => {
    walk(doc.body, (n) => { const o = orig.get(n); if (o !== undefined && n.nodeValue === arDigits(o)) n.nodeValue = o; orig.delete(n); });
  };
  const apply = (): void => {
    const s = load(win.localStorage), dig = !!s.dig && !admin(win.location);
    doc.documentElement.classList.toggle('hc', !!s.hc && !admin(win.location));
    if (dig === on) return;
    on = dig;
    mo.disconnect();
    if (on) { walk(doc.body, conv); watch(); } else restore();
  };
  applyTheme(doc, themeOf(win.sessionStorage));
  apply();
  win.addEventListener('storage', apply); win.addEventListener(EV, apply); win.addEventListener('popstate', apply); win.addEventListener(ROUTE_EV, apply);
  return () => { mo.disconnect(); win.removeEventListener('storage', apply); win.removeEventListener(EV, apply); win.removeEventListener('popstate', apply); win.removeEventListener(ROUTE_EV, apply); };
}
