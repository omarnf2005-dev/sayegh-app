// M2.1 ثم M3.1.0: نقطة دخول الواجهة الجديدة. الشاشات في src/app/ والمكوّنات في src/ui/ وطبقة العميل في src/client/ (M3.0).
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App.tsx';
import { startDisplay } from './app/display.ts';
import { oldLink } from './app/old-links.ts';
import { load } from './client/index.ts';
import { startLang } from './i18n/lang.ts';

// M4.0.1: رابط قديم محفوظ (/#am وأخواته) يفتح الشاشة الجديدة المقابلة، قبل أن يقرأ الموجّه العنوان.
const old = oldLink(location.pathname, location.hash, load(localStorage).auth?.user.role);
if (old) history.replaceState(null, '', old);

// M4.1.1b: الأرقام العربية الهندية والتباين العالي والوضع الليلي من «حسابي» (src/app/display.ts)، قبل أول رسم.
startDisplay(document);

// L.12.0: اللغة المحفوظة وقاموسها قبل أول رسم (العربية فوراً).
const root = document.getElementById('root');
void startLang().then(() => { if (root) createRoot(root).render(<StrictMode><App /></StrictMode>); });

// M4.0.0 (docs/migration-plan.md «M4.0: PR plan»، القرار 5): الواجهة الجديدة تسجّل عامل الخدمة بنفسها كما تفعل القديمة (public/boot.js)،
// على http وhttps وحدهما، فتعمل دون اتصال وإن لم تُفتح القديمة على هذا الجهاز قط. ولوحة المنصة لا تسجّله: صفحتها no-store ولا تُخزَّن.
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol) && !/^\/app\/admin(\/|$)/.test(location.pathname)) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
