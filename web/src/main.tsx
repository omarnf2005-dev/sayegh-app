// M2.1 ثم M3.1.0: نقطة دخول الواجهة الجديدة. الشاشات في src/app/ والمكوّنات في src/ui/ وطبقة العميل في src/client/ (M3.0).
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App.tsx';

const root = document.getElementById('root');
if (root) createRoot(root).render(<StrictMode><App /></StrictMode>);
