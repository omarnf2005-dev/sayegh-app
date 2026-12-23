// M3.1.0: تنبيه بلون الحالة من التصميم المعتمد. الخطأ يُعلَن لقارئ الشاشة فوراً (role=alert)، والباقي بهدوء (role=status).
import type { ReactNode } from 'react';

type Tone = 'ok' | 'warn' | 'bad' | 'info';
const TONES: Record<Tone, string> = {
  ok: 'border-ok text-ok',
  warn: 'border-warn text-warn',
  bad: 'border-bad text-bad',
  info: 'border-line text-ink',
};

export function Alert({ tone = 'info', children }: { tone?: Tone; children: ReactNode }) {
  return <div role={tone === 'bad' ? 'alert' : 'status'} className={'rounded-ctl border bg-card px-3.5 py-2.5 ' + TONES[tone]}>{children}</div>;
}
