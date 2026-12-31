// M3.7.2 (خطة M3.7، القرار 5): تبويب «الامتثال القانوني» في التقارير، بسلوك V.lg في public/mods4.js وفترة الشاشة الواحدة (القرار 2):
// ستة تبويبات فرعية، وكلها من الخادم وتحتاج اتصالاً كالقديمة:
// - سجل المبيعات (/invoices): الفواتير والقطع والدفع والإجمالي، وعدد الفواتير والإجمالي، و«تصدير Excel» بأسطر lgCsv حرفياً.
// - السجل الشهري والسنوي (INV.8b، /reports/register): شهر أو سنة بتوقيت بغداد لا فترة الشاشة، البيع والكسر والمرتجعات بوقت البيع ووقت
//   التسجيل، والمجاميع والصافي بعد المرتجعات، والطباعة والتصدير.
// - سجل المشتريات: الكسر من الزبائن (/invoices)، واستلامات الموردين في الفترة (/ops/overview بـ useOps، كما purch).
// - العمليات الكبيرة (/reports/large): الحد بالدينار وفوق الحد والزبون والهوية وحالة GoAML. وفوق الحد «بحسب حد الهوية الحالي» (مراجعة المنسّق
//   على #261: الخادم يحسبه بالحد اليوم، وقد يختلف عن حد يوم البيع).
// - GoAML: الصفوف نفسها، و«تصدير» ملف JSON من /goaml/export (ومعه goaml.mark exported للمالك كـ gaExport)، و«تسجيل» برقم المرجع
//   في حقل لا prompt (goaml.mark reported للمالك وحده).
// - الأرشيف (/archive/list و/archive/get): الشهر والحجم والسلامة و«عرض»، و«عرض المزيد» بالمؤشّر، و«أرشفة الأشهر المغلقة الآن» للمالك.
// - POS (/pos/tx): «عرض آخر الإشعارات».
// وفي الطباعة رأس المتجر والفترة ووقت الطباعة ومن طبع وتوقيعا المدير والمحاسب، كـ lhead وsigs.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { enqueue, mine } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { dt, f, tm } from './format.ts';
import { g } from './items.ts';
import type { Invoice } from './Receipt.tsx';
import {
  archiveConfirm, bgMonth, bgWhen, CAP_NOTE, pickRegister, REG_CAP, regCsv, REG_KIND, regName, registerProblem, registerUrl, type RegKind, capped, complianceBadge, goamlConfirm, csvText, goamlPayload, goamlProblem, invoicesUrl, lgLines, LG_HEAD, csvName, rangeMs,
  withCapNote, type Large, type Period,
} from './reports.ts';
import { api, msg } from './session.ts';
import { changed, useStored } from './store-hook.ts';
import { spName, suppliersOf } from './suppliers.ts';
import { requestSync } from './useSync.ts';
import { useOps } from './Workshop.tsx';
import { useCur } from './currency.ts';
import { brName } from './branches.ts';
import { t } from '../i18n/ar-reports.ts';

const CARD = 'rounded-[14px] border border-line bg-card p-4';
const BTN = 'inline-flex min-h-[38px] items-center rounded-ctl border px-3.5 font-bold ';
const ON = BTN + 'border-gold bg-gold text-[#1c1912]', OFF = BTN + 'border-line bg-card text-ink';
const IN = 'min-h-[42px] rounded-ctl border border-line bg-bg px-3 text-ink';
const TAG = 'inline-flex whitespace-nowrap rounded-full border px-2.5 text-[12px] font-bold ';
const NET = t('compliance.1');
export const CURRENT = t('compliance.2');
type Sub = 'sales' | 'register' | 'purch' | 'large' | 'goaml' | 'archive' | 'pos';
const SUBS: [Sub, string][] = [['sales', t('compliance.3')], ['register', t('compliance.4')], ['purch', t('compliance.5')], ['large', t('compliance.6')], ['goaml', 'GoAML'], ['archive', t('compliance.7')], ['pos', 'POS']];
type Got<T> = { data: T | null; err: string; busy: boolean };

