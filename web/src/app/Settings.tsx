// M3.2.0: قسم «الإدارة» في هيكل التطبيق: فهرس شاشاته. ومنذ M3.2.6 كلها داخل التطبيق: للجميع حسابي (M3.2.5) والتحقق الثنائي (M3.1.3)
// وسعر اليوم (M3.2.1، للعرض والتعديل للمالك)، وللمالك وحده (كقسم «الإدارة» في القديمة) مصدر الأسعار (M3.2.3) وإعدادات المتجر (M3.2.4)
// والأجور والمنشأ (M3.2.2) والمستخدمون (M3.2.6). ومفاتيح API والاستيراد والفروع في القديمة حتى M3.9.
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { useStored } from './store-hook.ts';

const CARD = 'flex flex-col gap-1 rounded-[14px] border border-line bg-card p-4 no-underline';

export function Settings() {
  const owner = useStored().auth?.user.role === 'owner';
  return (
    <AppShell section="admin">
      <h1 className="text-screen font-extrabold">الإدارة</h1>
      <ul className="grid gap-3 md:grid-cols-2">
        <li><Link to="/prices" className={CARD}><b className="text-card text-ink">سعر اليوم</b><span className="text-muted">أسعار العيارات بالغرام والمثقال وسجلها</span></Link></li>
        <li><Link to="/account" className={CARD}><b className="text-card text-ink">حسابي</b><span className="text-muted">كلمة المرور وحساب Google ورمز قفل التطبيق</span></Link></li>
        <li><Link to="/security" className={CARD}><b className="text-card text-ink">التحقق الثنائي</b><span className="text-muted">رمز من تطبيق المصادقة عند الدخول</span></Link></li>
        {owner ? <li><Link to="/price-source" className={CARD}><b className="text-card text-ink">مصدر الأسعار</b><span className="text-muted">يدوي أو تلقائي من IQWealth، ومفتاحه وحالة الجلب</span></Link></li> : null}
        {owner ? <li><Link to="/store-settings" className={CARD}><b className="text-card text-ink">إعدادات المتجر</b><span className="text-muted">الوسم والكسر والعملة والامتثال وواتساب</span></Link></li> : null}
        {owner ? <li><Link to="/wages" className={CARD}><b className="text-card text-ink">الأجور والمنشأ</b><span className="text-muted">أجور المصنعية لكل منشأ وعيار، وتفعيل المنشأ وإضافته</span></Link></li> : null}
        {owner ? <li><Link to="/users" className={CARD}><b className="text-card text-ink">المستخدمون</b><span className="text-muted">البائعون والمحاسب وكلمات المرور</span></Link></li> : null}
      </ul>
    </AppShell>
  );
}
