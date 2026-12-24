// M3.2.0: الحالة المخزَّنة في React. كل شاشة تقرأ التخزين المشترك نفسه (dhahab_client_v1)، وتُعاد قراءته حين يكتبه تبويب آخر (حدث
// storage) أو هذا التبويب (changed())، لأن حدث storage لا يصل إلى التبويب الذي كتب.
import { useEffect, useState } from 'react';
import { load, type State } from '../client/index.ts';

const EV = 'dhahab:store';
export const changed = (): void => { dispatchEvent(new Event(EV)); };
/** قرأ هذا الجهاز حالة المتجر من الخادم مرة على الأقل: اسم المتجر لا يصل إلا من /state، والقيم الافتراضية قبلها (defaults في
 * store.ts) ليست إعدادات المتجر. فشاشة إعدادات لا تحفظ قبلها، لئلا تكتب القيم الافتراضية فوق إعدادات المتجر (مراجعة المنسّق، M3.2.3). */
export const hasRead = (s: State): boolean => !!(s.st as { name?: string } | undefined)?.name;
export const NOT_READ = 'لم تُقرأ إعدادات المتجر على هذا الجهاز بعد: اتصل بالخادم مرة لتظهر وتُعدَّل.';

export function useStored(): State {
  const [s, set] = useState<State>(() => load(localStorage));
  useEffect(() => {
    const on = () => set(load(localStorage));
    addEventListener('storage', on); addEventListener(EV, on);
    return () => { removeEventListener('storage', on); removeEventListener(EV, on); };
  }, []);
  return s;
}
