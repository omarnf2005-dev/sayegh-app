// M2.1 (docs/migration-plan.md «M2: PR plan»): الواجهة الجديدة تطبيق من صفحة واحدة يُبنى إلى web/dist/ ويخدمه خادم Node نفسه تحت /app/
// (lib/api/router.ts). لا يُشغَّل خادم Vite للتطوير في الإنتاج أبداً، فالإنتاج يخدم الملفات المبنية.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  root: import.meta.dirname,
  base: '/app/',
  plugins: [react(), tailwindcss()],
  build: { outDir: 'dist', emptyOutDir: true, manifest: true },
});
