// M3.1.0 (خطة M3.1، شرط المنسّق): نسخة اختبار من web/vite.config.ts نفسه بتغيير الصيغة وحدها (iife بدل وحدات ES، لأن jsdom لا يشغّل
// <script type="module">) ومجلد الإخراج (web/dist-e2e/، لا يُودَع). تشغّلها سيناريوهات e2e/app-*.js على الخادم الحقيقي، ولا يخدمها الإنتاج.
import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config.ts';

export default mergeConfig(base, defineConfig({
  // M3.8.0 (خطة M3.8، القرار 1): iife لا تقبل التقسيم، فتضمّ نسخة الاختبار جزء لوحة المنصة (import()) في الملف نفسه.
  build: { outDir: 'dist-e2e', rollupOptions: { output: { format: 'iife', inlineDynamicImports: true } } },
}));
