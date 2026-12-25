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

  const head = <><p><Link to="/settings">الإدارة</Link></p><h1 className="text-screen font-extrabold">API المفتوح</h1></>;
  if (!owner) return <AppShell section="admin">{head}<p className="text-muted">المالك وحده يدير مفاتيح API.</p></AppShell>;

  const add = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setNote(null);
    const r = await createKey(api, { name, scopes, sandbox });
    if (typeof r === 'string') setNote({ bad: true, text: r });
    else { setMade(r); setCopied(''); setName(''); await load(); }
    setBusy(false);
  };
  const revoke = async (k: Key) => {
    if (!confirm('إلغاء هذا المفتاح نهائياً؟')) return;
    setBusy(true); setNote(null);
    const e = await revokeKey(api, k.id);
    if (e) setNote({ bad: true, text: e }); else { setNote({ bad: false, text: 'أُلغي المفتاح' }); await load(); }
    setBusy(false);
  };
  const copy = async () => { try { await navigator.clipboard.writeText(made!.key); setCopied('نُسخ المفتاح'); } catch { setCopied('تعذّر النسخ: انسخ المفتاح يدوياً'); } };
  const base = location.origin;

  return (
    <AppShell section="admin">
      {head}
      {made ? (
        <section role="dialog" aria-labelledby="ak_made" className={BOX + ' border-warn'}>
          <h2 id="ak_made" className="text-title font-bold">تم إنشاء المفتاح</h2>
          <Alert tone="warn">{made.note}</Alert>
          <pre id="ak_key" dir="ltr" className="select-all whitespace-pre-wrap break-all rounded-ctl border border-line bg-bg p-3 text-left text-[14px]">{made.key}</pre>
          {copied ? <p className="text-[13px] text-muted">{copied}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" tone="primary" onClick={() => void copy()}>نسخ</Button>
            <Button type="button" onClick={() => { setMade(null); setCopied(''); }}>تم</Button>
          </div>
        </section>
      ) : null}
      {note ? <Alert tone={note.bad ? 'bad' : 'ok'}>{note.text}</Alert> : null}
      <form noValidate onSubmit={(e) => void add(e)} className={BOX} aria-labelledby="ak_new">
        <h2 id="ak_new" className="text-title font-bold">مفتاح جديد</h2>
        <div className="grid gap-3 md:grid-cols-3">
          <Field id="ak_n" label="الاسم" placeholder="مثال: نظام المحاسبة" value={name} onChange={(e) => setName(e.target.value)} />
          <div className="flex flex-col gap-1">
            <label htmlFor="ak_s" className="text-[13px] text-muted">الصلاحية</label>
            <select id="ak_s" value={scopes} onChange={(e) => setScopes(e.target.value)} className={SEL}>{SCOPES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="ak_t" className="text-[13px] text-muted">النوع</label>
            <select id="ak_t" value={sandbox ? '1' : '0'} onChange={(e) => setSandbox(e.target.value === '1')} className={SEL}><option value="0">حقيقي</option><option value="1">Sandbox (بيانات تجريبية)</option></select>
          </div>
        </div>
        <Button type="submit" tone="primary" className="self-start" disabled={busy}>إنشاء المفتاح</Button>
      </form>
      <section aria-labelledby="ak_list" className={BOX}>
        <h2 id="ak_list" className="text-title font-bold">المفاتيح</h2>
        {loadErr ? <p className="text-muted">{loadErr}</p> : list === null ? <p className="text-muted">جارٍ التحميل…</p> : list.length ? (
          <ul className="flex flex-col">{list.map((k) => (
            <li key={k.id} data-key={k.id} className="flex flex-col gap-2 border-b border-line py-2.5 last:border-0 md:flex-row md:items-center">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5"><b>{k.name}</b><span dir="ltr" data-raw className={TAG}>{k.prefix}…</span><span className={TAG}>{k.sandbox ? 'Sandbox' : 'حقيقي'}</span><span dir="ltr" className={TAG}>{k.scopes}</span>
                  {k.active ? null : <span className={TAG + 'border-bad text-bad'}>مُلغى</span>}</div>
                <p className="num text-[13px] text-muted">أُنشئ {dt(k.created_at)}{k.last_used ? ' · آخر استخدام ' + dt(k.last_used) : ''}</p>
              </div>
              {k.active ? <Button type="button" disabled={busy} onClick={() => void revoke(k)}>إلغاء</Button> : null}
            </li>
          ))}</ul>
        ) : <p className="text-muted">لا مفاتيح</p>}
        {next ? <Button type="button" className="self-start" disabled={busy} onClick={() => void load(next)}>عرض المزيد</Button> : null}
      </section>
      <section aria-labelledby="ak_docs" className={BOX}>
        <h2 id="ak_docs" className="text-title font-bold">التوثيق السريع</h2>
        <pre dir="ltr" className="overflow-x-auto whitespace-pre rounded-ctl border border-line bg-bg p-3 text-left text-[13px]">{docs(base)}</pre>
        <a className="self-start rounded-ctl border border-line px-3 py-2 font-bold" href={base + '/api/v1/openapi.json'} target="_blank" rel="noopener">مواصفة OpenAPI (JSON)</a>
        <p className="text-[13px] text-muted">الحد 120 طلباً/دقيقة لكل مفتاح. مفاتيح Sandbox (dhs_test_…) تعمل على بيانات ثابتة ولا تلمس بيانات متجرك. لا تُعاد التكلفة والأرباح عبر API أبداً.</p>
      </section>
    </AppShell>
  );
}
