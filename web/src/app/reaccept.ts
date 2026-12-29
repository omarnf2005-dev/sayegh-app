// P3-U.6 (docs/migration-plan.md «P3-U: PR plan»): منطق حوار إعادة قبول الشروط بلا React. ما ينتظر موافقة المتجر من /legal/status
// (legal.pendingFor: مستند نُشر بطلب إعادة الموافقة، أو مستند تسجيل لم يوافَق عليه قط)، وما يمنع منه كتابات المالك (requires_reacceptance
// وحده، كـ mustReaccept في lib/api/router.ts)، وحمولة /legal/accept. والخادم يبقى الحكم: البيع والمزامنة لا يتوقفان (د6).
export type LegalDoc = { id: string; kind: string; version: number; title: string; requires_reacceptance: boolean; published_at: number | null; text: string };

/** هل يمنع شيء مما ينتظر كتابات المالك؟ كـ mustReaccept في الخادم. */
export const blocking = (docs: readonly LegalDoc[]): boolean => docs.some((d) => d.requires_reacceptance);
/** حمولة /legal/accept: الإصدار المعروض لكل مستند، فإن نُشر أحدث رفضه الخادم برسالته. */
export const acceptBody = (docs: readonly LegalDoc[]): { docs: { kind: string; version: number }[] } => ({ docs: docs.map((d) => ({ kind: d.kind, version: d.version })) });

export const RA_TITLE = 'نُشرت شروط جديدة تنتظر موافقتك';
export const RA_TITLE_SOFT = 'مستندات منشورة لم توافق عليها بعد';
export const RA_LEAD = 'البيع والمزامنة مستمرّان. وتعديل الإعدادات وغيرها من كتابات المالك ينتظر موافقتك.';
export const RA_LEAD_SOFT = 'لا يتوقف شيء في المتجر، ويمكنك مراجعتها والموافقة عليها الآن.';
export const RA_ACK = 'قرأتُ المستندات أعلاه وأوافق عليها.';
export const RA_DONE = 'سُجّلت موافقتك، شكراً.';
export const RA_OTHER = 'نُشرت شروط جديدة تنتظر موافقة مالك المتجر. البيع والمزامنة مستمرّان.';
