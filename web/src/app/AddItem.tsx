// M3.3.3 (خطة M3.3): إضافة قطعة، بسلوك addForm وprev وaddItem في public/core.js: الاسم («خاتم» افتراضياً)، والوزن بالغرام والمثقال تلقائياً،
// والعيار (21 افتراضياً)، والمنشأ (المفعّلة وحدها، actOrg)، والحالة (جديد أو محجوزة أو عند الورشة)، والوسم، والباركود الاختياري،
// والملاحظة (اسم الزبون عند الحجز)، وتنبيها القطعة غير الموسومة والعيار بلا سعر، ومعاينة المعدن والمصنعية والوسم والسعر المتوقع من
// المحرك. ثم item.add في الطابور بالقطعة والوصف نفسيهما، والإضافة المحلية بـ withQueued نفسها (الباركود GD وأول ثمانية أحرف من المعرّف).
// والوزن ليس مالاً فيقبل الكسر كما الخادم، والشاشة ترفض قبل الطابور الفارغ والصفر والسالب وما فوق 100,000 غرام والاسم فوق 80 حرفاً
// (القرار 4)، لأن الخادم يرفضها بعد المزامنة. ولا نموذج قبل قراءة المتجر الأولى (المناشئ منها)، ولا للمحاسب.
import { useState, type FormEvent } from 'react';
import { enqueue, uid, update, withQueued } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { CAR, f } from './format.ts';
import { activeOrigins, expected, g, mq } from './items.ts';
import { changed, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { useCur } from './currency.ts';
import { t } from '../i18n/t.ts';

export const MAX_W = 100000;
const SEL = 'min-h-[46px] rounded-ctl border border-line bg-bg px-3 text-ink';
// المناشئ المفعّلة في items.ts منذ M3.5.2 (يستعملها استلام الورشة أيضاً)، ويبقى تصديرها من هنا.
export { activeOrigins } from './items.ts';

export function AddItem({ onDone }: { onDone: (text: string, id: string) => void }) {
  const CUR = useCur();
  const s = useStored();
  const orgs = activeOrigins(s.orgs, s.wages);
  const [name, setName] = useState(t('additem.1')), [w, setW] = useState(''), [k, setK] = useState('21'), [o, setO] = useState(orgs[0] ?? '');
  const [st, setSt] = useState('جديد'), [stamped, setStamped] = useState('1'), [barcode, setBarcode] = useState(''), [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const origin = orgs.includes(o) ? o : (orgs[0] ?? '');
  const wn = Number(w) || 0;
  const p = expected(s, { w: wn, k: Number(k), origin });
  const save = (e: FormEvent) => { e.preventDefault();
    const wv = w.trim() === '' ? NaN : Number(w);
    if (!(wv > 0)) { setErr(t('additem.2')); return; }
    if (wv > MAX_W) { setErr(t('additem.3') + ' ' + MAX_W.toLocaleString('en-US') + ' ' + t('additem.4')); return; }
    if (!origin) { setErr(t('additem.5')); return; }
    const n = name.trim() || t('additem.6');
    if (n.length > 80) { setErr(t('additem.7')); return; }
    const nt = note.trim();
    if (st === 'محجوزة' && !nt) { setErr(t('additem.8')); return; }
    const it: Record<string, unknown> = { id: uid(), name: n, w: wv, k: Number(k), origin, stamped: stamped === '1', status: st, note: nt };
    if (barcode.trim()) it.barcode = barcode.trim();
    const op = enqueue(localStorage, 'item.add', { item: it }, undefined, t('additem.detail', { n, w: g(wv), k, origin, st: st === 'جديد' ? '' : ' · ' + st }));
    update(localStorage, (x) => { x.items = withQueued(x.items, [op]); });
    changed(); requestSync(); onDone(t('additem.9'), it.id as string);
  };
  return (
    <form id="ai_f" noValidate onSubmit={save} aria-labelledby="ai_t" className="flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4">
      <h2 id="ai_t" className="text-title font-bold">{t('additem.10')}</h2>
      <div className="grid gap-3 md:grid-cols-3">
        <Field id="ai_n" label={t('additem.11')} value={name} onChange={(e) => setName(e.target.value)} />
        <Field id="ai_w" label={t('additem.12')} type="number" inputMode="decimal" step="0.1" min="0" value={w} onChange={(e) => setW(e.target.value)} />
        <Field id="ai_m" label={t('additem.13')} value={mq(s, wn)} disabled readOnly />
        <div className="flex flex-col gap-1"><label htmlFor="ai_k" className="text-[13px] text-muted">{t('additem.14')}</label>
          <select id="ai_k" value={k} onChange={(e) => setK(e.target.value)} className={SEL}>{CAR.map((c) => <option key={c} value={String(c)}>{c}</option>)}</select></div>
        <div className="flex flex-col gap-1"><label htmlFor="ai_o" className="text-[13px] text-muted">{t('additem.15')}</label>
          <select id="ai_o" value={origin} onChange={(e) => setO(e.target.value)} className={SEL}>{orgs.map((x) => <option key={x} value={x}>{x}</option>)}</select></div>
        <div className="flex flex-col gap-1"><label htmlFor="ai_s" className="text-[13px] text-muted">{t('additem.16')}</label>
          <select id="ai_s" value={st} onChange={(e) => setSt(e.target.value)} className={SEL}>{['جديد', 'محجوزة', 'عند الورشة'].map((x) => <option key={x}>{x}</option>)}</select></div>
        <div className="flex flex-col gap-1"><label htmlFor="ai_st" className="text-[13px] text-muted">{t('additem.17')}</label>
          <select id="ai_st" value={stamped} onChange={(e) => setStamped(e.target.value)} className={SEL}><option value="1">{t('additem.18')}</option><option value="0">{t('additem.19')}</option></select></div>
        <Field id="ai_b" label={t('additem.20')} value={barcode} onChange={(e) => setBarcode(e.target.value)} />
        <Field id="ai_note" label={t('additem.21')} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {stamped === '0' ? <Alert tone="warn">{t('additem.22')}</Alert> : null}
      {p ? null : <Alert tone="warn">{t('additem.23')}</Alert>}
      {p ? (
        <div aria-label={t('additem.24')} className="flex flex-col gap-0.5 border-t border-line pt-2 text-[14px]">
          <div className="flex justify-between"><span className="text-muted">{t('additem.25')}</span><span className="num">{f(p.metal)}</span></div>
          <div className="flex justify-between"><span className="text-muted">{t('additem.26')}</span><span className="num">{f(p.wage)}</span></div>
          <div className="flex justify-between"><span className="text-muted">{t('additem.27')}</span><span className="num">{f(p.stamp)}</span></div>
          <div className="flex justify-between text-[18px] font-extrabold text-gold-ink"><span>{t('additem.28')}</span><span className="num">{f(p.total)} {CUR}</span></div>
        </div>
      ) : null}
      {err ? <Alert tone="bad">{err}</Alert> : null}
      <Button write type="submit" tone="primary" className="self-start">{t('additem.29')}</Button>
    </form>
  );
}
