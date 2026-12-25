// M3.8.5 (خطة M3.8): ما تعرضه المديرون وسجل التدقيق في لوحة المنصة بلا React، كـ adminsView وauditView في public/admin.html: أدوار نموذج
// الإضافة بترتيب القديمة، ورسم رمز QR لرابط otpauth (القرار 8: بـ web/src/labels/qr.ts على الحزمة الموافق عليها، ويُعرض مرة واحدة ولا يُخزَّن)،
// وطلب سجل التدقيق.
import { qrMatrix } from '../labels/qr.ts';

/** أدوار المدير الجديد بترتيب القديمة، والدعم أولها. */
export const ROLES: ReadonlyArray<readonly [string, string]> = [['support', 'دعم'], ['finance', 'مالية'], ['owner', 'مالك']];
export const RESET_CONFIRM = 'تصفير التحقق الثنائي لهذا المدير؟';

/** مسار SVG لوحدات QR الداكنة (مربع لكل وحدة، بإزاحة المنطقة الهادئة q)، ومقاس الرسم كله؛ أو null لنص لا يُرسم. */
export function qrPath(text: string, q = 4): { d: string; size: number } | null {
  const m = qrMatrix(text);
  if (!m) return null;
  let d = '';
  m.forEach((row, y) => row.forEach((dark, x) => { if (dark) d += 'M' + (x + q) + ' ' + (y + q) + 'h1v1h-1z'; }));
  return { d, size: m.length + 2 * q };
}

export type AuditFilter = { page: number; action: string };
/** طلب سجل التدقيق كـ auditView: الصفحة، والإجراء (بداية اسمه) حين يُكتب وحده. */
export const auditQuery = (f: AuditFilter): string => 'page=' + f.page + (f.action ? '&action=' + encodeURIComponent(f.action) : '');
