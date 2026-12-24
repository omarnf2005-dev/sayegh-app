// M3.2.0: الحالة المخزَّنة في React. كل شاشة تقرأ التخزين المشترك نفسه (dhahab_client_v1)، وتُعاد قراءته حين يكتبه تبويب آخر (حدث
// storage) أو هذا التبويب (changed())، لأن حدث storage لا يصل إلى التبويب الذي كتب.
import { useEffect, useState } from 'react';
import { load, type State } from '../client/index.ts';

const EV = 'dhahab:store';
export const changed = (): void => { dispatchEvent(new Event(EV)); };
/** قرأ هذا الجهاز حالة المتجر الحالي من الخادم مرة على الأقل: readSid يكتبه pullState (وrefresh() في core.js) بالمتجر الذي قرأه بعد
 * نجاح كل القراءات، ولا يغيّره الدخول، فبعد الدخول إلى متجر آخر لا تُعدّ قراءة المتجر السابق. والقيم قبلها (defaults في store.ts، أو
 * ما بقي من متجر سابق) ليست إعدادات هذا المتجر، فشاشة إعدادات لا تحفظ قبلها (مراجعة المنسّق على #210 و#211). */
export const hasRead = (s: State): boolean => !!s.auth && (s as { readSid?: unknown }).readSid === s.auth.store_id;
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