/** طلب واحد للخادم بمفتاحه، ولا يكتب جواب قديم فوق طلب أحدث. */
export function useGet<T>(path: string | null, pick: (b: Record<string, unknown>) => T, tick = 0): Got<T> {
  const [got, setGot] = useState<Got<T> & { key: string }>({ key: '', data: null, err: '', busy: false });
  const key = path ? path + '#' + tick : '', live = useRef(key);
  live.current = key;
  useEffect(() => {
    if (!path) return;
    setGot({ key, data: null, err: '', busy: true });
    api('GET', path)
      .then((r) => { if (live.current === key) setGot({ key, data: pick(r.body), err: '', busy: false }); })
      .catch((e: { net?: boolean }) => { if (live.current === key) setGot({ key, data: null, err: e && e.net ? NET : msg(e), busy: false }); });
  }, [key]);
  return got.key === key ? got : { data: null, err: '', busy: !!path };
}
export type LargeBody = { limit: number; rows: Large[] };
export const pickLarge = (b: Record<string, unknown>): LargeBody => ({ limit: Number(b.limit) || 0, rows: (Array.isArray(b.rows) ? b.rows : []) as Large[] });
const pickRows = <T,>(b: Record<string, unknown>): T[] => (Array.isArray(b.rows) ? b.rows : []) as T[];

function download(name: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
}

