// M3.2.4 (خطة M3.2): إعدادات المتجر، بسلوك V.st وsaveSt2 في public/mods1.js، للمالك وحده كما القديمة والخادم (settings.set للمالك):
// واتساب المدير ومفتاح الدولة، والوسم والكسر والمثقال والعملة، وحدود الامتثال والورشة والمورد والتركّز، وشرط هوية الزبون (aml_enforce)،
// والتحقق من POS، وقوالب رسائل واتساب. ثم settings.set في الطابور بالحمولة نفسها والتحديث المحلي نفسه، ثم المزامنة.
// وفرقان عن القديمة: (1) القرار 36، لا تقريب: saveSt2 يقرّب الأعداد الصحيحة بصمت ويرفض بـ «تحقّق من القيم المدخلة» وحدها، والجديدة
// ترفض الكسر والفارغ وما خرج عن حدود الخادم برسالة تسمّي الحقل وحدّيه. (2) لا حفظ قبل أن يقرأ الجهاز حالة هذا المتجر (hasRead)،
// والحقول تتبع ما تقرؤه المزامنة ما لم يبدأ المالك التعديل، فلا تُحفظ القيم الافتراضية فوق إعداداته (مراجعة المنسّق بعد #210).
// وإيقاف شرط هوية الزبون المفعّل يطلب تأكيداً بنص تنبيه القديمة قبل الإرسال، وتشغيله لا يطلب.
// ومنذ M3.4c.2 قسم «ملصقات الباركود» بنموذجه وحفظه (LabelSettings.tsx)، بعد نموذج الإعدادات.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { enqueue, update } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { Link } from '../ui/Link.tsx';
import { AppShell } from './AppShell.tsx';
import { LabelSettings } from './LabelSettings.tsx';
import { f } from './format.ts';
import { changed, hasRead, NOT_READ, useStored } from './store-hook.ts';
import { TPL_DEF, TPL_KEYS, TPL_LBL } from './templates.ts';
import { requestSync } from './useSync.ts';
import { cur } from './currency.ts';

type St = Record<string, unknown> & { name?: string; tpl?: string; dial_code?: string; aml_usd?: number; usd_rate?: number; currency?: string; aml_enforce?: number };
// الحقول العددية بحدود الخادم (settings.set في lib/domain/ext.ts) وافتراضيات القديمة (0: بلا افتراضي)؛ int: عدد صحيح
const NUM: [key: string, label: string, lo: number, hi: number, int: boolean, def: number][] = [
  ['stamp_fee', 'رسم الوسم لكل قطعة', 0, 1e7, true, 0],
  ['scrap_pct', 'سعر شراء الكسر (% من سعر اليوم)', 50, 100, true, 93],
  ['mithqal_g', 'وزن المثقال (غرام)', 1, 20, false, 5],
  ['aml_usd', 'حد طلب هوية الزبون (دولار)', 1, 1e7, true, 0],
  ['usd_rate', 'سعر صرف الدولار', 100, 1e5, true, 0],
  ['waste_max_pct', 'أقصى هدر مقبول في الورشة (%)', 0.1, 50, false, 3],
  ['po_tol_pct', 'سماح فرق وزن المورد (%)', 0, 20, false, 0.5],
  ['lead_days', 'مدة التوريد الافتراضية (يوم)', 1, 120, true, 7],
  ['conc_pct', 'حد تنبيه التركّز (%)', 10, 100, true, 50],
];
const N = (n: number) => n.toLocaleString('en-US');
const AML_WARN = 'تعطيل هذه القاعدة مسؤوليتك. فعّلها إن كانت الجهات الرقابية تلزمك بتسجيل بيانات الزبائن عند بلوغ الحد.';
// إيقاف شرط هوية الزبون يطلب تأكيداً صريحاً بنص تنبيه القديمة، وتشغيله لا يطلب (مراجعة المنسّق على #212)
export const AML_OFF_CONFIRM = AML_WARN + '\n\nإيقاف شرط هوية الزبون عند بلوغ الحد القانوني؟';
const tplOf = (st: St, k: string): string => { try { const t = JSON.parse(st.tpl || '{}') as Record<string, string>; return t[k] || TPL_DEF[k]!; } catch { return TPL_DEF[k]!; } };
/** waNum في mods1.js: الأرقام وحدها، و00 في البداية يُحذف، و0 في البداية أو رقم قصير يأخذ مفتاح الدولة. */
const waNum = (p: string, dc: string): string => {
  let d = String(p || '').replace(/\D/g, ''); if (!d) return ''; d = d.replace(/^00/, '');
  if (d.startsWith('0')) d = dc + d.slice(1); else if (!d.startsWith(dc) && d.length <= 10) d = dc + d;
  return d;
};
const fromSt = (st: St): Record<string, string | boolean> => {
  const v: Record<string, string | boolean> = {
    manager_wa: String(st.manager_wa || ''), dial_code: String(st.dial_code || '964'), currency: cur({ st }),
    aml_enforce: !!st.aml_enforce, pos_verify: !!st.pos_verify,
  };
  // الافتراضيات كما V.st: s.scrap_pct||93 وs.mithqal_g||5 وs.waste_max_pct||3 وs.lead_days||7 وs.conc_pct||50، وs.po_tol_pct??0.5، وبلا افتراضي للباقي
  for (const [k, , , , , def] of NUM) v[k] = String(k === 'po_tol_pct' ? (st[k] ?? def) : def ? ((st[k] as number) || def) : (st[k] ?? ''));
  for (const k of TPL_KEYS) v['tp_' + k] = tplOf(st, k);
  return v;
};

