// M3.4c.1b (docs/migration-plan.md «M3.4c: PR plan»، القرار 5): رمز QR بحزمة qrcode-generator 2.0.4 (MIT، بلا اعتماديات، مثبّتة بالضبط)،
// بموافقة المالك الصريحة 2026-12-24 («أوافق على الحزمة»). النص بترميز UTF-8 في وضع البايت (الحزمة وحدها تأخذ البايت الأدنى من كل حرف،
// فيُعطى نص بايتات UTF-8)، وتصحيح الخطأ M، وأصغر نسخة تتّسع. والنتيجة مصفوفة الوحدات بلا المنطقة الهادئة، أو null لنص فارغ أو أطول من
// أكبر نسخة. ويطابقها اختبار test-pg/labels-qr.test.js بتنفيذ مستقل.
import qrcode from 'qrcode-generator';

/** نص كل حرف فيه بايت من ترميز UTF-8 للنص s. */
// بلا TextEncoder (لا يوجد في كل بيئة، ومنها jsdom): encodeURIComponent يكتب بايتات UTF-8 بصيغة %XX. وحرف بديل منفرد يرمي URIError،
// فيُلتقط في qrMatrix ويعطي null.
export const utf8Binary = (s: string): string => encodeURIComponent(s).replace(/%([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

/** مصفوفة وحدات QR (true وحدة داكنة) لنص، أو null. */
export function qrMatrix(text: string): boolean[][] | null {
  if (!text) return null;
  try {
    const q = qrcode(0, 'M');
    q.addData(utf8Binary(text), 'Byte');
    q.make();
    const n = q.getModuleCount();
    return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => q.isDark(r, c)));
  } catch {
    return null; // أطول من أكبر نسخة
  }
}

/** مسار SVG لوحدات QR الداكنة (مربع لكل وحدة، بإزاحة المنطقة الهادئة q)، ومقاس الرسم كله؛ أو null لنص لا يُرسم. M3.8.5، ومنذ L.13.3b
 *  هنا لا في admins.ts، فيرسم به الإيصال رمز التحقق دون جزء لوحة المنصة. */
export function qrPath(text: string, q = 4): { d: string; size: number } | null {
  const m = qrMatrix(text);
  if (!m) return null;
  let d = '';
  m.forEach((row, y) => row.forEach((dark, x) => { if (dark) d += 'M' + (x + q) + ' ' + (y + q) + 'h1v1h-1z'; }));
  return { d, size: m.length + 2 * q };
}
