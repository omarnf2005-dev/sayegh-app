// M3.3.2 (خطة M3.3): تفاصيل القطعة وحالتها على تصميم «المخزون وتفاصيل القطعة»: لوحة بجانب الجدول على الحاسوب، ومن الأسفل على الهاتف،
// بسلوك itemModal وsetSt في public/core.js: الاسم والباركود ورقم الوسمة، والحالة والوسم، والوزن بالغرام والمثقال، والعيار والمنشأ،
// وتفصيل السعر المتوقع من المحرك (expected)، وتاريخ الإضافة (القرار 5: لا يُحفظ وقت الوسم). والأزرار المسموح بها وحدها، لغير المحاسب
// كما القديمة والخادم (item.setstatus للمالك والبائع، وحالات الحجز HOLD_STATUSES): لقطعة جديدة «حجز لزبون» باسمه إلزاماً و«إرسال
// للورشة»، ولمحجوزة «إلغاء الحجز»، ولعند الورشة «عودة من الورشة». ثم item.setstatus في الطابور، والتحديث المحلي بـ withQueued نفسها التي
// تعيد العمليات المعلّقة بعد القراءة، فلا تحديث محلي ثانٍ يختلف عنها. ومنذ M3.4.5 «بيع هذه القطعة» لغير المحاسب وللقطعة الجديدة التي تقبلها
// الفاتورة (pickProblem في sale.ts؛ فلا للمباعة ولا للممنوعة ولا للكسر): تُضاف إلى السلة (مرة واحدة، ويُرفع تأكيد القبض لأن المبلغ تغيّر كما pick) ثم تُفتح شاشة البيع. ومنذ M3.3.4 الوسم لقطعة غير موسومة، للمالك
// وحده كما stamp في V.rp بالقديمة (والخادم يسمح للبائع أيضاً): رقم الوسمة إلزاماً، ثم item.stamp في الطابور بالحمولة والوصف نفسيهما.
// ومنذ M3.4c.3 «طباعة ملصق» (و«إعادة طباعة الملصق» بعدد مراتها حين طُبع) لغير المحاسب والملصقات مفعّلة، تفتح صفحة الطباعة.
import { useEffect, useState, type FormEvent } from 'react';
import { enqueue, update, withQueued } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { dt, f } from './format.ts';
import { setJob } from '../labels/job.ts';
import { labelsOf } from '../labels/state.ts';
import { getCart, setCart } from './cart.ts';
import { expected, g, mq, type Item } from './items.ts';
import { current, navigate } from './route.ts';
import { pickProblem } from './sale.ts';
import { changed, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { t } from '../i18n/t.ts';
import { vlabel } from '../i18n/values.ts'; // L.11.6: القيمة المخزّنة بتسميتها

/** عدد المرات بالعربية: مرة واحدة، مرتين، ثلاث مرات … */
export const times = (n: number): string => (n === 1 ? t('item.1') : n === 2 ? t('item.2') : n <= 10 ? t('item.3', { n }) : t('item.4', { n }));

const Row = ({ k, v }: { k: string; v: string }) => <div className="flex justify-between gap-2 py-0.5 text-[14px]"><span className="text-muted">{k}</span><span className="num">{v}</span></div>;

export function setStatus(i: Item, status: string, note: string): void {
  const n = note.trim();
  const op = enqueue(localStorage, 'item.setstatus', { item_id: i.id, status, note: n }, undefined, `${i.name}: ${i.status} ← ${status}${n ? ' · ' + n : ''}`);
  update(localStorage, (x) => { x.items = withQueued(x.items, [op]); });
  changed(); requestSync();
}

export function stampItem(i: Item, no: string): void {
  const n = no.trim();
  const op = enqueue(localStorage, 'item.stamp', { item_id: i.id, stamp_no: n }, undefined, t('item.5', { name: i.name, n }));
  update(localStorage, (x) => { x.items = withQueued(x.items, [op]); });
  changed(); requestSync();
}

export function ItemPanel({ item, onClose }: { item: Item; onClose: () => void }) {
  const s = useStored();
  const can = s.auth?.user.role !== 'accountant'; // والأزرار نفسها لحالات الحجز الثلاث وحدها
  const [cust, setCust] = useState(''), [err, setErr] = useState(''), [done, setDone] = useState('');
  const [sno, setSno] = useState(''), [serr, setSerr] = useState('');
  const owner = s.auth?.user.role === 'owner';
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', esc); return () => removeEventListener('keydown', esc);
  }, [onClose]);
  const p = expected(s, item), sid = s.auth?.store_id || '';
  const lab = labelsOf(localStorage), pr = lab.printed[item.id];
  const label = () => { setJob(sid, { ids: [item.id], test: false, back: current() }); navigate('/labels/print'); };
  const sell = () => { const c = getCart(sid); setCart(sid, c.ids.includes(item.id) ? c : { ...c, ids: [...c.ids, item.id], ok: false, us: false }); navigate('/sale'); };
  const act = (status: string, note: string, ok: string) => { setStatus(item, status, note); setErr(''); setCust(''); setDone(ok); };
  const stamp = (e: FormEvent) => { e.preventDefault();
    if (!sno.trim()) { setSerr(t('item.6')); return; }
    stampItem(item, sno); setSerr(''); setDone(t('item.7') + ' ' + sno.trim()); setSno('');
  };
  const hold = (e: FormEvent) => { e.preventDefault();
    if (!cust.trim()) { setErr(t('item.8')); return; }
    act('محجوزة', cust, t('item.9') + ' ' + cust.trim());
  };
  // لوحة واحدة: من الأسفل على الهاتف، وبجانب الجدول على الحاسوب (md)، فلا يحتاج العرض إلى معرفة حجم الشاشة
  return (
    <>
      <div aria-hidden="true" onClick={onClose} className="fixed inset-0 z-30 bg-[rgba(28,25,18,.35)] md:hidden" />
      <section role="dialog" aria-labelledby="ip_t" className="fixed inset-x-0 bottom-0 z-40 flex max-h-[85dvh] flex-col gap-2 overflow-y-auto rounded-t-[24px] border-t border-line bg-card px-[18px] pb-5 pt-2.5 shadow-[0_-12px_30px_rgba(0,0,0,.18)] md:static md:z-auto md:max-h-none md:self-start md:rounded-[14px] md:border md:p-4 md:shadow-none">
        <div aria-hidden="true" className="mx-auto mb-1.5 h-[5px] w-11 rounded-[3px] bg-line md:hidden" />
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 id="ip_t" className="text-title font-extrabold">{item.name}</h2>
            <p className="text-[13px] text-muted">{item.barcode}{item.stamp_no ? ' ' + t('item.10') + ' ' + item.stamp_no : ''}</p>
          </div>
          <button type="button" aria-label={t('common.close')} onClick={onClose} className="flex size-9 items-center justify-center rounded-ctl border border-line bg-card text-[18px]">×</button>
        </div>
        <p className="flex flex-wrap gap-1.5 text-[12px] font-bold">
          <span className="rounded-full border border-line px-2.5">{vlabel(item.status)}{item.note ? ' · ' + item.note : ''}</span>
          <span className={'rounded-full border px-2.5 ' + (item.stamped ? 'border-ok text-ok' : 'border-warn text-warn')}>{item.stamped ? t('item.11') : t('item.12')}</span>
        </p>
        <div className="border-t border-line pt-1.5">
          <Row k={t('item.13')} v={t('item.14', { v0: g(item.w), v1: mq(s, item.w) })} />
          <Row k={t('item.15')} v={`${item.k} · ${item.origin}`} />
          {p ? <><Row k={t('item.16')} v={f(p.metal)} /><Row k={t('item.17')} v={f(p.wage)} /><Row k={t('item.18')} v={f(p.stamp)} /></> : null}
        </div>
        {p
          ? <div className="flex justify-between border-t border-dashed border-line pt-1.5 text-[20px] font-extrabold text-gold-ink"><span>{t('item.19')}</span><span className="num">{f(p.total)}</span></div>
          : <Alert tone="warn">{t('item.20')} {item.k}{t('item.21')}</Alert>}
        {done ? <Alert tone="ok">{done}</Alert> : null}
        {can && item.status === 'جديد' && !pickProblem(item) ? <Button tone="primary" onClick={sell}>{t('item.22')}</Button> : null}
        {can && lab.settings.on ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button id="ip_lbl" onClick={label}>{pr ? t('item.23') : t('item.24')}</Button>
            {pr ? <span className="text-[13px] text-muted">{t('item.25')} {times(pr.n)}{t('item.26')} {dt(pr.t)}</span> : null}
          </div>
        ) : null}
        {owner && !item.stamped ? (
          <form noValidate onSubmit={stamp} className="flex flex-wrap items-end gap-2">
            <Field id="ip_sn" label={t('item.27')} value={sno} {...(serr ? { error: serr } : {})} onChange={(e) => setSno(e.target.value)} />
            <Button write type="submit">{t('item.28')}</Button>
          </form>
        ) : null}
        {can && item.status === 'جديد' ? (
          <form noValidate onSubmit={hold} className="flex flex-col gap-2">
            <Field id="ip_c" label={t('item.29')} value={cust} {...(err ? { error: err } : {})} onChange={(e) => setCust(e.target.value)} />
            <div className="grid grid-cols-2 gap-1.5">
              <Button write type="submit">{t('item.30')}</Button>
              <Button write onClick={() => act('عند الورشة', '', t('item.31'))}>{t('item.32')}</Button>
            </div>
          </form>
        ) : null}
        {can && item.status === 'محجوزة' ? <Button write tone="primary" onClick={() => act('جديد', '', t('item.33'))}>{t('item.34')}</Button> : null}
        {can && item.status === 'عند الورشة' ? <Button write tone="primary" onClick={() => act('جديد', '', t('item.35'))}>{t('item.36')}</Button> : null}
        {item.added_at ? <p className="text-[13px] text-muted">{t('item.37')} {dt(item.added_at)}</p> : null}
      </section>
    </>
  );
}
