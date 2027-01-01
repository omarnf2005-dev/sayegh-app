// M3.2.3 (خطة M3.2): مصدر الأسعار التلقائي (IQWealth)، بسلوك priceSrcCard وiqwSave وiqwNow وiqwApprove وiqwTest في public/mods1.js،
// للمالك وحده كما القديمة والخادم (/prices/source و/prices/test و/prices/sync-now و/prices/apply-pending للمالك وحده). وكلها طلبات
// مباشرة لا تعمل دون اتصال، كما القديمة: الحفظ (ومعه الجلب الآن حين يكون المصدر تلقائياً)، واختبار الاتصال بنتيجته (الأسعار التي
// فسّرها الخادم ونص الاستجابة)، والجلب الآن، واعتماد الأسعار المعلّقة. وبعد كل منها قراءة الحالة (pullState) كما refresh().
// والمفتاح لا يُعاد إلى المتصفح أبداً: الحقل فارغ دائماً، ووسم «محفوظ» من iqw_has_key وحده.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { pullState } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { dt, f, tm } from './format.ts';
import { api, msg } from './session.ts';
import { changed, hasRead, NOT_READ, useStored } from './store-hook.ts';
import { t } from '../i18n/t.ts';

type Status = { ok?: boolean; msg?: string; t?: number; last_ok_t?: number; req?: { n: number }; attr?: string; pending?: { prices: Record<string, number>; review?: boolean; ts?: string | null; fetched_t?: number }; review?: boolean };
type Store = { price_source?: string; iqw_has_key?: boolean; iqw_interval?: number; iqw_override_h?: number; iqw_license?: number | boolean; iqw_pause_until?: number; iqw_status?: Status };
type Test = {
  ok: boolean; message: string; parsed?: { prices: Record<string, number>; mithqal: Record<string, number>; timestamp?: string }; top_level_keys?: string[]; data_keys?: string[];
  via?: string; attribution?: string; license?: string; iraqi_preview?: string; preview?: string; requests_today?: number;
};
const ATTR = <a href="https://iraqsm.com" target="_blank" rel="noopener" className="underline">{t('psrc.1')}</a>;
const LICENSE = t('psrc.2');
const desc = (o: Record<string, number>) => Object.entries(o).sort((a, b) => +b[0] - +a[0]);

