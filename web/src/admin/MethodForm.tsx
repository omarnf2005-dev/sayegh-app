// M3.8.3: طريقة الاستلام كـ methodForm وmethodSave في public/admin.html، للمالك (والخادم الحكم): النوع والاسم والترتيب والمستفيد والتعليمات
// والتفعيل، ورقم الحساب يُكتب ولا يُقرأ: الحقل فارغ دائماً، ويُرسل حين يُكتب وحده (methodBody)، والحالي آخر 4 أرقام كما يعيدها الخادم (القرار 8).
// ولا PIN ولا CVV. وبعد الحفظ «تم الحفظ» ويُمحى الرقم المكتوب، وتُقرأ القائمة من جديد.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { adminApi } from './useAdmin.ts';
import { methodBody } from './bodies.ts';
import { t } from '../i18n/ar-admin.ts';

export type Method = { id: string; kind: string; kind_label: string; label: string; instructions: string; account_holder: string; active: boolean; sort: number; account_hint: string };
export type Kind = { kind: string; label: string };

export function MethodForm({ method, kinds, onClose, onSaved }: { method: Method | null; kinds: Kind[]; onClose: () => void; onSaved: () => void }) {
  const m = method || { id: '', kind: 'visa', label: '', instructions: '', account_holder: '', active: true, sort: 0, account_hint: '' };
  const [f, setF] = useState({ kind: m.kind, label: m.label, sort: String(m.sort), account_holder: m.account_holder, instructions: m.instructions, active: m.active, account_ref: '' });
  const [id, setId] = useState(m.id), [hint, setHint] = useState(m.account_hint);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null), [busy, setBusy] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { close.current?.focus(); }, []);
  useLayoutEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  const save = async () => {
    const b = methodBody(f);
    if (b.error !== undefined) { setMsg({ tone: 'bad', text: b.error }); return; }
    setBusy(true); setMsg(null);
    try {
      const r = await adminApi.call('POST', id ? '/payment-methods/' + encodeURIComponent(id) : '/payment-methods', b.body);
      const saved = r.body.method as Method;
      setId(saved.id); setHint(saved.account_hint); setF((v) => ({ ...v, account_ref: '' })); setMsg({ tone: 'ok', text: t('adm_methodform.1') }); onSaved();
    } catch (e) { setMsg({ tone: 'bad', text: e instanceof Error ? e.message : t('common.error') }); }
    setBusy(false);
  };
  const set = (k: 'kind' | 'label' | 'sort' | 'account_holder' | 'instructions' | 'account_ref') => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="mf_t" className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/50 px-2.5 py-6">
      <div className="flex w-full max-w-[720px] flex-col gap-3 rounded-[16px] border border-line bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 id="mf_t" className="text-[20px] font-extrabold">{id ? t('adm_methodform.2') : t('adm_methodform.3')}</h2>
          <Button ref={close} onClick={onClose}>{t('common.close')}</Button>
        </div>
        {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
        <div className="grid gap-2.5 md:grid-cols-3">
          <label className="flex flex-col gap-1 text-[13px] text-muted">{t('adm_methodform.4')}
            <select id="mk" className="min-h-[46px] rounded-ctl border border-line bg-bg px-3 text-ink" value={f.kind} onChange={set('kind')}>
              {kinds.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
            </select>
          </label>
          <Field id="ml" label={t('adm_methodform.5')} value={f.label} onChange={set('label')} />
          <Field id="ms" label={t('adm_methodform.6')} inputMode="numeric" value={f.sort} onChange={set('sort')} />
        </div>
        <Field id="ma" label={t('adm_methodform.7') + (hint ? ' ' + t('adm_methodform.8') + ' ' + hint + ' ' + t('adm_methodform.9') : '')} dir="ltr" autoComplete="off" placeholder={t('adm_methodform.10')} value={f.account_ref} onChange={set('account_ref')} />
        <Field id="mh" label={t('adm_methodform.11')} value={f.account_holder} onChange={set('account_holder')} />
        <div className="flex flex-col gap-1">
          <label htmlFor="mi" className="text-[13px] text-muted">{t('adm_methodform.12')}</label>
          <textarea id="mi" className="min-h-[92px] rounded-ctl border border-line bg-bg px-3.5 py-2.5 text-ink" value={f.instructions} onChange={set('instructions')} />
        </div>
        <label className="flex items-center gap-2"><input type="checkbox" id="mc" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> {t('adm_methodform.13')}</label>
        <div><Button tone="primary" disabled={busy} onClick={save}>{t('adm_methodform.14')}</Button></div>
      </div>
    </div>
  );
}
