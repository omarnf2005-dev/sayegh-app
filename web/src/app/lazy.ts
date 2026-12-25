// تحميل الشاشات الثقيلة عند الطلب (إغلاق M3.9، اقتراح وافق عليه المنسّق): التحليلات والتقارير والموردون والورشة أجزاء تُحمَّل عند فتحها،
// كجزء لوحة المنصة. و/sw.js يخزّن كل ملف في manifest البناء عند التثبيت، والأجزاء المؤجّلة منها، فتعمل دون اتصال بعد أول تثبيت.
// والحدّ هنا حالتان: «جارٍ تحميل الشاشة…» حتى يصل الجزء، ورسالة واضحة مع «إعادة المحاولة» إن تعذّر تحميله (دون اتصال قبل أن يُخزَّن).
// بلا JSX (createElement)، فيختبره test-pg/lazy-screen.test.js في node مباشرة.
import { Component, createElement, lazy, Suspense, type ComponentType, type ReactNode } from 'react';

export const LOADING = 'جارٍ تحميل الشاشة…';
export const FAILED = 'تعذّر تحميل هذه الشاشة. يحتاج فتحها أول مرة على هذا الجهاز اتصالاً بالإنترنت.';
export const RETRY = 'إعادة المحاولة';

/** شاشة مصدَّرة باسمها من وحدة تُحمَّل عند الطلب. */
export function screen<K extends string>(load: () => Promise<Record<K, () => ReactNode>>, name: K): ComponentType {
  return lazy(() => load().then((m) => ({ default: m[name] as ComponentType }))) as ComponentType;
}

type Props = { children: ReactNode; retry?: () => void };
/** حالة التحميل وخطأ تحميل الجزء. والمفتاح عند الاستعمال هو المسار، فتبدأ كل شاشة بلا خطأ قديم. */
export class ScreenBoundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  override render(): ReactNode {
    if (this.state.failed) {
      const retry = this.props.retry ?? (() => location.reload());
      return createElement('div', { role: 'alert', className: 'm-4 flex flex-col gap-3 rounded-ctl border border-bad bg-card px-3.5 py-2.5 text-bad' },
        createElement('p', null, FAILED),
        createElement('button', { type: 'button', onClick: retry, className: 'self-start rounded-ctl border border-line px-4 py-2 font-bold text-ink' }, RETRY));
    }
    return createElement(Suspense, { fallback: createElement('p', { role: 'status', className: 'p-4 text-muted' }, LOADING) }, this.props.children);
  }
}
