// إصلاح بعد P3-S (وجده خيط دليل الاستخدام): الرابط كان يضيف text-gold-ink وunderline قبل أصناف المستدعي، وفي CSS الذي يبنيه
// Tailwind يأتي underline بعد no-underline، ولون بعد لون بحسب ترتيبه هو لا ترتيب الأصناف، فيبقى الخط تحت الرابط بشكل بطاقة أو زر.
// فالافتراضي يُضاف حين لا يعطي المستدعي ما يقابله وحده: no-underline أو underline، وصنف لون نص من ألوان التصميم.
const COLORS = ['bg', 'card', 'ink', 'muted', 'gold', 'gold-ink', 'ok', 'warn', 'bad', 'info', 'line', 'white', 'black', 'inherit', 'current'];
const hasColor = (cls: string[]) => cls.some((c) => c.startsWith('text-') && COLORS.includes(c.slice(5)));
const hasDecoration = (cls: string[]) => cls.some((c) => c === 'underline' || c === 'no-underline');

export function linkClass(className: string = ''): string {
  const cls = className.split(/\s+/).filter(Boolean);
  return [...(hasColor(cls) ? [] : ['text-gold-ink']), ...(hasDecoration(cls) ? [] : ['underline']), ...cls].join(' ');
}