export function PriceSource() {
  const s = useStored();
  const st = (s.st || {}) as Store, ss = st.iqw_status || {}, on = st.price_source === 'iqwealth', pause = (st.iqw_pause_until || 0) > Date.now();
  const owner = s.auth?.user.role === 'owner';
  const [src, setSrc] = useState(on ? 'iqwealth' : 'manual');
  const [key, setKey] = useState('');
  const [iv, setIv] = useState(String(st.iqw_interval || 30));
  const [oh, setOh] = useState(String(st.iqw_override_h || 6));
  const [ack, setAck] = useState(!!st.iqw_license);
  const [rv, setRv] = useState(ss.review === false ? 'auto' : 'review'); // 0028: «مراجعة قبل الاعتماد» افتراضياً
  // الحقول من إعدادات المتجر المخزَّنة، وتتبع ما تقرؤه المزامنة (الشاشة تُفتح قبل أن تصل) ما لم يبدأ المالك التعديل،
  // فلا يحفظ المالك القيم الافتراضية فوق إعداداته
  const touched = useRef(false), key0 = JSON.stringify([st.price_source, st.iqw_interval, st.iqw_override_h, st.iqw_license, ss.review]);
  useEffect(() => {
    if (touched.current) return;
    setSrc(st.price_source === 'iqwealth' ? 'iqwealth' : 'manual'); setIv(String(st.iqw_interval || 30)); setOh(String(st.iqw_override_h || 6)); setAck(!!st.iqw_license); setRv(ss.review === false ? 'auto' : 'review');
  }, [key0]);
  const edit = <T,>(f: (v: T) => void) => (v: T) => { touched.current = true; f(v); };
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [test, setTest] = useState<Test | null>(null);

  const refresh = async () => { await pullState(localStorage, api); changed(); };
  async function run(fn: () => Promise<void>) {
    setBusy(true); setNote(null);
    try { await fn(); } catch (x) { setNote({ bad: true, text: msg(x) }); } finally { setBusy(false); }
  }
  const syncNow = async () => {
    const { body } = await api('POST', '/prices/sync-now', {}) as { body: { ok?: boolean; applied?: boolean; pending?: boolean; msg?: string } };
    await refresh();
    setNote(body.ok ? { bad: false, text: body.applied ? t('psrc.3') : body.pending ? t('home_m.24') : t('psrc.4') } : { bad: true, text: body.msg || t('psrc.5') });
  };
  const save = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    const b: Record<string, unknown> = { source: src, interval: +iv, override_h: +oh, license: ack, review: rv === 'review' };
    if (key.trim()) b.api_key = key.trim();
    await api('POST', '/prices/source', b);
    setKey(''); touched.current = false; await refresh(); setNote({ bad: false, text: t('psrc.6') });
    if (src === 'iqwealth') await syncNow();
  }); };
  const testIt = () => void run(async () => {
    const { body } = await api('POST', '/prices/test', key.trim() ? { api_key: key.trim() } : {});
    setTest(body as unknown as Test);
  });
  // التعديل قبل الاعتماد: حقل لكل عيار مجلوب، يبدأ بالسعر المجلوب؛ والخادم يفحصه كما يفحص المجلوب (ترتيب العيارات وعدد صحيح موجب)
  const [editOn, setEditOn] = useState(false);
  const [ed, setEd] = useState<Record<string, string>>({});
  const pend = ss.pending, pkey = JSON.stringify(pend?.prices || null);
  useEffect(() => { setEditOn(false); setEd(Object.fromEntries(Object.entries(pend?.prices || {}).map(([k, v]) => [k, String(v)]))); }, [pkey]);
  const approve = () => void run(async () => {
    const body = editOn && pend?.review ? { prices: Object.fromEntries(Object.keys(pend.prices).map((k) => [k, Number(ed[k])])) } : {};
    await api('POST', '/prices/apply-pending', body); await refresh(); setNote({ bad: false, text: t('psrc.7') });
  });
  const cur = (s.prices || {}) as Record<string, number>;

  const head = <><p><Link to="/settings">{t('psrc.8')}</Link> · <Link to="/prices">{t('psrc.9')}</Link></p><h1 className="text-screen font-extrabold">{t('psrc.10')}</h1></>;
  if (!owner) return <AppShell section="admin">{head}<p className="text-muted">{t('psrc.11')}</p></AppShell>;
  if (!hasRead(s)) return <AppShell section="admin">{head}<Alert tone="warn">{NOT_READ}</Alert></AppShell>;
  const tp = test?.parsed ? desc(test.parsed.prices) : [];
  return (
    <AppShell section="admin">
      {head}
      <form noValidate onSubmit={save} className="flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4">
        <div className="grid gap-3 md:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="iq_src" className="text-[13px] text-muted">{t('psrc.12')}</label>
            <select id="iq_src" value={src} onChange={(e) => edit(setSrc)(e.target.value)} className="min-h-[46px] rounded-ctl border border-line bg-bg px-3">
              <option value="manual">{t('psrc.13')}</option><option value="iqwealth">{t('psrc.14')}</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="iq_rv" className="text-[13px] text-muted">{t('psrc.50')}</label>
            <select id="iq_rv" value={rv} onChange={(e) => edit(setRv)(e.target.value)} className="min-h-[46px] rounded-ctl border border-line bg-bg px-3">
              <option value="review">{t('psrc.51')}</option><option value="auto">{t('psrc.52')}</option>
            </select>
          </div>
          <Field id="iq_key" type="password" autoComplete="off" placeholder="iqw_…" dir="ltr" label={t('psrc.15') + (st.iqw_has_key ? ' ' + t('psrc.16') : '')} value={key} onChange={(e) => setKey(e.target.value)} />
          <Field id="iq_iv" type="number" inputMode="numeric" className="num" label={t('psrc.17')} value={iv} onChange={(e) => edit(setIv)(e.target.value)} />
          <Field id="iq_oh" type="number" inputMode="numeric" className="num" label={t('psrc.18')} value={oh} onChange={(e) => edit(setOh)(e.target.value)} />
        </div>
        <label className="flex items-start gap-2 text-[13px]"><input id="iq_ack" type="checkbox" className="mt-1" checked={ack} onChange={(e) => edit(setAck)(e.target.checked)} /> {LICENSE}</label>
        {note ? <Alert tone={note.bad ? 'bad' : 'ok'}>{note.text}</Alert> : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" tone="primary" disabled={busy}>{t('psrc.19')}</Button>
          <Button type="button" onClick={testIt} disabled={busy}>{t('psrc.20')}</Button>
          {on ? <Button type="button" onClick={() => void run(syncNow)} disabled={busy}>{t('psrc.21')}</Button> : null}
        </div>
      </form>

      {on ? (
        <section aria-label={t('psrc.22')} className="flex flex-col gap-2">
          <p className="text-[13px] text-muted">
            {ss.last_ok_t ? t('psrc.23') + ' ' + dt(ss.last_ok_t) + ' ' + tm(ss.last_ok_t) : t('psrc.24')}
            {ss.t ? ' ' + t('psrc.25') + ' ' + tm(ss.t) : ''}{ss.req ? ' ' + t('psrc.26') + ' ' + ss.req.n + '/100' : ''}
            {pause ? <b>{' ' + t('psrc.27') + ' ' + tm(st.iqw_pause_until!) + ' ' + t('psrc.28')}</b> : null}
          </p>
          {pend?.review ? (
            <section aria-labelledby="iq_pend" className="flex flex-col gap-2 rounded-[14px] border border-line bg-card p-4">
              <h2 id="iq_pend" className="text-title font-bold">{t('home_m.24')}</h2>
              <p className="text-[13px] text-muted">{t('psrc.53')}</p>
              <ul className="num flex flex-col gap-1">{desc(pend.prices).map(([k, v]) => <li key={k}>{t('psrc.39')} {k}: {cur[k] ? f(cur[k]!) : '—'} ← <b>{f(v)}</b></li>)}</ul>
              <p className="text-[13px] text-muted">{pend.ts ? t('psrc.40') + ' ' + pend.ts : ''}{pend.fetched_t ? (pend.ts ? ' · ' : '') + t('psrc.23') + ' ' + dt(pend.fetched_t) + ' ' + tm(pend.fetched_t) : ''}</p>
              <label className="flex items-center gap-2 text-[13px]"><input id="iq_edit" type="checkbox" checked={editOn} onChange={(e) => setEditOn(e.target.checked)} /> {t('psrc.54')}</label>
              {editOn ? <div className="grid gap-3 md:grid-cols-3">{desc(pend.prices).map(([k]) => <Field key={k} id={'iq_ed_' + k} type="number" inputMode="numeric" className="num" label={t('psrc.39') + ' ' + k} value={ed[k] ?? ''} onChange={(e) => setEd({ ...ed, [k]: e.target.value })} />)}</div> : null}
              <Button type="button" tone="primary" className="self-start" onClick={approve} disabled={busy}>{t('psrc.31')}</Button>
            </section>
          ) : null}
          {ss.ok === false && ss.msg ? (
            <Alert tone={ss.pending ? 'bad' : 'warn'}>
              {ss.msg}
              {ss.pending ? <span className="mt-1.5 flex flex-wrap items-center gap-2">{t('psrc.29')} <span className="num">{desc(ss.pending.prices).map(([k, v]) => t('psrc.30') + k + ': ' + f(v)).join(' · ')}</span>
                <Button type="button" tone="primary" onClick={approve} disabled={busy}>{t('psrc.31')}</Button></span> : null}
            </Alert>
          ) : null}
          <p className="text-[13px] text-muted">{ss.attr ? ss.attr + ' — ' : ''}{ATTR} {t('psrc.32')}</p>
        </section>
      ) : <p className="text-[13px] text-muted">{t('psrc.33')}</p>}

      {test ? (
        <section aria-labelledby="tr" className="flex flex-col gap-2 rounded-[14px] border border-line bg-card p-4">
          <h2 id="tr" className="text-title font-bold">{t('psrc.34')}</h2>
          <Alert tone={test.ok ? 'ok' : 'bad'}>{test.message}</Alert>
          {tp.length ? (
            <table className="w-full border-collapse text-start">
              <caption className="text-start text-[13px] font-bold">{t('psrc.35')}</caption>
              <thead><tr><th scope="col" className="border-b border-line p-2 text-start">{t('psrc.36')}</th><th scope="col" className="border-b border-line p-2 text-start">{t('psrc.37')}</th><th scope="col" className="border-b border-line p-2 text-start">{t('psrc.38')}</th></tr></thead>
              <tbody>{tp.map(([c, v]) => <tr key={c}><td className="border-b border-line p-2">{t('psrc.39')} {c}</td><td className="num border-b border-line p-2">{f(v)}</td><td className="num border-b border-line p-2">{test.parsed!.mithqal[c] ? f(test.parsed!.mithqal[c]!) : '—'}</td></tr>)}</tbody>
            </table>
          ) : null}
          {test.parsed?.timestamp ? <p className="text-[13px] text-muted">{t('psrc.40')} {test.parsed.timestamp}</p> : null}
          {test.top_level_keys ? <>
            <p className="text-[13px] text-muted">{t('psrc.41')} <b>{test.top_level_keys.join('، ')}</b> {t('psrc.42')} <b>{(test.data_keys || []).join('، ') || '—'}</b> {t('psrc.43')} <b>{test.via || '—'}</b></p>
            {test.attribution ? <p className="text-[13px] text-muted">{t('psrc.44')} <b>{test.attribution}</b></p> : null}
            {test.license ? <p className="text-[13px] text-muted">{t('psrc.45')} {test.license}</p> : null}
            {test.iraqi_preview ? <><p className="text-[13px] text-muted">{t('psrc.46')}</p><pre dir="ltr" className="overflow-x-auto whitespace-pre-wrap break-all rounded-ctl bg-bg p-2 text-[12px]">{test.iraqi_preview}</pre></> : null}
            <p className="text-[13px] text-muted">{t('psrc.47')}</p>
            <pre dir="ltr" className="overflow-x-auto whitespace-pre-wrap break-all rounded-ctl bg-bg p-2 text-[12px]">{test.preview}</pre>
            {test.ok ? null : <p className="text-[13px] text-muted">{t('psrc.48')}</p>}
          </> : null}
          <p className="text-[13px] text-muted">{t('psrc.49')} {test.requests_today ?? '—'}/100</p>
          <Button type="button" className="self-start" onClick={() => setTest(null)}>{t('common.close')}</Button>
        </section>
      ) : null}
    </AppShell>
  );
}
