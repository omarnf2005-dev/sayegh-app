// M3.9.0 (خطة M3.9، القرار 2): شاشة الزبائن /app/customers على تصميم «الزبائن» المعتمد، بسلوك V.cu وcul وcuForm وcuSave وcuImg وcuWa
// وcuProfile في public/mods1.js، ومنطقها في customers.ts. القائمة بالبحث و«+ زبون» والعدد ومن بلا رقم واتساب، وبجانبها على الحاسوب ملف
// الزبون (وعلى الهاتف صفحة برجوع): «تعديل» و«مراسلة واتساب» و«بيع لها»، والإنفاق والفواتير وآخر زيارة والتفضيل من إحصاءات الخادم،
// والمشتريات من /customers/profile (تحتاج اتصالاً كالقديمة)، والأمانات لدى المتجر من am المشترك، والملاحظات. والهوية مخفية: وسم «هوية
// محفوظة» وحده، وحقلاها في النموذج تحت «الهوية (اختياري)» مطويّين، وصورتها تُصغَّر كالقديمة ولا تُعرض. للمالك والبائع (القرار 9)،
// و«رابط البوابة» للمالك، ولا نموذج ولا أزرار قبل القراءة الأولى (hasRead). ومنذ M3.9.1 «رسائل واتساب» في الترويسة للمالك بعدد ما ينتظر.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { groups } from './amanat.ts';
import { amSuggestions, waPending } from './home.ts';
import { getCart, setCart } from './cart.ts';
import {
  ago, countText, cuForm, customerOf, customerRows, ID_MAX, IMG_Q, IMG_SIDE, INV_LIMIT, invItems, NAME_MAX, NOTES_MAX, portalLink,
  prefText, profileUrl, pullStats, saveCustomer, spentText, statsOf, subLine, waKinds, waNum, waSend, waText, type CuForm, type CustRow, type Profile,
} from './customers.ts';
import { dt, f } from './format.ts';
import { g } from './items.ts';
import { navigate } from './route.ts';
import { api } from './session.ts';
import { changed, hasRead, useStored } from './store-hook.ts';
import { TPL_LBL } from './templates.ts';
import { requestSync } from './useSync.ts';
import { cur as curOf } from './currency.ts';
import { t } from '../i18n/t.ts';
import { useReadPhase } from './read-state.ts';
import { Skeleton } from '../ui/Skeleton.tsx';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const IN = 'min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3 text-ink';
const LBL = 'mb-0.5 block text-[13px] text-muted';
const TAG = 'inline-flex whitespace-nowrap rounded-full border border-line px-2.5 text-[12px] font-bold text-muted';
const TH = 'border-b border-line px-2.5 py-2 text-start font-bold', TD = 'border-b border-line px-2.5 py-2';
type Note = { tone: 'ok' | 'bad'; text: string };

const Av = ({ name, big = false }: { name: string; big?: boolean }) => (
  <span aria-hidden="true" className={'flex shrink-0 items-center justify-center rounded-full bg-gold/20 font-extrabold text-gold-ink ' + (big ? 'size-14 text-[22px]' : 'size-10')}>{name.trim().slice(0, 1)}</span>
);
const Stat = ({ k, v, sub }: { k: string; v: ReactNode; sub?: string | undefined }) => (
  <div className="rounded-ctl bg-bg px-3 py-2.5"><div className="text-[13px] text-muted">{k}</div><div className="num text-[19px] font-extrabold">{v}</div>{sub ? <div className="num text-[12px] text-muted">{sub}</div> : null}</div>
);

/** صورة الهوية كما cuImg: أطول ضلع 900 بكسل، JPEG بجودة 0.6. */
function shrink(file: File): Promise<string> {
  return new Promise((ok, bad) => {
    const r = new FileReader();
    r.onerror = () => bad(new Error(t('customers.1')));
    r.onload = () => {
      const im = new Image();
      im.onerror = () => bad(new Error(t('customers.1')));
      im.onload = () => {
        try {
          const k = Math.min(1, IMG_SIDE / Math.max(im.width, im.height)), c = document.createElement('canvas');
          c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
          const x = c.getContext('2d'); if (!x) throw new Error('no canvas');
          x.drawImage(im, 0, 0, c.width, c.height); ok(c.toDataURL('image/jpeg', IMG_Q));
        } catch { bad(new Error(t('customers.1'))); }
      };
      im.src = String(r.result);
    };
    r.readAsDataURL(file);
  });
}

