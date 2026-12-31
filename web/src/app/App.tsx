// M3.1.0: قشرة التطبيق: جدول الشاشات حسب المسار. ومنذ M3.1.1 شاشة الدخول (/login)، ومنذ M3.1.2 متجر جديد (/register)، ومنذ M3.1.3 التحقق الثنائي (/security)، ومنذ M3.2.0 هيكل التطبيق وقسم «الإدارة» (/settings)، ومنذ M3.2.1 سعر اليوم (/prices)، ومنذ M3.2.2 الأجور والمنشأ (/wages)، ومنذ M3.2.3 مصدر الأسعار (/price-source)، ومنذ M3.2.4 إعدادات المتجر (/store-settings)، ومنذ M3.2.5 حسابي (/account)، ومنذ M3.2.6 المستخدمون (/users)، ومنذ M3.3.1 المخزون (/inventory)، ومنذ M3.4.1 البيع (/sale)، ومنذ M3.4.3 الاستبدال (/exchange)، ومنذ M3.4.4 الفواتير (/invoices)، ومنذ M3.4b.1 الرئيسية (/، وكانت عنواناً مؤقتاً)، ومنذ M3.4b.2 الخزينة (/treasury)، ومنذ M3.5.1 الأمانات (/amanat)، ومنذ M3.5.3 الورشة (/workshop)، ومنذ M3.6.1 الموردون والمشتريات (/suppliers)، ومنذ M3.9.0 الزبائن (/customers)، ومنذ M3.9.1 رسائل واتساب (/messages)، ومنذ M3.9.2 الفروع (/branches)، ومنذ M3.9.3 المراجعة (/review)، ويصل إليها رابط «جرّب الدخول الجديد» في القديمة.
import { lazy, Suspense } from 'react';
import { useRoute } from './route.ts';
import { Link } from '../ui/Link.tsx';
import { Login } from './Login.tsx';
import { Register } from './Register.tsx';
import { Security } from './Security.tsx';
import { Settings } from './Settings.tsx';
import { InvoiceInfo } from './InvoiceInfo.tsx';
import { Prices } from './Prices.tsx';
import { Wages } from './Wages.tsx';
import { PriceSource } from './PriceSource.tsx';
import { StoreSettings } from './StoreSettings.tsx';
import { Account } from './Account.tsx';
import { Users } from './Users.tsx';
import { Subscription } from './Subscription.tsx';
import { Notices } from './Notices.tsx';
import { Inventory } from './Inventory.tsx';
import { Sale } from './Sale.tsx';
import { Exchange } from './Exchange.tsx';
import { Invoices } from './Invoices.tsx';
import { Home } from './Home.tsx';
import { Treasury } from './Treasury.tsx';
import { PrintLabels } from './PrintLabels.tsx';
import { Amanat } from './Amanat.tsx';
import { Customers } from './Customers.tsx';
import { Messages } from './Messages.tsx';
import { Branches } from './Branches.tsx';
import { Review } from './Review.tsx';
import { ApiKeys } from './ApiKeys.tsx';
import { ImportData } from './Import.tsx';
import { screen, ScreenBoundary } from './lazy.ts';
import { t } from '../i18n/t.ts';

function NotFound() {
  return (
    <main className="mx-auto max-w-xl p-4">
      <h1 className="text-screen font-extrabold">{t('app.not_found')}</h1>
      <p className="mt-4"><Link to="/">{t('app.go_home')}</Link></p>
    </main>
  );
}

// بعد إغلاق M3.9 (اقتراح وافق عليه المنسّق): الشاشات الأربع الأثقل أجزاء تُحمَّل عند فتحها (lazy.ts)، والبقية في الجزء الرئيسي.
const Analytics = screen(() => import('./Analytics.tsx'), 'Analytics');
const Reports = screen(() => import('./Reports.tsx'), 'Reports');
const Suppliers = screen(() => import('./Suppliers.tsx'), 'Suppliers');
const Workshop = screen(() => import('./Workshop.tsx'), 'Workshop');

const ROUTES: Record<string, React.ComponentType> = { '/': Home, '/login': Login, '/register': Register, '/security': Security, '/settings': Settings, '/invoice-info': InvoiceInfo, '/notices': Notices, '/prices': Prices, '/wages': Wages, '/price-source': PriceSource, '/store-settings': StoreSettings, '/account': Account, '/users': Users, '/inventory': Inventory, '/sale': Sale, '/exchange': Exchange, '/invoices': Invoices, '/treasury': Treasury, '/labels/print': PrintLabels, '/amanat': Amanat, '/workshop': Workshop, '/suppliers': Suppliers, '/reports': Reports, '/analytics': Analytics, '/customers': Customers, '/messages': Messages, '/branches': Branches, '/review': Review, '/api-keys': ApiKeys, '/import': ImportData, '/subscription': Subscription };

// M3.8.0 (خطة M3.8، القرار 1): لوحة مالك المنصة جزء منفصل يُحمَّل عند فتح /app/admin أو ما تحته وحده.
const AdminApp = lazy(() => import('../admin/AdminApp.tsx'));
export const isAdmin = (route: string): boolean => route === '/admin' || route.startsWith('/admin/');

export function App() {
  const route = useRoute();
  if (isAdmin(route)) return <Suspense fallback={<p className="p-4">{t('common.loading')}</p>}><AdminApp /></Suspense>;
  const Screen = ROUTES[route] ?? NotFound;
  return <ScreenBoundary key={route}><Screen /></ScreenBoundary>;
}
