// M3.2.0: الحالة المخزَّنة في React. كل شاشة تقرأ التخزين المشترك نفسه (dhahab_client_v1)، وتُعاد قراءته حين يكتبه تبويب آخر (حدث
// storage) أو هذا التبويب (changed())، لأن حدث storage لا يصل إلى التبويب الذي كتب.
import { useEffect, useState } from 'react';
import { load, type State } from '../client/index.ts';

const EV = 'dhahab:store';
export const changed = (): void => { dispatchEvent(new Event(EV)); };

export function useStored(): State {
  const [s, set] = useState<State>(() => load(localStorage));
  useEffect(() => {
    const on = () => set(load(localStorage));
    addEventListener('storage', on); addEventListener(EV, on);
    return () => { removeEventListener('storage', on); removeEventListener(EV, on); };
  }, []);
  return s;
}
