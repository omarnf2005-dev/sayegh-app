// M3.7.3 (خطة M3.7، القرار 6): تبويب «سجل التدقيق» في التقارير، بسلوك V.au في public/core.js وفترة الشاشة الواحدة: «للإضافة فقط — لا حذف
// ولا تعديل»، وتصفية النوع والمستخدم (auditRows في reports.ts)، والوقت والنوع والمستخدم والتفاصيل، وأحدث 200 للعرض، والمعلّقة على الجهاز
// (auL) فوقها «بانتظار المزامنة». والسجل من الخادم للفترة (/audit?from&to، أحدث 500) لأن الجهاز يحفظ آخر 300 وحدها، فلا تفرغ فترة أقدم
// منها بلا قول. ودون اتصال من آخر ما قرأه الجهاز مع قول ذلك، وعند حد الخادم «أحدث 500 سجل في الفترة فقط».
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { useGet } from './Compliance.tsx';
import { dt, tm } from './format.ts';
import { auditRows, rangeMs, type Audit as Row, type Period } from './reports.ts';
import { useStored } from './store-hook.ts';
import { t } from '../i18n/ar-reports.ts';
import { vlabel } from '../i18n/values.ts'; // L.11.6: القيمة المخزّنة بتسميتها

export const AUDIT_LIMIT = 500;
const CARD = 'rounded-[14px] border border-line bg-card p-4';
const IN = 'min-h-[42px] rounded-ctl border border-line bg-bg px-3 text-ink';
const TAG = 'inline-flex whitespace-nowrap rounded-full border px-2.5 text-[12px] font-bold ';
export const auditUrl = (p: Period): string => { const r = rangeMs(p); return '/audit?from=' + r.from + '&to=' + r.to + '&limit=' + AUDIT_LIMIT; };

export function Audit({ p, type = '' }: { p: Period; type?: string }) {
  const s = useStored(), [tv, setT] = useState(type), [u, setU] = useState('');
  const got = useGet(auditUrl(p), (b) => (Array.isArray(b.rows) ? b.rows : []) as Row[]);
  const server = got.data, off = !got.busy && !server;
  const x = auditRows(server ? { ...s, au: server } : s, p, { t: tv, u });
  return (
    <section aria-labelledby="au_t" className={CARD + ' flex flex-col gap-3'}>
      <h2 id="au_t" className="text-[16px] font-extrabold">{t('audit.1')} <span className={TAG + 'border-line text-muted'}>{t('audit.2')}</span></h2>
      {got.busy ? <Alert>{t('common.loading')}</Alert> : null}
      {off ? <Alert tone="warn">{t('audit.3')}{got.err || t('audit.4')}{t('audit.5')}</Alert> : null}
      {server && server.length >= AUDIT_LIMIT ? <Alert tone="warn">{t('audit.6')} {AUDIT_LIMIT} {t('audit.7')}</Alert> : null}
      <div className="no-print flex flex-wrap gap-2">
        <select id="au_type" aria-label={t('audit.8')} value={tv} onChange={(e) => setT(e.target.value)} className={IN}>
          <option value="">{t('audit.9')}</option>{[...new Set([...x.types, ...(tv ? [tv] : [])])].map((v) => <option key={v}>{v}</option>)}
        </select>
        <select id="au_user" aria-label={t('audit.10')} value={u} onChange={(e) => setU(e.target.value)} className={IN}>
          <option value="">{t('audit.11')}</option>{x.users.map((v) => <option key={v}>{v}</option>)}
        </select>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-[14px]">
          <thead><tr className="text-muted">{[t('audit.12'), t('audit.8'), t('audit.10'), t('audit.13')].map((h) => <th key={h} scope="col" className="border-b border-line px-2.5 py-2 text-start font-bold">{h}</th>)}</tr></thead>
          <tbody>
            {!x.rows.length ? <tr><td colSpan={4} className="px-2.5 py-2 text-muted">{t('audit.14')}</td></tr> : x.rows.map((a, i) => (
              <tr key={(a.pend ? 'p' : 's') + (a.seq ?? i) + '_' + i} data-seq={a.seq ?? ''}>
                <td className="num border-b border-line px-2.5 py-2 whitespace-nowrap">{dt(a.t)} {tm(a.t)}</td>
                <td className="border-b border-line px-2.5 py-2">{vlabel(a.type)}{a.pend ? <span className={TAG + 'ms-1 border-warn text-warn'}>{t('audit.15')}</span> : null}</td>
                <td className="border-b border-line px-2.5 py-2">{a.user}</td>
                <td className="border-b border-line px-2.5 py-2">{a.det}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="num text-[13px] text-muted">{x.n} {t('audit.16')}</p>
    </section>
  );
}
