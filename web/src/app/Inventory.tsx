// M3.3.1 (خطة M3.3): قائمة المخزون على تصميم «المخزون وتفاصيل القطعة» المعتمد، بسلوك V.inv وilist وIT() في public/core.js: البحث بالباركود
// والاسم والوزن، والتصفية بالعيار والمنشأ والحالة، وشرائح بعدد كل حالة و«غير موسومة» (من التصميم)، والسعر المتوقع من المحرك (expected في
// items.ts، القرار 1)، وعدد ما يملكه المتجر وغراماته ومثاقيله. وعلى الحاسوب جدول، وعلى الهاتف بطاقات. والقطع كلها في التخزين من /state،
// فالصفحات محلية من 100 و«عرض المزيد» (القرار 3). ولمن له أكثر من فرع، كما updBr وsetBr، اختيار الفرع، ويُحفظ في brSel المشترك مع القديمة.
// ومنذ M3.4b.1 تفتح بشريحة «غير موسومة» من ?f=unstamped، وبنموذج الإضافة من ?add=1 (روابط الرئيسية)، ومنذ M3.5.1 بتفاصيل قطعة من ?id= (اسم القطعة في الأمانات). ومنذ M3.3.2 اسم القطعة زر يفتح تفاصيلها وحالتها (ItemPanel)، ومنذ M3.3.3 «+ إضافة قطعة» لغير المحاسب بعد القراءة الأولى (AddItem)، والبيع في M3.4؛ و«استيراد من Excel» رابط إلى القديمة (#imp) للمالك حتى M3.9. ومنذ M3.5.4 «الورشة» في الترويسة للمالك والمحاسب إلى /workshop (لا قسم لها في الهيكل، القرار 8).
import { useState } from 'react';
import { update } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { ItemPanel } from './ItemPanel.tsx';
import { AddItem } from './AddItem.tsx';
import { CAR, f } from './format.ts';
import { counts, expected, filterItems, FRESH, g, items, mq, mithqal, SCRAP, STATUSES, totals, UNKNOWN, type Filter, type Item } from './items.ts';
import { changed, hasRead, useStored } from './store-hook.ts';
import { setJob } from '../labels/job.ts';
import { labelsOf } from '../labels/state.ts';
import { navigate } from './route.ts';
import { findByBarcode } from '../labels/scan.ts';
import { t } from '../i18n/t.ts';
import { useReadPhase } from './read-state.ts';
import { Skeleton } from '../ui/Skeleton.tsx';
import { vlabel } from '../i18n/values.ts'; // L.11.6: القيمة المخزّنة بتسميتها

// ومنذ M3.4c.3، والملصقات مفعّلة ولغير المحاسب: خانة اختيار لكل قطعة، و«طباعة المحددة» و«طباعة غير المطبوعة» (من القائمة المصفّاة، وما
// طُبع من item_labels وطابور الجهاز في labelsOf)، و«طباعة ملصقها» بعد إضافة قطعة. وهي معطّلة لا خانة ولا زر، والشاشة كما كانت.
export const PAGE = 100;
/** ألوان الحالات كما في التصميم، بأسماء رموز التصميم. */
const TONE: Record<string, string> = {
  'جديد': 'border-ok text-ok', 'محجوزة': 'border-gold text-gold-ink', 'عند الورشة': 'border-info text-info',
  'كسر': 'border-line text-muted', 'أمانة': 'border-line text-muted',
};
const TAG = 'inline-flex whitespace-nowrap rounded-full border bg-card px-2.5 text-[12px] font-bold';
const SEL = 'min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3 text-ink';
const weight = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

// U5 (تقرير التصميم م7): رقاقة للاستثناءات وحدها (محجوزة، عند الورشة، كسر، أمانة، غير موسومة)، فـ«جديد» حال القطعة العادية بلا رقاقة.
// وم6: على الهاتف «إضافة قطعة» في الأعلى والروابط الثانوية (الورشة والموردون والفروع والاستيراد) خلف «المزيد»، والرقائق صف واحد يُمرَّر.
function Status({ i }: { i: Item }) {
  return (
    <span className="flex flex-wrap gap-1">
      {i.status === FRESH ? null : <span className={TAG + ' ' + (TONE[i.status] ?? 'border-line text-muted')}>{vlabel(i.status)}</span>}
      {i.stamped ? null : <span className={TAG + ' border-warn text-warn'}>{t('inv.1')}</span>}
    </span>
  );
}

