// M3.4.1 (خطة M3.4): شاشة البيع على تصميم «بيع جديد» المعتمد، بسلوك V.pos وplist وpick وsell وcancelSale في public/core.js، ومنطقها في
// sale.ts (M3.4.0): البحث بالاسم والباركود والمنشأ والوزن والعيار (أول ثماني نتائج كما plist)، وقارئ الباركود يكتب ثم Enter فتُضاف القطعة
// بباركودها (القرار 8: لا كاميرا). والقطع الممنوعة والكسر مقفلة بسببها بلا زر، ومسح باركودها يسجّل المحاولة كما pick (القرار 3). وفي
// الفاتورة تفصيل كل قطعة من المحرك، وتنبيه سعر لم يُحدَّث اليوم ومنع عيار بلا سعر، والتكلفة والهامش للمالك، وتعديل أجرة المثقال لهذه
// القطعة بعدد صحيح (القرار 4)، والإجمالي، ونقدي أو بطاقة برقم العملية، وسطر التقابض الثابت بدل «لاحقاً» (القرار 2)، والحد القانوني،
// و«قبضت كامل المبلغ»، و«إتمام البيع» معطّلاً حتى لا يمنعه شيء (saleProblem)، و«إلغاء» يسجّل السلة غير المقبوضة كما cancelSale. ثم
// الإيصال. ومنذ M3.4.2 «ربط بزبون» (المحفوظون وزبون جديد كما quickCu) وحقلا الهوية فوق الحد (إلزاميان مع aml_enforce، واختياريان بدونه، القرار 5). وإضافة قطعة أو إزالتها أو تعديل أجرتها يرفع تأكيد القبض لأن المبلغ تغيّر، والدفع ورقم العملية لا يرفعانه. والسلة في الذاكرة (cart.ts، القرار 7).
// والاستبدال (منذ M3.4.3) والفواتير (منذ M3.4.4) تبويبان في SaleTabs.
// وموافقة المالك الصريحة 2026-12-24: تنبيه على كل قطعة غير موسومة في الفاتورة، وتأكيد صريح قبل «إتمام البيع» يُرفع حين تتغيّر القطع، والبيع المؤكَّد يُسجَّل attempt.log من نوع unstamped.
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { useCart } from './cart.ts';
import { REQ, dt, f, isT, tm } from './format.ts';
import { expected, g, items, mq, type Item } from './items.ts';
import { Receipt, type Invoice } from './Receipt.tsx';
import { aboveLimit, amlWarn, cancelSale, cartTotal, emptyCart, lines, logAttempt, over, parseWage, pickProblem, saleProblem, sell, threshold, unstampedIn, type Cart } from './sale.ts';
import { activeCustomers, customerOf, quickCustomer } from './customers.ts';
import { changed, hasRead, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { SaleTabs } from './SaleTabs.tsx';
import { findByBarcode } from '../labels/scan.ts';
import { useCur } from './currency.ts';

const TAG = 'inline-flex whitespace-nowrap rounded-full border px-3 py-1 text-[12px] font-bold';
const IN = 'min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3.5 text-ink';
/** نتائج البحث كما plist في core.js: النص في الاسم والباركود والمنشأ والوزن والعيار، وأول ثمانٍ. */
export const search = (list: readonly Item[], q: string): Item[] =>
  list.filter((i) => !q || (String(i.name) + String(i.barcode) + String(i.origin) + String(i.w) + String(i.k)).includes(q)).slice(0, 8);

export function Sale() {
  const CUR = useCur();
  const s = useStored(), role = s.auth?.user.role, owner = role === 'owner', sid = s.auth?.store_id || '';
  const [c, setC] = useCart(sid);
  const [q, setQ] = useState(''), [note, setNote] = useState<{ tone: 'bad' | 'ok'; text: string } | null>(null);
  const [wt, setWt] = useState<Record<string, string>>({}), [wo, setWo] = useState<Record<string, boolean>>({});
  const [done, setDone] = useState<Invoice | null>(null), [more, setMore] = useState(false);
  const [cuOpen, setCuOpen] = useState(false), [qOpen, setQOpen] = useState(false), [qn, setQn] = useState(''), [qp, setQp] = useState(''), [qErr, setQErr] = useState('');
  const prices = (s.prices || {}) as Record<string, number>, ptk = (s.ptk || {}) as Record<string, number>;
  const wages = (s.wages || {}) as Record<string, Record<string, number> | undefined>;
  const all = items(s), found = search(all, q), ls = lines(s, c), { t } = cartTotal(s, c);
  const problem = c.ids.length ? saleProblem(s, c) : null, limit = threshold(s), unstamped = unstampedIn(s, c);
  // تغيير القطع يرفع تأكيد القبض، ويرفع تأكيد بيع غير الموسومة حين تتغيّر القطع نفسها (موافقة المالك الصريحة 2026-12-24)
  const edit = (fn: (c: Cart) => Cart) => setC((x) => { const y = fn(x); const same = y.ids.join() === x.ids.join(); return { ...y, ok: false, us: same ? x.us : false, aw: same ? !!x.aw : false }; });
  // M3.4.3: في الخطوة الثانية من الاستبدال رقم فاتورة شراء الكسر بمعرّف عمليتها وحده (لا بتخمين، كما الإيصال)، ومنذ M3.4.4 فواتير
  // الخادم تحمل معرّف العملية (/invoices?op=1).
  const exNo = c.exOp ? ([...(Array.isArray(s.invL) ? s.invL : []), ...(Array.isArray(s.invS) ? s.invS : [])] as { op_id?: string; no?: string | null }[]).find((x) => x.op_id === c.exOp && x.no)?.no || '' : '';

  const add = (i: Item) => {
    const p = pickProblem(i);
    if (p) { logAttempt(localStorage, p.kind, p.detail); changed(); requestSync(); setNote({ tone: 'bad', text: p.message }); return; }
    setNote(null); setMore(false);
    if (!c.ids.includes(i.id)) edit((x) => ({ ...x, ids: [...x.ids, i.id] }));
  };
  // M3.4c.4: المطابقة الحرفية أولاً، ثم بعد تطبيع لوحة المفاتيح العربية والأرقام وحالة الأحرف (findByBarcode)، والإعداد مفعّل أو معطّل
  const scan = () => {
    const code = q.trim(), i = findByBarcode(all, code);
    if (!i) { if (code) setNote({ tone: 'bad', text: 'لا قطعة بهذا الباركود: ' + code }); return; }
    setQ(''); add(i);
  };
  const remove = (id: string) => edit((x) => { const wg = { ...x.wg }; delete wg[id]; return { ...x, ids: x.ids.filter((y) => y !== id), wg }; });
  const wage = (id: string, v: string) => {
    setWt({ ...wt, [id]: v });
    const r = parseWage(v);
    edit((x) => ({ ...x, wg: { ...x.wg, [id]: 'value' in r ? r.value : NaN } }));
  };
  const reset = () => { setC(() => emptyCart()); setWt({}); setWo({}); setCuOpen(false); setQOpen(false); };
  // M3.4.2: الزبون كما pcuSet: يُربط بالفاتورة (cust_id)، ويملأ اسمه وهويته المحفوظة حقلي الهوية، ولا يرفع تأكيد القبض لأن المبلغ لم يتغيّر.
  const pickCu = (v: string) => { const x = customerOf(s, v); setC((y) => ({ ...y, cu: v, ...(x ? { cn: x.name, ci: x.id_no || y.ci } : {}) })); };
  const saveCu = () => {
    try { const x = quickCustomer(localStorage, s, qn, qp); changed(); requestSync(); setC((y) => ({ ...y, cu: x.id, cn: x.name })); setQOpen(false); setQn(''); setQp(''); setQErr(''); }
    catch (e) { setQErr((e as Error).message); }
  };
  const cancel = () => { if (cancelSale(localStorage, s, c)) { changed(); requestSync(); } reset(); setNote(null); };
  const complete = () => {
    try { const { inv } = sell(localStorage, s, c); changed(); requestSync(); reset(); setNote(null); setDone(inv as unknown as Invoice); }
    catch (e) { setNote({ tone: 'bad', text: (e as Error).message }); }
  };

  if (role === 'accountant') return <AppShell section="sale"><h1 className="text-screen font-extrabold">بيع جديد</h1><Alert>البيع والاستبدال للمالك والبائع.</Alert></AppShell>;
  const missing = REQ.some((k) => !(prices[k]! > 0)), stale = REQ.some((k) => !ptk[k] || !isT(ptk[k]!));
  const errOf = (id: string) => { const v = wt[id]; if (v === undefined) return ''; const r = parseWage(v); return 'error' in r ? r.error : ''; };

  return (
    <AppShell section="sale">
      <SaleTabs at={c.exOp ? 'exchange' : 'sale'} />
      <h1 className="text-screen font-extrabold no-print">{c.exOp ? 'الاستبدال — الخطوة ٢ من ٢: بيع الذهب الجديد' : 'بيع جديد'}</h1>
      {c.exOp && !done ? (
        <>
          <Alert tone="ok">✓ تم شراء الكسر{exNo ? ' (' + exNo + ')' : ''}</Alert>
          <Alert>تذكير شرعي: لا يجوز مقايضة الذهب بالذهب مع فرق نقدي. هذا هو العقد الثاني: تدفع ثمن الجديد كاملاً نقداً، ولا يُخصم منه أي «فرق».</Alert>
        </>
      ) : null}
      {missing ? <Alert tone="bad">لم تُدخَل أسعار العيارات الإلزامية (24 و21 و18) بعد{owner ? <> — <Link to="/prices">أدخلها الآن</Link></> : '. اطلب من المالك إدخالها.'}</Alert>
        : stale ? <Alert tone="warn">سعر اليوم لم يُحدَّث (آخر تحديث {s.pt ? dt(s.pt as number) + ' ' + tm(s.pt as number) : '—'}){owner ? <> — <Link to="/prices">حدّثه</Link></> : null}</Alert> : null}
      {!hasRead(s) ? <Alert tone="warn">لم تُقرأ بيانات المتجر على هذا الجهاز بعد: اتصل بالخادم مرة لتظهر القطع.</Alert> : null}
      {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}
      {done ? <Receipt inv={done} onClose={() => setDone(null)} closeLabel="بيع جديد" /> : (
      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_470px] md:items-start">
        <section aria-label="القطع" className={(more || !c.ids.length ? 'flex' : 'hidden') + ' min-w-0 flex-col gap-2.5 md:flex'}>
          <input type="search" aria-label="بحث عن قطعة" placeholder="امسح الباركود أو اكتب اسم القطعة أو وزنها" value={q} autoFocus
            onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); scan(); } }} className={IN + ' min-h-[52px] text-[17px]'} />
          <ul className="flex flex-col rounded-[14px] border border-line bg-card px-4">
            {found.length ? found.map((i) => {
              const p = pickProblem(i), price = expected(s, i), inCart = c.ids.includes(i.id);
              return (
                <li key={i.id} data-id={i.id} className="flex items-center gap-3 border-b border-line py-3 last:border-0">
                  <div className="min-w-0 flex-1">
                    <div className="font-extrabold">{i.name}</div>
                    <div className="text-[13px] text-muted num">{g(i.w)} غ ({mq(s, i.w)} مثقال) · عيار {i.k} · {i.origin} · {i.barcode}</div>
                    {p ? <div className="text-[13px] font-bold text-bad">{p.kind === 'mixed' ? 'لا يدخل فاتورة بيع: يُشترى في الاستبدال' : 'لا يُباع: ' + (i.note || i.status)}</div> : null}
                  </div>
                  {p ? <span className={TAG + ' border-gold text-gold-ink'}>{i.status}</span> : (
                    <>
                      <div className="text-end"><div className="font-extrabold num">{price ? f(price.total) : <span className="text-warn">لا سعر</span>}</div><div className="text-[13px] text-muted">{inCart ? 'في الفاتورة' : 'السعر المتوقع'}</div></div>
                      {inCart ? <span className={TAG + ' border-ok text-ok'}>أُضيفت ✓</span> : <Button tone="primary" className="min-h-[40px]" onClick={() => add(i)}>إضافة</Button>}
                    </>
                  )}
                </li>
              );
            }) : <li className="py-3 text-muted">لا نتائج</li>}
          </ul>
        </section>
        <section aria-labelledby="sl_t" className="flex flex-col gap-2.5 rounded-[14px] border border-line bg-card p-4">
          <div className="flex items-center justify-between">
            <h2 id="sl_t" className="text-[18px] font-extrabold">الفاتورة · {c.ids.length ? c.ids.length + ' قطعة' : 'فارغة'}</h2>
            {c.ids.length ? <button type="button" onClick={cancel} className="text-[13px] text-gold-ink underline">إفراغ</button> : null}
          </div>
          {!c.ids.length ? <p className="text-muted">ابحث عن قطعة أو امسح باركودها لتُضاف هنا.{c.cu && c.cn ? <span id="sl_for" className="block font-bold text-ink">البيع للزبون: {c.cn}</span> : null}</p> : null}
          {ls.map(({ item: i, gp, price }) => {
            const cost = (i as Item & { cost?: { total?: number } | null }).cost, err = errOf(i.id), def = (wages[i.origin] || {})[String(i.k)] ?? 0;
            return (
              <div key={i.id} data-line={i.id} className="flex flex-col gap-1 rounded-ctl border border-line px-3 py-2.5">
                <div className="flex justify-between gap-2 font-extrabold"><span>{i.name}</span><span className="flex items-center gap-2"><span className="num">{price ? f(price.total) : '—'}</span>
                  <button type="button" aria-label={'إزالة ' + i.name} onClick={() => remove(i.id)} className="text-muted">✕</button></span></div>
                <div className="text-[13px] text-muted num">{g(i.w)} غ · عيار {i.k} · {i.origin}</div>
                {i.stamped ? null : <Alert tone="warn">⚠ هذه القطعة غير موسومة. يجب وسمها قبل عرضها للبيع.</Alert>}
                {!price ? <Alert tone="bad">لا سعر لعيار {i.k} — لا يمكن البيع.</Alert> : (
                  <>
                    {!ptk[i.k] || !isT(ptk[i.k]!) ? <Alert tone="warn">سعر عيار {i.k} لم يُحدَّث اليوم.</Alert> : null}
                    <div className="flex justify-between text-[14px] text-muted"><span>معدن {g(i.w)} × {f(gp)}</span><span className="num">{f(price.metal)}</span></div>
                    <div className="flex justify-between text-[14px] text-muted"><span>مصنعية {f(c.wg[i.id] != null && Number.isSafeInteger(c.wg[i.id]) ? c.wg[i.id]! : def)} للمثقال</span><span className="num">{f(price.wage)}</span></div>
                    <div className="flex justify-between text-[14px] text-muted"><span>وسم ودمغة</span><span className="num">{f(price.stamp)}</span></div>
                    {owner && cost && cost.total ? <p className="text-[13px] text-muted num">التكلفة {f(cost.total)} · الهامش {f(price.total - cost.total)} ({g((price.total - cost.total) / price.total * 100)}%)</p> : null}
                  </>
                )}
                {wo[i.id] ? (
                  <div className="flex flex-col gap-1">
                    <label htmlFor={'wo_' + i.id} className="text-[13px] text-muted">أجرة المثقال لهذه القطعة فقط (فارغ = أجرة المنشأ)</label>
                    <input id={'wo_' + i.id} inputMode="numeric" placeholder={String(def)} value={wt[i.id] ?? ''} onChange={(e) => wage(i.id, e.target.value)}
                      aria-invalid={err ? true : undefined} aria-describedby={err ? 'wo_' + i.id + '-note' : undefined} className={IN + ' num' + (err ? ' border-bad' : '')} />
                    {err ? <span id={'wo_' + i.id + '-note'} className="text-[13px] text-bad">{err}</span> : null}
                  </div>
                ) : <button type="button" onClick={() => setWo({ ...wo, [i.id]: true })} className="self-start text-[13px] text-gold-ink underline">تعديل أجرة هذه القطعة</button>}
              </div>
            );
          })}
          {c.ids.length ? (
            <>
              <button type="button" onClick={() => setMore(true)} className="min-h-[46px] rounded-ctl border border-dashed border-line px-4 text-start font-bold md:hidden">+ إضافة قطعة أخرى</button>
              <div className="sticky bottom-[76px] flex flex-col gap-2.5 bg-card md:static">
                <div className="flex justify-between border-t border-dashed border-line pt-2 text-[24px] font-extrabold text-gold-ink"><span>الإجمالي</span><span className="num">{f(t)} {CUR}</span></div>
                <div role="group" aria-label="طريقة الدفع" className="grid grid-cols-2 gap-2">
                  <Button tone={c.pay === 'cash' ? 'primary' : 'plain'} aria-pressed={c.pay === 'cash'} onClick={() => setC((x) => ({ ...x, pay: 'cash' }))}>نقدي</Button>
                  <Button tone={c.pay === 'card' ? 'primary' : 'plain'} aria-pressed={c.pay === 'card'} onClick={() => setC((x) => ({ ...x, pay: 'card' }))}>بطاقة / POS</Button>
                </div>
                {c.pay === 'card' ? (
                  <div className="flex flex-col gap-1">
                    <label htmlFor="sl_card" className="text-[13px] text-muted">رقم عملية جهاز POS (الخصم والتحويل لحظيان)</label>
                    <input id="sl_card" value={c.card} onChange={(e) => setC((x) => ({ ...x, card: e.target.value }))} className={IN} />
                    <div className="grid grid-cols-2 gap-2">
                      <div className="flex flex-col gap-1"><label htmlFor="sl_cb" className="text-[13px] text-muted">المصرف أو الجهاز</label>
                        <input id="sl_cb" value={c.cb || ''} onChange={(e) => setC((x) => ({ ...x, cb: e.target.value }))} className={IN} /></div>
                      <div className="flex flex-col gap-1"><label htmlFor="sl_l4" className="text-[13px] text-muted">آخر 4 أرقام من البطاقة</label>
                        <input id="sl_l4" inputMode="numeric" maxLength={4} autoComplete="off" value={c.l4 || ''} onChange={(e) => setC((x) => ({ ...x, l4: e.target.value }))} className={IN + ' num'} /></div>
                    </div>
                  </div>
                ) : null}
                <p className="text-[13px] text-muted">البيع بالتقابض في المجلس، نقداً أو بطاقة فقط. {Number.isFinite(limit) && limit > 0 ? <span className="num">{aboveLimit(s, t) ? 'فوق' : 'دون'} حد طلب الهوية ({f(limit)} {CUR}).</span> : null}</p>
                {cuOpen || c.cu ? (
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="sl_cu" className="text-[13px] text-muted">الزبون (اختياري — للتفضيلات ورسالة الشكر)</label>
                    <div className="flex gap-2">
                      <select id="sl_cu" value={c.cu} onChange={(e) => pickCu(e.target.value)} className={IN}>
                        <option value="">— بلا —</option>
                        {c.cu && !activeCustomers(s).some((x) => x.id === c.cu) ? <option value={c.cu}>{c.cn}</option> : null}
                        {activeCustomers(s).map((x) => <option key={x.id} value={x.id}>{x.name}{x.phone ? ' · ' + x.phone : ''}</option>)}
                      </select>
                      <Button aria-expanded={qOpen} aria-controls="sl_q" onClick={() => { setQOpen(!qOpen); setQErr(''); }}>+ جديد</Button>
                    </div>
                    {qOpen ? (
                      <div id="sl_q" className="flex flex-col gap-1.5 rounded-ctl border border-line p-2.5">
                        <label htmlFor="sl_qn" className="text-[13px] text-muted">الاسم *</label>
                        <input id="sl_qn" value={qn} onChange={(e) => setQn(e.target.value)} className={IN} />
                        <label htmlFor="sl_qp" className="text-[13px] text-muted">رقم واتساب</label>
                        <input id="sl_qp" inputMode="tel" value={qp} onChange={(e) => setQp(e.target.value)} className={IN + ' num'} />
                        {qErr ? <p role="alert" className="text-[13px] text-bad">{qErr}</p> : null}
                        <div className="flex gap-2"><Button write tone="primary" onClick={saveCu}>حفظ واختيار</Button><Button onClick={() => setQOpen(false)}>إلغاء</Button></div>
                      </div>
                    ) : null}
                  </div>
                ) : <Button onClick={() => setCuOpen(true)} className="flex justify-between"><span>ربط بزبون (اختياري)</span><span className="text-muted">+</span></Button>}
                {aboveLimit(s, t) ? (
                  <div className="flex flex-col gap-1.5">
                    <Alert tone="warn">{over(s, t)
                      ? <>العملية فوق الحد القانوني (<span className="num">{f(Number((s.st as { aml_usd?: number } | undefined)?.aml_usd))}$</span>): اسم الزبون ورقم هويته إلزاميان.</>
                      : <>العملية فوق الحد القانوني (<span className="num">{f(Number((s.st as { aml_usd?: number } | undefined)?.aml_usd))}$</span>): اسم الزبون ورقم هويته اختياريان، وتُوسم الفاتورة للمراجعة إن بقيا فارغين.</>}</Alert>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="flex flex-col gap-1"><label htmlFor="sl_cn" className="text-[13px] text-muted">اسم الزبون{over(s, t) ? ' *' : ''}</label>
                        <input id="sl_cn" value={c.cn} onChange={(e) => setC((x) => ({ ...x, cn: e.target.value }))} className={IN} /></div>
                      <div className="flex flex-col gap-1"><label htmlFor="sl_ci" className="text-[13px] text-muted">رقم الهوية{over(s, t) ? ' *' : ''}</label>
                        <input id="sl_ci" value={c.ci} onChange={(e) => setC((x) => ({ ...x, ci: e.target.value }))} className={IN} /></div>
                    </div>
                  </div>
                ) : null}
                {amlWarn(s, c, t) ? (
                  <div id="sl_aml" className="flex flex-col gap-2 rounded-ctl border border-warn px-3 py-2.5 text-warn">
                    <p className="font-bold">المبلغ يبلغ حد الإبلاغ (<span className="num">{f(limit)}</span> {CUR}) ولم تُكتب هوية الزبون. يمكنك إتمام العملية، وتُسجَّل في سجل التدقيق تحت مسؤولية المحل.</p>
                    <label className="flex items-center gap-2.5 font-bold">
                      <input id="sl_aw" type="checkbox" checked={!!c.aw} onChange={(e) => setC((x) => ({ ...x, aw: e.target.checked }))} className="size-[22px] accent-gold" />
                      <span>أفهم ذلك وأريد الإتمام</span>
                    </label>
                  </div>
                ) : null}
                {unstamped.length ? (
                  <label className="flex items-center gap-2.5 rounded-ctl border border-warn px-3 py-2.5 font-bold text-warn">
                    <input id="sl_us" type="checkbox" checked={c.us} onChange={(e) => setC((x) => ({ ...x, us: e.target.checked }))} className="size-[22px] accent-gold" />
                    <span>أؤكد بيع {unstamped.length === 1 ? 'قطعة غير موسومة' : unstamped.length + ' قطع غير موسومة'} رغم ذلك (تُسجَّل في سجل التدقيق)</span>
                  </label>
                ) : null}
                <fieldset className="flex flex-col gap-1.5">
                  <legend className="text-[13px] text-muted">طريقة عرض الأسعار في الفاتورة</legend>
                  <label className="flex items-center gap-2"><input type="radio" name="sl_pm" id="sl_pm_d" checked={(c.pm || 'detailed') === 'detailed'} onChange={() => setC((x) => ({ ...x, pm: 'detailed' }))} /> مفصّلة (الذهب والمصنعية والوسم)</label>
                  <label className="flex items-center gap-2"><input type="radio" name="sl_pm" id="sl_pm_c" checked={c.pm === 'combined'} onChange={() => setC((x) => ({ ...x, pm: 'combined' }))} /> مدموجة (سعر واحد لكل قطعة)</label>
                </fieldset>
                <label className="flex items-center gap-2.5 rounded-ctl border border-gold bg-gold/10 px-3 py-2.5 font-bold">
                  <input id="sl_ok" type="checkbox" checked={c.ok} onChange={(e) => setC((x) => ({ ...x, ok: e.target.checked }))} className="size-[22px] accent-gold" />
                  <span>قبضت كامل المبلغ <span className="num">{f(t)}</span> {CUR}</span>
                </label>
                {problem ? <p id="sl_why" className="text-[13px] text-muted">{problem}</p> : null}
                <div className="flex gap-2">
                  <Button write tone="primary" disabled={!!problem} aria-describedby={problem ? 'sl_why' : undefined} onClick={complete} className="min-h-[52px] flex-1 text-[17px]">إتمام البيع</Button>
                  <Button onClick={cancel} className="min-h-[52px]">إلغاء</Button>
                </div>
              </div>
            </>
          ) : null}
        </section>
      </div>
      )}
    </AppShell>
  );
}
