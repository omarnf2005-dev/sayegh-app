// M3.1.0: الزر من التصميم المعتمد: ارتفاع 46 بكسل على الأقل، وزوايا 12، والرئيسي ذهبي بنص داكن، والخطر بإطار أحمر.
import type { ButtonHTMLAttributes, Ref } from 'react';

type Tone = 'primary' | 'plain' | 'danger';
const TONES: Record<Tone, string> = {
  primary: 'bg-gold border-gold text-[#1c1912]',
  plain: 'bg-card border-line text-ink',
  danger: 'bg-card border-bad text-bad',
};

export function Button({ tone = 'plain', className = '', type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      type={type}
      className={'min-h-[46px] rounded-ctl border px-5 font-bold disabled:opacity-45 ' + TONES[tone] + ' ' + className}
      {...rest}
    />
  );
}
