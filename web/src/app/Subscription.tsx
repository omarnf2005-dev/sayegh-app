// P3-U.3 (docs/migration-plan.md «P3-U: PR plan»): صفحة الاشتراك /subscription لمالك المتجر وحده (د4)، وغيره بلا طلب. الحالة وحدثها
// التالي بتوقيت بغداد، والاستخدام، والباقات بمددها الثلاث وأسعار الخادم ومخالفاتها (المخالفة لا تُختار)، والترقية بمبلغها من
// /payments/quote، والجدولة للدفع التالي (د3) وإلغاؤها، والسجل بالصفحات، والمستندات نصاً لا HTML، والتصدير بتنبيه د5 قبل التنزيل.
// والإجراءات من capabilities() في الجواب وحدها، والممنوع معطّل برسالة الخادم، فلا تختلف الشاشة عن الخادم. ومنذ P3-U.4 الاشتراك والتجديد
// والترقية تفتح الدفع (SubPay.tsx)، والطلبات والإيصالات والاسترداد، ومعالج الإلغاء والتراجع (SubCancel.tsx).
import { useEffect, useState } from 'react';
import { load } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { api, msg } from './session.ts';
import { useStored } from './store-hook.ts';
import { bgdt } from './subbar.ts';
import { Orders, Pay, type PayReq } from './SubPay.tsx';
import { Cancel } from './SubCancel.tsx';
import {
  BY, DOCS, EXPORT_NOTICE, FEATURE, IQD, PERIOD, PERIODS, STATUS, eventLabel, limit, nextEvent, violations,
  type Ev, type Plan, type View,
} from './subscription.ts';

const BOX = 'flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4';
const TAG = 'rounded-full border border-line px-2 text-[12px]';
type Note = { bad: boolean; text: string } | null;

function History() {
  const [rows, setRows] = useState<Ev[] | null>(null), [next, setNext] = useState<string | null>(null), [err, setErr] = useState('');
  async function read(after?: string) {
    try {
      const r = await api('GET', '/subscription/history' + (after ? '?after=' + encodeURIComponent(after) : ''));
      const ev = (Array.isArray(r.body.events) ? r.body.events : []) as Ev[];
      setRows((x) => (after && x ? x.concat(ev) : ev)); setNext(r.next); setErr('');
    } catch (e) { setErr(msg(e)); }
  }
  useEffect(() => { void read(); }, []);
  return (
    <section id="sb_hist" aria-labelledby="sb_hist_t" className={BOX}>
      <h2 id="sb_hist_t" className="text-title font-bold">سجل الاشتراك</h2>
      {err ? <p className="text-muted">{err}</p> : rows === null ? <p className="text-muted">جارٍ التحميل…</p> : !rows.length ? <p className="text-muted">لا أحداث بعد.</p> : (
        <div className="overflow-x-auto"><table className="w-full text-[14px]">
          <thead><tr className="text-muted"><th scope="col" className="p-2 text-start">الوقت</th><th scope="col" className="p-2 text-start">الحدث</th><th scope="col" className="p-2 text-start">من</th><th scope="col" className="p-2 text-start">السبب</th></tr></thead>
          <tbody>{rows.map((e, i) => <tr key={i} className="border-t border-line"><td className="num p-2">{bgdt(e.t)}</td><td className="p-2">{eventLabel(e.type)}</td><td className="p-2">{BY[e.by] ?? e.by}</td><td className="p-2">{e.reason || ''}</td></tr>)}</tbody>
        </table></div>
      )}
      {next ? <Button type="button" className="self-start" onClick={() => void read(next)}>عرض المزيد</Button> : null}
    </section>
  );
}

type Doc = { title: string; version: number; published_at: number | null; text: string };
function Docs() {
  const [kind, setKind] = useState(''), [doc, setDoc] = useState<Doc | null>(null), [err, setErr] = useState('');
  async function open(k: string) {
    setKind(k); setDoc(null); setErr('');
    try { setDoc((await api('GET', '/legal/current?kind=' + k)).body as unknown as Doc); } catch (e) { setErr(msg(e)); }
  }
  return (
    <section id="sb_docs" aria-labelledby="sb_docs_t" className={BOX}>
      <h2 id="sb_docs_t" className="text-title font-bold">المستندات</h2>
      <div className="flex flex-wrap gap-2">{DOCS.map(([k, l]) => <Button key={k} type="button" aria-pressed={kind === k} onClick={() => void open(k)}>{l}</Button>)}</div>
      {err ? <p className="text-muted">{err}</p> : null}
      {doc ? (
        <article aria-labelledby="sb_doc_t" className="flex flex-col gap-1 rounded-ctl border border-line p-3">
          <h3 id="sb_doc_t" className="font-bold">{doc.title}</h3>
          <p className="text-[13px] text-muted">الإصدار {doc.version}{doc.published_at ? ' · نُشر ' + bgdt(doc.published_at) : ''}</p>
          <div id="sb_doc_text" className="whitespace-pre-wrap">{doc.text}</div>
        </article>
      ) : null}
    </section>
  );
}

