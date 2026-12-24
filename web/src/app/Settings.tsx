// M3.2.0: قسم «الإدارة» في هيكل التطبيق: فهرس شاشاته. الجديد منها رابط داخل التطبيق، والذي لم يُبنَ بعد رابط إلى الواجهة القديمة،
// ويُستبدل في خطوات M3.2 كلٌّ في خطوته (سعر اليوم والأجور، ومصدر الأسعار، وإعدادات المتجر، وحسابي، والمستخدمون).
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';

const OLD = [
  ['سعر اليوم والأجور', 'أسعار العيارات وأجور المصنعية والمنشأ'],
  ['إعدادات المتجر', 'الوسم والكسر والعملة والامتثال وواتساب'],
  ['المستخدمون', 'البائعون والمحاسب وكلمات المرور'],
] as const;
const CARD = 'flex flex-col gap-1 rounded-[14px] border border-line bg-card p-4 no-underline';

export function Settings() {
  return (
    <AppShell section="admin">
      <h1 className="text-screen font-extrabold">الإدارة</h1>
      <ul className="grid gap-3 md:grid-cols-2">
        <li><Link to="/security" className={CARD}><b className="text-card text-ink">التحقق الثنائي</b><span className="text-muted">رمز من تطبيق المصادقة عند الدخول</span></Link></li>
        {OLD.map(([t, d]) => (
          <li key={t}><a href="/" className={CARD}><b className="text-card text-ink">{t}</b><span className="text-muted">{d} · في الواجهة الحالية</span></a></li>
        ))}
      </ul>
    </AppShell>
  );
}
