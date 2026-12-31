// M3.2.0: قسم «الإدارة» في هيكل التطبيق: فهرس شاشاته. ومنذ M3.2.6 كلها داخل التطبيق: للجميع حسابي (M3.2.5) والتحقق الثنائي (M3.1.3)
// وسعر اليوم (M3.2.1، للعرض والتعديل للمالك)، وللمالك وحده (كقسم «الإدارة» في القديمة) مصدر الأسعار (M3.2.3) وإعدادات المتجر (M3.2.4)
// والأجور والمنشأ (M3.2.2) والمستخدمون (M3.2.6). ومنذ M3.9.7 مفاتيح API والاستيراد للمالك، والمراجعة بعددها للمالك والبائع كـ NAV
// (والفروع من ترويسة المخزون، والرسائل من ترويسة الزبائن). ومنذ P3-U.3 «الاشتراك» للمالك (/subscription).
// ومنذ M3.9.6 «أدوات الاختبار» للمالك كـ V.st في القديمة: محاكاة انقطاع الإنترنت في ذاكرة الصفحة وحدها (القرار 8).
import { useEffect, useState } from 'react';
import { onSim, setSim, simulating } from '../client/index.ts';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { useStored } from './store-hook.ts';
import { t } from '../i18n/t.ts';

function TestTools() {
  const [sim, setS] = useState(simulating());
  useEffect(() => onSim(() => setS(simulating())), []);
  return (
    <section aria-labelledby="st_sim" className="flex flex-col gap-2 rounded-[14px] border border-line bg-card p-4">
      <h2 id="st_sim" className="text-title font-bold">{t('set.1')}</h2>
      <p className="text-[13px] text-muted">{t('set.2')} <b>{sim ? t('set.3') : t('set.4')}</b></p>
      <Button type="button" className="self-start" onClick={() => setSim(!sim)}>{sim ? t('set.5') : t('set.6')}</Button>
    </section>
  );
}

const CARD = 'flex flex-col gap-1 rounded-[14px] border border-line bg-card p-4 no-underline';

export function Settings() {
  const s = useStored(), owner = s.auth?.user.role === 'owner', seller = s.auth?.user.role === 'seller', mgr = s.auth?.user.role === 'manager', rej = Array.isArray(s.rej) ? s.rej.length : 0;
  return (
    <AppShell section="admin">
      <h1 className="text-screen font-extrabold">{t('set.7')}</h1>
      <ul className="grid gap-3 md:grid-cols-2">
        <li><Link to="/prices" className={CARD}><b className="text-title text-ink">{t('set.8')}</b><span className="text-muted">{t('set.9')}</span></Link></li>
        <li><Link to="/account" className={CARD}><b className="text-title text-ink">{t('set.10')}</b><span className="text-muted">{t('set.11')}</span></Link></li>
        <li><Link to="/security" className={CARD}><b className="text-title text-ink">{t('set.12')}</b><span className="text-muted">{t('set.13')}</span></Link></li>
        {owner ? <li><Link to="/price-source" className={CARD}><b className="text-title text-ink">{t('set.14')}</b><span className="text-muted">{t('set.15')}</span></Link></li> : null}
        {owner ? <li><Link to="/store-settings" className={CARD}><b className="text-title text-ink">{t('set.16')}</b><span className="text-muted">{t('set.17')}</span></Link></li> : null}
        {owner ? <li><Link to="/invoice-info" className={CARD}><b className="text-title text-ink">{t('set.18')}</b><span className="text-muted">{t('set.19')}</span></Link></li> : null}
        {owner ? <li><Link to="/wages" className={CARD}><b className="text-title text-ink">{t('set.20')}</b><span className="text-muted">{t('set.21')}</span></Link></li> : null}
        <li><Link to="/notices" className={CARD}><b className="text-title text-ink">{t('set.22')}</b><span className="text-muted">{t('set.23')}</span></Link></li>
        {owner ? <li><Link to="/subscription" className={CARD}><b className="text-title text-ink">{t('set.24')}</b><span className="text-muted">{t('set.25')}</span></Link></li> : null}
        {owner || mgr ? <li><Link to="/users" className={CARD}><b className="text-title text-ink">{t('set.26')}</b><span className="text-muted">{mgr ? t('set.27') : t('set.28')}</span></Link></li> : null}
        {owner ? <li><Link to="/api-keys" className={CARD}><b className="text-title text-ink">{t('set.29')}</b><span className="text-muted">{t('set.30')}</span></Link></li> : null}
        {owner ? <li><Link to="/import" className={CARD}><b className="text-title text-ink">{t('set.31')}</b><span className="text-muted">{t('set.32')}</span></Link></li> : null}
        {owner || seller || mgr ? <li><Link to="/review" className={CARD}><b className="text-title text-ink">{t('set.33')}{rej ? ' (' + rej + ')' : ''}</b><span className="text-muted">{t('set.34')}</span></Link></li> : null}
      </ul>
      {owner ? <TestTools /> : null}
    </AppShell>
  );
}
