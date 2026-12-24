// M3.1.0: رابط داخل التطبيق: عنصر <a> حقيقي (يعمل بلوحة المفاتيح وبفتح تبويب جديد)، ونقرة عادية تتنقّل بلا إعادة تحميل.
import type { MouseEvent, ReactNode } from 'react';
import { href, navigate } from '../app/route.ts';

export function Link({ to, children, className = '', current = false }: { to: string; children: ReactNode; className?: string; current?: boolean }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return <a href={href(to)} onClick={onClick} aria-current={current ? 'page' : undefined} className={'text-gold-ink underline ' + className}>{children}</a>;
}
