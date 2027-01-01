// M3.1.0: مؤشر الاتصال بحالاته الثلاث في التصميم المعتمد (متصل، وبانتظار الإرسال، ودون اتصال). اللون مع النص دائماً، لا اللون وحده.
// ومنذ M3.9.6 حالة رابعة لمحاكاة الانقطاع (القرار 8)، بلون دون اتصال ونصّها كـ updNet في core.js.
// ومنذ L.1 نصوصه من القاموس (web/src/i18n/ar.ts) حرفاً بحرف.
import { t } from '../i18n/t.ts';

type State = 'online' | 'pending' | 'offline' | 'sim';

export function netText(state: State, pending: number): string {
  const wait = t('net.pending', { n: pending });
  if (state === 'sim') return t('net.sim') + (pending ? ' · ' + wait : '') + ' · ' + t('net.sim_stop');
  if (state === 'offline') return t('net.offline') + (pending ? ' · ' + wait : '');
  if (state === 'pending' || pending) return wait;
  return t('net.online');
}

export function NetStatus({ state, pending = 0 }: { state: State; pending?: number }) {
  const tone = state === 'offline' || state === 'sim' ? 'text-bad' : state === 'pending' || pending ? 'text-warn' : 'text-ok';
  return (
    <span role="status" className={'inline-flex items-center gap-1.5 rounded-full border border-line bg-card px-2.5 py-0.5 text-[12px] font-bold max-md:px-1.5 ' + tone}>
      <i aria-hidden="true" className="block size-2 rounded-full bg-current" />
      <span className="max-md:sr-only">{netText(state, pending)}</span>{/* U2 (م2): على الهاتف النقطة الملونة وحدها، والنص لقارئ الشاشة وفي title الزر */}
    </span>
  );
}
