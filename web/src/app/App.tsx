// M3.1.0: قشرة التطبيق: جدول الشاشات حسب المسار. لا شاشة للمستخدم بعد؛ الدخول في M3.1.1، ولا رابط إلى /app/ من الواجهة القديمة.
import { useRoute } from './route.ts';
import { Link } from '../ui/Link.tsx';

function Home() {
  return (
    <main className="mx-auto max-w-xl p-4">
      <h1 className="font-brand text-[44px] leading-tight text-gold-ink">ذَهَب</h1>
      <p className="mt-2">الواجهة الجديدة قيد البناء.</p>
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

const ROUTES: Record<string, () => React.JSX.Element> = { '/': Home };

export function App() {
  const route = useRoute();
  const Screen = ROUTES[route] ?? NotFound;
  return <Screen />;
}
