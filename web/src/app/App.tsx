// M3.1.0: قشرة التطبيق: جدول الشاشات حسب المسار. ومنذ M3.1.1 شاشة الدخول (/login)، ومنذ M3.1.2 متجر جديد (/register)، ومنذ M3.1.3 التحقق الثنائي (/security)، ومنذ M3.2.0 هيكل التطبيق وقسم «الإدارة» (/settings)، ومنذ M3.2.1 سعر اليوم (/prices)، ومنذ M3.2.2 الأجور والمنشأ (/wages)، ومنذ M3.2.3 مصدر الأسعار (/price-source)، ومنذ M3.2.4 إعدادات المتجر (/store-settings)، ومنذ M3.2.5 حسابي (/account)، ومنذ M3.2.6 المستخدمون (/users)، ومنذ M3.3.1 المخزون (/inventory)، ومنذ M3.4.1 البيع (/sale)، ومنذ M3.4.3 الاستبدال (/exchange)، ومنذ M3.4.4 الفواتير (/invoices)، ويصل إليها رابط «جرّب الدخول الجديد» في القديمة.
import { useRoute } from './route.ts';
import { Link } from '../ui/Link.tsx';
import { Login } from './Login.tsx';
import { Register } from './Register.tsx';
import { Security } from './Security.tsx';
import { Settings } from './Settings.tsx';
import { Prices } from './Prices.tsx';
import { Wages } from './Wages.tsx';
import { PriceSource } from './PriceSource.tsx';
import { StoreSettings } from './StoreSettings.tsx';
import { Account } from './Account.tsx';
import { Users } from './Users.tsx';
import { Inventory } from './Inventory.tsx';
import { Sale } from './Sale.tsx';
import { Exchange } from './Exchange.tsx';
import { Invoices } from './Invoices.tsx';

function Home() {
  return (
    <main className="mx-auto max-w-xl p-4">
      <h1 className="font-brand text-[44px] leading-tight text-gold-ink">ذَهَب</h1>
      <p className="mt-2">الواجهة الجديدة قيد البناء.</p>
      <p className="mt-4"><Link to="/login">تسجيل الدخول</Link></p>
      <p className="mt-4"><a className="text-gold-ink underline" href="/">العودة إلى التطبيق</a></p>
    </main>
  );
}

function NotFound() {
  return (
    <main className="mx-auto max-w-xl p-4">
      <h1 className="text-screen font-extrabold">الصفحة غير موجودة</h1>
      <p className="mt-4"><Link to="/">الذهاب إلى البداية</Link></p>
    </main>
  );
}

const ROUTES: Record<string, () => React.JSX.Element> = { '/': Home, '/login': Login, '/register': Register, '/security': Security, '/settings': Settings, '/prices': Prices, '/wages': Wages, '/price-source': PriceSource, '/store-settings': StoreSettings, '/account': Account, '/users': Users, '/inventory': Inventory, '/sale': Sale, '/exchange': Exchange, '/invoices': Invoices };

export function App() {
  const route = useRoute();
  const Screen = ROUTES[route] ?? NotFound;
  return <Screen />;
}
