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

function TestTools() {
  const [sim, setS] = useState(simulating());
  useEffect(() => onSim(() => setS(simulating())), []);
  return (
    <section aria-labelledby="st_sim" className="flex flex-col gap-2 rounded-[14px] border border-line bg-card p-4">
      <h2 id="st_sim" className="text-title font-bold">أدوات الاختبار</h2>
      <p className="text-[13px] text-muted">محاكاة انقطاع الإنترنت لتجربة العمل دون اتصال، في هذه الصفحة وحدها، وتتوقف عند إعادة التحميل. الحالة: <b>{sim ? 'مفعّلة (الإنترنت مقطوع)' : 'متوقفة'}</b></p>
      <Button type="button" className="self-start" onClick={() => setSim(!sim)}>{sim ? 'إيقاف المحاكاة' : 'تشغيل محاكاة الانقطاع'}</Button>
    </section>
  );
}

const CARD = 'flex flex-col gap-1 rounded-[14px] border border-line bg-card p-4 no-underline';

export function Settings() {
  const s = useStored(), owner = s.auth?.user.role === 'owner', seller = s.auth?.user.role === 'seller', mgr = s.auth?.user.role === 'manager', rej = Array.isArray(s.rej) ? s.rej.length : 0;
  return (
    <AppShell section="admin">
      <h1 className="text-screen font-extrabold">الإدارة</h1>
      <ul className="grid gap-3 md:grid-cols-2">
        <li><Link to="/prices" className={CARD}><b className="text-title text-ink">سعر اليوم</b><span className="text-muted">أسعار العيارات بالغرام والمثقال وسجلها</span></Link></li>
        <li><Link to="/account" className={CARD}><b className="text-title text-ink">حسابي</b><span className="text-muted">كلمة المرور وحساب Google ورمز قفل التطبيق</span></Link></li>
        <li><Link to="/security" className={CARD}><b className="text-title text-ink">التحقق الثنائي</b><span className="text-muted">رمز من تطبيق المصادقة عند الدخول</span></Link></li>
        {owner ? <li><Link to="/price-source" className={CARD}><b className="text-title text-ink">مصدر الأسعار</b><span className="text-muted">يدوي أو تلقائي من IQWealth، ومفتاحه وحالة الجلب</span></Link></li> : null}
        {owner ? <li><Link to="/store-settings" className={CARD}><b className="text-title text-ink">إعدادات المتجر</b><span className="text-muted">الوسم والكسر والعملة والامتثال وواتساب</span></Link></li> : null}
        {owner ? <li><Link to="/invoice-info" className={CARD}><b className="text-title text-ink">معلومات الفاتورة</b><span className="text-muted">العنوان والهاتف والإجازة والختم وسياسة الإرجاع</span></Link></li> : null}
        {owner ? <li><Link to="/wages" className={CARD}><b className="text-title text-ink">الأجور والمنشأ</b><span className="text-muted">أجور المصنعية لكل منشأ وعيار، وتفعيل المنشأ وإضافته</span></Link></li> : null}
        <li><Link to="/notices" className={CARD}><b className="text-title text-ink">إشعارات المنصة</b><span className="text-muted">رسائل إدارة المنصة إلى متجرك</span></Link></li>
        {owner ? <li><Link to="/subscription" className={CARD}><b className="text-title text-ink">الاشتراك</b><span className="text-muted">الباقة والحالة والسجل والمستندات وتصدير البيانات</span></Link></li> : null}
        {owner || mgr ? <li><Link to="/users" className={CARD}><b className="text-title text-ink">المستخدمون</b><span className="text-muted">{mgr ? 'بائعو فرعك وكلمات مرورهم' : 'البائعون والمحاسب وكلمات المرور'}</span></Link></li> : null}
        {owner ? <li><Link to="/api-keys" className={CARD}><b className="text-title text-ink">API المفتوح</b><span className="text-muted">مفاتيح لأنظمتك الأخرى ولإشعارات أجهزة POS</span></Link></li> : null}
        {owner ? <li><Link to="/import" className={CARD}><b className="text-title text-ink">استيراد Excel</b><span className="text-muted">المخزون والزبائن من ملف CSV</span></Link></li> : null}
        {owner || seller || mgr ? <li><Link to="/review" className={CARD}><b className="text-title text-ink">المراجعة{rej ? ' (' + rej + ')' : ''}</b><span className="text-muted">عمليات رُفضت أو تعارضت عند المزامنة، وسجل المزامنة</span></Link></li> : null}
      </ul>
      {owner ? <TestTools /> : null}
    </AppShell>
  );
}
