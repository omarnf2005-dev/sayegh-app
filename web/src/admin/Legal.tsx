// M3.8.4: المستندات القانونية في لوحة المنصة كـ legalView وlegalOpen وlegalForm في public/admin.html: لكل نوع جدول إصداراته (للجميع)،
// و«+ إصدار جديد» للمالك يحفظ مسودة؛ والمستند يُفتح بمعاينته كما يعرضها الخادم (نصاً، لا HTML)، والمسودة للمالك تُعدَّل وتُحفظ وتُنشر بتأكيد
// القديمة (القرار 9). والنص المنشور لا يُعدَّل، والخادم الحكم في الطول والمتغيرات.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { can, DS, type Admin } from './labels.ts';
import { adminApi } from './useAdmin.ts';
import { dt } from './subs.ts';
import { LCOL, LEGAL_VARS, PUBLISH_CONFIRM } from './catalog.ts';
import { Tag, useLoad } from './parts.tsx';
import { t } from '../i18n/ar-admin.ts';

type Doc = { id: string; kind: string; version: number; title: string; status: string; requires_reacceptance: number | boolean; published_at: number | null; body?: string };
type List = { kinds: { kind: string; label: string }[]; docs: Doc[] };

function useEscape(onClose: () => void) {
  useLayoutEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
}
const Dialog = ({ title, onClose, children }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode }) => {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { close.current?.focus(); }, []);
  useEscape(onClose);
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="lg_t" className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/50 px-2.5 py-6">
      <div className="flex w-full max-w-[860px] flex-col gap-3 rounded-[16px] border border-line bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 id="lg_t" className="text-[20px] font-extrabold">{title}</h2>
          <Button ref={close} onClick={onClose}>{t('common.close')}</Button>
        </div>
        {children}
      </div>
    </div>
  );
};
/** العنوان والنص و«يتطلب إعادة موافقة» للمسودة الجديدة والمحفوظة. */
function DraftFields({ f, setF, again }: { f: { title: string; body: string; re: boolean }; setF: (v: { title: string; body: string; re: boolean }) => void; again: string }) {
  return (
    <>
      <Field id="lt" label={t('adm_legal.1')} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      <div className="flex flex-col gap-1">
        <label htmlFor="lb" className="text-[13px] text-muted">{t('adm_legal.2')}</label>
        <textarea id="lb" className="min-h-[260px] rounded-ctl border border-line bg-bg px-3.5 py-2.5 text-ink" value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" id="lr" checked={f.re} onChange={(e) => setF({ ...f, re: e.target.checked })} /> {again}</label>
    </>
  );
}

function NewVersion({ kind, label, onClose, onCreated }: { kind: string; label: string; onClose: () => void; onCreated: (id: string) => void }) {
  const [f, setF] = useState({ title: '', body: '', re: false }), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true); setMsg('');
    try { const r = await adminApi.call('POST', '/legal', { kind, title: f.title, body: f.body, requires_reacceptance: f.re }); onCreated(String(r.body.id)); }
    catch (e) { setMsg(e instanceof Error ? e.message : t('common.error')); setBusy(false); }
  };
  return (
    <Dialog title={t('adm_legal.3') + ' ' + label} onClose={onClose}>
      {msg ? <Alert tone="bad">{msg}</Alert> : null}
      <DraftFields f={f} setF={setF} again={t('adm_legal.4')} />
      <div><Button tone="primary" disabled={busy} onClick={create}>{t('adm_legal.5')}</Button></div>
    </Dialog>
  );
}

