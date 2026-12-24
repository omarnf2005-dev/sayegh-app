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
import { expected, g, mq } from './items.ts';
import { changed, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';

export const MAX_W = 100000;
const SEL = 'min-h-[46px] rounded-ctl border border-line bg-bg px-3 text-ink';
type Org = { name: string; active?: unknown };

/** المناشئ المفعّلة كما actOrg في core.js: من قائمة المناشئ، أو من مفاتيح الأجور حين لا قائمة. */
export function activeOrigins(orgs: unknown, wages: unknown): string[] {
  const list = (Array.isArray(orgs) ? orgs : []) as Org[];
  return list.length ? list.filter((o) => o.active).map((o) => o.name) : Object.keys(wages && typeof wages === 'object' ? wages : {});
}

export function AddItem({ onDone }: { onDone: (text: string, id: string) => void }) {
  const s = useStored();
  const orgs = activeOrigins(s.orgs, s.wages);
  const [name, setName] = useState('خاتم'), [w, setW] = useState(''), [k, setK] = useState('21'), [o, setO] = useState(orgs[0] ?? '');
  const [st, setSt] = useState('جديد'), [stamped, setStamped] = useState('1'), [barcode, setBarcode] = useState(''), [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const origin = orgs.includes(o) ? o : (orgs[0] ?? '');
  const wn = Number(w) || 0;
  const p = expected(s, { w: wn, k: Number(k), origin });
  const save = (e: FormEvent) => { e.preventDefault();
    const wv = w.trim() === '' ? NaN : Number(w);
    if (!(wv > 0)) { setErr('أدخل الوزن'); return; }
    if (wv > MAX_W) { setErr('الوزن ' + MAX_W.toLocaleString('en-US') + ' غرام على الأكثر'); return; }
    if (!origin) { setErr('لا توجد مناشئ مفعَّلة — أضفها من «الأجور والمنشأ»'); return; }
    const n = name.trim() || 'قطعة';
    if (n.length > 80) { setErr('اسم القطعة 80 حرفاً على الأكثر'); return; }
    const nt = note.trim();
    if (st === 'محجوزة' && !nt) { setErr('اكتب اسم الزبون في الملاحظة عند الحجز'); return; }
    const it: Record<string, unknown> = { id: uid(), name: n, w: wv, k: Number(k), origin, stamped: stamped === '1', status: st, note: nt };
    if (barcode.trim()) it.barcode = barcode.trim();
    const op = enqueue(localStorage, 'item.add', { item: it }, undefined, `${n} ${g(wv)}غ عيار ${k} ${origin}${st === 'جديد' ? '' : ' · ' + st}`);
    update(localStorage, (x) => { x.items = withQueued(x.items, [op]); });
    changed(); requestSync(); onDone('تمت إضافة القطعة', it.id as string);
  };
  return (
    <form id="ai_f" noValidate onSubmit={save} aria-labelledby="ai_t" className="flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4">
      <h2 id="ai_t" className="text-card font-bold">قطعة جديدة</h2>
      <div className="grid gap-3 md:grid-cols-3">
        <Field id="ai_n" label="الاسم" value={name} onChange={(e) => setName(e.target.value)} />
        <Field id="ai_w" label="الوزن (غرام)" type="number" inputMode="decimal" step="0.1" min="0" value={w} onChange={(e) => setW(e.target.value)} />
        <Field id="ai_m" label="المثقال (تلقائي)" value={mq(s, wn)} disabled readOnly />
        <div className="flex flex-col gap-1"><label htmlFor="ai_k" className="text-[13px] text-muted">العيار</label>
          <select id="ai_k" value={k} onChange={(e) => setK(e.target.value)} className={SEL}>{CAR.map((c) => <option key={c} value={String(c)}>{c}</option>)}</select></div>
        <div className="flex flex-col gap-1"><label htmlFor="ai_o" className="text-[13px] text-muted">المنشأ</label>
          <select id="ai_o" value={origin} onChange={(e) => setO(e.target.value)} className={SEL}>{orgs.map((x) => <option key={x} value={x}>{x}</option>)}</select></div>
        <div className="flex flex-col gap-1"><label htmlFor="ai_s" className="text-[13px] text-muted">الحالة</label>
          <select id="ai_s" value={st} onChange={(e) => setSt(e.target.value)} className={SEL}>{['جديد', 'محجوزة', 'عند الورشة'].map((x) => <option key={x}>{x}</option>)}</select></div>
        <div className="flex flex-col gap-1"><label htmlFor="ai_st" className="text-[13px] text-muted">موسوم؟</label>
          <select id="ai_st" value={stamped} onChange={(e) => setStamped(e.target.value)} className={SEL}><option value="1">نعم</option><option value="0">لا</option></select></div>
        <Field id="ai_b" label="باركود (اختياري — اكتب أو امسح بالقارئ)" value={barcode} onChange={(e) => setBarcode(e.target.value)} />
        <Field id="ai_note" label="ملاحظة (اسم الزبون عند الحجز)" value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {stamped === '0' ? <Alert tone="warn">⚠ هذه القطعة غير موسومة. يجب وسمها قبل عرضها للبيع (قانون الوسم العراقي).</Alert> : null}
      {p ? null : <Alert tone="warn">⚠ لا يوجد سعر لهذا العيار — أدخله من «سعر اليوم» قبل البيع.</Alert>}
      {p ? (
        <div aria-label="المعاينة" className="flex flex-col gap-0.5 border-t border-line pt-2 text-[14px]">
          <div className="flex justify-between"><span className="text-muted">معدن</span><span className="num">{f(p.metal)}</span></div>
          <div className="flex justify-between"><span className="text-muted">مصنعية</span><span className="num">{f(p.wage)}</span></div>
          <div className="flex justify-between"><span className="text-muted">وسم</span><span className="num">{f(p.stamp)}</span></div>
          <div className="flex justify-between text-[18px] font-extrabold text-gold-ink"><span>السعر المتوقع</span><span className="num">{f(p.total)} د.ع</span></div>
        </div>
      ) : null}
      {err ? <Alert tone="bad">{err}</Alert> : null}
      <Button type="submit" tone="primary" className="self-start">حفظ القطعة</Button>
    </form>
  );
}
