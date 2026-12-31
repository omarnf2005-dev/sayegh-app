// M3.4c.3 (docs/migration-plan.md «M3.4c: PR plan»، القراران 7 و8): ما تحتاجه صفحة الطباعة بلا واجهة، فيُختبر وحده. أي رمز يُطبع لكل
// قطعة (fit في sizes.ts)، وأين يقع على الملصق بالملم مقرّباً إلى نقاط الطابعة الصحيحة (فلا يتغيّر عرض الوحدة حين يُزاح الرمز)، وأشرطة
// Code128 ومربّعات QR بوحدات الرمز، وقاعدة @page بمقاس الملصق، وتقسيم label.printed إلى دفعات من 500 كما يقبلها الخادم (lib/domain/ops.ts).
import { dotMm, fit, QR_QUIET, QUIET, type Fit, type LabelSize } from './sizes.ts';
import type { Settings } from './state.ts';
import { t } from '../i18n/t.ts';

export type LabelItem = { id: string; name: string; barcode: string; w: number; k: number };
export type Planned = { item: LabelItem; fit: Exclude<Fit, { kind: 'none' }> };
export type Plan = { print: Planned[]; qr: Planned[]; none: LabelItem[] };
export const MAX_IDS = 500;

/** الملصقات التي تُطبع، ومنها ما يُطبع QR لأن Code128 لا يتّسع أو لا يكتبه (يُقال قبل الطباعة)، وما لا يُطبع له ملصق أصلاً. */
export function plan(items: readonly LabelItem[], size: LabelSize, x: Settings): Plan {
  const out: Plan = { print: [], qr: [], none: [] };
  for (const item of items) {
    const f = fit(item.barcode, size, x.dpi, x.code);
    if (f.kind === 'none') { out.none.push(item); continue; }
    out.print.push({ item, fit: f });
    if (f.kind === 'qr' && f.why !== 'chosen') out.qr.push({ item, fit: f });
  }
  return out;
}

/** تقريب طول بالملم إلى أقرب عدد صحيح من نقاط الطابعة. */
export const snap = (mm: number, dpi: number): number => Math.round(mm / dotMm(dpi)) * dotMm(dpi);

export type Box = { x: number; y: number; w: number; h: number };
/** موضع الرمز بالملم: في وسط مساحة الرمز أفقياً، وQR في وسطها عمودياً أيضاً، بالإزاحة (label_dx بالعُشر من الملم)، مقرّباً إلى النقاط. */
export function place(f: Planned['fit'], size: LabelSize, dpi: number, dx: number): Box {
  const a = size.code, w = f.kind === 'code128' ? f.widthMm : f.sideMm, h = f.kind === 'code128' ? a.h : f.sideMm;
  return { x: snap(a.x + (a.w - w) / 2 + dx / 10, dpi), y: snap(a.y + (a.h - h) / 2, dpi), w, h };
}
/** موضع النص (نص الباركود والوزن والعيار واسم المتجر) بالإزاحة نفسها. */
export const textBox = (size: LabelSize, dpi: number, dx: number): Box => ({ ...size.text, x: snap(size.text.x + dx / 10, dpi) });

/** أشرطة Code128 بوحدات الرمز، بعد المنطقة الهادئة: بداية كل شريط وعرضه. */
export function bars(modules: string): { x: number; w: number }[] {
  const out: { x: number; w: number }[] = [];
  for (let i = 0; i < modules.length; i++) {
    if (modules[i] !== '1') continue;
    const s = i;
    while (modules[i + 1] === '1') i++;
    out.push({ x: QUIET + s, w: i - s + 1 });
  }
  return out;
}
/** مربّعات QR الداكنة بوحدات الرمز، بعد المنطقة الهادئة: كل سلسلة متصلة في صف مستطيل واحد. */
export function qrRuns(matrix: readonly (readonly boolean[])[]): { x: number; y: number; w: number }[] {
  const out: { x: number; y: number; w: number }[] = [];
  matrix.forEach((row, r) => {
    for (let c = 0; c < row.length; c++) {
      if (!row[c]) continue;
      const s = c;
      while (row[c + 1]) c++;
      out.push({ x: QR_QUIET + s, y: QR_QUIET + r, w: c - s + 1 });
    }
  });
  return out;
}

/** مقاس الصفحة للطباعة: ملصق لكل صفحة بلا هوامش. */
export const pageCss = (size: LabelSize): string => `@page { size: ${size.w}mm ${size.h}mm; margin: 0; }`;
/** حجم خط النص على الملصق بالملم: ثلاثة أسطر في مساحة النص، و3 ملم على الأكثر. */
export const fontMm = (size: LabelSize): number => Math.min(3, Math.floor((size.text.h / 3 / 1.15) * 10) / 10);

/** معرّفات ما طُبع في دفعات لا تتجاوز ما يقبله label.printed، بلا تكرار وبترتيبها. */
export function batches(ids: readonly string[]): string[][] {
  const u = [...new Set(ids)], out: string[][] = [];
  for (let i = 0; i < u.length; i += MAX_IDS) out.push(u.slice(i, i + MAX_IDS));
  return out;
}

/** ملصق تجريبي للمعايرة بباركود القطعة العادي (GD وثمانية أحرف)، لا يُسجَّل. */
export const SAMPLE: LabelItem = { id: '', name: t('lbl.sample'), barcode: 'GD3f2a1b9c', w: 12.5, k: 21 };
