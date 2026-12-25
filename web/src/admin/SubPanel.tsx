// M3.8.2: تفاصيل المشترك كـ openSub في public/admin.html، في نافذة بعناصر التصاميم: الحالة والباقة والأيام المتبقية وعدّادات الاستخدام
// وحدها (لا أرقام مالية ولا بيانات زبائن)، والاشتراك، ثم الإجراءات بأدوار القديمة (والخادم الحكم):
//  - التمديد (المالك والدعم، والدعم حتى 30 يوماً): أيام أو حتى تاريخ، والسبب إلزامي، بـ extendBody؛
//  - إجراءات المالك: مدة التجربة (للتجربة وحدها) وتغيير الباقة (الباقات المفعّلة) والإيقاف وإعادة التفعيل بتأكيد، والسبب إلزامي؛
//  - الملاحظات والوسوم (المالك والدعم)؛
//  - والخط الزمني.
// وبعد كل إجراء رسالته، وتُقرأ التفاصيل والجدول من جديد.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { can, PL, type Admin } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { extendBody, metaBody, trialBody, type Built } from './bodies.ts';
import { dd, dt } from './subs.ts';
import { StatusTag, useLoad } from './parts.tsx';

type Detail = {
  store: { name: string; created_at: number; governorate: string; tags: string[]; notes: string };
  subscription: { kind: string; period?: string; trial_ends_at?: number; period_end?: number; grace_ends_at?: number; cancel_at_period_end?: boolean; suspended?: boolean; plan_id?: string };
  entitlement: { status: string; plan?: { name: string } | null; days_left: number | null };
  usage: { branches: number; users: number; invoices_30d: number; items: number; last_activity: number | null };
  contact: { owner_email?: string; manager_wa?: string };
  events: { type: string; t: number; actor: string; reason?: string }[];
};
type Plan = { id: string; name: string; active: boolean; internal?: boolean };

const Stat = ({ v, k }: { v: React.ReactNode; k: string }) => (
  <div className="rounded-[14px] border border-line bg-bg px-3 py-2.5"><b className="num block text-[18px]">{v}</b><span className="text-[13px] text-muted">{k}</span></div>
);
const Box = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-2.5 rounded-[14px] border border-line p-3.5"><h3 className="font-extrabold">{title}</h3>{children}</section>
);

