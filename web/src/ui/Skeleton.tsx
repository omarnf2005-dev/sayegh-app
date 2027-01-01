// U1 (تقرير تجربة الاستخدام، قسم «التحميل»، موافقة المالك الصريحة 2027-01-01): هيكل بشكل الصفحة ريثما تصل أول قراءة لبيانات المتجر،
// بدل الأصفار و«لا توجد قطع». لا يظهر قبل 200 مللي ثانية (لا وميض في الشبكة السريعة)، وبعد 10 ثوانٍ سطر هادئ وزر «إعادة المحاولة».
// الحركة تتبع prefers-reduced-motion (index.css: .skel). وقارئ الشاشة يسمع «جارٍ التحميل…» مرة واحدة.
import { t } from '../i18n/t.ts';
import { retryRead, useAfter } from '../app/read-state.ts';
import { Button } from './Button.tsx';

export type SkelKind = 'home' | 'cards' | 'list';
const Bar = ({ w = 'w-full', h = 'h-3.5' }: { w?: string; h?: string }) => <span aria-hidden="true" className={'skel block ' + w + ' ' + h} />;

function Shape({ kind }: { kind: SkelKind }) {
  if (kind === 'home') return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="flex flex-col gap-2 rounded-[14px] border border-line bg-card p-3.5"><Bar w="w-1/2" h="h-3" /><Bar w="w-3/4" h="h-6" /><Bar w="w-2/3" h="h-3" /></div>)}</div>
      <div className="flex flex-col gap-2.5 rounded-[14px] border border-line bg-card p-3.5">{[0, 1, 2, 3, 4].map((i) => <Bar key={i} />)}</div>
    </>
  );
  const n = kind === 'cards' ? 6 : 5;
  return (
    <div className={kind === 'cards' ? 'grid gap-2.5 md:grid-cols-2' : 'flex flex-col gap-2.5'}>
      {Array.from({ length: n }, (_, i) => <div key={i} className="flex flex-col gap-2 rounded-[14px] border border-line bg-card p-3.5"><Bar w="w-2/3" /><Bar w="w-1/2" h="h-3" /></div>)}
    </div>
  );
}

/** الهيكل نفسه: يظهر بعد 200 مللي ثانية، والسطر الهادئ بعد 10 ثوانٍ. */
export function Skeleton({ kind }: { kind: SkelKind }) {
  const show = useAfter(true, 200), slow = useAfter(true, 10000);
  return (
    <div id="skeleton" data-kind={kind} role="status" aria-busy="true" className="flex flex-col gap-3">
      <span className="sr-only">{t('common.loading')}</span>
      {show ? <Shape kind={kind} /> : null}
      {slow ? (
        <p id="skel_slow" className="flex flex-wrap items-center gap-2.5 text-[13px] text-muted">
          {t('load.slow')}
          <Button onClick={retryRead}>{t('lazy.3')}</Button>
        </p>
      ) : null}
    </div>
  );
}
