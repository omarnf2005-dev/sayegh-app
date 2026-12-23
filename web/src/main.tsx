// M2.1: هيكل الواجهة الجديدة فقط. الشاشات تأتي في M3 شاشة شاشة، والواجهة الحالية على / حتى ذلك.
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

function App() {
  return (
    <main className="mx-auto max-w-xl p-4 text-start">
      <h1 className="text-2xl font-bold">ذَهَب</h1>
      <p className="mt-2">الواجهة الجديدة قيد البناء.</p>
      <p className="mt-4"><a className="underline" href="/">العودة إلى التطبيق</a></p>
    </main>
  );
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<StrictMode><App /></StrictMode>);
