// P3-U.2 (docs/migration-plan.md «P3-U: PR plan»): شريط حالة الاشتراك تحت الترويسة لكل الأدوار، ورسالة رفض الكتابة في القراءة فقط.
// الشريط عرض فقط (subbar.ts): لا زر يقفل شيئاً ولا يُخفي المحتوى، ولا يمسّ المزامنة ولا الإرسال. واللون مع أيقونة ونص.
// ومنذ P3-U.3 رابط «الاشتراك» للمالك إلى صفحته.
// والرفض: enqueue يرمي ApiError(402) حين لا يسمح الاشتراك بعملية جديدة، فتلتقطه هذه الطبقة مرة واحدة لكل الشاشات (رمي من معالج نقر
// أو من وعد لم يُلتقط)، وتعرض رسالة الخادم، وتطلب مزامنة فيتجدّد التصريح إن جدّد المالك الاشتراك على جهاز آخر.
import { useEffect, useState } from 'react';
import { storeStatus, subscriptionMessage } from '../client/index.ts';
import { barOf, type Tone } from './subbar.ts';
import { requestSync } from './useSync.ts';
import { Link } from '../ui/Link.tsx';
import { t } from '../i18n/t.ts';

const TONE: Record<Tone, string> = { info: 'text-info border-info/40', warn: 'text-warn border-warn/50', bad: 'text-bad border-bad/50' };
function Icon({ tone }: { tone: Tone }) {
  return tone === 'info'
    ? <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
    : <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 3l10 18H2z" /><path d="M12 10v4M12 17h.01" /></svg>;
}

/** يُعاد حسابه مع كل رسم للهيكل (وهو يُرسم مع كل تغيّر في التخزين) وكل دقيقة، لأن الأيام الباقية تتغيّر بالوقت. */
export function SubBar({ sid, role }: { sid: string; role: string }) {
  const [tick, setTick] = useState(0);
  useEffect(() => { const tv = setInterval(() => setTick((n) => n + 1), 60000); return () => clearInterval(tv); }, []);
  void tick;
  const bar = barOf(storeStatus(localStorage, sid), role);
  if (!bar) return null;
  return (
    <div id="subbar" role="status" className={'flex flex-wrap items-center gap-2 border-b border-s-4 bg-card px-4 py-2 text-[14px] md:px-6 ' + TONE[bar.tone]}>
      <Icon tone={bar.tone} />
      <span className="font-bold">{bar.text}</span>
      {bar.hint ? <span className="text-ink">{bar.hint}</span> : null}
      {bar.stale ? <span className="text-muted">{bar.stale}</span> : null}
      {role === 'owner' ? <Link to="/subscription" className="ms-auto font-bold">{t('subbar.1')}</Link> : null}
    </div>
  );
}

/** رفض الكتابة في القراءة فقط من أي شاشة. */
export function Refusal() {
  const [msg, setMsg] = useState('');
  useEffect(() => {
    const take = (e: unknown, ev: Event) => { const m = subscriptionMessage(e); if (m) { ev.preventDefault(); setMsg(m); requestSync(); } };
    const onErr = (ev: ErrorEvent) => take(ev.error, ev), onRej = (ev: PromiseRejectionEvent) => take(ev.reason, ev);
    addEventListener('error', onErr); addEventListener('unhandledrejection', onRej);
    return () => { removeEventListener('error', onErr); removeEventListener('unhandledrejection', onRej); };
  }, []);
  if (!msg) return null;
  return (
    <div id="subref" role="alert" className="flex flex-wrap items-center gap-3 border-b border-bad/50 bg-card px-4 py-2 text-[14px] text-bad md:px-6">
      <span className="flex-1 font-bold">{msg}</span>
      <button type="button" onClick={() => setMsg('')} className="min-h-[44px] rounded-ctl border border-line px-3 text-ink">{t('subbar.2')}</button>
    </div>
  );
}
