// M3.4.3 (خطة M3.4): تبويبات «البيع والاستبدال» في ترويسة الشاشتين كما في تصميم «بيع جديد»: «بيع» و«استبدال (شراء كسر ثم بيع)»
// و«الفواتير» (منذ M3.4.4 /invoices داخل التطبيق).
import { Link } from '../ui/Link.tsx';
import { t } from '../i18n/t.ts';

const TAB = 'inline-flex min-h-[38px] items-center rounded-ctl border px-4 font-bold no-underline ';
const ON = TAB + 'border-gold bg-gold text-[#1c1912]', OFF = TAB + 'border-line bg-card text-ink';

export function SaleTabs({ at }: { at: 'sale' | 'exchange' | 'invoices' }) {
  return (
    <nav aria-label={t('saletabs.1')} className="no-print flex flex-wrap items-center gap-2">
      <Link to="/sale" current={at === 'sale'} className={at === 'sale' ? ON : OFF}>{t('saletabs.2')}</Link>
      <Link to="/exchange" current={at === 'exchange'} className={at === 'exchange' ? ON : OFF}>{t('saletabs.3')}</Link>
      <Link to="/invoices" current={at === 'invoices'} className={at === 'invoices' ? ON : OFF}>{t('saletabs.4')}</Link>
    </nav>
  );
}