function Table({ head, rows, empty = t('compliance.8') }: { head: string[]; rows: ReactNode[][]; empty?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-0 text-[14px]">
        <thead><tr className="text-muted">{head.map((h, i) => <th key={i} scope="col" className="border-b border-line px-2.5 py-2 text-start font-bold">{h}</th>)}</tr></thead>
        <tbody>
          {!rows.length ? <tr><td colSpan={head.length} className="px-2.5 py-2 text-muted">{empty}</td></tr>
            : rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className="num border-b border-line px-2.5 py-2">{c}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

function Head({ title, p }: { title: string; p: Period | null }) {
  const s = useStored(), now = Date.now();
  return (
    <div className="flex flex-col gap-0.5">
      <h3 className="text-[16px] font-extrabold">{String((s.st as { name?: string } | undefined)?.name || '')} · {title}</h3>
      {p ? <p className="num text-[13px] text-muted">{t('compliance.9')} {p.from} {t('compliance.10')} {p.to}</p> : null}
      <p className="print-only num text-[13px]">{t('compliance.11')} {dt(now)} {tm(now)} {t('compliance.12')} {s.auth?.user.name}</p>
    </div>
  );
}
const Sigs = () => <div className="print-only mt-6 flex justify-between gap-4"><span>{t('compliance.13')}</span><span>{t('compliance.14')}</span><span>{t('compliance.15')}</span></div>;
const state = (g: { err: string; busy: boolean }) => (g.busy ? <Alert>{t('common.loading')}</Alert> : g.err ? <Alert tone="bad">{g.err}</Alert> : null);

function SalesLog({ p }: { p: Period }) {
  const CUR = useCur();
  const inv = useGet(invoicesUrl(p), pickRows<Invoice>), sl = (inv.data || []).filter((x) => x.type === 'sale'), cut = capped(inv.data || []);
  return state(inv) || (
    <>
      <Head title={t('compliance.3')} p={p} />
      {cut ? <Alert tone="warn">{CAP_NOTE}</Alert> : null}
      <Table head={[t('compliance.16'), t('compliance.17'), t('compliance.18'), t('compliance.19'), t('compliance.20'), t('compliance.21')]} rows={sl.map((x) => [x.no, dt(x.t) + ' ' + tm(x.t), x.by, x.lines.map((l) => l.item.name + ' ' + g(l.item.w) + t('compliance.22') + l.item.k).join('، '), x.pay === 'card' ? 'POS' : t('compliance.23'), f(x.total)])} />
      <div className="flex justify-between border-t border-line pt-2"><span>{t('compliance.24')}</span><span className="num">{sl.length}</span></div>
      <div className="flex justify-between font-extrabold"><span>{t('compliance.21')}</span><span className="num">{f(sl.reduce((a, x) => a + x.total, 0))} {CUR}</span></div>
      <Sigs />
      <div className="no-print flex gap-2">
        <Button onClick={() => print()}>{t('compliance.25')}</Button>
        <Button onClick={() => download(csvName(p, true), withCapNote(csvText(LG_HEAD, lgLines(inv.data || [])), cut), 'text/csv;charset=utf-8')}>{t('compliance.26')}</Button>
      </div>
    </>
  );
}

function Register() {
  const CUR = useCur();
  const s = useStored(), [kind, setKind] = useState<RegKind>('month'), [mo, setMo] = useState(bgMonth()), [yr, setYr] = useState(bgMonth().slice(0, 4));
  const v = kind === 'month' ? mo : yr, bad = registerProblem(kind, v), got = useGet(bad ? null : registerUrl(kind, v), pickRegister), d = got.data;
  const name = (id: string) => brName(s, id), title = kind === 'month' ? t('compliance.27') : t('compliance.28');
  const sum = (k: string, x: { n: number; total: number }) => <div className="flex justify-between gap-3"><span>{k} <span className="num text-[13px] text-muted">({x.n})</span></span><span className="num">{f(x.total)} {CUR}</span></div>;
  return (
    <>
      <div className="no-print flex flex-wrap items-end gap-2">
        <div role="group" aria-label={t('compliance.29')} className="flex gap-1.5">
          {([['month', t('compliance.30')], ['year', t('compliance.31')]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={kind === k ? ON : OFF}>{l}</button>)}
        </div>
        {kind === 'month'
          ? <label className="flex flex-col text-[13px]">{t('compliance.32')}<input id="rg_m" type="month" value={mo} onChange={(e) => setMo(e.target.value)} className={IN} /></label>
          : <label className="flex flex-col text-[13px]">{t('compliance.33')}<input id="rg_y" type="number" inputMode="numeric" value={yr} onChange={(e) => setYr(e.target.value)} className={IN + ' w-[120px]'} /></label>}
      </div>
      {bad ? <Alert tone="bad">{bad}</Alert> : state(got) || (d ? (
        <>
          <div className="flex flex-col gap-0.5">
            <h3 className="text-[16px] font-extrabold">{String((s.st as { name?: string } | undefined)?.name || '')} · {title}</h3>
            <p className="num text-[13px] text-muted">{d.period} {t('compliance.34')}</p>
            <p className="print-only num text-[13px]">{t('compliance.11')} {dt(Date.now())} {tm(Date.now())} {t('compliance.12')} {s.auth?.user.name}</p>
          </div>
          <p className="text-[13px] text-muted">{t('compliance.35')}</p>
          {d.capped ? <Alert tone="warn">{REG_CAP}</Alert> : null}
          <Table head={[t('compliance.36'), t('compliance.37'), t('compliance.38'), t('compliance.39'), t('compliance.18'), t('compliance.19'), t('compliance.20'), t('compliance.40')]} empty={t('compliance.41')}
            rows={d.rows.map((x) => [x.no, REG_KIND[x.kind] + (x.invoice_no ? ' ' + t('compliance.42') + ' ' + x.invoice_no : ''), bgWhen(x.t), bgWhen(x.recorded_at), x.by,
              x.lines.map((l) => l.name + ' ' + g(l.w) + t('compliance.22') + l.k).join('، '), x.pay === 'card' ? 'POS' : t('compliance.23'), f(x.total)])} />
          <section aria-label={t('compliance.43')} className="flex flex-col gap-1 border-t border-line pt-2">
            {sum(t('compliance.44'), d.totals.sales)}
            {sum(t('compliance.45'), d.totals.scrap)}
            {sum(t('compliance.46'), d.totals.returns)}
            <div className="flex justify-between gap-3 font-extrabold"><span>{t('compliance.47')}</span><span className="num">{f(d.totals.net)} {CUR}</span></div>
          </section>
          <Sigs />
          <div className="no-print flex gap-2">
            <Button onClick={() => print()}>{t('compliance.25')}</Button>
            <Button onClick={() => download(regName(d.period), regCsv(d.rows, name, d.capped), 'text/csv;charset=utf-8')}>{t('compliance.26')}</Button>
          </div>
        </>
      ) : null)}
    </>
  );
}

function Purchases({ p }: { p: Period }) {
  const s = useStored(), inv = useGet(invoicesUrl(p), pickRows<Invoice>), ops = useOps(), v = suppliersOf(s), r = rangeMs(p);
  const sc = (inv.data || []).filter((x) => x.type === 'scrap'), pr = v.receipts.filter((x) => x.t >= r.from && x.t < r.to);
  return state(inv) || (
    <>
      <Head title={t('compliance.5')} p={p} />
      {capped(inv.data || []) ? <Alert tone="warn">{CAP_NOTE}</Alert> : null}
      <h4 className="font-extrabold">{t('compliance.48')}</h4>
      <Table head={[t('compliance.16'), t('compliance.17'), t('compliance.49'), t('compliance.50'), t('compliance.51'), t('compliance.52')]} rows={sc.map((x) => [x.no, dt(x.t) + ' ' + tm(x.t), x.lines.map((l) => t('compliance.53') + l.item.k).join('، '), g(x.lines.reduce((a, l) => a + l.item.w, 0)) + ' ' + t('compliance.54'), f(x.total), x.customer ? x.customer.name : '—'])} />
      <h4 className="font-extrabold">{t('compliance.55')}</h4>
      {ops.loading ? <p className="text-[13px] text-muted">{t('compliance.56')}</p> : null}
      <Table head={[t('compliance.17'), t('compliance.57'), t('compliance.58'), t('compliance.50'), t('compliance.59')]} rows={pr.map((x) => { const po = v.pos.find((o) => o.id === x.po_id); return [dt(x.t), po?.no || '', spName(v, po?.supplier_id || ''), g(x.w_total) + ' ' + t('compliance.54'), f(x.value_iqd)]; })} />
      <Sigs />
      <div className="no-print"><Button onClick={() => print()}>{t('compliance.25')}</Button></div>
    </>
  );
}

function LargeOps({ p, goaml, large, reload }: { p: Period; goaml: boolean; large: Got<LargeBody>; reload: () => void }) {
  const CUR = useCur();
  const s = useStored(), owner = s.auth?.user.role === 'owner', st = (s.st || {}) as { aml_usd?: number };
  const [refs, setRefs] = useState<Record<string, string>>({}), [errs, setErrs] = useState<Record<string, string>>({}), [note, setNote] = useState('');
  const queued = new Map(mine(s).filter((o) => o.type === 'goaml.mark').map((o) => [String((o.payload as { invoice_no?: string }).invoice_no), o]));
  const mark = (no: string, ref?: string) => {
    enqueue(localStorage, 'goaml.mark', goamlPayload(no, ref), undefined, no); changed(); requestSync(); setTimeout(reload, 1500);
  };
  const exp = async (no: string) => {
    try {
      const r = await api('GET', '/goaml/export?no=' + encodeURIComponent(no));
      download('goaml-' + no + '.json', JSON.stringify(r.body, null, 2), 'application/json');
      if (owner) mark(no);
      setNote(t('compliance.60') + ' ' + no);
    } catch (e) { setNote((e as { net?: boolean }).net ? NET : msg(e)); }
  };
  const reg = (no: string) => {
    const ref = refs[no] || '', e = goamlProblem(ref);
    setErrs({ ...errs, [no]: e || '' });
    if (!e && !confirm(goamlConfirm(no, ref))) return;
    if (!e) { mark(no, ref); setRefs({ ...refs, [no]: '' }); setNote(t('compliance.61') + ' ' + no); }
  };
  const L = large.data, rows = L ? L.rows : [];
  return state(large) || (
    <>
      <Head title={goaml ? t('compliance.62') : t('compliance.63')} p={p} />
      {L ? <p className="text-[13px] text-muted">{t('compliance.64')} <span className="num">{f(L.limit)} {CUR} ({f(Number(st.aml_usd) || 0)}$)</span>{t('compliance.65')} {CURRENT}{t('compliance.66')}</p> : null}
      {capped(rows) ? <Alert tone="warn">{t('compliance.67')}</Alert> : null}
      {note ? <Alert tone="ok">{note}</Alert> : null}
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-[14px]">
          <thead><tr className="text-muted">{[t('compliance.16'), t('compliance.17'), t('compliance.37'), t('compliance.40'), t('compliance.52'), t('compliance.68'), t('compliance.69'), 'GoAML', ...(goaml ? [''] : [])].map((h, i) => <th key={i} scope="col" className="border-b border-line px-2.5 py-2 text-start font-bold">{h}</th>)}</tr></thead>
          <tbody>
            {!rows.length ? <tr><td colSpan={goaml ? 9 : 8} className="px-2.5 py-2 text-muted">{t('compliance.70')}</td></tr> : rows.map((r) => {
              const q = queued.get(r.no);
              return (
                <tr key={r.no} data-no={r.no}>
                  {[r.no, dt(r.t), r.type === 'sale' ? t('compliance.71') : t('compliance.72'), f(r.total), r.customer?.name || '—', r.customer?.id_no || '—'].map((c, j) => <td key={j} className="num border-b border-line px-2.5 py-2">{c}</td>)}
                  <td className="border-b border-line px-2.5 py-2">{r.over ? <span className={TAG + 'border-bad text-bad'}>{t('compliance.73')}</span> : '—'}</td>
                  <td className="border-b border-line px-2.5 py-2">{q ? <span className={TAG + 'border-warn text-warn'}>{t('compliance.74')}</span> : r.goaml ? <span className={TAG + 'border-line text-muted'}>{r.goaml.status === 'reported' ? t('compliance.75') + ' ' + (r.goaml.ref || '') : t('compliance.76')}</span> : '—'}</td>
                  {goaml ? (
                    <td className="border-b border-line px-2.5 py-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button write onClick={() => void exp(r.no)}>{t('compliance.77')}</Button>
                        {owner ? <>
                          <input aria-label={t('compliance.78') + ' ' + r.no} placeholder={t('compliance.79')} value={refs[r.no] || ''} onChange={(e) => { setRefs({ ...refs, [r.no]: e.target.value }); setErrs({ ...errs, [r.no]: '' }); }} className={IN + ' w-[140px]'} />
                          <Button write onClick={() => reg(r.no)}>{t('compliance.80')}</Button>
                        </> : null}
                      </div>
                      {errs[r.no] ? <p role="alert" className="text-[13px] text-bad">{errs[r.no]}</p> : null}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {goaml ? <Alert>{t('compliance.81')}</Alert> : null}
      <Sigs />
      <div className="no-print"><Button onClick={() => print()}>{t('compliance.25')}</Button></div>
    </>
  );
}

type Arch = { month: string; bytes: number; intact: boolean };
function Archive() {
  const s = useStored(), owner = s.auth?.user.role === 'owner';
  const [rows, setRows] = useState<Arch[] | null>(null), [next, setNext] = useState<string | null>(null), [err, setErr] = useState(''), [note, setNote] = useState('');
  const [view, setView] = useState<{ m: string; intact: boolean; inv: number; au: number; pr: number; total: number } | null>(null);
  const read = async () => {
    try { const r = await api('GET', '/archive/list'); setRows(pickRows<Arch>(r.body)); setNext(r.next); setErr(''); } catch (e) { setErr((e as { net?: boolean }).net ? NET : msg(e)); }
  };
  useEffect(() => { void read(); }, []);
  const more = async () => {
    if (!next) return;
    try { const r = await api('GET', '/archive/list?after=' + encodeURIComponent(next)); setRows([...pickRows<Arch>(r.body), ...(rows || [])]); setNext(r.next); } catch (e) { setNote((e as { net?: boolean }).net ? NET : msg(e)); }
  };
  const open = async (m: string) => {
    try {
      const r = await api('GET', '/archive/get?m=' + m), d = (r.body.data || {}) as { invoices?: { total: number }[]; audit?: unknown[]; prices?: unknown[] }, inv = d.invoices || [];
      setView({ m, intact: !!r.body.intact, inv: inv.length, au: (d.audit || []).length, pr: (d.prices || []).length, total: inv.reduce((a, x) => a + x.total, 0) });
    } catch (e) { setNote((e as { net?: boolean }).net ? NET : msg(e)); }
  };
  const run = async () => {
    if (!confirm(archiveConfirm())) return;
    try { const r = await api('POST', '/archive/run', {}); setNote(t('compliance.82') + ' ' + Number(r.body.created) + ' ' + t('compliance.83')); void read(); } catch (e) { setNote((e as { net?: boolean }).net ? NET : msg(e)); }
  };
  if (err) return <Alert tone="bad">{err}</Alert>;
  if (!rows) return <Alert>{t('common.loading')}</Alert>;
  return (
    <>
      <h3 className="text-[16px] font-extrabold">{t('compliance.84')}</h3>
      <p className="text-[13px] text-muted">{t('compliance.85')}</p>
      {note ? <Alert>{note}</Alert> : null}
      <Table head={[t('compliance.32'), t('compliance.86'), t('compliance.87'), '']} empty={t('compliance.88')} rows={rows.map((a) => [a.month, f(a.bytes / 1024) + ' KB',
        a.intact ? <span className={TAG + 'border-ok text-ok'}>{t('compliance.89')}</span> : <span className={TAG + 'border-bad text-bad'}>{t('compliance.90')}</span>,
        <Button key="v" onClick={() => void open(a.month)}>{t('compliance.91')}</Button>])} />
      {next ? <Button onClick={() => void more()}>{t('compliance.92')}</Button> : null}
      {view ? (
        <section aria-labelledby="ar_vt" className="flex flex-col gap-1 rounded-ctl border border-gold p-3">
          <h4 id="ar_vt" className="font-extrabold">{t('compliance.93')} {view.m}</h4>
          <Alert tone={view.intact ? 'ok' : 'bad'}>{view.intact ? t('compliance.94') : t('compliance.95')}</Alert>
          {([[t('compliance.96'), view.inv], [t('compliance.97'), view.au], [t('compliance.98'), view.pr]] as const).map(([k, n]) => <div key={k} className="flex justify-between"><span>{k}</span><span className="num">{n}</span></div>)}
          <div className="flex justify-between font-extrabold"><span>{t('compliance.99')}</span><span className="num">{f(view.total)}</span></div>
          <Button onClick={() => setView(null)}>{t('common.close')}</Button>
        </section>
      ) : null}
      {owner ? <Button write tone="primary" onClick={() => void run()}>{t('compliance.100')}</Button> : null}
      <p className="text-[13px] text-muted">{t('compliance.101')}</p>
    </>
  );
}

type Pos = { t: number; tx_id: string; amount: number; used_by: string | null };
function PosLog() {
  const [rows, setRows] = useState<Pos[] | null>(null), [err, setErr] = useState('');
  const read = async () => { try { setRows(pickRows<Pos>((await api('GET', '/pos/tx')).body)); setErr(''); } catch (e) { setErr((e as { net?: boolean }).net ? NET : msg(e)); } };
  return (
    <>
      <h3 className="text-[16px] font-extrabold">{t('compliance.102')}</h3>
      <p className="text-[13px] text-muted">{t('compliance.103')} <b dir="ltr">{location.origin}/pos/webhook</b> {t('compliance.104')}</p>
      {err ? <Alert tone="bad">{err}</Alert> : null}
      {rows ? <Table head={[t('compliance.17'), t('compliance.105'), t('compliance.40'), t('compliance.106')]} empty={t('compliance.107')} rows={rows.map((x) => [dt(x.t) + ' ' + tm(x.t), x.tx_id, f(x.amount), x.used_by || '—'])} />
        : <Button onClick={() => void read()}>{t('compliance.108')}</Button>}
    </>
  );
}

export function Compliance({ p, large, reload }: { p: Period; large: Got<LargeBody>; reload: () => void }) {
  const [sub, setSub] = useState<Sub>('sales');
  const badge = large.data ? complianceBadge(large.data.rows) : 0;
  return (
    <section aria-label={t('compliance.109')} className={CARD + ' flex flex-col gap-3'}>
      <div role="group" aria-label={t('compliance.110')} className="no-print flex flex-wrap gap-1.5">
        {SUBS.map(([k, l]) => <button key={k} type="button" aria-pressed={sub === k} onClick={() => setSub(k)} className={sub === k ? ON : OFF}>{l}{(k === 'large' || k === 'goaml') && badge ? <span className="ms-1.5 rounded-full bg-warn px-2 text-[12px] text-bg">{badge}</span> : null}</button>)}
      </div>
      {['archive', 'pos', 'register'].includes(sub) ? null : <p className="no-print text-[13px] text-muted">{t('compliance.111')}</p>}
      {sub === 'sales' ? <SalesLog p={p} /> : sub === 'register' ? <Register /> : sub === 'purch' ? <Purchases p={p} /> : sub === 'large' || sub === 'goaml' ? <LargeOps p={p} goaml={sub === 'goaml'} large={large} reload={reload} /> : sub === 'archive' ? <Archive /> : <PosLog />}
    </section>
  );
}
