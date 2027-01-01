// U1 (تقرير تجربة الاستخدام، ع1 وع2 وقسم «التحميل»، موافقة المالك الصريحة 2027-01-01): قبل أول قراءة لبيانات المتجر على هذا الجهاز
// كانت الشاشات تعرض أصفاراً و«لا توجد قطع» وتنبيه «لم تُقرأ بيانات المتجر»، فيظن المالك أن قطعه ضاعت. الآن ثلاث حالات: ready بعد
// القراءة (hasRead)، وloading ما دامت محاولة جارية (فحص الاتصال ثم المزامنة عند الفتح أو عودة الاتصال أو «إعادة المحاولة»)، أو لم
// تبدأ الأولى بعد، وfailed حين انتهت المحاولة ولم تُقرأ البيانات (لا اتصال، أو فشلت المزامنة، أو قرأت متجراً غيره). في loading تُعرض
// الهياكل (Skeleton) بدل الأصفار، وفي failed يبقى ما كان: التنبيه والبيانات المحفوظة. والفحص الدوري أثناء الانقطاع لا يعيد الهيكل.
import { useEffect, useState } from 'react';
import type { State } from '../client/index.ts';
import { hasRead } from './store-hook.ts';

export type Phase = 'ready' | 'loading' | 'failed';
const EV = 'dhahab:read-state';
let pending = true; // قبل أول فحص في هذه الصفحة
const set = (v: boolean): void => { if (pending !== v) { pending = v; dispatchEvent(new Event(EV)); } };
/** useSync: بدأت محاولة يُنتظر بها أول قراءة. */
export const readBegin = (): void => set(true);
/** useSync: انتهت المحاولة، نجحت أو فشلت؛ فإن لم تُقرأ البيانات فالحالة failed. */
export const readEnd = (): void => set(false);
/** «إعادة المحاولة» تحت الهيكل: فحص ومزامنة الآن (useSync). */
export const retryRead = (): void => { dispatchEvent(new Event('dhahab:check')); };
export const phaseOf = (s: State, p = pending): Phase => (hasRead(s) ? 'ready' : p ? 'loading' : 'failed');

export function useReadPhase(s: State): Phase {
  const [p, setP] = useState(pending);
  useEffect(() => {
    const on = () => setP(pending);
    addEventListener(EV, on); on();
    return () => removeEventListener(EV, on);
  }, []);
  return phaseOf(s, p);
}

/** يصير true بعد ms من أول رسم ما دام on، ويعود false حين يتوقف: الهيكل بعد 200 مللي ثانية (لا وميض في الشبكة السريعة)، والسطر الهادئ بعد 10 ثوانٍ. */
export function useAfter(on: boolean, ms: number): boolean {
  const [v, set] = useState(false);
  useEffect(() => {
    if (!on) { set(false); return; }
    const id = setTimeout(() => set(true), ms);
    return () => clearTimeout(id);
  }, [on, ms]);
  return v;
}