function CuEditor({ c, onDone, onCancel }: { c?: CustRow; onDone: (row: CustRow) => void; onCancel: () => void }) {
  const s = useStored(), [fm, setFm] = useState<CuForm>(() => cuForm(c)), [img, setImg] = useState<string | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const [idOpen, setIdOpen] = useState(false);
  const set = (x: Partial<CuForm>) => { setFm((y) => ({ ...y, ...x })); setErr(''); };
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true); setErr('');
    try { setImg(await shrink(file)); } catch (e) { setImg(null); setErr((e as Error).message); }
    setBusy(false);
  };
  const save = () => {
    try { const row = saveCustomer(localStorage, s, fm, c?.id ?? null, img); changed(); requestSync(); onDone(row); }
    catch (e) { setErr((e as Error).message); }
  };
  const ph = waNum(s, fm.phone), dial = String(((s.st || {}) as { dial_code?: string }).dial_code || '964');
  return (
    <section aria-labelledby="cu_ft" className={CARD + ' flex flex-col gap-2'}>
      <h2 id="cu_ft" className="text-[18px] font-extrabold">{c ? t('customers.2') : t('customers.3')}</h2>
      <div><label htmlFor="cu_n" className={LBL}>{t('customers.4')}</label><input id="cu_n" maxLength={NAME_MAX} value={fm.name} onChange={(e) => set({ name: e.target.value })} className={IN} /></div>
      <div><label htmlFor="cu_p" className={LBL}>{t('customers.5')}</label>
        <input id="cu_p" inputMode="tel" dir="ltr" placeholder="07701234567" value={fm.phone} onChange={(e) => set({ phone: e.target.value })} aria-describedby="cu_p_h" className={IN + ' num text-end'} />
        <span id="cu_p_h" className="text-[12px] text-muted num">{ph ? t('customers.6') + ' ' + ph : t('customers.7') + dial + t('customers.8')}</span></div>
      <div><label htmlFor="cu_o" className={LBL}>{t('customers.9')}</label><input id="cu_o" maxLength={NOTES_MAX} value={fm.notes} onChange={(e) => set({ notes: e.target.value })} className={IN} /></div>
      <div className="rounded-ctl border border-line">
        <button type="button" aria-expanded={idOpen} aria-controls="cu_id" onClick={() => setIdOpen(!idOpen)} className="flex min-h-[44px] w-full items-center justify-between px-3 font-bold">
          <span>{t('customers.10')}{c?.has_img || c?.id_no ? ' ' + t('customers.11') : ''}</span><span aria-hidden="true">{idOpen ? '−' : '+'}</span>
        </button>
        {idOpen ? (
          <div id="cu_id" className="flex flex-col gap-2 border-t border-line p-3">
            <p className="text-[12px] text-muted">{t('customers.12')}</p>
            <div><label htmlFor="cu_i" className={LBL}>{t('customers.13')}</label><input id="cu_i" maxLength={ID_MAX} value={fm.id_no} onChange={(e) => set({ id_no: e.target.value })} className={IN} /></div>
            <div><label htmlFor="cu_f" className={LBL}>{t('customers.14')}</label>
              <input id="cu_f" type="file" accept="image/*" disabled={busy} onChange={(e) => void pick(e.target.files?.[0])} className="block w-full text-[14px]" />
              <span className="text-[12px] text-muted">{busy ? t('customers.15') : img ? t('customers.16') : c?.has_img ? t('customers.17') : ''}</span></div>
          </div>
        ) : null}
      </div>
      {err ? <p id="cu_err" role="alert" className="text-[13px] text-bad">{err}</p> : null}
      <div className="grid grid-cols-2 gap-2">
        <Button write tone="primary" disabled={busy} onClick={save} aria-describedby={err ? 'cu_err' : undefined}>{t('customers.18')}</Button>
        <Button onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
    </section>
  );
}

