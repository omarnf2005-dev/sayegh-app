// INV.5 (docs/migration-plan.md «12. INV»، أجوبة المالك 1 إلى 4 و8 و22 و25، 2026-12-29): «معلومات الفاتورة» /app/invoice-info للمالك
// وحده، كـ invoice_info.set في الخادم. خمسة نصوص اختيارية وختم المحل، ولكلٍّ «إظهار في الفاتورة»، ومفتاح «المحل في إقليم كوردستان»
// (محفوظاً، ويُستعمل حين تكتمل الفاتورة باللغتين في INV.9)، ومعاينة رأس الفاتورة وذيلها بما سيُطبع وحده. ثم invoice_info.set في
// الطابور، ويتبعه الجهاز فوراً (infoOf). ولا حفظ قبل أن يقرأ الجهاز معلومات هذا المتجر (infoRead)، فلا يُحفظ الفارغ فوق ما كتبه المالك
// على جهاز آخر. والختم يُصغَّر على الجهاز إلى 400 بكسل PNG، والفحص قبل الطابور برسائل الخادم.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { enqueue } from '../client/index.ts';
import { infoOf, infoProblem, infoRead, printed, pullInvoiceInfo, STAMP_MAX, STAMP_SIDE, TEXTS, type Info, type Logo, type ShowKey } from '../invoice/info.ts';
import { shrinkLogo } from '../invoice/logo.ts';
import { api, msg as errText } from './session.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { changed, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';
import { t } from '../i18n/t.ts';
import { it } from '../invoice/lang.ts';
import { useInvLang } from './useInvLang.ts';

const NOT_READ_INFO = t('invinfo.1');

/** صورة الختم: أطول ضلع 400 بكسل، PNG فتبقى الخلفية الشفافة. */
function shrink(file: File): Promise<string> {
  return new Promise((ok, bad) => {
    const fail = () => bad(new Error(t('invinfo.2')));
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { bad(new Error(t('invinfo.3'))); return; }
    const r = new FileReader();
    r.onerror = fail;
    r.onload = () => {
      const im = new Image();
      im.onerror = fail;
      im.onload = () => {
        try {
          const k = Math.min(1, STAMP_SIDE / Math.max(im.width, im.height)), c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(im.width * k)); c.height = Math.max(1, Math.round(im.height * k));
          const x = c.getContext('2d'); if (!x) throw new Error('no canvas');
          x.drawImage(im, 0, 0, c.width, c.height); ok(c.toDataURL('image/png'));
        } catch { fail(); }
      };
      im.src = String(r.result);
    };
    r.readAsDataURL(file);
  });
}

