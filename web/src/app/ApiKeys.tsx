// M3.9.4 (خطة M3.9، القرار 6): «API المفتوح» /app/api-keys للمالك وحده، كما V.api في public/mods4.js وبعناصر التصاميم المعتمدة (لا
// تصميم لها): مفتاح جديد بالاسم والصلاحية والنوع، والمفتاح يُعرض مرة واحدة في حالة الشاشة وحدها ويختفي عند «تم» (لا في أي تخزين ولا
// سجل ولا رابط)، والقائمة بالصفحات و«إلغاء» بتأكيد، والتوثيق السريع ومواصفة OpenAPI. ومنطقها في apikeys.ts.
import { useEffect, useState, type FormEvent } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { canSee, createKey, docs, listKeys, revokeKey, SCOPES, type Key } from './apikeys.ts';
import { dt } from './format.ts';
import { api } from './session.ts';
import { useStored } from './store-hook.ts';
import { t } from '../i18n/t.ts';

const BOX = 'flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4';
const TAG = 'inline-block whitespace-nowrap rounded-full border border-line px-2.5 align-middle text-[12px] leading-5 ';
const SEL = 'min-h-[46px] rounded-ctl border border-line bg-bg px-3';
type Note = { bad: boolean; text: string } | null;

export function ApiKeys() {
  const s = useStored(), owner = canSee(s);
  const [list, setList] = useState<Key[] | null>(null), [next, setNext] = useState<string | null>(null), [loadErr, setLoadErr] = useState('');
  const [note, setNote] = useState<Note>(null), [busy, setBusy] = useState(false);
  const [name, setName] = useState(''), [scopes, setScopes] = useState('read'), [sandbox, setSandbox] = useState(false);
  const [made, setMade] = useState<{ key: string; note: string } | null>(null), [copied, setCopied] = useState('');

  async function load(after?: string | null) {
    const r = await listKeys(api, after);
    if (typeof r === 'string') { setLoadErr(r); return; }
    setList((l) => (after && l ? l.concat(r.rows) : r.rows)); setNext(r.next); setLoadErr('');
  }
  useEffect(() => { if (owner) void load(); }, [owner]);

  const head = <><p><Link to="/settings">{t('keys.1')}</Link></p><h1 className="text-screen font-extrabold">{t('keys.2')}</h1></>;
  if (!owner) return <AppShell section="admin">{head}<p className="text-muted">{t('keys.3')}</p></AppShell>;

  const add = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setNote(null);
    const r = await createKey(api, { name, scopes, sandbox });
    if (typeof r === 'string') setNote({ bad: true, text: r });
    else { setMade(r); setCopied(''); setName(''); await load(); }
    setBusy(false);
  };
  const revoke = async (k: Key) => {
    if (!confirm(t('keys.4'))) return;
    setBusy(true); setNote(null);
    const e = await revokeKey(api, k.id);
    if (e) setNote({ bad: true, text: e }); else { setNote({ bad: false, text: t('keys.5') }); await load(); }
    setBusy(false);
  };
  const copy = async () => { try { await navigator.clipboard.writeText(made!.key); setCopied(t('keys.6')); } catch { setCopied(t('keys.7')); } };
  const base = location.origin;

  return (
    <AppShell section="admin">
      {head}
      {made ? (
        <section role="dialog" aria-labelledby="ak_made" className={BOX + ' border-warn'}>
          <h2 id="ak_made" className="text-title font-bold">{t('keys.8')}</h2>
          <Alert tone="warn">{made.note}</Alert>
          <pre id="ak_key" dir="ltr" className="select-all whitespace-pre-wrap break-all rounded-ctl border border-line bg-bg p-3 text-left text-[14px]">{made.key}</pre>
          {copied ? <p className="text-[13px] text-muted">{copied}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" tone="primary" onClick={() => void copy()}>{t('keys.9')}</Button>
            <Button type="button" onClick={() => { setMade(null); setCopied(''); }}>{t('keys.10')}</Button>
          </div>
        </section>
      ) : null}
      {note ? <Alert tone={note.bad ? 'bad' : 'ok'}>{note.text}</Alert> : null}
      <form noValidate onSubmit={(e) => void add(e)} className={BOX} aria-labelledby="ak_new">
        <h2 id="ak_new" className="text-title font-bold">{t('keys.11')}</h2>
        <div className="grid gap-3 md:grid-cols-3">
          <Field id="ak_n" label={t('keys.12')} placeholder={t('keys.13')} value={name} onChange={(e) => setName(e.target.value)} />
          <div className="flex flex-col gap-1">
            <label htmlFor="ak_s" className="text-[13px] text-muted">{t('keys.14')}</label>
            <select id="ak_s" value={scopes} onChange={(e) => setScopes(e.target.value)} className={SEL}>{SCOPES.map(([v, name]) => <option key={v} value={v}>{name}</option>)}</select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="ak_t" className="text-[13px] text-muted">{t('keys.15')}</label>
            <select id="ak_t" value={sandbox ? '1' : '0'} onChange={(e) => setSandbox(e.target.value === '1')} className={SEL}><option value="0">{t('keys.16')}</option><option value="1">{t('keys.17')}</option></select>
          </div>
        </div>
        <Button type="submit" tone="primary" className="self-start" disabled={busy}>{t('keys.18')}</Button>
      </form>
      <section aria-labelledby="ak_list" className={BOX}>
        <h2 id="ak_list" className="text-title font-bold">{t('keys.19')}</h2>
        {loadErr ? <p className="text-muted">{loadErr}</p> : list === null ? <p className="text-muted">{t('common.loading')}</p> : list.length ? (
          <ul className="flex flex-col">{list.map((k) => (
            <li key={k.id} data-key={k.id} className="flex flex-col gap-2 border-b border-line py-2.5 last:border-0 md:flex-row md:items-center">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5"><b>{k.name}</b><span dir="ltr" data-raw className={TAG}>{k.prefix}…</span><span className={TAG}>{k.sandbox ? 'Sandbox' : t('keys.16')}</span><span dir="ltr" className={TAG}>{k.scopes}</span>
                  {k.active ? null : <span className={TAG + 'border-bad text-bad'}>{t('keys.20')}</span>}</div>
                <p className="num text-[13px] text-muted">{t('keys.21')} {dt(k.created_at)}{k.last_used ? ' ' + t('keys.22') + ' ' + dt(k.last_used) : ''}</p>
              </div>
              {k.active ? <Button type="button" disabled={busy} onClick={() => void revoke(k)}>{t('common.cancel')}</Button> : null}
            </li>
          ))}</ul>
        ) : <p className="text-muted">{t('keys.23')}</p>}
        {next ? <Button type="button" className="self-start" disabled={busy} onClick={() => void load(next)}>{t('keys.24')}</Button> : null}
      </section>
      <section aria-labelledby="ak_docs" className={BOX}>
        <h2 id="ak_docs" className="text-title font-bold">{t('keys.25')}</h2>
        <pre dir="ltr" className="overflow-x-auto whitespace-pre rounded-ctl border border-line bg-bg p-3 text-left text-[13px]">{docs(base)}</pre>
        <a className="self-start rounded-ctl border border-line px-3 py-2 font-bold" href={base + '/api/v1/openapi.json'} target="_blank" rel="noopener">{t('keys.26')}</a>
        <p className="text-[13px] text-muted">{t('keys.27')}</p>
      </section>
    </AppShell>
  );
}
