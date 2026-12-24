// M3.8.0 (القرار 1): مدخل لوحة مالك المنصة تحت /app/admin، جزء يُحمَّل عند فتحه وحده (import() في App.tsx)، فلا يحمل متجرٌ شيفرته.
// ويخدمه الخادم بترويسات /admin نفسها وCSP صارمة (lib/api/router.ts، القرار 5). الدخول والأقسام من M3.8.1، وحتى ذلك الحين تبقى اللوحة
// الحالية على /admin.
export default function AdminApp() {
  return (
    <main className="mx-auto max-w-xl p-4">
      <h1 className="text-screen font-extrabold">لوحة مالك المنصة</h1>
      <p className="mt-4">تُبنى هذه اللوحة الآن. استعمل اللوحة الحالية حتى تكتمل.</p>
      <p className="mt-4"><a className="font-bold" href="/admin">فتح لوحة المنصة الحالية</a></p>
    </main>
  );
}
