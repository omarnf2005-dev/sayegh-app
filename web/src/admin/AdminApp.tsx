// M3.8.0 (القرار 1): مدخل لوحة مالك المنصة تحت /app/admin، جزء يُحمَّل عند فتحه وحده (import() في App.tsx)، فلا يحمل متجرٌ شيفرته.
// ويخدمه الخادم بترويسات /admin نفسها وCSP صارمة (lib/api/router.ts، القرار 5). ومنذ M3.8.1: /admin/login الدخول، وبلا جلسة يُفتح، والأقسام
// /admin (الرئيسية) و/admin/<قسم> في الإطار بأدوار NAV؛ والقسم الذي ليس لدور المدير يقول ذلك ولا يطلب شيئاً.
// ومنذ M3.8.2 الرئيسية (AdminHome) والمشتركون (Subscribers)، ومنذ M3.8.3 المدفوعات (Payments)، ومنذ M3.8.4 الباقات والإعدادات والمستندات القانونية (Plans وSettings وLegal)، ومنذ M3.8.5 المديرون وسجل التدقيق (Admins وAudit)، فكل الأقسام هنا. ومنذ P5-U.2 «التحليلات» (Analytics)، قسم لا يقابله شيء في القديمة.
import { useEffect } from 'react';
import { useRoute, navigate } from '../app/route.ts';
import { AdminLogin } from './AdminLogin.tsx';
import { AdminShell } from './AdminShell.tsx';
import { NAV, can } from './labels.ts';
import { useSession } from './useAdmin.ts';
import { AdminHome } from './AdminHome.tsx';
import { Subscribers } from './Subscribers.tsx';
import { Payments } from './Payments.tsx';
import { Plans } from './Plans.tsx';
import { Coupons } from './Coupons.tsx';
import { Settings } from './Settings.tsx';
import { Legal } from './Legal.tsx';
import { Admins } from './Admins.tsx';
import { Audit } from './Audit.tsx';
import { Backups } from './Backups.tsx';
import { Analytics } from './Analytics.tsx';
import { Messages } from './Messages.tsx';
import { t } from '../i18n/ar-admin.ts';

export const NOT_YOURS = t('adm_adminapp.1');

/** القسم من المسار: /admin الرئيسية، و/admin/<قسم>. وما ليس في NAV لا قسم له (الصفحة غير موجودة). */
export function sectionOf(route: string): string {
  if (route === '/admin' || route === '/admin/') return 'home';
  return route.slice('/admin/'.length).replace(/\/$/, '');
}

export default function AdminApp() {
  const route = useRoute(), session = useSession();
  const login = route === '/admin/login';
  useEffect(() => { if (!login && !session) navigate('/admin/login', true); }, [login, session]);
  if (login) return <AdminLogin />;
  if (!session) return null;
  const key = sectionOf(route), nav = NAV.find((n) => n[0] === key);
  return (
    <AdminShell admin={session.admin} section={key}>
      {!nav ? (
        <main><h1 className="text-[24px] font-extrabold">{t('adm_adminapp.2')}</h1></main>
      ) : !can(session.admin, ...nav[2]) ? (
        <main><h1 className="text-[24px] font-extrabold">{nav[1]}</h1><p className="mt-3" role="status">{NOT_YOURS}</p></main>
      ) : key === 'home' ? <AdminHome admin={session.admin} /> : key === 'subs' ? <Subscribers admin={session.admin} /> : key === 'analytics' ? <Analytics admin={session.admin} /> : key === 'messages' ? <Messages admin={session.admin} /> : key === 'payments' ? <Payments admin={session.admin} /> : key === 'plans' ? <Plans admin={session.admin} /> : key === 'coupons' ? <Coupons admin={session.admin} /> : key === 'settings' ? <Settings admin={session.admin} /> : key === 'legal' ? <Legal admin={session.admin} /> : key === 'admins' ? <Admins admin={session.admin} /> : key === 'backups' ? <Backups /> : <Audit />}
    </AdminShell>
  );
}
