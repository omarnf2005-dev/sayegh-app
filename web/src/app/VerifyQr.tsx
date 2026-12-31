// L.13.3b: رمز QR للتحقق من الإيصال في الفاتورة وورقة الشراء ومستند المرتجع المطبوعة (web/src/invoice/verify.ts)، بسطر تحته بلغة الفاتورة.
// يُرسم SVG بـ web/src/labels/qr.ts على الحزمة الموافق عليها، أسود على أبيض فيُقرأ مطبوعاً. ولا شيء لمستند بلا رمز (القديم قبل L.13.3).
import { qrPath } from '../labels/qr.ts';
import { it, type InvLang } from '../invoice/lang.ts';
import { verifyUrl } from '../invoice/verify.ts';

export function VerifyQr({ token, l }: { token: unknown; l: InvLang }) {
  const url = verifyUrl(token, location.origin), q = url ? qrPath(url) : null;
  if (!url || !q) return null;
  const label = it(l, 'receipt.31');
  return (
    <div data-verify={url} className="flex flex-col items-center gap-1 pt-2">
      <svg viewBox={`0 0 ${q.size} ${q.size}`} className="h-28 w-28" role="img" aria-label={label} shapeRendering="crispEdges">
        <rect width={q.size} height={q.size} fill="#fff" />
        <path d={q.d} fill="#000" />
      </svg>
      <p className="whitespace-pre-line text-center text-[12px] text-muted">{label}</p>
    </div>
  );
}
