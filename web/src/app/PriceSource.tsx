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

type Status = { ok?: boolean; msg?: string; t?: number; last_ok_t?: number; req?: { n: number }; attr?: string; pending?: { prices: Record<string, number> } };
type Store = { price_source?: string; iqw_has_key?: boolean; iqw_interval?: number; iqw_override_h?: number; iqw_license?: number | boolean; iqw_pause_until?: number; iqw_status?: Status };
type Test = {
  ok: boolean; message: string; parsed?: { prices: Record<string, number>; mithqal: Record<string, number>; timestamp?: string }; top_level_keys?: string[]; data_keys?: string[];
  via?: string; attribution?: string; license?: string; iraqi_preview?: string; preview?: string; requests_today?: number;
};
const ATTR = <a href="https://iraqsm.com" target="_blank" rel="noopener" className="underline">البيانات من IQWealth — iraqsm.com</a>;
const LICENSE = 'أقرّ بأنني أستخدم الخطة المجانية (للاستخدام الشخصي وغير التجاري) لأغراض التطوير والتجربة فقط، وسأنتقل إلى خطة تجارية أو إذن مكتوب قبل أي استخدام تجاري أو تشغيل متاجر أخرى.';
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
  // الحقول من إعدادات المتجر المخزَّنة، وتتبع ما تقرؤه المزامنة (الشاشة تُفتح قبل أن تصل) ما لم يبدأ المالك التعديل،
  // فلا يحفظ المالك القيم الافتراضية فوق إعداداته
  const touched = useRef(false), key0 = JSON.stringify([st.price_source, st.iqw_interval, st.iqw_override_h, st.iqw_license]);
  useEffect(() => {
    if (touched.current) return;
    setSrc(st.price_source === 'iqwealth' ? 'iqwealth' : 'manual'); setIv(String(st.iqw_interval || 30)); setOh(String(st.iqw_override_h || 6)); setAck(!!st.iqw_license);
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
    const { body } = await api('POST', '/prices/sync-now', {}) as { body: { ok?: boolean; applied?: boolean; msg?: string } };
    await refresh();
    setNote(body.ok ? { bad: false, text: body.applied ? 'تم جلب الأسعار وتطبيقها' : 'الأسعار محدّثة — لا تغيير' } : { bad: true, text: body.msg || 'تعذّر الجلب' });
  };
  const save = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    const b: Record<string, unknown> = { source: src, interval: +iv, override_h: +oh, license: ack };
    if (key.trim()) b.api_key = key.trim();
    await api('POST', '/prices/source', b);
    setKey(''); touched.current = false; await refresh(); setNote({ bad: false, text: 'حُفظ مصدر الأسعار' });
    if (src === 'iqwealth') await syncNow();
  }); };
  const testIt = () => void run(async () => {
    const { body } = await api('POST', '/prices/test', key.trim() ? { api_key: key.trim() } : {});
    setTest(body as unknown as Test);
  });
  const approve = () => void run(async () => { await api('POST', '/prices/apply-pending', {}); await refresh(); setNote({ bad: false, text: 'اعتُمدت الأسعار' }); });

  const head = <><p><Link to="/settings">الإدارة</Link> · <Link to="/prices">سعر اليوم</Link></p><h1 className="text-screen font-extrabold">مصدر الأسعار</h1></>;
  if (!owner) return <AppShell section="admin">{head}<p className="text-muted">المالك وحده يضبط مصدر الأسعار.</p></AppShell>;
  if (!hasRead(s)) return <AppShell section="admin">{head}<Alert tone="warn">{NOT_READ}</Alert></AppShell>;
  const tp = test?.parsed ? desc(test.parsed.prices) : [];
  return (
    <AppShell section="admin">
      {head}
      <form noValidate onSubmit={save} className="flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4">
        <div className="grid gap-3 md:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="iq_src" className="text-[13px] text-muted">المصدر</label>
            <select id="iq_src" value={src} onChange={(e) => edit(setSrc)(e.target.value)} className="min-h-[46px] rounded-ctl border border-line bg-bg px-3">
              <option value="manual">يدوي</option><option value="iqwealth">IQWealth تلقائي</option>
            </select>
          </div>
          <Field id="iq_key" type="password" autoComplete="off" placeholder="iqw_…" dir="ltr" label={'مفتاح API' + (st.iqw_has_key ? ' (محفوظ ✓ — اتركه فارغاً للإبقاء)' : '')} value={key} onChange={(e) => setKey(e.target.value)} />
          <Field id="iq_iv" type="number" inputMode="numeric" className="num" label="الجلب كل (دقيقة 20–720)" value={iv} onChange={(e) => edit(setIv)(e.target.value)} />
          <Field id="iq_oh" type="number" inputMode="numeric" className="num" label="إيقاف الجلب بعد تعديل يدوي (ساعات)" value={oh} onChange={(e) => edit(setOh)(e.target.value)} />
        </div>
        <label className="flex items-start gap-2 text-[13px]"><input id="iq_ack" type="checkbox" className="mt-1" checked={ack} onChange={(e) => edit(setAck)(e.target.checked)} /> {LICENSE}</label>
        {note ? <Alert tone={note.bad ? 'bad' : 'ok'}>{note.text}</Alert> : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" tone="primary" disabled={busy}>حفظ</Button>
          <Button type="button" onClick={testIt} disabled={busy}>اختبار الاتصال</Button>
          {on ? <Button type="button" onClick={() => void run(syncNow)} disabled={busy}>جلب الآن</Button> : null}
        </div>
      </form>

      {on ? (
        <section aria-label="حالة الجلب" className="flex flex-col gap-2">
          <p className="text-[13px] text-muted">
            {ss.last_ok_t ? 'آخر جلب ناجح: ' + dt(ss.last_ok_t) + ' ' + tm(ss.last_ok_t) : 'لم يتم جلب ناجح بعد'}
            {ss.t ? ' · آخر محاولة ' + tm(ss.t) : ''}{ss.req ? ' · طلبات اليوم ' + ss.req.n + '/100' : ''}
            {pause ? <b>{' · الجلب موقوف مؤقتاً حتى ' + tm(st.iqw_pause_until!) + ' بعد تعديلك اليدوي'}</b> : null}
          </p>
          {ss.ok === false && ss.msg ? (
            <Alert tone={ss.pending ? 'bad' : 'warn'}>
              {ss.msg}
              {ss.pending ? <span className="mt-1.5 flex flex-wrap items-center gap-2">الجديد: <span className="num">{desc(ss.pending.prices).map(([k, v]) => 'ع' + k + ': ' + f(v)).join(' · ')}</span>
                <Button type="button" tone="primary" onClick={approve} disabled={busy}>اعتماد الأسعار الجديدة</Button></span> : null}
            </Alert>
          ) : null}
          <p className="text-[13px] text-muted">{ss.attr ? ss.attr + ' — ' : ''}{ATTR} (شرط الخطة المجانية). عند فشل الجلب يبقى آخر سعر مع تنبيه، ويمكنك تثبيت سعر يدوياً متى شئت.</p>
        </section>
      ) : <p className="text-[13px] text-muted">اختر «IQWealth تلقائي» وأدخل مفتاحك لجلب أسعار 24 و22 و21 و18 تلقائياً (14 و9 تبقى يدوية).</p>}

      {test ? (
        <section aria-labelledby="tr" className="flex flex-col gap-2 rounded-[14px] border border-line bg-card p-4">
          <h2 id="tr" className="text-title font-bold">نتيجة اختبار الاتصال</h2>
          <Alert tone={test.ok ? 'ok' : 'bad'}>{test.message}</Alert>
          {tp.length ? (
            <table className="w-full border-collapse text-start">
              <caption className="text-start text-[13px] font-bold">الأسعار التي فسّرها النظام</caption>
              <thead><tr><th scope="col" className="border-b border-line p-2 text-start">العيار</th><th scope="col" className="border-b border-line p-2 text-start">سعر الغرام</th><th scope="col" className="border-b border-line p-2 text-start">سعر المثقال</th></tr></thead>
              <tbody>{tp.map(([c, v]) => <tr key={c}><td className="border-b border-line p-2">عيار {c}</td><td className="num border-b border-line p-2">{f(v)}</td><td className="num border-b border-line p-2">{test.parsed!.mithqal[c] ? f(test.parsed!.mithqal[c]!) : '—'}</td></tr>)}</tbody>
            </table>
          ) : null}
          {test.parsed?.timestamp ? <p className="text-[13px] text-muted">وقت المصدر: {test.parsed.timestamp}</p> : null}
          {test.top_level_keys ? <>
            <p className="text-[13px] text-muted">الحقول العليا: <b>{test.top_level_keys.join('، ')}</b> · حقول data: <b>{(test.data_keys || []).join('، ') || '—'}</b> · مصدر الأسعار المقروءة: <b>{test.via || '—'}</b></p>
            {test.attribution ? <p className="text-[13px] text-muted">الإسناد المطلوب من المزوّد: <b>{test.attribution}</b></p> : null}
            {test.license ? <p className="text-[13px] text-muted">الترخيص: {test.license}</p> : null}
            {test.iraqi_preview ? <><p className="text-[13px] text-muted">فرع «iraqi» في الاستجابة (لم يُستخدم كسعر حالي):</p><pre dir="ltr" className="overflow-x-auto whitespace-pre-wrap break-all rounded-ctl bg-bg p-2 text-[12px]">{test.iraqi_preview}</pre></> : null}
            <p className="text-[13px] text-muted">نص الاستجابة كما وصل (أول 700 حرف):</p>
            <pre dir="ltr" className="overflow-x-auto whitespace-pre-wrap break-all rounded-ctl bg-bg p-2 text-[12px]">{test.preview}</pre>
            {test.ok ? null : <p className="text-[13px] text-muted">إن لم تظهر الأسعار فأرسل هذا النص كما هو لضبط القارئ على الصيغة الفعلية.</p>}
          </> : null}
          <p className="text-[13px] text-muted">طلبات اليوم: {test.requests_today ?? '—'}/100</p>
          <Button type="button" className="self-start" onClick={() => setTest(null)}>إغلاق</Button>
        </section>
      ) : null}
    </AppShell>
  );
}
