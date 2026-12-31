// P4-U.3 (docs/migration-plan.md «P4-U: PR plan»): قسم «رسائل المنصة» في اللوحة. القائمة بحالتها ومصدرها ومدتها بتوقيت بغداد وإحصائها
// (المستهدف الآن والمسلَّم والمقروء والمغلق) و«عرض المزيد» بالمؤشّر، للأدوار الثلاثة. وللمالك وحده: النموذج (العنوان والنص والنوع
// والاستهداف والمدة وقابلية الإغلاق)، والعدّ الحي من target-count، والمعاينة بـ MessageView نفسه الذي يراه المتجر، و«حفظ مسودة»
// و«نشر» بتأكيد، وتعديل المسودة، و«نسخ»، و«إلغاء» بسبب. والفحص قبل الطلب برسائل الخادم، والخادم الحكم. والنص يبقى كما نُشر.
import { useEffect, useRef, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { MessageView } from '../msg/MessageView.tsx';
import { KINDS, KIND_LABEL } from '../msg/kinds.ts';
import { can, SL, type Admin } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { Tag } from './parts.tsx';
import { MODE, SOURCE, STATES, STATUS, bgdt, bodyOf, emptyForm, formOf, inBanner, previewCkbOf, previewOf, targetOf, targetText, type AdminMsg, type Form, type Mode } from './messages.ts';
import { t } from '../i18n/ar-admin.ts';

type Note = { tone: 'ok' | 'bad'; text: string } | null;
type Plan = { code: string; name: string };
const BOX = 'flex flex-col gap-3 rounded-[16px] border border-line bg-card p-4';
const TONE: Record<string, string> = { draft: 'trial', scheduled: 'cancelled_pending', active: 'active', expired: 'expired', cancelled: 'suspended' };
const err = (e: unknown) => (e instanceof Error ? e.message : t('common.error'));

function Count({ f }: { f: Form }) {
  const [n, setN] = useState<{ matched: number; stores: number } | null>(null), [e, setE] = useState('');
  const key = JSON.stringify([f.mode, f.plans, f.states, f.stores]);
  useEffect(() => {
    const tv = targetOf(f);
    if ('error' in tv) { setN(null); setE(tv.error); return; }
    setE('');
    const h = setTimeout(async () => {
      try { setN((await adminApi.call('POST', '/messages/target-count', { target: tv.target })).body as { matched: number; stores: number }); } catch (x) { setE(err(x)); }
    }, 300);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return <p id="mg_count" aria-live="polite" className={'text-[14px] ' + (e ? 'text-warn' : 'text-ink')}>{e || (n ? t('adm_messages.1') + ' ' + n.matched + ' ' + t('adm_messages.2') + ' ' + n.stores + ' ' + t('adm_messages.3') : t('adm_messages.4'))}</p>;
}

function Compose({ plans, start, editing, onDone, onCancel }: { plans: Plan[]; start: Form; editing: string; onDone: (n: Note) => void; onCancel: () => void }) {
  const [f, setF] = useState<Form>(start), [note, setNote] = useState<Note>(null), [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  const set = (x: Partial<Form>) => setF((o) => ({ ...o, ...x })); // بالدالة: تغييران متتاليان قبل العرض لا يمحو أحدهما الآخر
  const toggle = (k: 'plans' | 'states', v: string) => setF((o) => ({ ...o, [k]: o[k].includes(v) ? o[k].filter((x) => x !== v) : [...o[k], v] }));
  async function save(publish: boolean) {
    const b = bodyOf(f);
    if ('error' in b) { setNote({ tone: 'bad', text: b.error }); return; }
    if (publish) {
      let n = '';
      try { n = String(((await adminApi.call('POST', '/messages/target-count', { target: b.body.target })).body as { matched: number }).matched); } catch { n = '؟'; }
      if (!confirm(t('adm_messages.5') + ' ' + n + ' ' + t('adm_messages.6') + ' ' + bgdt(b.body.starts_at) + t('adm_messages.7'))) return;
    }
    setBusy(true); setNote(null);
    try {
      if (editing) {
        await adminApi.call('POST', '/messages/' + encodeURIComponent(editing), b.body);
        if (publish) await adminApi.call('POST', '/messages/' + encodeURIComponent(editing) + '/publish', {});
      } else await adminApi.call('POST', '/messages', { ...b.body, publish });
      onDone({ tone: 'ok', text: publish ? t('adm_messages.8') : t('adm_messages.9') });
    } catch (x) { setNote({ tone: 'bad', text: err(x) }); }
    setBusy(false);
  }
  const pv = previewOf(f), pk = previewCkbOf(f);
  return (
    <section id="mg_form" aria-labelledby="mg_form_t" className={BOX}>
      <h2 id="mg_form_t" className="text-[18px] font-extrabold">{editing ? t('adm_messages.10') : t('adm_messages.11')}</h2>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-2.5">
          <Field ref={first} id="mg_title" label={t('adm_messages.12')} value={f.title} onChange={(e) => set({ title: e.target.value })} />
          <label htmlFor="mg_body" className="flex flex-col gap-1 text-[13px] text-muted">{t('adm_messages.13')}
            <textarea id="mg_body" rows={6} className="rounded-ctl border border-line bg-bg p-3 text-[15px] text-ink" value={f.body} onChange={(e) => set({ body: e.target.value })} />
          </label>
          {/* L.12.18: العنوان والنص بالكردية، اختياريان معاً */}
          <p className="text-[13px] text-muted">{t('adm_messages.51')}</p>
          <Field id="mg_title_ckb" lang="ckb" label={t('adm_messages.49')} value={f.title_ckb} onChange={(e) => set({ title_ckb: e.target.value })} />
          <label htmlFor="mg_body_ckb" className="flex flex-col gap-1 text-[13px] text-muted">{t('adm_messages.50')}
            <textarea id="mg_body_ckb" lang="ckb" rows={4} className="rounded-ctl border border-line bg-bg p-3 text-[15px] text-ink" value={f.body_ckb} onChange={(e) => set({ body_ckb: e.target.value })} />
          </label>
          <label htmlFor="mg_kind" className="flex flex-col gap-1 text-[13px] text-muted">{t('adm_messages.14')}
            <select id="mg_kind" className="min-h-[46px] rounded-ctl border border-line bg-bg px-3 text-ink" value={f.kind} onChange={(e) => set({ kind: e.target.value })}>
              {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </select>
          </label>
          <fieldset className="flex flex-col gap-2">
            <legend className="text-[13px] text-muted">{t('adm_messages.15')}</legend>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(MODE) as Mode[]).map((m) => <Button key={m} aria-pressed={f.mode === m} tone={f.mode === m ? 'primary' : 'plain'} onClick={() => set({ mode: m })}>{MODE[m]}</Button>)}
            </div>
            {f.mode === 'plans' ? <div id="mg_plans" className="flex flex-wrap gap-3">{plans.map((p) => (
              <label key={p.code} className="flex items-center gap-1.5"><input type="checkbox" checked={f.plans.includes(p.code)} onChange={() => toggle('plans', p.code)} />{p.name}</label>
            ))}</div> : null}
            {f.mode === 'states' ? <div id="mg_states" className="flex flex-wrap gap-3">{STATES.filter((x) => x !== 'none').map((x) => (
              <label key={x} className="flex items-center gap-1.5"><input type="checkbox" checked={f.states.includes(x)} onChange={() => toggle('states', x)} />{SL[x] || x}</label>
            ))}</div> : null}
            {f.mode === 'stores' ? (
              <label htmlFor="mg_stores" className="flex flex-col gap-1 text-[13px] text-muted">{t('adm_messages.16')}
                <textarea id="mg_stores" rows={3} dir="ltr" className="rounded-ctl border border-line bg-bg p-3 text-ink" value={f.stores} onChange={(e) => set({ stores: e.target.value })} />
              </label>
            ) : null}
            <Count f={f} />
          </fieldset>
          <div className="grid gap-2.5 md:grid-cols-2">
            <Field id="mg_starts" type="datetime-local" label={t('adm_messages.17')} value={f.starts} onChange={(e) => set({ starts: e.target.value })} />
            <Field id="mg_ends" type="datetime-local" label={t('adm_messages.18')} value={f.ends} onChange={(e) => set({ ends: e.target.value })} />
          </div>
          <label className="flex items-center gap-2"><input id="mg_dis" type="checkbox" checked={f.dismissible} onChange={(e) => set({ dismissible: e.target.checked })} />{t('adm_messages.19')}</label>
        </div>
        <div id="mg_preview" aria-label={t('adm_messages.20')} className="flex flex-col gap-2">
          <h3 className="font-bold">{t('adm_messages.20')}</h3>
          {inBanner(f.kind) ? <><p className="text-[13px] text-muted">{t('adm_messages.21')}</p><MessageView m={pv} compact actions={f.dismissible ? <span className="rounded-ctl border border-line px-2 text-[13px]">{t('common.close')}</span> : null} /></> : <p className="text-[13px] text-muted">{t('adm_messages.22')}</p>}
          <p className="text-[13px] text-muted">{t('adm_messages.23')}</p>
          <MessageView m={pv} />
          {pk ? <><p className="text-[13px] text-muted">{t('adm_messages.52')}</p><div lang="ckb"><MessageView m={pk} /></div></> : null}
        </div>
      </div>
      {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button tone="primary" disabled={busy} onClick={() => void save(true)}>{t('adm_messages.24')}</Button>
        <Button disabled={busy} onClick={() => void save(false)}>{t('adm_messages.25')}</Button>
        <Button onClick={onCancel}>{t('common.close')}</Button>
      </div>
    </section>
  );
}

function Row({ m, owner, planName, onEdit, onAct }: { m: AdminMsg; owner: boolean; planName: (c: string) => string; onEdit: (m: AdminMsg) => void; onAct: (n: Note) => void }) {
  const [reason, setReason] = useState<string | null>(null), [busy, setBusy] = useState(false);
  async function act(fn: () => Promise<unknown>, ok: string) { setBusy(true); try { await fn(); onAct({ tone: 'ok', text: ok }); } catch (x) { onAct({ tone: 'bad', text: err(x) }); } setBusy(false); }
  const id = encodeURIComponent(m.id), s = m.stats;
  return (
    <li data-msg={m.id} className="flex flex-col gap-2 border-b border-line py-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <b className="flex-1">{m.title}</b>
        <Tag tone={TONE[m.status] || ''}>{STATUS[m.status] || m.status}</Tag>
        <span className="text-[12px] text-muted">{KIND_LABEL[m.kind as keyof typeof KIND_LABEL] || m.kind} · {SOURCE[m.source] || m.source}</span>
      </div>
      <p className="num text-[13px] text-muted">
        {targetText(m.target, planName, (x) => SL[x] || x)} {t('adm_messages.26')} {bgdt(m.starts_at)}{m.ends_at ? ' ' + t('adm_messages.27') + ' ' + bgdt(m.ends_at) : ' ' + t('adm_messages.28')}
        {s ? ' ' + t('adm_messages.29') + ' ' + s.targeted + ' ' + t('adm_messages.30') + ' ' + s.delivered + ' ' + t('adm_messages.31') + ' ' + s.read + ' ' + t('adm_messages.32') + ' ' + s.dismissed : ''}
      </p>
      {owner ? (
        <div className="flex flex-wrap gap-2">
          {m.status === 'draft' && m.source === 'admin' ? <Button disabled={busy} onClick={() => onEdit(m)}>{t('adm_messages.33')}</Button> : null}
          <Button disabled={busy} onClick={() => void act(() => adminApi.call('POST', '/messages/' + id + '/duplicate', {}), t('adm_messages.34'))}>{t('adm_messages.35')}</Button>
          {m.status !== 'cancelled' && reason === null ? <Button disabled={busy} onClick={() => setReason('')}>{t('common.cancel')}</Button> : null}
        </div>
      ) : null}
      {reason !== null ? (
        <div className="flex flex-wrap items-end gap-2">
          <Field id={'mg_r_' + m.id} label={t('adm_messages.36')} value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button tone="danger" disabled={busy} onClick={() => {
            if (reason.trim().length < 3) { onAct({ tone: 'bad', text: t('adm_messages.37') }); return; }
            if (!confirm(t('adm_messages.38') + m.title + t('adm_messages.39'))) return;
            void act(() => adminApi.call('POST', '/messages/' + id + '/cancel', { reason: reason.trim() }), t('adm_messages.40')).then(() => setReason(null));
          }}>{t('adm_messages.41')}</Button>
          <Button onClick={() => setReason(null)}>{t('adm_messages.42')}</Button>
        </div>
      ) : null}
    </li>
  );
}

export function Messages({ admin }: { admin: Admin }) {
  const owner = can(admin, 'owner');
  const [rows, setRows] = useState<AdminMsg[] | null>(null), [next, setNext] = useState<string | null>(null), [error, setError] = useState('');
  const [plans, setPlans] = useState<Plan[]>([]), [note, setNote] = useState<Note>(null), [form, setForm] = useState<{ start: Form; id: string } | null>(null), [rev, setRev] = useState(0);
  async function read(after?: string) {
    try {
      const r = await adminApi.call('GET', '/messages' + (after ? '?after=' + encodeURIComponent(after) : ''));
      const list = (r.body.messages || []) as AdminMsg[];
      setRows((x) => (after && x ? [...x, ...list] : list)); setNext(r.next); setError('');
    } catch (e) { setError(err(e)); }
  }
  useEffect(() => { void read(); }, [rev]);
  useEffect(() => { void (async () => { try { setPlans(((await adminApi.call('GET', '/plans')).body.plans || []) as Plan[]); } catch { /* الأسماء رموزاً */ } })(); }, []);
  const planName = (c: string) => plans.find((p) => p.code === c)?.name || c;
  const done = (n: Note) => { setNote(n); setForm(null); setRev((x) => x + 1); };
  return (
    <main className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="flex-1 text-[24px] font-extrabold">{t('adm_messages.43')}</h1>
        {owner && !form ? <Button tone="primary" onClick={() => { setNote(null); setForm({ start: emptyForm(Date.now()), id: '' }); }}>{t('adm_messages.44')}</Button> : null}
      </div>
      <p className="text-[13px] text-muted">{t('adm_messages.45')}</p>
      {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}
      {form ? <Compose key={form.id || 'new'} plans={plans} start={form.start} editing={form.id} onDone={done} onCancel={() => setForm(null)} /> : null}
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!rows && !error ? <p>{t('common.loading')}</p> : null}
      {rows ? (
        <section aria-label={t('adm_messages.46')} className={BOX}>
          {!rows.length ? <p className="text-muted">{t('adm_messages.47')}</p> : (
            <ul id="mg_list">{rows.map((m) => <Row key={m.id} m={m} owner={owner} planName={planName} onEdit={(x) => { setNote(null); setForm({ start: formOf(x), id: x.id }); }} onAct={(n) => { setNote(n); if (n && n.tone === 'ok') setRev((x) => x + 1); }} />)}</ul>
          )}
          {next ? <div><Button onClick={() => void read(next)}>{t('adm_messages.48')}</Button></div> : null}
        </section>
      ) : null}
    </main>
  );
}