export function Inventory() {
  const s = useStored();
  const phase = useReadPhase(s); // U1: هيكل حتى أول قراءة، لا أصفار
  const role = s.auth?.user.role, owner = role === 'owner';
  const [q, setQ] = useState(''), [k, setK] = useState(''), [o, setO] = useState(''), [st, setSt] = useState(''), [unstamped, setUnstamped] = useState(() => new URLSearchParams(location.search).get('f') === 'unstamped');
  const [links, setLinks] = useState(false);
  const [shown, setShown] = useState(PAGE), [more, setMore] = useState(false), [sel, setSel] = useState(() => new URLSearchParams(location.search).get('id') || ''), [adding, setAdding] = useState(() => new URLSearchParams(location.search).get('add') === '1'), [added, setAdded] = useState<{ text: string; id: string } | null>(null);
  const [picks, setPicks] = useState<string[]>([]);
  const all = items(s);
  const filter: Filter = { q, k, o, s: st, unstamped };
  // M3.4c.4: إن لم يجد البحث شيئاً، يُجرَّب الباركود بعد تطبيع لوحة المفاتيح العربية والأرقام وحالة الأحرف (findByBarcode)، بالتصفية الأخرى نفسها
  const typed = filterItems(all, filter), byScan = !typed.length && q.trim() ? findByBarcode(filterItems(all, { ...filter, q: '' }), q.trim()) : undefined;
  const list = byScan ? [byScan] : typed;
  const c = counts(all), tot = totals(all), mqg = mithqal(s);
  const wages = (s.wages && typeof s.wages === 'object' ? s.wages : {}) as Record<string, unknown>;
  const origins = [...Object.keys(wages), SCRAP, UNKNOWN];
  const branches = (Array.isArray(s.br) ? s.br : []) as { id: string; name: string; active?: unknown }[];
  const brSel = typeof s.brSel === 'string' ? s.brSel : '';
  const page = list.slice(0, shown);
  const picked = sel ? all.find((i) => i.id === sel) : undefined;
  const close = () => setSel('');
  const open = (i: Item) => (
    <button type="button" aria-haspopup="dialog" aria-expanded={sel === i.id} onClick={() => setSel(sel === i.id ? '' : i.id)} className="text-start font-extrabold text-ink underline decoration-line underline-offset-4">{i.name}</button>
  );
  const reset = () => setShown(PAGE);
  const set = (fn: (v: string) => void) => (v: string) => { fn(v); reset(); };
  const chip = (on: boolean) => 'inline-flex min-h-[36px] shrink-0 items-center whitespace-nowrap rounded-full border px-3 text-[13px] font-bold ' + (on ? 'border-gold bg-gold/20 text-ink' : 'border-line bg-card text-muted');
  const lab = labelsOf(localStorage), labels = lab.settings.on && role !== 'accountant';
  const unprinted = list.filter((i) => !lab.printed[i.id]), sid = s.auth?.store_id || '';
  const toPrint = (ids: string[]) => { setJob(sid, { ids, test: false, back: '/inventory' }); navigate('/labels/print'); };
  const pick = (id: string) => setPicks(picks.includes(id) ? picks.filter((x) => x !== id) : [...picks, id]);
  const box = (i: Item) => (labels ? <input type="checkbox" aria-label={t('inv.2') + ' ' + i.name + ' ' + t('inv.3')} checked={picks.includes(i.id)} onChange={() => pick(i.id)} className="me-2 size-4 align-middle" /> : null);
  const setBr = (v: string) => { update(localStorage, (x) => { x.brSel = v; x._t_an = 0; }); changed(); reset(); };

  return (
    <AppShell section="inv">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex-1">
          <h1 className="text-screen font-extrabold">{t('inv.4')}</h1>
          <p className="text-[13px] text-muted num">{phase === 'loading' ? <span aria-hidden="true" className="skel inline-block h-3 w-40" /> : <>{tot.n.toLocaleString('en-US')} {t('inv.5')} {weight(tot.w)} {t('inv.6')} {weight(tot.w / mqg)} {t('inv.7')}</>}</p>
        </div>
        {role !== 'accountant' && hasRead(s) ? <Button tone="primary" aria-expanded={adding} aria-controls="ai_f" onClick={() => { setAdding(!adding); setAdded(null); }}>{t('inv.8')}</Button> : null}
        {owner || role === 'accountant' ? <button type="button" aria-expanded={links} aria-controls="inv_links" onClick={() => setLinks(!links)} className="min-h-[46px] rounded-ctl border border-line bg-card px-4 font-bold md:hidden">{t('nav.more')}</button> : null}
        <div id="inv_links" className={(links ? 'flex' : 'hidden') + ' w-full flex-wrap gap-2.5 md:contents'}>
          {owner || role === 'accountant' ? <Link to="/workshop" className="inline-flex min-h-[46px] items-center rounded-ctl border border-line bg-card px-5 font-bold text-ink no-underline">{t('inv.9')}</Link> : null}
          {owner || role === 'accountant' ? <Link to="/suppliers" className="inline-flex min-h-[46px] items-center rounded-ctl border border-line bg-card px-5 font-bold text-ink no-underline">{t('inv.10')}</Link> : null}
          {owner ? <Link to="/branches" className="inline-flex min-h-[46px] items-center rounded-ctl border border-line bg-card px-5 font-bold text-ink no-underline">{t('inv.11')}</Link> : null}
          {owner ? <Link to="/import" className="inline-flex min-h-[46px] items-center rounded-ctl border border-line bg-card px-5 font-bold text-ink no-underline">{t('inv.12')}</Link> : null}
        </div>
      </div>
      {adding && role !== 'accountant' && hasRead(s) ? <AddItem onDone={(text, id) => { setAdding(false); setAdded({ text, id }); reset(); }} /> : null}
      {added ? <Alert tone="ok">{added.text}{labels ? <> · <button type="button" id="inv_lbl_new" onClick={() => toPrint([added.id])} className="font-bold underline">{t('inv.13')}</button></> : null}</Alert> : null}
      {byScan ? <Alert tone="ok">{t('inv.14')} {byScan.barcode} {t('inv.15')}</Alert> : null}
      {phase === 'loading' ? <Skeleton kind="cards" /> : <>
      {!hasRead(s) ? <Alert tone="warn">{t('inv.16')}</Alert> : null}
      <section aria-label={t('inv.17')} className="flex flex-col gap-2">
        <div className="grid gap-2 md:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))]">
          <input type="search" aria-label={t('inv.18')} placeholder={t('inv.19')} value={q} onChange={(e) => set(setQ)(e.target.value)} className={SEL} />
          <button type="button" aria-expanded={more} aria-controls="inv_f" onClick={() => setMore(!more)} className="min-h-[46px] rounded-ctl border border-line bg-card px-4 font-bold md:hidden">{t('inv.20')}</button>
          <div id="inv_f" className={(more ? 'grid' : 'hidden') + ' grid-cols-1 gap-2 md:contents'}>
            <select aria-label={t('inv.21')} value={k} onChange={(e) => set(setK)(e.target.value)} className={SEL}>
              <option value="">{t('inv.22')}</option>{CAR.map((x) => <option key={x} value={String(x)}>{x}</option>)}
            </select>
            <select aria-label={t('inv.23')} value={o} onChange={(e) => set(setO)(e.target.value)} className={SEL}>
              <option value="">{t('inv.24')}</option>{origins.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            <select aria-label={t('inv.25')} value={st} onChange={(e) => set(setSt)(e.target.value)} className={SEL}>
              <option value="">{t('inv.26')}</option>{STATUSES.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
          </div>
        </div>
        {owner && branches.length > 1 ? (
          <div className="flex items-center gap-2">
            <label htmlFor="inv_br" className="text-[13px] text-muted">{t('inv.27')}</label>
            <select id="inv_br" value={brSel} onChange={(e) => setBr(e.target.value)} className={SEL + ' w-auto'}>
              <option value="">{t('inv.28')}</option>{branches.filter((b) => b.active).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
        ) : null}
        {labels ? (
          <div role="group" aria-label={t('inv.29')} className="flex flex-wrap items-center gap-2">
            <Button id="inv_lbl_sel" disabled={!picks.length} onClick={() => toPrint(picks)}>{t('inv.30')}{picks.length})</Button>
            <Button id="inv_lbl_un" disabled={!unprinted.length} onClick={() => toPrint(unprinted.map((i) => i.id))}>{t('inv.31')}{unprinted.length})</Button>
            {picks.length ? <button type="button" onClick={() => setPicks([])} className="text-[13px] text-gold-ink underline">{t('inv.32')}</button> : null}
          </div>
        ) : null}
        <div role="group" aria-label={t('inv.33')} className="flex gap-1.5 overflow-x-auto max-md:pb-1 md:flex-wrap">
          <button type="button" aria-pressed={!st && !unstamped} onClick={() => { setSt(''); setUnstamped(false); reset(); }} className={chip(!st && !unstamped)}>{t('inv.34')} {all.length}</button>
          {STATUSES.filter((x) => c.status[x]).map((x) => (
            <button key={x} type="button" aria-pressed={st === x} onClick={() => set(setSt)(st === x ? '' : x)} className={chip(st === x)}>{x} {c.status[x]}</button>
          ))}
          {c.unstamped ? <button type="button" aria-pressed={unstamped} onClick={() => { setUnstamped(!unstamped); reset(); }} className={chip(unstamped)}>{t('inv.1')} {c.unstamped}</button> : null}
        </div>
      </section>
      <div className={picked ? 'grid gap-3 md:grid-cols-[minmax(0,1fr)_340px]' : ''}>
      <section aria-label={t('inv.35')} className="flex min-w-0 flex-col gap-2">
        {!list.length ? <p className="rounded-[14px] border border-line bg-card p-4 text-muted">{t('inv.36')}</p> : (
          <>
            <div className="hidden overflow-x-auto rounded-[14px] border border-line bg-card md:block">
              <table className="w-full border-separate border-spacing-0 text-[14px]">
                <caption className="sr-only">{t('inv.35')}</caption>
                <thead>
                  <tr className="text-muted">
                    {[t('inv.37'), t('inv.38'), t('inv.21'), t('inv.23'), t('inv.25'), t('inv.39')].map((h) => <th key={h} scope="col" className="border-b border-line bg-bg px-2.5 py-2.5 text-start font-bold">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {page.map((i) => { const p = expected(s, i); return (
                    <tr key={i.id} data-id={i.id} className={sel === i.id ? 'bg-gold/10' : ''}>
                      <td className="border-b border-line px-2.5 py-2.5">{box(i)}{open(i)}<div className="text-[13px] text-muted">{i.barcode}</div></td>
                      <td className="border-b border-line px-2.5 py-2.5 num">{g(i.w)} {t('inv.40')}<div className="text-[13px] text-muted">{mq(s, i.w)} {t('inv.7')}</div></td>
                      <td className="border-b border-line px-2.5 py-2.5 num">{i.k}</td>
                      <td className="border-b border-line px-2.5 py-2.5">{i.origin}</td>
                      <td className="border-b border-line px-2.5 py-2.5"><Status i={i} /></td>
                      <td className="border-b border-line px-2.5 py-2.5 font-bold num">{p ? f(p.total) : <span className="text-warn">{t('inv.41')} {i.k}</span>}</td>
                    </tr>
                  ); })}
                </tbody>
              </table>
            </div>
            <ul className="flex flex-col gap-2 md:hidden">
              {page.map((i) => { const p = expected(s, i); return (
                <li key={i.id} data-id={i.id} className="flex justify-between gap-2 rounded-[14px] border border-line bg-card px-3 py-2.5">
                  <div>{box(i)}{open(i)}<div className="text-[13px] text-muted num">{g(i.w)} {t('inv.6')} {i.k} · {i.origin}</div></div>
                  <div className="flex flex-col items-end gap-1"><b className="num">{p ? f(p.total) : <span className="text-warn">{t('inv.42')}</span>}</b><Status i={i} /></div>
                </li>
              ); })}
            </ul>
            <p className="text-[13px] text-muted num">{t('inv.43')} {page.length.toLocaleString('en-US')} {t('inv.44')} {list.length.toLocaleString('en-US')}</p>
            {list.length > shown ? <Button className="self-start" onClick={() => setShown(shown + PAGE)}>{t('inv.45')}</Button> : null}
          </>
        )}
      </section>
      {picked ? <ItemPanel key={picked.id} item={picked} onClose={close} /> : null}
      </div>
      </>}
    </AppShell>
  );
}