export function StoreSettings() {
  const s = useStored();
  const st = (s.st || {}) as St, owner = s.auth?.user.role === 'owner';
  const [vals, setVals] = useState(() => fromSt(st));
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const touched = useRef(false), key = JSON.stringify(st);
  useEffect(() => { if (!touched.current) setVals(fromSt(st)); }, [key]);
  const set = (k: string, v: string | boolean) => { touched.current = true; setVals((o) => ({ ...o, [k]: v })); };
  const str = (k: string) => String(vals[k] ?? '');

  function save(e: FormEvent) {
    e.preventDefault(); setMsg(null);
    const v: Record<string, unknown> = {};
    for (const [k, label, lo, hi, int] of NUM) {
      const raw = str(k).trim(), n = Number(raw);
      if (raw === '' || !Number.isFinite(n) || (int && !Number.isSafeInteger(n)) || n < lo || n > hi) {
        setMsg({ bad: true, text: `${label}: ${int ? 'عدد صحيح' : 'رقم'} من ${N(lo)} إلى ${N(hi)}` }); return;
      }
      v[k] = n;
    }
    const currency = str('currency').trim(), dial = str('dial_code').replace(/\D/g, ''), mwa = str('manager_wa').trim();
    if (!currency || currency.length > 10) { setMsg({ bad: true, text: 'رمز العملة مطلوب، وعشرة أحرف على الأكثر' }); return; }
    if (!/^\d{1,4}$/.test(dial)) { setMsg({ bad: true, text: 'مفتاح الدولة من رقم إلى أربعة أرقام' }); return; }
    const wa = mwa ? waNum(mwa, String(st.dial_code || '964')) : '';
    if (wa && (wa.length < 8 || wa.length > 15)) { setMsg({ bad: true, text: 'رقم واتساب المدير غير صالح' }); return; }
    Object.assign(v, { currency, dial_code: dial, manager_wa: wa, pos_verify: vals.pos_verify ? 1 : 0 });
    if (owner) v.aml_enforce = vals.aml_enforce ? 1 : 0;
    if (st.aml_enforce && v.aml_enforce === 0 && !confirm(AML_OFF_CONFIRM)) { setMsg({ bad: true, text: 'لم يُحفظ شيء: شرط هوية الزبون ما زال مفعّلاً' }); return; }
    const t: Record<string, string> = {};
    for (const k of TPL_KEYS) { const x = str('tp_' + k).trim(); if (x && x !== TPL_DEF[k]) t[k] = x; }
    v.tpl = Object.keys(t).length ? JSON.stringify(t) : '';
    enqueue(localStorage, 'settings.set', v, undefined, 'إعدادات المتجر');
    update(localStorage, (x) => { Object.assign(x.st as object, v); });
    touched.current = false; changed(); requestSync(); setMsg({ bad: false, text: 'حُفظت الإعدادات' });
  }

  const head = <><p><Link to="/settings">الإدارة</Link></p><h1 className="text-screen font-extrabold">إعدادات المتجر</h1></>;
  if (!owner) return <AppShell section="admin">{head}<p className="text-muted">المالك وحده يعدّل إعدادات المتجر.</p></AppShell>;
  if (!hasRead(s)) return <AppShell section="admin">{head}<Alert tone="warn">{NOT_READ}</Alert></AppShell>;
  const box = 'flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4', grid = 'grid gap-3 md:grid-cols-2';
  const num = (k: string) => { const d = NUM.find((x) => x[0] === k)!; return <Field key={k} id={'st_' + k} type="number" inputMode="decimal" className="num" label={d[1]} value={str(k)} onChange={(e) => set(k, e.target.value)} />; };
  return (
    <AppShell section="admin">
      {head}
      <p className="text-muted">اسم المتجر (يظهر على الفواتير): <b className="text-ink">{st.name}</b></p>
      <form noValidate onSubmit={save} className="flex flex-col gap-4">
        <section aria-labelledby="h_wa" className={box}>
          <h2 id="h_wa" className="text-title font-bold">واتساب والتواصل</h2>
          <div className={grid}>
            <Field id="st_mwa" inputMode="tel" dir="ltr" placeholder="07701234567" label="رقم واتساب مدير المشروع" value={str('manager_wa')} onChange={(e) => set('manager_wa', e.target.value)} />
            <Field id="st_dial" inputMode="numeric" dir="ltr" label="مفتاح الدولة" value={str('dial_code')} onChange={(e) => set('dial_code', e.target.value)} />
          </div>
          <p className="text-[13px] text-muted">الرسائل تُفتح على واتساب الجهاز الذي يضغط عليه المدير وتُرسل من رقمه الشخصي إلى رقم الزبون. رقم المدير يُستخدم لإرسال التقرير الأسبوعي إليه ولزر «تواصل» في بوابة الزبون.</p>
        </section>
        <section aria-labelledby="h_pr" className={box}>
          <h2 id="h_pr" className="text-title font-bold">الأسعار والعملة</h2>
          <div className={grid}>
            {num('stamp_fee')}{num('scrap_pct')}{num('mithqal_g')}
            <Field id="st_cur" label="رمز العملة" value={str('currency')} onChange={(e) => set('currency', e.target.value)} />
          </div>
        </section>
        <section aria-labelledby="h_aml" className={box}>
          <h2 id="h_aml" className="text-title font-bold">الامتثال والتنبيهات</h2>
          <div className={grid}>{num('aml_usd')}{num('usd_rate')}{num('waste_max_pct')}{num('po_tol_pct')}{num('lead_days')}{num('conc_pct')}</div>
          <label className="flex items-start gap-2"><input id="st_aml_on" type="checkbox" className="mt-1" checked={!!vals.aml_enforce} onChange={(e) => set('aml_enforce', e.target.checked)} /> تفعيل شرط هوية الزبون (اسم ورقم هوية) عند بلوغ الحد القانوني</label>
          <Alert tone="warn">{AML_WARN}</Alert>
          <label className="flex items-start gap-2"><input id="st_pos" type="checkbox" className="mt-1" checked={!!vals.pos_verify} onChange={(e) => set('pos_verify', e.target.checked)} /> تحقق من دفع POS عبر إشعار المزوّد (يسجّل «قبض غير مؤكد» إذا لم يصل إشعار مطابق؛ لا يمنع البيع)</label>
        </section>
        <section aria-labelledby="h_tp" className={box}>
          <h2 id="h_tp" className="text-title font-bold">قوالب رسائل واتساب</h2>
          <p className="text-[13px] text-muted">المتغيرات: {'{الاسم} {المتجر} {القطعة} {التاريخ} {الرقم} {المبلغ}'}</p>
          {TPL_KEYS.map((k) => (
            <div key={k} className="flex flex-col gap-1">
              <label htmlFor={'tp_' + k} className="text-[13px] text-muted">{TPL_LBL[k]}</label>
              <textarea id={'tp_' + k} rows={3} className="rounded-ctl border border-line bg-bg px-3.5 py-2 text-ink" value={str('tp_' + k)} onChange={(e) => set('tp_' + k, e.target.value)} />
            </div>
          ))}
        </section>
        {msg ? <Alert tone={msg.bad ? 'bad' : 'ok'}>{msg.text}</Alert> : null}
        <Button write type="submit" tone="primary" className="self-start">حفظ الإعدادات</Button>
        <p className="text-[13px] text-muted">الحد القانوني الحالي: <span className="num">{f((st.aml_usd || 0) * (st.usd_rate || 0))}</span> {cur({ st })}. كل تعديل يُسجَّل في التدقيق.</p>
      </form>
      <LabelSettings />
    </AppShell>
  );
}
