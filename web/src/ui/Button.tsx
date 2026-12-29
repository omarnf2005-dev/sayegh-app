// M3.1.0: الزر من التصميم المعتمد: ارتفاع 46 بكسل على الأقل، وزوايا 12، والرئيسي ذهبي بنص داكن، والخطر بإطار أحمر.
import { useContext, type ButtonHTMLAttributes, type Ref } from 'react';
import { WriteCtx } from './write.ts';

type Tone = 'primary' | 'plain' | 'danger';
const TONES: Record<Tone, string> = {
  primary: 'bg-gold border-gold text-[#1c1912]',
  plain: 'bg-card border-line text-ink',
  danger: 'bg-card border-bad text-bad',
};

// P3-U.5: write يعلّم زراً يكتب (يضيف عملية أو يطلب كتابة في الخادم): في القراءة فقط أو لميزة ليست في الباقة يتعطّل ويحمل السبب في
// title، والسبب الظاهر في شريط الاشتراك أو بوابة الميزة. والخادم يبقى الحكم.
export function Button({ tone = 'plain', className = '', type = 'button', write = false, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; ref?: Ref<HTMLButtonElement>; write?: boolean }) {
  const why = useContext(WriteCtx), lock = write && !!why;
  return (
    <button
      type={type}
      className={'min-h-[46px] rounded-ctl border px-5 font-bold disabled:opacity-45 ' + TONES[tone] + ' ' + className}
      {...rest}
      {...(lock ? { disabled: true, title: why, 'data-locked': 'true' } : {})}
    />
  );
}