function DocPanel({ id, admin, created, onClose, onChanged }: { id: string; admin: Admin; created: boolean; onClose: () => void; onChanged: () => void }) {
  const { data: r, error, reload } = useLoad(async () => (await adminApi.call('GET', '/legal/' + encodeURIComponent(id))).body as unknown as { doc: Doc; preview: string }, [id]);
  const [f, setF] = useState<{ title: string; body: string; re: boolean } | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(created ? { tone: 'ok', text: t('adm_legal.6') } : null), [busy, setBusy] = useState(false);
  const seeded = useRef(false);
  useEffect(() => { if (r && !seeded.current) { seeded.current = true; setF({ title: r.doc.title, body: r.doc.body || '', re: !!r.doc.requires_reacceptance }); } }, [r]);
  const d = r?.doc, draft = d?.status === 'draft' && can(admin, 'owner');
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); setMsg({ tone: 'ok', text: done }); reload(); onChanged(); }
    catch (e) { setMsg({ tone: 'bad', text: e instanceof Error ? e.message : t('common.error') }); }
    setBusy(false);
  };
  const save = () => f && run(() => adminApi.call('POST', '/legal/' + encodeURIComponent(id), { title: f.title, body: f.body, requires_reacceptance: f.re }), t('adm_legal.6'));
  const publish = () => { if (confirm(PUBLISH_CONFIRM)) run(() => adminApi.call('POST', '/legal/' + encodeURIComponent(id) + '/publish', {}), t('adm_legal.7')); };
  return (
    <Dialog title={d ? <>{d.title} — v<span className="num">{d.version}</span> <Tag tone={LCOL[d.status] || ''}>{DS[d.status] || d.status}</Tag></> : t('adm_legal.8')} onClose={onClose}>
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!r && !error ? <p>{t('common.loading')}</p> : null}
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      {draft && f ? (
        <>
          <DraftFields f={f} setF={setF} again={t('adm_legal.9')} />
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={save}>{t('adm_legal.10')}</Button>
            <Button tone="primary" disabled={busy} onClick={publish}>{t('adm_legal.11')}</Button>
          </div>
          <h3 className="font-extrabold">{t('adm_legal.12')}</h3>
        </>
      ) : null}
      {r ? <pre aria-label={t('adm_legal.13')} className="whitespace-pre-wrap rounded-[14px] border border-line bg-bg p-3.5 font-[inherit]">{r.preview}</pre> : null}
    </Dialog>
  );
}

export function Legal({ admin }: { admin: Admin }) {
  const { data: r, error, reload } = useLoad(async () => (await adminApi.all('/legal', ['docs'])) as unknown as List, []);
  const [open, setOpen] = useState<{ id: string; created: boolean } | null>(null), [adding, setAdding] = useState<{ kind: string; label: string } | null>(null);
  const owner = can(admin, 'owner');
  return (
    <main className="flex flex-col gap-3">
      <h1 className="text-[24px] font-extrabold">{t('adm_legal.14')}</h1>
      <p className="text-[13px] text-muted">{t('adm_legal.15')} <span dir="ltr">{LEGAL_VARS}</span></p>
      {error ? <Alert tone="bad">{error}</Alert> : null}
      {!r && !error ? <p>{t('common.loading')}</p> : null}
      {r ? r.kinds.map((k) => {
        const docs = r.docs.filter((x) => x.kind === k.kind);
        return (
          <section key={k.kind} aria-label={k.label} className="flex flex-col gap-2.5 rounded-[16px] border border-line bg-card p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[18px] font-extrabold">{k.label}</h2>
              {owner ? <Button tone="primary" onClick={() => setAdding(k)}>{t('adm_legal.16')}</Button> : null}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[14px]">
                <thead className="text-muted"><tr>{[t('adm_legal.17'), t('adm_legal.1'), t('adm_legal.18'), t('adm_legal.19'), t('adm_legal.20')].map((h) => <th key={h} scope="col" className="whitespace-nowrap p-2.5 text-start">{h}</th>)}</tr></thead>
                <tbody>
                  {docs.length ? docs.map((d) => (
                    <tr key={d.id} className="border-t border-line">
                      <td className="num p-2.5">v{d.version}</td>
                      <td className="p-2.5"><button type="button" className="font-bold text-gold-ink underline" onClick={() => setOpen({ id: d.id, created: false })}>{d.title}</button></td>
                      <td className="p-2.5"><Tag tone={LCOL[d.status] || ''}>{DS[d.status] || d.status}</Tag></td>
                      <td className="num whitespace-nowrap p-2.5">{dt(d.published_at)}</td><td className="p-2.5">{d.requires_reacceptance ? t('adm_legal.21') : '—'}</td>
                    </tr>
                  )) : <tr><td colSpan={5} className="p-2.5 text-muted">{t('adm_legal.22')}</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        );
      }) : null}
      {adding ? <NewVersion kind={adding.kind} label={adding.label} onClose={() => setAdding(null)} onCreated={(id) => { setAdding(null); setOpen({ id, created: true }); reload(); }} /> : null}
      {open ? <DocPanel key={open.id} id={open.id} admin={admin} created={open.created} onClose={() => setOpen(null)} onChanged={reload} /> : null}
    </main>
  );
}