export function InvoiceInfo() {
  const s = useStored(), owner = s.auth?.user.role === 'owner', st = (s.st || {}) as { name?: string };
  const cur = infoOf(localStorage), read = infoRead(localStorage);
  const [v, setV] = useState<Info>(cur);
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const touched = useRef(false), key = JSON.stringify(cur);
  useEffect(() => { if (!touched.current) setV(cur); }, [key]);
  const L = useInvLang(v); // L.13.1: المعاينة بلغة الفاتورة كما المربع الآن
  const set = (o: Partial<Info>) => { touched.current = true; setMsg(null); setV((x) => ({ ...x, ...o })); };
  const show = (k: ShowKey, on: boolean) => { touched.current = true; setMsg(null); setV((x) => ({ ...x, show: { ...x.show, [k]: on } })); };

  async function pick(file: File | undefined) {
    if (!file) return;
    try {
      const d = await shrink(file);
      if (d.length > STAMP_MAX) { setMsg({ bad: true, text: t('invinfo.3') }); return; }
      set({ stamp: d, show: { ...v.show, stamp: true } });
    } catch (e) { setMsg({ bad: true, text: (e as Error).message }); }
  }
  const [lgNew, setLgNew] = useState(''), [lgMsg, setLgMsg] = useState<{ bad: boolean; text: string } | null>(null), [lgBusy, setLgBusy] = useState(false);
  const lgSet = (o: Partial<Logo>) => { touched.current = true; setMsg(null); setV((x) => ({ ...x, logo: { ...x.logo, ...o } })); };
  async function pickLogo(file: File | undefined) {
    setLgMsg(null); setLgNew('');
    if (!file) return;
    try { setLgNew(await shrinkLogo(file)); } catch (e) { setLgMsg({ bad: true, text: (e as Error).message }); }
  }
  // الرفع والحذف متصلاً بمسار /store-logo، ثم قراءة معلومات الفاتورة لتصل الصورة إلى ذاكرة الجهاز
  async function sendLogo(logo: string) {
    setLgMsg(null); setLgBusy(true);
    try {
      await api('POST', '/store-logo', { logo });
      await pullInvoiceInfo(localStorage, api); changed();
      const now = infoOf(localStorage).logo;
      setV((x) => ({ ...x, logo: { ...x.logo, ver: now.ver, data: now.data } }));
      setLgNew(''); setLgMsg({ bad: false, text: logo ? t('invinfo.31') : t('invinfo.32') });
    } catch (e) {
      const x = e as { net?: boolean };
      setLgMsg({ bad: true, text: x && x.net ? t('invinfo.40') : errText(e) });
    } finally { setLgBusy(false); }
  }
  function save(e: FormEvent) {
    e.preventDefault(); setMsg(null);
    const p: Info = { ...v, show: { ...v.show } };
    for (const [k] of TEXTS) p[k] = v[k].trim();
    const bad = infoProblem(p);
    if (bad) { setMsg({ bad: true, text: bad }); return; }
    // L.2: الشعار نفسه بمساره، ومفاتيحه الثلاثة في العملية؛ فلا تدخل الصورة الطابور
    const { logo, ...rest } = p;
    enqueue(localStorage, 'invoice_info.set', { ...rest, logo_docs: logo.docs, logo_header: logo.header, logo_grey: logo.grey }, undefined, t('invinfo.4'));
    setV(p); touched.current = false; changed(); requestSync(); setMsg({ bad: false, text: t('invinfo.5') });
  }

  const head = <><p><Link to="/settings">{t('invinfo.6')}</Link></p><h1 className="text-screen font-extrabold">{t('invinfo.4')}</h1></>;
  if (!owner) return <AppShell section="admin">{head}<p className="text-muted">{t('invinfo.7')}</p></AppShell>;
  const box = 'flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4';
  const pv = printed(v, L);
  return (
    <AppShell section="admin">
      {head}
      <p className="text-muted">{t('invinfo.8')}</p>
      {!read ? <Alert tone="warn">{NOT_READ_INFO}</Alert> : (
        <form noValidate onSubmit={save} className="flex flex-col gap-4">
          <section aria-labelledby="ii_h" className={box}>
            <h2 id="ii_h" className="text-title font-bold">{t('invinfo.9')}</h2>
            {TEXTS.map(([k, label]) => (
              <div key={k} className="flex flex-col gap-1.5">
                <Field id={'ii_' + k} label={k === 'policy' ? label + ' ' + t('invinfo.10') : label} dir={k === 'phone' ? 'ltr' : undefined} inputMode={k === 'phone' ? 'tel' : undefined} value={v[k]} onChange={(e) => set({ [k]: e.target.value } as Partial<Info>)} />
                <label className="flex items-center gap-2 text-[14px]"><input id={'ii_show_' + k} type="checkbox" checked={v.show[k]} onChange={(e) => show(k, e.target.checked)} /> {t('invinfo.11')}</label>
              </div>
            ))}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="ii_stamp" className="text-[13px] text-muted">{t('invinfo.12')}</label>
              {v.stamp ? <img id="ii_stamp_img" src={v.stamp} alt={t('invinfo.13')} className="h-24 w-24 self-start rounded-ctl border border-line bg-bg object-contain" /> : null}
              <input id="ii_stamp" type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => void pick(e.target.files?.[0])} />
              {v.stamp ? <Button className="self-start" onClick={() => set({ stamp: '' })}>{t('invinfo.14')}</Button> : null}
              <label className="flex items-center gap-2 text-[14px]"><input id="ii_show_stamp" type="checkbox" checked={v.show.stamp} onChange={(e) => show('stamp', e.target.checked)} /> {t('invinfo.11')}</label>
            </div>
          </section>
          <section aria-labelledby="ii_lg" className={box}>
            <h2 id="ii_lg" className="text-title font-bold">{t('invinfo.25')}</h2>
            <p className="text-[13px] text-muted">{t('invinfo.27')}</p>
            {lgNew || v.logo.data ? (
              <figure className="flex flex-col items-start gap-1">
                <img id="ii_logo_img" src={lgNew || v.logo.data} alt={t('invinfo.25')} className="h-16 max-w-[220px] rounded-ctl border border-line bg-bg object-contain p-1" />
                {lgNew ? <figcaption className="text-[13px] text-muted">{t('invinfo.28')}</figcaption> : null}
              </figure>
            ) : null}
            <label htmlFor="ii_logo" className="text-[13px] text-muted">{t('invinfo.26')}</label>
            <input id="ii_logo" type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => void pickLogo(e.target.files?.[0])} />
            <div className="flex flex-wrap gap-2">
              {lgNew ? <Button id="ii_logo_save" tone="primary" disabled={lgBusy} onClick={() => void sendLogo(lgNew)}>{t('invinfo.29')}</Button> : null}
              {v.logo.data && !lgNew ? <Button id="ii_logo_del" disabled={lgBusy} onClick={() => void sendLogo('')}>{t('invinfo.30')}</Button> : null}
            </div>
            {lgMsg ? <Alert tone={lgMsg.bad ? 'bad' : 'ok'}>{lgMsg.text}</Alert> : null}
            <label className="flex items-center gap-2 text-[14px]"><input id="ii_logo_header" type="checkbox" checked={v.logo.header} onChange={(e) => lgSet({ header: e.target.checked })} /> {t('invinfo.33')}</label>
            <label className="flex items-center gap-2 text-[14px]"><input id="ii_logo_docs" type="checkbox" checked={v.logo.docs} onChange={(e) => lgSet({ docs: e.target.checked })} /> {t('invinfo.34')}</label>
            <label className="flex items-center gap-2 text-[14px]"><input id="ii_logo_grey" type="checkbox" checked={v.logo.grey} onChange={(e) => lgSet({ grey: e.target.checked })} /> {t('invinfo.35')}</label>
          </section>
          <section aria-labelledby="ii_k" className={box}>
            <h2 id="ii_k" className="text-title font-bold">{t('invinfo.15')}</h2>
            <label className="flex items-start gap-2"><input id="ii_kurd" type="checkbox" className="mt-1" checked={v.kurdistan} onChange={(e) => set({ kurdistan: e.target.checked })} /> {t('invinfo.16')}</label>
            <p className="text-[13px] text-muted">{t('invinfo.17')}</p>
          </section>
          <section aria-labelledby="ii_q" className={box}>
            <h2 id="ii_q" className="text-title font-bold">{t('invinfo.22')}</h2>
            <label className="flex items-start gap-2"><input id="ii_qr" type="checkbox" className="mt-1" checked={v.qr} onChange={(e) => set({ qr: e.target.checked })} /> {t('invinfo.23')}</label>
            <p className="text-[13px] text-muted">{t('invinfo.24')}</p>
          </section>
          <section aria-labelledby="ii_pv" id="ii_preview" className={box}>
            <h2 id="ii_pv" className="text-title font-bold">{t('invinfo.18')}</h2>
            <div className="flex flex-col items-center gap-1 rounded-ctl border border-dashed border-line p-3 text-center">
              {pv.logo ? <img id="ii_pv_logo" src={pv.logo} alt="" className={'logo-doc h-14 max-w-[200px] object-contain' + (pv.grey ? ' logo-grey' : '')} /> : null}
              {pv.stamp ? <img src={pv.stamp} alt="" className="h-16 w-16 object-contain" /> : null}
              <p className="font-brand text-[24px] leading-none text-gold-ink">{st.name || it(L, 'invinfo.19')}</p>
              {pv.lines.map((l, i) => <p key={i} className="text-[13px] text-muted">{l}</p>)}
              <p className="text-[13px] text-muted">…</p>
              {pv.policy ? <p className="text-[13px]">{pv.policy}</p> : null}
              <p className="whitespace-pre-line text-[12px] text-muted">{it(L, 'invinfo.20')}</p>
            </div>
          </section>
          {msg ? <Alert tone={msg.bad ? 'bad' : 'ok'}>{msg.text}</Alert> : null}
          <Button write type="submit" tone="primary" className="self-start">{t('invinfo.21')}</Button>
        </form>
      )}
    </AppShell>
  );
}
