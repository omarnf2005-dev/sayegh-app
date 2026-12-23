// M3.1.0: مؤشر الاتصال بحالاته الثلاث في التصميم المعتمد (متصل، وبانتظار الإرسال، ودون اتصال). اللون مع النص دائماً، لا اللون وحده.
type State = 'online' | 'pending' | 'offline';

export function netText(state: State, pending: number): string {
  if (state === 'offline') return 'دون اتصال · العمل مستمر' + (pending ? ` · ${pending} بانتظار الإرسال` : '');
  if (state === 'pending' || pending) return `${pending} بانتظار الإرسال`;
  return 'متصل · كل شيء محفوظ';
}

export function NetStatus({ state, pending = 0 }: { state: State; pending?: number }) {
  const tone = state === 'offline' ? 'text-bad' : state === 'pending' || pending ? 'text-warn' : 'text-ok';
  return (
    <span role="status" className={'inline-flex items-center gap-1.5 rounded-full border border-line bg-card px-2.5 py-0.5 text-[12px] font-bold ' + tone}>
      <i aria-hidden="true" className="block size-2 rounded-full bg-current" />
      {netText(state, pending)}
    </span>
  );
}
