// M3.1.0: رابط داخل التطبيق: عنصر <a> حقيقي (يعمل بلوحة المفاتيح وبفتح تبويب جديد)، ونقرة عادية تتنقّل بلا إعادة تحميل.
import type { MouseEvent, ReactNode } from 'react';
import { href, navigate } from '../app/route.ts';
import { linkClass } from './link-class.ts';

export function Link({ to, children, className = '', current = false, 'aria-label': label }: { to: string; children: ReactNode; className?: string; current?: boolean; 'aria-label'?: string }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return <a href={href(to)} onClick={onClick} aria-current={current ? 'page' : undefined} aria-label={label} className={linkClass(className)}>{children}</a>;
}
