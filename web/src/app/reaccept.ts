// P3-U.6 (docs/migration-plan.md «P3-U: PR plan»): منطق حوار إعادة قبول الشروط بلا React. ما ينتظر موافقة المتجر من /legal/status
// (legal.pendingFor: مستند نُشر بطلب إعادة الموافقة، أو مستند تسجيل لم يوافَق عليه قط)، وما يمنع منه كتابات المالك (requires_reacceptance
// وحده، كـ mustReaccept في lib/api/router.ts)، وحمولة /legal/accept. والخادم يبقى الحكم: البيع والمزامنة لا يتوقفان (د6).
import { t } from '../i18n/t.ts';
export type LegalDoc = { id: string; kind: string; version: number; title: string; requires_reacceptance: boolean; published_at: number | null; text: string };

/** هل يمنع شيء مما ينتظر كتابات المالك؟ كـ mustReaccept في الخادم. */
export const blocking = (docs: readonly LegalDoc[]): boolean => docs.some((d) => d.requires_reacceptance);
/** حمولة /legal/accept: الإصدار المعروض لكل مستند، فإن نُشر أحدث رفضه الخادم برسالته. */
export const acceptBody = (docs: readonly LegalDoc[]): { docs: { kind: string; version: number }[] } => ({ docs: docs.map((d) => ({ kind: d.kind, version: d.version })) });

export const RA_TITLE = t('reaccept_m.1');
export const RA_TITLE_SOFT = t('reaccept_m.2');
export const RA_LEAD = t('reaccept_m.3');
export const RA_LEAD_SOFT = t('reaccept_m.4');
export const RA_ACK = t('reaccept_m.5');
export const RA_DONE = t('reaccept_m.6');
export const RA_OTHER = t('reaccept_m.7');
