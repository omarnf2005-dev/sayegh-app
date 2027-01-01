// M3.8.1 (خطة M3.8، التصميم المعتمد Admin.dc.html): إطار لوحة مالك المنصة: قائمة داكنة حتى لا تُخلط بشاشات المتجر، بالأقسام التي يراها دور
// المدير وحدها (NAV في القديمة، القرار 4)، واسم المدير ودوره و«خروج». وعلى الهاتف شريط داكن وزر «القائمة» يفتح الأقسام. وعند الفتح يُسأل
// الخادم عن الجلسة (GET /me)، فالجلسة المنتهية تعيد إلى الدخول، ودون اتصال تنبيه واحد (القرار 3).
import { useEffect, useState, type ReactNode } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { navigate } from '../app/route.ts';
import { navOf, RL, type Admin } from './labels.ts';
import { adminApi, signOut } from './useAdmin.ts';
import { AdminApiError } from './api.ts';
import { t } from '../i18n/ar-admin.ts';

const NV = 'flex min-h-[44px] items-center rounded-ctl px-3.5 font-bold no-underline';
export const pathOf = (key: string): string => (key === 'home' ? '/admin' : '/admin/' + key);

export function AdminShell({ admin, section, children }: { admin: Admin; section: string; children: ReactNode }) {
  const [menu, setMenu] = useState(false), [offline, setOffline] = useState('');
  useEffect(() => {
    let live = true;
    adminApi.call('GET', '/me').then(() => { if (live) setOffline(''); }, (e) => { if (live && e instanceof AdminApiError && e.net) setOffline(e.message); });
    return () => { live = false; };
  }, []);
  const items = navOf(admin);
  const links = (cls = '') => items.map(([key, label]) => (
    <Link key={key} to={pathOf(key)} current={key === section}
      className={NV + ' ' + (key === section ? 'bg-[#d8b440] text-[#1c1912] ' : 'text-[#cfc6ad] ') + cls}>{label}</Link>
  ));
  const out = () => { signOut(); navigate('/admin/login', true); };
  // U5 (design report n5): the admin's name and «خروج» at the foot of the side menu, as in the store, and at the end of the phone menu.
  const me = (cls: string) => (
    <div className={'flex flex-col gap-2 border-t border-[#3a3322] px-3.5 pt-3 ' + cls}>
      <span className="text-[13px] text-[#a89f87]">{admin.name} · {RL[admin.role]}</span>
      <Button onClick={out}>{t('adm_adminshell.6')}</Button>
    </div>
  );
  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <nav aria-label={t('adm_adminshell.1')} className="hidden w-[220px] shrink-0 flex-col gap-[3px] bg-[#17140d] px-3 py-[18px] md:flex">
        <p className="px-3.5 font-brand text-[34px] leading-tight text-[#d8b440]">{t('adm_adminshell.2')}</p>
        <p className="px-3.5 pb-3 text-[12px] text-[#a89f87]">{t('adm_adminshell.3')}</p>
        {links()}
        {me('mt-auto')}
      </nav>
      <header className="flex items-center gap-2.5 bg-[#17140d] px-4 py-3 text-[#f4edda] md:hidden">
        <p className="font-brand text-[28px] leading-none text-[#d8b440]">{t('adm_adminshell.2')}</p>
        <p className="flex-1 text-[13px] text-[#a89f87]">{t('adm_adminshell.3')}</p>
        <button type="button" aria-label={t('adm_adminshell.4')} aria-expanded={menu} aria-controls="adm_menu" onClick={() => setMenu(!menu)}
          className="flex min-h-[44px] min-w-[44px] items-center justify-center text-[#f4edda]">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
        </button>
      </header>
      {menu ? <nav id="adm_menu" aria-label={t('adm_adminshell.5')} className="m-menu flex flex-col gap-[3px] bg-[#17140d] px-3 pb-3 md:hidden">{links()}{me('mt-2')}</nav> : null}
      <div className="m-screens flex min-w-0 flex-1 flex-col gap-3 px-[22px] py-[18px]">
        {offline ? <Alert tone="warn">{offline}</Alert> : null}
        {children}
      </div>
    </div>
  );
}
