// M3.1.1: حقل كلمة المرور من تصميم «تسجيل الدخول»: الحقل وبجانبه زر إظهار وإخفاء (aria-pressed)، بالتسمية والملاحظة كما Field.
import { useState, type InputHTMLAttributes } from 'react';
import { t } from '../i18n/t.ts';

export function PasswordField({ id, label, error, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  id: string; label: string; error?: string;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[13px] text-muted">{label}</label>
      <div className="flex gap-2">
        <input
          id={id}
          type={shown ? 'text' : 'password'}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? id + '-note' : undefined}
          className={'min-h-[46px] w-full min-w-0 rounded-ctl border border-line bg-bg px-3.5 text-ink ' + (error ? 'border-bad' : '')}
          {...rest}
        />
        <button
          type="button"
          aria-label={shown ? t('pw.hide') : t('pw.show')}
          aria-pressed={shown}
          aria-controls={id}
          onClick={() => setShown(!shown)}
          className="flex min-h-[46px] w-[46px] shrink-0 items-center justify-center rounded-ctl border border-line bg-card text-ink"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />
            {shown ? <path d="M4 4l16 16" /> : null}
          </svg>
        </button>
      </div>
      {error ? <span id={id + '-note'} className="text-[13px] text-bad">{error}</span> : null}
    </div>
  );
}
