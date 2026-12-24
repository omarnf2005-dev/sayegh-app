// M3.4c.1 (docs/migration-plan.md «M3.4c: PR plan»، القراران 6 و7): مقاسات الملصقات الجاهزة، وأي رمز يُطبع لكل قطعة. المعرّفات هي
// قيم label_size التي يقبلها labels.set في lib/domain/ops.ts (LABEL_SIZES)، ويطابقهما اختبار test-pg/labels-code128.test.js.
// الأبعاد بالملم. وعرض وحدة Code128 مضاعف صحيح لنقطة الطابعة لا يقل عن 0.19 ملم (نقطتان على 203 نقطة في البوصة، وثلاث على 300)،
// والمنطقة الهادئة 10 وحدات في كل جانب. فإن لم يتّسع Code128 في مساحة الرمز، أو كان في الباركود حرف لا يكتبه، يُطبع QR ويُقال ذلك.
// ومنذ M3.4c.1b: وحدة QR مضاعف صحيح للنقطة لا يقل عن 0.25 ملم، بمنطقة هادئة 4 وحدات، في مربّع داخل مساحة الرمز. وإن لم يتّسع QR
// نفسه (باركود طويل في مقاس صغير) فلا رمز (none) ويُقال ذلك، ولا يُطبع ملصق لا يُقرأ.
import { code128Modules } from './code128.ts';
import { qrMatrix } from './qr.ts';

export type Area = { x: number; y: number; w: number; h: number };
export type LabelSize = { id: string; name: string; w: number; h: number; code: Area; text: Area };

export const SIZES: readonly LabelSize[] = [
  // ذيل الفأر: جناح للرمز وجناح للوزن والعيار واسم المتجر، والذيل فارغ. والإزاحة (label_dx) لمعايرة لفّة بعينها.
  { id: '72x10', name: 'ذيل الفأر 72×10 ملم', w: 72, h: 10, code: { x: 1, y: 0.5, w: 21, h: 9 }, text: { x: 23, y: 0.5, w: 21, h: 9 } },
  { id: '40x25', name: '40×25 ملم', w: 40, h: 25, code: { x: 1.5, y: 1.5, w: 37, h: 13 }, text: { x: 1.5, y: 15, w: 37, h: 8.5 } },
  { id: '50x30', name: '50×30 ملم', w: 50, h: 30, code: { x: 2, y: 2, w: 46, h: 16 }, text: { x: 2, y: 19, w: 46, h: 9 } },
];
export const CODES = ['auto', 'code128', 'qr'] as const;
export type CodeChoice = (typeof CODES)[number];
export const DPIS = [203, 300] as const;

export const X_MIN_MM = 0.19, QUIET = 10, MAX_DOTS = 4, QR_MIN_MM = 0.25, QR_QUIET = 4, QR_MAX_DOTS = 6;
export const sizeOf = (id: string): LabelSize | undefined => SIZES.find((s) => s.id === id);
export const dotMm = (dpi: number) => 25.4 / dpi;

export type Fit =
  | { kind: 'code128'; modules: string; dots: number; moduleMm: number; widthMm: number }
  | { kind: 'qr'; why: 'chosen' | 'not_ascii' | 'too_wide'; matrix: boolean[][]; dots: number; moduleMm: number; sideMm: number }
  | { kind: 'none'; why: 'too_long' };
export const WHY: Record<'not_ascii' | 'too_wide' | 'too_long', string> = {
  not_ascii: 'في الباركود حرف لا يكتبه Code128، فيُطبع QR',
  too_wide: 'Code128 لا يتّسع لهذا الباركود في هذا المقاس، فيُطبع QR',
  too_long: 'الباركود أطول من أن يتّسع رمزه في هذا المقاس، فلا يُطبع له ملصق. اختر مقاساً أكبر',
};

/** QR في مساحة الرمز بأعرض وحدة تتّسع (حتى ست نقاط)، أو none حين لا يتّسع. */
function qrFit(barcode: string, size: LabelSize, dpi: number, why: 'chosen' | 'not_ascii' | 'too_wide'): Fit {
  const matrix = qrMatrix(barcode);
  if (!matrix) return { kind: 'none', why: 'too_long' };
  const dot = dotMm(dpi), total = matrix.length + 2 * QR_QUIET, minDots = Math.ceil(QR_MIN_MM / dot - 1e-9);
  const dots = Math.min(QR_MAX_DOTS, Math.floor(Math.min(size.code.w, size.code.h) / (total * dot) + 1e-9));
  if (dots < minDots) return { kind: 'none', why: 'too_long' };
  return { kind: 'qr', why, matrix, dots, moduleMm: dots * dot, sideMm: total * dots * dot };
}

/** أي رمز يُطبع لباركود في مقاس ودقة واختيار: Code128 بأعرض وحدة تتّسع (حتى أربع نقاط)، وإلا QR وسببه، وإلا لا رمز. */
export function fit(barcode: string, size: LabelSize, dpi: number, code: CodeChoice): Fit {
  if (code === 'qr') return qrFit(barcode, size, dpi, 'chosen');
  const modules = code128Modules(barcode);
  if (!modules) return qrFit(barcode, size, dpi, 'not_ascii');
  const dot = dotMm(dpi), total = modules.length + 2 * QUIET, minDots = Math.ceil(X_MIN_MM / dot - 1e-9);
  const dots = Math.min(MAX_DOTS, Math.floor(size.code.w / (total * dot) + 1e-9));
  if (dots < minDots) return qrFit(barcode, size, dpi, 'too_wide');
  return { kind: 'code128', modules, dots, moduleMm: dots * dot, widthMm: total * dots * dot };
}