export function SubPanel({ id, admin, onClose, onChanged }: { id: string; admin: Admin; onClose: () => void; onChanged: () => void }) {
  const { data: d, error, reload } = useLoad(async () => (await adminApi.call('GET', '/subscribers/' + encodeURIComponent(id))).body as unknown as Detail, [id]);
  const { data: plans } = useLoad(async () => ((await adminApi.all('/plans', ['plans'])).plans as Plan[]) || [], []);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null), [busy, setBusy] = useState(false);
  const [days, setDays] = useState(''), [until, setUntil] = useState(''), [xr, setXr] = useState('');
  const [td, setTd] = useState(''), [pp, setPp] = useState(''), [or, setOr] = useState('');
  const [gov, setGov] = useState(''), [tags, setTags] = useState(''), [notes, setNotes] = useState('');
  const seeded = useRef(false), close = useRef<HTMLButtonElement>(null);
  useEffect(() => { close.current?.focus(); }, []);
  useEffect(() => {
    if (!d || seeded.current) return;
    seeded.current = true;
    setGov(d.store.governorate || ''); setTags(d.store.tags.join('، ')); setNotes(d.store.notes || ''); setPp(d.subscription.plan_id || '');
  }, [d]);
  useLayoutEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  const act = async (path: string, body: unknown, done: string) => {
    setBusy(true); setMsg(null);
    try { await adminApi.call('POST', '/subscribers/' + encodeURIComponent(id) + path, body); setMsg({ tone: 'ok', text: done }); reload(); onChanged(); }
    catch (x) { setMsg({ tone: 'bad', text: x instanceof Error ? x.message : 'خطأ' }); }
    setBusy(false);
  };
  const built = <T,>(b: Built<T>, run: (body: T) => void) => { if (b.error !== undefined) setMsg({ tone: 'bad', text: b.error }); else run(b.body as T); };
  const reasonOr = (run: () => void) => { if (!or.trim()) setMsg({ tone: 'bad', text: 'السبب إلزامي' }); else run(); };
  const s = d?.subscription, en = d?.entitlement;
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="sp_t" className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/50 px-2.5 py-6">
      <div className="flex w-full max-w-[860px] flex-col gap-3 rounded-[16px] border border-line bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 id="sp_t" className="text-[20px] font-extrabold">{d ? d.store.name : 'تفاصيل المشترك'}</h2>
          <Button ref={close} onClick={onClose}>إغلاق</Button>
        </div>
        {error ? <Alert tone="bad">{error}</Alert> : null}
        {!d && !error ? <p>جارٍ التحميل…</p> : null}
        {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
        {d && s && en ? (
          <>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-6">
              <div className="rounded-[14px] border border-line bg-bg px-3 py-2.5"><StatusTag status={en.status} /><span className="block text-[13px] text-muted">{en.plan ? en.plan.name : ''}</span></div>
              <Stat v={en.days_left == null ? '∞' : en.days_left} k="يوم متبقٍ" />
              <Stat v={d.usage.branches} k="فروع" /><Stat v={d.usage.users} k="مستخدمون" /><Stat v={d.usage.invoices_30d} k="فواتير 30 يوماً" /><Stat v={d.usage.items} k="قطع" />
            </div>
            <p className="text-[13px] text-muted">يُعرض هنا عدّادات الاستخدام فقط — لا أرقام مالية ولا بيانات زبائن. تسجيل: <span className="num">{dd(d.store.created_at)}</span> · آخر نشاط: <span className="num">{dt(d.usage.last_activity)}</span> · البريد: {d.contact.owner_email || '—'} · واتساب المدير: <span dir="ltr">{d.contact.manager_wa || '—'}</span></p>
            <p className="text-[13px] text-muted">
              النوع: {s.kind}{s.period ? ' · ' + (PL[s.period] || s.period) : ''} · {s.kind === 'trial' ? <>تنتهي التجربة: <span className="num">{dt(s.trial_ends_at)}</span></> : <>نهاية الفترة: <span className="num">{dt(s.period_end)}</span> · نهاية السماح: <span className="num">{dt(s.grace_ends_at)}</span></>}
              {s.cancel_at_period_end ? <> · <b className="text-warn">إلغاء مجدول</b></> : null}{s.suspended ? <> · <b className="text-bad">موقوف</b></> : null}
            </p>
            {can(admin, 'owner', 'support') ? (
              <Box title="تمديد">
                <div className="grid gap-2.5 md:grid-cols-4">
                  <Field id="xd" label="أيام" inputMode="numeric" placeholder="مثال: 7" value={days} onChange={(e) => setDays(e.target.value)} />
                  <Field id="xu" label="أو حتى تاريخ" type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
                  <div className="md:col-span-2"><Field id="xr" label="السبب (إلزامي)" value={xr} onChange={(e) => setXr(e.target.value)} /></div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button tone="primary" disabled={busy} onClick={() => built(extendBody(days, until, xr), (b) => act('/extend', b, 'تم التمديد'))}>تمديد</Button>
                  {admin.role === 'support' ? <span className="text-[13px] text-muted">(الدعم: حتى 30 يوماً)</span> : null}
                </div>
              </Box>
            ) : null}
            {can(admin, 'owner') ? (
              <Box title="إجراءات المالك">
                <div className="grid gap-2.5 md:grid-cols-4">
                  <Field id="td" label="مدة التجربة لهذا المحل (أيام)" inputMode="numeric" disabled={s.kind !== 'trial'} value={td} onChange={(e) => setTd(e.target.value)} />
                  <label className="flex flex-col gap-1 text-[13px] text-muted">الباقة
                    <select id="pp" className="min-h-[46px] rounded-ctl border border-line bg-bg px-3 text-ink" value={pp} onChange={(e) => setPp(e.target.value)}>
                      {(plans || []).filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name}{p.internal ? ' (داخلية)' : ''}</option>)}
                    </select>
                  </label>
                  <div className="md:col-span-2"><Field id="or" label="السبب (إلزامي)" value={or} onChange={(e) => setOr(e.target.value)} /></div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busy || s.kind !== 'trial'} onClick={() => reasonOr(() => built(trialBody(td, or), (b) => act('/trial', b, 'تم حفظ مدة التجربة')))}>حفظ مدة التجربة</Button>
                  <Button disabled={busy || !pp} onClick={() => reasonOr(() => act('/plan', { plan_id: pp, reason: or }, 'تم تغيير الباقة'))}>تغيير الباقة</Button>
                  <Button tone="danger" disabled={busy} onClick={() => reasonOr(() => {
                    const on = !s.suspended;
                    if (!confirm(on ? 'إيقاف اشتراك هذا المحل؟ سيتحول إلى قراءة فقط.' : 'إعادة تفعيل الاشتراك؟')) return;
                    act('/suspend', { on, reason: or }, on ? 'تم الإيقاف' : 'أُعيد التفعيل');
                  })}>{s.suspended ? 'إعادة التفعيل' : 'إيقاف الاشتراك'}</Button>
                </div>
              </Box>
            ) : null}
            {can(admin, 'owner', 'support') ? (
              <Box title="ملاحظات ووسوم">
                <div className="grid gap-2.5 md:grid-cols-2">
                  <Field id="mg" label="المحافظة" value={gov} onChange={(e) => setGov(e.target.value)} />
                  <Field id="mt" label="وسوم (مفصولة بفاصلة)" value={tags} onChange={(e) => setTags(e.target.value)} />
                </div>
                <label htmlFor="mn" className="text-[13px] text-muted">ملاحظات</label>
                <textarea id="mn" className="min-h-[90px] rounded-ctl border border-line bg-bg p-3 text-ink" value={notes} onChange={(e) => setNotes(e.target.value)} />
                <div><Button disabled={busy} onClick={() => act('/meta', metaBody(gov, tags, notes), 'تم الحفظ')}>حفظ</Button></div>
              </Box>
            ) : null}
            <Box title="الخط الزمني">
              <ul className="flex flex-col gap-1.5 border-s-2 border-line ps-3">
                {d.events.length ? d.events.map((e, i) => (
                  <li key={i}><b>{e.type}</b> <span className="text-[13px] text-muted"><span className="num">{dt(e.t)}</span> · {e.actor}{e.reason ? ' · ' + e.reason : ''}</span></li>
                )) : <li className="text-[13px] text-muted">لا أحداث</li>}
              </ul>
            </Box>
          </>
        ) : null}
      </div>
    </div>
  );
}
