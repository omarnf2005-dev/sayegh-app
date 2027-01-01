// BK.4 (docs/migration-plan.md «15. BK»، موافقة المالك الصريحة 2026-12-30): منطق قسم «النسخ الاحتياطي» بلا React: تسمية النوع والحجم،
// وجاهزية الاستعادة قبل الطلب (الكلمة المكتوبة حرفياً ورمز من 6 أرقام، والخادم الحكم)، وتسميتا الإجراءين في سجل التدقيق.
import { t } from '../i18n/ar-admin.ts';
export type BackupKind = 'daily' | 'pre_restore' | 'upload';
export type Backup = { name: string; kind: BackupKind; t: number; size: number };
export type BackupsView = { backups: Backup[]; restore: boolean };

export const KIND: Record<BackupKind, string> = { daily: t('adm_backups_m.1'), pre_restore: t('adm_backups_m.2'), upload: t('adm_backups_m.3') };
export const CONFIRM_WORD = 'استعادة';
/** تسميات إجراءات النسخ في سجل تدقيق المنصة (خارج AL الذي يطابق القديمة). */
export const BK_AL: Record<string, string> = { 'backup.download': t('adm_backups_m.4'), 'backup.restore': t('adm_backups_m.5'), 'backup.upload': t('adm_backups_m.6') };

/** الحجم للعرض: بايت، ثم كيلوبايت، ثم ميغابايت، بمنزلة عشرية واحدة. */
export function size(b: number): string {
  if (b < 1024) return b + ' ' + t('adm_backups_m.7');
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' ' + t('adm_backups_m.8');
  return (b / 1024 / 1024).toFixed(1) + ' ' + t('adm_backups_m.9');
}

/** هل تُرسل الاستعادة: «استعادة» حرفياً، ورمز من 6 أرقام. */
export const restoreReady = (confirm: string, code: string): boolean => confirm === CONFIRM_WORD && /^\d{6}$/.test(code);
/** L3: تنزيل نسخة برمز التحقق الثنائي (ستة أرقام). */
export const codeReady = (code: string): boolean => /^\d{6}$/.test(code);