function Export() {
  const [busy, setBusy] = useState(false), [note, setNote] = useState<Note>(null);
  async function go() {
    setBusy(true); setNote(null);
    try {
      const t = load(localStorage).auth?.token ?? '', r = await fetch('/export/data', { headers: { authorization: 'Bearer ' + t } });
      if (!r.ok) { let m = 'تعذّر التصدير'; try { const j = await r.json() as { message?: string }; if (j.message) m = j.message; } catch { /* بلا جسم */ } setNote({ bad: true, text: m }); return; }
      const name = (/filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '') || [])[1] || 'dhahab-export.json';
      const url = URL.createObjectURL(await r.blob()), a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNote({ bad: false, text: 'نُزّل الملف ' + name + '.' });
    } catch { setNote({ bad: true, text: 'لا اتصال بالخادم: التصدير يحتاج الاتصال' }); } finally { setBusy(false); }
  }
  return (
    <section id="sb_export" aria-labelledby="sb_export_t" className={BOX}>
      <h2 id="sb_export_t" className="text-title font-bold">تصدير بيانات المتجر</h2>
      <p className="text-muted">نسخة كاملة من بيانات المتجر ملفاً واحداً، متاحة في كل حالة اشتراك، مرة كل 10 دقائق.</p>
      <p id="sb_notice" role="note" className="rounded-ctl border border-warn/50 p-3 font-bold text-warn">{EXPORT_NOTICE}</p>
      {note ? <Alert tone={note.bad ? 'bad' : 'ok'}>{note.text}</Alert> : null}
      <Button type="button" className="self-start" disabled={busy} onClick={() => void go()}>تنزيل بيانات المتجر</Button>
    </section>
  );
}

function PlanCard({ p, per, v, busy, onUpgrade, onSchedule, onPay }: { p: Plan; per: string; v: View; busy: boolean; onUpgrade: (p: Plan) => void; onSchedule: (p: Plan) => void; onPay: (p: Plan) => void }) {
  const price = p.prices[per], caps = v.capabilities, feats = Object.keys(FEATURE).filter((f) => p.features[f]);
  const can = (k: string) => !!caps[k]?.ok && p.selectable && !p.current;
  return (
    <li className={'flex flex-col gap-2 rounded-ctl border p-3 ' + (p.current ? 'border-gold' : 'border-line')} aria-label={p.name}>
      <div className="flex flex-wrap items-center gap-2"><b className="text-title">{p.name}</b>{p.current ? <span className={TAG + ' border-gold text-gold-ink'}>باقتك الحالية</span> : null}</div>
      {p.description ? <p className="text-[13px] text-muted">{p.description}</p> : null}
      <p className="num font-bold">{price == null ? 'لا سعر لهذه المدة' : IQD(price) + ' · ' + PERIOD[per]}</p>
      <p className="text-[13px]">الفروع: {p.max_branches == null ? 'بلا حد' : p.max_branches} · المستخدمون: {p.max_users == null ? 'بلا حد' : p.max_users}</p>
      <p className="text-[13px] text-muted">{feats.length ? 'الميزات: ' + feats.map((f) => FEATURE[f]).join('، ') : 'بلا ميزات إضافية'}</p>
      {p.selectable ? null : <p className="text-[13px] text-bad">لا تتسع لاستخدامك الحالي: {violations(p)}</p>}
      {p.current ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy || !caps.pay?.ok || price == null || v.subscription.kind !== 'paid'} onClick={() => onPay(p)}>تجديد</Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {v.subscription.kind === 'paid' ? null : <Button type="button" tone="primary" disabled={busy || !caps.pay?.ok || !p.selectable || price == null} onClick={() => onPay(p)}>اشتراك</Button>}
          <Button type="button" disabled={busy || !can('upgrade')} onClick={() => onUpgrade(p)}>ترقية الآن</Button>
          <Button type="button" disabled={busy || !can('schedule') || price == null} onClick={() => onSchedule(p)}>جدولة للتجديد التالي</Button>
        </div>
      )}
    </li>
  );
}

