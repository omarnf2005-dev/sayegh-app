// M3.1.0: حقل بتسمية حقيقية (label for) وارتفاع 46 بكسل على الأقل، ومعه سطر مساعدة أو خطأ مربوط بـ aria-describedby.
import type { InputHTMLAttributes, Ref } from 'react';

export function Field({ id, label, hint, error, className = '', ...rest }: InputHTMLAttributes<HTMLInputElement> & {
  id: string; label: string; hint?: string; error?: string; ref?: Ref<HTMLInputElement>;
}) {
  const note = error || hint;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[13px] text-muted">{label}</label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? id + '-note' : undefined}
        className={'min-h-[46px] rounded-ctl border border-line bg-bg px-3.5 text-ink ' + (error ? 'border-bad ' : '') + className}
        {...rest}
      />
      {note ? <span id={id + '-note'} className={'text-[13px] ' + (error ? 'text-bad' : 'text-muted')}>{note}</span> : null}
    </div>
  );
}
