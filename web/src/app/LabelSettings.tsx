// M3.4c.2 (docs/migration-plan.md «M3.4c: PR plan»، موافقة المالك الصريحة 2026-12-24): قسم «ملصقات الباركود» في إعدادات المتجر،
// للمالك وحده كما labels.set في الخادم. التفعيل (معطّل افتراضياً) والمقاس والرمز ودقة الطابعة والإزاحة للمعايرة، ثم labels.set في
// الطابور بالقيم كلها، والإعداد على الجهاز يتبعه فوراً (labelsOf). ولا حفظ قبل أن يقرأ الجهاز إعداد هذا المتجر (labelsRead)، فلا تُحفظ
// القيم الافتراضية فوق ما اختاره المالك على جهاز آخر. ويقول القسم أي رمز يُطبع لباركود القطعة العادي (GD) بالاختيار الحالي وبأي مقاس
// (fit في sizes.ts)، فيعرف المالك قبل الطباعة. ومنذ M3.4c.3 «ملصق تجريبي» يطبع ملصقاً بالإعداد المحفوظ للمعايرة، ولا يُسجَّل.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { enqueue } from '../client/index.ts';
import { labelsOf, labelsRead, type Settings } from '../labels/state.ts';
import { CODES, DPIS, SIZES, fit, sizeOf, type CodeChoice } from '../labels/sizes.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { changed, useStored } from './store-hook.ts';
import { setJob } from '../labels/job.ts';
import { navigate } from './route.ts';
import { requestSync } from './useSync.ts';

const CODE_NAME: Record<CodeChoice, string> = { auto: 'تلقائي (Code128 حيث يتّسع، وإلا QR)', code128: 'Code128 (خطي)', qr: 'QR (مربّع)' };
/** أي رمز يُطبع لباركود القطعة العادي (GD وثمانية أحرف) بالاختيار، بجملة للمالك. */
export function symbolNote(x: Settings): string {
  const z = sizeOf(x.size);
  if (!z) return '';
  const r = fit('GD3f2a1b9c', z, x.dpi, x.code), mm1 = (n: number) => n.toFixed(1);
  if (r.kind === 'code128') return `يُطبع باركود القطعة العادي Code128 خطياً بعرض ${mm1(r.widthMm)} ملم.`;
  if (r.kind === 'qr') return `يُطبع باركود القطعة العادي رمز QR مربّعاً بضلع ${mm1(r.sideMm)} ملم${r.why === 'too_wide' ? '، لأن Code128 لا يتّسع في هذا المقاس' : ''}.`;
  return 'لا يتّسع رمز باركود القطعة العادي في هذا المقاس.';
}
const mm = (dx: number) => (dx / 10).toFixed(1);

export function LabelSettings() {
  const s = useStored(); // يعاد الرسم حين يتغيّر التخزين (المزامنة أو الطابور)
  const test = () => { setJob(s.auth?.store_id || '', { ids: [], test: true, back: '/store-settings' }); navigate('/labels/print'); };
  const cur = labelsOf(localStorage).settings, read = labelsRead(localStorage);
  const [v, setV] = useState({ ...cur, dxs: mm(cur.dx) });
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const touched = useRef(false), key = JSON.stringify(cur);
  useEffect(() => { if (!touched.current) setV({ ...cur, dxs: mm(cur.dx) }); }, [key]);
  const set = (o: Partial<typeof v>) => { touched.current = true; setMsg(null); setV((x) => ({ ...x, ...o })); };

  function save(e: FormEvent) {
    e.preventDefault(); setMsg(null);
    const raw = v.dxs.trim();
    if (!/^-?\d(\.\d)?$/.test(raw) || Math.abs(Number(raw)) > 3) { setMsg({ bad: true, text: 'الإزاحة من −3.0 إلى 3.0 ملم، برقم عشري واحد على الأكثر' }); return; }
    const dx = Math.round(Number(raw) * 10); // raw برقم عشري واحد على الأكثر، فالضرب في 10 عدد صحيح ولا تقريب
    const p = { on: v.on, size: v.size, code: v.code, dpi: v.dpi, dx };
    enqueue(localStorage, 'labels.set', p, undefined, (v.on ? 'تفعيل' : 'تعطيل') + ' ملصقات الباركود');
    touched.current = false; changed(); requestSync(); setMsg({ bad: false, text: 'حُفظ إعداد الملصقات' });
  }

  const box = 'flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4', sel = 'min-h-[44px] rounded-ctl border border-line bg-bg px-3 text-ink';
  return (
    <section aria-labelledby="h_lb" className={box}>
      <h2 id="h_lb" className="text-title font-bold">ملصقات الباركود</h2>
      <p className="text-[13px] text-muted">اختيارية: فعّلها إن كانت لديك طابعة ملصقات. وهي معطّلة يعمل التطبيق كما هو، والباركود يُمسح بالقارئ كالعادة.</p>
      {!read ? <Alert tone="warn">لم يُقرأ إعداد الملصقات على هذا الجهاز بعد: اتصل بالخادم مرة ليظهر ويُعدَّل.</Alert> : (
        <form noValidate onSubmit={save} className="flex flex-col gap-3">
          <label className="flex items-start gap-2"><input id="lb_on" type="checkbox" className="mt-1" checked={v.on} onChange={(e) => set({ on: e.target.checked })} /> تفعيل طباعة ملصقات الباركود</label>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="flex flex-col gap-1 text-[13px] text-muted">مقاس الملصق
              <select id="lb_size" className={sel} value={v.size} onChange={(e) => set({ size: e.target.value })}>{SIZES.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}</select></label>
            <label className="flex flex-col gap-1 text-[13px] text-muted">نوع الرمز
              <select id="lb_code" className={sel} value={v.code} onChange={(e) => set({ code: e.target.value as CodeChoice })}>{CODES.map((c) => <option key={c} value={c}>{CODE_NAME[c]}</option>)}</select></label>
            <label className="flex flex-col gap-1 text-[13px] text-muted">دقة الطابعة
              <select id="lb_dpi" className={sel} value={v.dpi} onChange={(e) => set({ dpi: Number(e.target.value) })}>{DPIS.map((d) => <option key={d} value={d}>{d} نقطة في البوصة</option>)}</select></label>
            <label className="flex flex-col gap-1 text-[13px] text-muted">إزاحة أفقية للمعايرة (ملم)
              <input id="lb_dx" inputMode="decimal" dir="ltr" className={sel + ' num'} value={v.dxs} onChange={(e) => set({ dxs: e.target.value })} /></label>
          </div>
          <p id="lb_sym" className="text-[13px] text-ink">{symbolNote(v)}</p>
          {msg ? <Alert tone={msg.bad ? 'bad' : 'ok'}>{msg.text}</Alert> : null}
          <div className="flex flex-wrap gap-2">
            <Button write type="submit" tone="primary">حفظ إعداد الملصقات</Button>
            <Button id="lb_test" onClick={test}>ملصق تجريبي بالإعداد المحفوظ</Button>
          </div>
          <p className="text-[13px] text-muted">على الملصق: الرمز ونص الباركود والوزن والعيار واسم المتجر. والطباعة من المتصفح على طابعة الملصقات المعرّفة في الجهاز. كل تعديل يُسجَّل في التدقيق.</p>
        </form>
      )}
    </section>
  );
}