export function Subscription() {
  const s = useStored(), owner = s.auth?.user.role === 'owner';
  const [v, setV] = useState<View | null>(null), [err, setErr] = useState(''), [per, setPer] = useState('month');
  const [busy, setBusy] = useState(false), [note, setNote] = useState<Note>(null), [rev, setRev] = useState(0), [pay, setPay] = useState<PayReq | null>(null);
  async function read() { try { setV((await api('GET', '/subscription')).body as unknown as View); setErr(''); } catch (e) { setErr(msg(e)); } }
  useEffect(() => { if (owner) void read(); }, [owner]);
  useEffect(() => { if (v?.subscription.period && PERIODS.includes(v.subscription.period as typeof PERIODS[number])) setPer(v.subscription.period); }, [v?.subscription.period]);

  async function run(fn: () => Promise<string>) {
    setBusy(true); setNote(null);
    try { setNote({ bad: false, text: await fn() }); setRev((n) => n + 1); } catch (e) { setNote({ bad: true, text: msg(e) }); } finally { setBusy(false); }
  }
  // P3-U.4: الترقية والاشتراك والتجديد تفتح الدفع بمبلغ الخادم (/payments/quote)، ولا يتغيّر شيء قبل اعتماد الدفع
  const upgrade = (p: Plan) => { setNote(null); setPay({ kind: 'upgrade', plan_id: p.id, plan: p.name, period: v?.subscription.period || per }); };
  const payFor = (p: Plan) => { setNote(null); setPay({ kind: v?.subscription.kind === 'paid' ? 'renew' : 'subscribe', plan_id: p.id, plan: p.name, period: per }); };
  const schedule = (p: Plan) => void run(async () => {
    setV((await api('POST', '/subscription/schedule', { plan_id: p.id, period: per })).body as unknown as View);
    return 'جُدولت ' + p.name + ' (' + PERIOD[per] + ') لتُطبَّق عند الدفع التالي.';
  });
  const unschedule = () => void run(async () => { setV((await api('POST', '/subscription/schedule/cancel')).body as unknown as View); return 'أُلغيت الجدولة.'; });

  const head = <><p><Link to="/settings">الإدارة</Link></p><h1 className="text-screen font-extrabold">الاشتراك</h1></>;
  if (!owner) return <AppShell section="admin">{head}<p className="text-muted">المالك وحده يدير اشتراك المتجر.</p></AppShell>;
  if (!v) return <AppShell section="admin">{head}<p className="text-muted">{err || 'جارٍ التحميل…'}</p></AppShell>;
  const sub = v.subscription, caps = v.capabilities, pend = sub.pending ? v.plans.find((p) => p.id === sub.pending!.plan_id) : null;
  const LBL = { pay: 'الدفع: ', upgrade: 'الترقية: ', schedule: 'الجدولة: ' } as const;
  const refused = (['pay', 'upgrade', 'schedule'] as const).filter((k) => caps[k] && !caps[k]!.ok).map((k) => LBL[k] + caps[k]!.message);
  return (
    <AppShell section="admin">
      {head}
      {note ? <Alert tone={note.bad ? 'bad' : 'ok'}>{note.text}</Alert> : null}
      <section id="sb_status" aria-labelledby="sb_status_t" className={BOX}>
        <h2 id="sb_status_t" className="flex flex-wrap items-center gap-2 text-title font-bold">{sub.plan ? sub.plan.name : 'بلا باقة'}<span className={TAG}>{STATUS[sub.status] ?? sub.status}</span>{sub.period ? <span className={TAG}>{PERIOD[sub.period] ?? sub.period}</span> : null}</h2>
        <p id="sb_next">{nextEvent(sub)}</p>
        <p className="text-[14px]">الفروع: {limit(v.usage.branches, sub.limits.max_branches)} · المستخدمون: {limit(v.usage.users, sub.limits.max_users)}</p>
        {sub.pending ? (
          <div className="flex flex-wrap items-center gap-2 rounded-ctl border border-line p-2">
            <span id="sb_pending">مجدولة للدفع التالي: {pend ? pend.name : 'باقة'} ({PERIOD[sub.pending.period] ?? sub.pending.period})</span>
            <Button type="button" disabled={busy || !caps.cancel_schedule?.ok} onClick={unschedule}>إلغاء الجدولة</Button>
          </div>
        ) : null}
      </section>
      <section id="sb_plans" aria-labelledby="sb_plans_t" className={BOX}>
        <h2 id="sb_plans_t" className="text-title font-bold">الباقات</h2>
        <div role="group" aria-label="المدة" className="flex flex-wrap gap-2">{PERIODS.map((k) => <Button key={k} type="button" aria-pressed={per === k} tone={per === k ? 'primary' : 'plain'} onClick={() => setPer(k)}>{PERIOD[k]}</Button>)}</div>
        <ul className="grid gap-3 md:grid-cols-2">{v.plans.map((p) => <PlanCard key={p.id} p={p} per={per} v={v} busy={busy} onUpgrade={upgrade} onSchedule={schedule} onPay={payFor} />)}</ul>
        {refused.length ? <ul id="sb_refused" className="text-[13px] text-muted">{refused.map((t) => <li key={t}>{t}</li>)}</ul> : null}
      </section>
      {pay ? <Pay key={pay.kind + pay.plan_id + pay.period} req={pay} onClose={() => setPay(null)} onChanged={() => { setRev((n) => n + 1); void read(); }} /> : null}
      <Orders rev={rev} onChanged={() => { setRev((n) => n + 1); void read(); }} />
      <Cancel v={v} storeName={String((s.st as { name?: string } | undefined)?.name || '')} onView={(x) => { setV(x); setRev((n) => n + 1); }} />
      <History key={rev} />
      <Docs />
      <Export />
    </AppShell>
  );
}