/** رسالة واتساب كما cuWa: نوع الرسالة من القوالب والنص قابل للتعديل، والمالك يفتح واتساب وغيره يجهّزها للمدير. */
function WaDialog({ c, onClose, onNote }: { c: CustRow; onClose: () => void; onNote: (n: Note) => void }) {
  const s = useStored(), kinds = waKinds(s, c.id), [k, setK] = useState(kinds[0]!), [tv, setT] = useState(() => waText(s, c, kinds[0]!)), [err, setErr] = useState('');
  const owner = s.auth?.user.role === 'owner', phone = waNum(s, c.phone), ref = useRef<HTMLSelectElement>(null);
  useLayoutEffect(() => { ref.current?.focus(); const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', esc); return () => removeEventListener('keydown', esc); }, [onClose]);
  const kind = (v: string) => { setK(v); setT(waText(s, c, v)); setErr(''); };
  const go = () => {
    const text = tv.trim(); if (!text) { setErr(t('customers.19')); return; }
    const r = waSend(localStorage, s, c, k, text, '');
    if (!r.ok) { setErr(r.message); return; }
    changed(); requestSync(); if (r.link) open(r.link, '_blank', 'noopener');
    onNote({ tone: 'ok', text: r.message }); onClose();
  };
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="wa_t" className="fixed inset-0 z-20 flex items-end justify-center bg-black/40 p-3 md:items-center">
      <section className={CARD + ' flex w-full max-w-[520px] flex-col gap-2'}>
        <h2 id="wa_t" className="text-[18px] font-extrabold">{t('customers.20')} {c.name}</h2>
        <p className={'num text-[13px] ' + (phone ? 'text-muted' : 'font-bold text-bad')}>{phone ? t('customers.21') + ' ' + phone : t('customers.22')}</p>
        <div><label htmlFor="wa_k" className={LBL}>{t('customers.23')}</label>
          <select id="wa_k" ref={ref} value={k} onChange={(e) => kind(e.target.value)} className={IN}>{kinds.map((x) => <option key={x} value={x}>{TPL_LBL[x]}</option>)}</select></div>
        <div><label htmlFor="wa_x" className={LBL}>{t('customers.24')}</label>
          <textarea id="wa_x" rows={5} value={tv} onChange={(e) => { setT(e.target.value); setErr(''); }} className={IN + ' py-2'} /></div>
        {err ? <p role="alert" className="text-[13px] text-bad">{err}</p> : null}
        <div className="grid grid-cols-2 gap-2">
          <Button tone="primary" onClick={go}>{owner ? t('customers.25') : t('customers.26')}</Button>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </div>
        <p className="text-[12px] text-muted">{owner ? t('customers.27') : t('customers.28')}</p>
      </section>
    </div>
  );
}

type Read = { id: string; p?: Profile; err?: string; off?: boolean };
function useProfile(id: string): Read | null {
  const [r, setR] = useState<Read | null>(null);
  useEffect(() => {
    if (!id) { setR(null); return; }
    let alive = true; setR({ id });
    api('GET', profileUrl(id)).then((x) => { if (alive) setR({ id, p: x.body as unknown as Profile }); })
      .catch((e) => { if (alive) setR(e instanceof ApiError && !e.net ? { id, err: e.message } : { id, off: true }); });
    return () => { alive = false; };
  }, [id]);
  return r && r.id === id ? r : null;
}

function CuProfile({ c, write, onEdit, onBack, onNote }: { c: CustRow; write: boolean; onEdit: () => void; onBack: () => void; onNote: (n: Note) => void }) {
  const s = useStored(), owner = s.auth?.user.role === 'owner', read = useProfile(c.id), [wa, setWa] = useState(false);
  const st = read?.p?.stats ?? statsOf(s)[c.id] ?? null, cur = curOf(s);
  const am = (() => { const x = groups(s); return [...x.late, ...x.today, ...x.later].filter((a) => a.cust_id === c.id); })();
  const sell = () => {
    const sid = s.auth!.store_id, x = getCart(sid);
    setCart(sid, { ...x, cu: c.id, cn: c.name, ci: c.id_no || x.ci }); navigate('/sale');
  };
  const portal = async () => {
    const link = portalLink(location.origin, c.token!);
    try { await navigator.clipboard.writeText(link); onNote({ tone: 'ok', text: t('customers.29') + ' ' + c.name }); }
    catch { onNote({ tone: 'bad', text: t('customers.30') + ' ' + link }); }
  };
  const hasId = !!(c.has_img || c.id_no);
  return (
    <div id="cu_profile" className="flex min-w-0 flex-col gap-3">
      <button type="button" onClick={onBack} className="flex items-center gap-2 self-start font-bold md:hidden"><span aria-hidden="true">→</span> {t('customers.31')}</button>
      <section aria-labelledby="cp_n" className={CARD + ' flex flex-col items-center gap-3 md:flex-row'}>
        <Av name={c.name} big />
        <div className="min-w-0 flex-1 text-center md:text-start">
          <h2 id="cp_n" className="text-[22px] font-extrabold">{c.name}</h2>
          <p className="num text-[13px] text-muted" dir="ltr">{c.phone ? '+' + waNum(s, c.phone) : <span dir="rtl">{t('customers.32')}</span>}</p>
          {hasId ? <span className={TAG + ' mt-1'}>{t('customers.33')}</span> : null}
        </div>
        {write ? (
          <div className="grid w-full grid-cols-2 gap-2 md:flex md:w-auto">
            <Button onClick={onEdit} className="min-h-[44px]">{t('customers.34')}</Button>
            <Button write onClick={() => setWa(true)} className="min-h-[44px] border-ok text-ok">{t('customers.35')}</Button>
            <Button tone="primary" onClick={sell} className="col-span-2 min-h-[44px] md:col-auto">{t('customers.36')}</Button>
            {owner && c.token ? <Button onClick={() => void portal()} className="col-span-2 min-h-[44px] md:col-auto">{t('customers.37')}</Button> : null}
          </div>
        ) : null}
      </section>
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        <Stat k={t('customers.38')} v={spentText(s, st)} />
        <Stat k={t('customers.39')} v={st ? st.n : 0} sub={st ? t('customers.40') + ' ' + g(st.avg_w) + ' ' + t('customers.41') : undefined} />
        <Stat k={t('customers.42')} v={st ? ago(st.last_t) : '—'} sub={st ? dt(st.last_t) : undefined} />
        <Stat k={t('customers.43')} v={prefText(st)} />
      </div>
      <section aria-labelledby="cp_inv" className={CARD + ' min-w-0'}>
        <h3 id="cp_inv" className="mb-1 text-[16px] font-extrabold">{t('customers.44')}</h3>
        {!read || (!read.p && !read.err && !read.off) ? <p className="text-muted">{t('common.loading')}</p>
          : read.off ? <p className="text-muted">{t('customers.45')}</p>
          : read.err ? <p role="alert" className="text-bad">{read.err}</p>
          : !read.p!.invoices.length ? <p className="text-muted">{t('customers.46')}</p> : (
            <>
              <div className="overflow-x-auto">
                <table aria-label={t('customers.47')} className="w-full border-separate border-spacing-0 text-[14px]">
                  <thead><tr className="text-muted"><th scope="col" className={TH}>{t('customers.48')}</th><th scope="col" className={TH}>{t('customers.49')}</th><th scope="col" className={TH}>{t('customers.50')}</th><th scope="col" className={TH}>{t('customers.51')}</th></tr></thead>
                  <tbody>{read.p!.invoices.map((i) => (
                    <tr key={i.no}><td className={TD + ' num'}>{dt(i.t)}</td><td className={TD + ' num'}>{i.no}{i.type !== 'sale' ? <span className={TAG + ' ms-1'}>{t('customers.52')}</span> : null}</td><td className={TD + ' num'}>{invItems(i)}</td><td className={TD + ' num font-bold'}>{f(i.total)} {cur}</td></tr>
                  ))}</tbody>
                </table>
              </div>
              {read.p!.invoices.length >= INV_LIMIT ? <p className="mt-1 text-[12px] text-muted">{t('customers.53')} {INV_LIMIT} {t('customers.54')}</p> : null}
            </>
          )}
      </section>
      <div className="grid gap-3 md:grid-cols-2">
        <section aria-labelledby="cp_am" className={CARD}>
          <h3 id="cp_am" className="text-[16px] font-extrabold">{t('customers.55')}</h3>
          {am.length ? <ul className="text-[13px] text-muted num">{am.map((a) => (
            <li key={a.item_id}>{a.name ? <Link to={'/inventory?id=' + encodeURIComponent(a.item_id)} className="text-muted">{a.name}</Link> : 'أمانة'}{a.w ? ' ' + g(a.w) + ' ' + t('customers.41') : ''} · {a.reason} {t('customers.56')} {a.due}</li>
          ))}</ul> : <p className="text-[13px] text-muted">{t('customers.57')}</p>}
        </section>
        <section aria-labelledby="cp_no" className={CARD}>
          <h3 id="cp_no" className="text-[16px] font-extrabold">{t('customers.58')}</h3>
          <p className="text-[13px] text-muted">{c.notes || t('customers.59')}</p>
        </section>
      </div>
      {wa ? <WaDialog c={c} onClose={() => setWa(false)} onNote={onNote} /> : null}
    </div>
  );
}

export function Customers() {
  const s = useStored(), role = s.auth?.user.role, write = hasRead(s);
  const phase = useReadPhase(s); // U1: هيكل حتى أول قراءة، لا «لا زبائن»
  const [q, setQ] = useState(''), [sel, setSel] = useState(() => new URLSearchParams(location.search).get('id') || ''), [mode, setMode] = useState<'' | 'add' | 'edit'>('');
  const [note, setNote] = useState<Note | null>(null), [statErr, setStatErr] = useState('');
  const sid = s.auth?.store_id ?? '';
  useEffect(() => {
    let alive = true; // pullStats لا تقرأ لغير المالك والبائع
    const read = async (force = false) => { try { const e = await pullStats(localStorage, api, force); if (alive) { setStatErr(e || ''); changed(); } } catch { /* دون اتصال: آخر قراءة */ } };
    void read(); const tv = setInterval(() => void read(), 60000);
    return () => { alive = false; clearInterval(tv); };
  }, [sid, role]);
  if (role !== 'owner' && role !== 'seller' && role !== 'manager') return <AppShell section="cu"><h1 className="text-screen font-extrabold">{t('customers.31')}</h1><Alert>{t('customers.60')}</Alert></AppShell>;
  const waN = waPending(s) + amSuggestions(s); // M3.9.1 (القرار 3): ما ينتظر في رسائل واتساب، كبند «يحتاجك الآن» في الرئيسية
  const rows = customerRows(s, q), all = customerRows(s, ''), stats = statsOf(s), noPhone = all.filter((c) => !c.phone).length;
  const picked = sel ? (customerOf(s, sel) as CustRow | undefined) : undefined, open = mode === 'add' || !!picked;
  const choose = (id: string) => { setSel(id); setMode(''); setNote(null); };
  const done = (row: CustRow) => { setMode(''); setSel(row.id); setNote({ tone: 'ok', text: t('customers.61') + ' ' + row.name }); };

  return (
    <AppShell section="cu">
      <div className="flex items-center gap-2.5">
        <h1 className="flex-1 text-screen font-extrabold">{t('customers.31')}</h1>
        {role === 'owner' ? <Link to="/messages" className="font-bold">{t('customers.62')}{waN ? ' (' + waN + ')' : ''}</Link> : null}
      </div>
      {phase === 'loading' ? <Skeleton kind="list" /> : <>
      {!write ? <Alert tone="warn">{t('customers.63')}</Alert> : null}
      {statErr ? <Alert tone="bad">{t('customers.64')} {statErr}</Alert> : null}
      {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}
      <div className="grid gap-4 md:grid-cols-[320px_minmax(0,1fr)] md:items-start">
        <section aria-label={t('customers.65')} className={CARD + ' flex-col gap-1.5 p-3 md:flex ' + (open ? 'hidden' : 'flex')}>
          <div className="flex gap-2">
            <label htmlFor="cu_q" className="sr-only">{t('customers.66')}</label>
            <input id="cu_q" type="search" placeholder={t('customers.67')} value={q} onChange={(e) => setQ(e.target.value)} className={IN} />
            {write ? <Button write tone="primary" onClick={() => { setMode('add'); setSel(''); setNote(null); }} className="shrink-0 px-4">{t('customers.68')}</Button> : null}
          </div>
          <p className="num px-1 pt-1 text-[13px] text-muted">{countText(all.length)}{noPhone ? ' · ' + noPhone + ' ' + t('customers.32') : ''}{q.trim() ? ' ' + t('customers.69') + ' ' + rows.length : ''}</p>
          <ul className="flex flex-col gap-0.5">{rows.map((c) => (
            <li key={c.id}>
              <button type="button" data-cu={c.id} aria-current={c.id === sel ? 'true' : undefined} onClick={() => choose(c.id)}
                className={'flex w-full items-center gap-2.5 rounded-ctl px-3 py-2.5 text-start ' + (c.id === sel ? 'bg-gold/10 outline outline-1 outline-gold' : '')}>
                <Av name={c.name} />
                <span className="min-w-0 flex-1"><b>{c.name}</b><span className="num block text-[13px] text-muted">{subLine(stats[c.id])}{c.phone ? '' : ' ' + t('customers.70')}</span></span>
              </button>
            </li>
          ))}</ul>
          {!rows.length ? <p className="px-1 py-2 text-muted">{all.length ? t('customers.71') : t('customers.72')}</p> : null}
        </section>
        <div className={'min-w-0 flex-col gap-3 md:flex ' + (open ? 'flex' : 'hidden')}>
          {mode === 'add' && write ? <CuEditor key="new" onDone={done} onCancel={() => setMode('')} />
            : mode === 'edit' && picked && write ? <CuEditor key={'e' + picked.id} c={picked} onDone={done} onCancel={() => setMode('')} />
            : picked ? <CuProfile key={picked.id} c={picked} write={write} onEdit={() => setMode('edit')} onBack={() => setSel('')} onNote={setNote} />
            : <p className={CARD + ' text-muted'}>{t('customers.73')}</p>}
        </div>
      </div>
      </>}
    </AppShell>
  );
}
