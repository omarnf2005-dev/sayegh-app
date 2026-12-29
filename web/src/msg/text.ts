// P4-U.1 (docs/migration-plan.md «P4-U: PR plan»): نص رسالة المنصة قطعاً تُرسم عناصر React، بلا تحليل HTML ولا dangerouslySetInnerHTML.
// الأسطر بـ \n، والعريض بين ** و** في السطر نفسه وبمحتوى غير فارغ، وما عدا ذلك نص كما كُتب (فـ <b> يظهر <b>، و** وحدها تظهر كما هي).
// والخادم يرفض ما يشبه وسم HTML من قبل (P4-S.2)، وهذا الرسم يحمي من رسالة قديمة أو محقونة على أي حال.
export type Piece = { t: 'text' | 'bold'; v: string } | { t: 'br' };

function line(s: string, out: Piece[]): void {
  let i = 0;
  while (i < s.length) {
    const a = s.indexOf('**', i);
    if (a < 0) break;
    const b = s.indexOf('**', a + 2);
    if (b < 0) break;
    if (b === a + 2) { push(out, s.slice(i, b + 2)); i = b + 2; continue; } // **** بلا محتوى: نص كما كُتب
    push(out, s.slice(i, a));
    out.push({ t: 'bold', v: s.slice(a + 2, b) });
    i = b + 2;
  }
  push(out, s.slice(i));
}
function push(out: Piece[], v: string): void {
  if (!v) return;
  const last = out[out.length - 1];
  if (last && last.t === 'text') last.v += v; else out.push({ t: 'text', v });
}

/** قطع النص: نص وعريض وفاصل أسطر. */
export function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  String(text ?? '').replace(/\r\n?/g, '\n').split('\n').forEach((s, n) => { if (n) out.push({ t: 'br' }); line(s, out); });
  return out;
}
