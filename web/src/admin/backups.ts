// BK.4 (docs/migration-plan.md «15. BK»، موافقة المالك الصريحة 2026-12-30): منطق قسم «النسخ الاحتياطي» بلا React: تسمية النوع والحجم،
// وجاهزية الاستعادة قبل الطلب (الكلمة المكتوبة حرفياً ورمز من 6 أرقام، والخادم الحكم)، وتسميتا الإجراءين في سجل التدقيق.
export type BackupKind = 'daily' | 'pre_restore' | 'upload';
export type Backup = { name: string; kind: BackupKind; t: number; size: number };
export type BackupsView = { backups: Backup[]; restore: boolean };

export const KIND: Record<BackupKind, string> = { daily: 'يومية', pre_restore: 'قبل الاستعادة', upload: 'مرفوعة' };
export const CONFIRM_WORD = 'استعادة';
/** تسميات إجراءات النسخ في سجل تدقيق المنصة (خارج AL الذي يطابق القديمة). */
export const BK_AL: Record<string, string> = { 'backup.download': 'تنزيل نسخة احتياطية', 'backup.restore': 'استعادة نسخة احتياطية', 'backup.upload': 'رفع نسخة احتياطية' };

/** الحجم للعرض: بايت، ثم كيلوبايت، ثم ميغابايت، بمنزلة عشرية واحدة. */
export function size(b: number): string {
  if (b < 1024) return b + ' بايت';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' كيلوبايت';
  return (b / 1024 / 1024).toFixed(1) + ' ميغابايت';
}

/** هل تُرسل الاستعادة: «استعادة» حرفياً، ورمز من 6 أرقام. */
export const restoreReady = (confirm: string, code: string): boolean => confirm === CONFIRM_WORD && /^\d{6}$/.test(code);
