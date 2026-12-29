// INV.5 (docs/migration-plan.md «12. INV»، أجوبة المالك 1 إلى 4 و8 و22 و25، 2026-12-29): «معلومات الفاتورة» /app/invoice-info للمالك
// وحده، كـ invoice_info.set في الخادم. خمسة نصوص اختيارية وختم المحل، ولكلٍّ «إظهار في الفاتورة»، ومفتاح «المحل في إقليم كوردستان»
// (محفوظاً، ويُستعمل حين تكتمل الفاتورة باللغتين في INV.9)، ومعاينة رأس الفاتورة وذيلها بما سيُطبع وحده. ثم invoice_info.set في
// الطابور، ويتبعه الجهاز فوراً (infoOf). ولا حفظ قبل أن يقرأ الجهاز معلومات هذا المتجر (infoRead)، فلا يُحفظ الفارغ فوق ما كتبه المالك
// على جهاز آخر. والختم يُصغَّر على الجهاز إلى 400 بكسل PNG، والفحص قبل الطابور برسائل الخادم.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { enqueue } from '../client/index.ts';
import { infoOf, infoProblem, infoRead, printed, STAMP_MAX, STAMP_SIDE, TEXTS, type Info, type ShowKey } from '../invoice/info.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { changed, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';

const NOT_READ_INFO = 'لم تُقرأ معلومات الفاتورة على هذا الجهاز بعد: اتصل بالخادم مرة لتظهر وتُعدَّل.';

/** صورة الختم: أطول ضلع 400 بكسل، PNG فتبقى الخلفية الشفافة. */
function shrink(file: File): Promise<string> {
  return new Promise((ok, bad) => {
    const fail = () => bad(new Error('تعذّرت قراءة الصورة'));
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { bad(new Error('ختم المحل: صورة PNG أو JPEG أو WebP صغيرة')); return; }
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
  const set = (o: Partial<Info>) => { touched.current = true; setMsg(null); setV((x) => ({ ...x, ...o })); };
  const show = (k: ShowKey, on: boolean) => { touched.current = true; setMsg(null); setV((x) => ({ ...x, show: { ...x.show, [k]: on } })); };

  async function pick(file: File | undefined) {
    if (!file) return;
    try {
      const d = await shrink(file);
      if (d.length > STAMP_MAX) { setMsg({ bad: true, text: 'ختم المحل: صورة PNG أو JPEG أو WebP صغيرة' }); return; }
      set({ stamp: d, show: { ...v.show, stamp: true } });
    } catch (e) { setMsg({ bad: true, text: (e as Error).message }); }
  }
  function save(e: FormEvent) {
    e.preventDefault(); setMsg(null);
    const p: Info = { ...v, show: { ...v.show } };
    for (const [k] of TEXTS) p[k] = v[k].trim();
    const bad = infoProblem(p);
    if (bad) { setMsg({ bad: true, text: bad }); return; }
    enqueue(localStorage, 'invoice_info.set', p, undefined, 'معلومات الفاتورة');
    setV(p); touched.current = false; changed(); requestSync(); setMsg({ bad: false, text: 'تم الحفظ' });
  }

  const head = <><p><Link to="/settings">الإدارة</Link></p><h1 className="text-screen font-extrabold">معلومات الفاتورة</h1></>;
  if (!owner) return <AppShell section="admin">{head}<p className="text-muted">المالك وحده يعدّل معلومات الفاتورة.</p></AppShell>;
  const box = 'flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4';
  const pv = printed(v);
  return (
    <AppShell section="admin">
      {head}
      <p className="text-muted">ما تكتبه هنا يظهر في رأس الفاتورة وذيلها. كل حقل اختياري، ولا يُطبع إن تركته فارغاً أو أطفأت إظهاره.</p>
      {!read ? <Alert tone="warn">{NOT_READ_INFO}</Alert> : (
        <form noValidate onSubmit={save} className="flex flex-col gap-4">
          <section aria-labelledby="ii_h" className={box}>
            <h2 id="ii_h" className="text-title font-bold">ما يُطبع على الفاتورة</h2>
            {TEXTS.map(([k, label]) => (
              <div key={k} className="flex flex-col gap-1.5">
                <Field id={'ii_' + k} label={k === 'policy' ? label + ' (سطر واحد)' : label} dir={k === 'phone' ? 'ltr' : undefined} inputMode={k === 'phone' ? 'tel' : undefined} value={v[k]} onChange={(e) => set({ [k]: e.target.value } as Partial<Info>)} />
                <label className="flex items-center gap-2 text-[14px]"><input id={'ii_show_' + k} type="checkbox" checked={v.show[k]} onChange={(e) => show(k, e.target.checked)} /> إظهار في الفاتورة</label>
              </div>
            ))}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="ii_stamp" className="text-[13px] text-muted">ختم المحل (صورة)</label>
              {v.stamp ? <img id="ii_stamp_img" src={v.stamp} alt="ختم المحل" className="h-24 w-24 self-start rounded-ctl border border-line bg-bg object-contain" /> : null}
              <input id="ii_stamp" type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => void pick(e.target.files?.[0])} />
              {v.stamp ? <Button className="self-start" onClick={() => set({ stamp: '' })}>حذف الختم</Button> : null}
              <label className="flex items-center gap-2 text-[14px]"><input id="ii_show_stamp" type="checkbox" checked={v.show.stamp} onChange={(e) => show('stamp', e.target.checked)} /> إظهار في الفاتورة</label>
            </div>
          </section>
          <section aria-labelledby="ii_k" className={box}>
            <h2 id="ii_k" className="text-title font-bold">اللغة</h2>
            <label className="flex items-start gap-2"><input id="ii_kurd" type="checkbox" className="mt-1" checked={v.kurdistan} onChange={(e) => set({ kurdistan: e.target.checked })} /> المحل في إقليم كوردستان (الفاتورة بالكوردية والعربية)</label>
            <p className="text-[13px] text-muted">يُحفظ الآن، وتُطبع الفاتورة باللغتين حين تكتمل نصوصها الكوردية.</p>
          </section>
          <section aria-labelledby="ii_pv" id="ii_preview" className={box}>
            <h2 id="ii_pv" className="text-title font-bold">معاينة رأس الفاتورة وذيلها</h2>
            <div className="flex flex-col items-center gap-1 rounded-ctl border border-dashed border-line p-3 text-center">
              {pv.stamp ? <img src={pv.stamp} alt="" className="h-16 w-16 object-contain" /> : null}
              <p className="font-brand text-[24px] leading-none text-gold-ink">{st.name || 'ذَهَب'}</p>
              {pv.lines.map((l, i) => <p key={i} className="text-[13px] text-muted">{l}</p>)}
              <p className="text-[13px] text-muted">…</p>
              {pv.policy ? <p className="text-[13px]">{pv.policy}</p> : null}
              <p className="text-[12px] text-muted">نسخة رقمية غير قابلة للتعديل.</p>
            </div>
          </section>
          {msg ? <Alert tone={msg.bad ? 'bad' : 'ok'}>{msg.text}</Alert> : null}
          <Button write type="submit" tone="primary" className="self-start">حفظ معلومات الفاتورة</Button>
        </form>
      )}
    </AppShell>
  );
}
