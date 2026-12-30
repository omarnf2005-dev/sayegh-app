// M3.4c.3 (docs/migration-plan.md «M3.4c: PR plan»، القراران 7 و8، موافقة المالك الصريحة 2026-12-24): صفحة طباعة الملصقات /app/labels/print.
// تطبع ما ضبطه job.ts: قطعة من تفاصيلها أو بعد إضافتها، أو قطعاً من المخزون، أو ملصقاً تجريبياً من الإعداد. والملصق بمقاس الإعداد، والرمز
// SVG بوحدة من نقاط الطابعة الصحيحة (fit في sizes.ts) وshape-rendering: crispEdges، وتحته نص الباركود والوزن والعيار واسم المتجر.
// وتُطبع نسخة في عنصر مستقل تحت body (لا في #root)، و@page بمقاس الملصق وملصق لكل صفحة، فلا تخرج صفحات فارغة من الهيكل. وقبل
// الطباعة يُقال ما يُطبع QR لأن Code128 لا يتّسع أو لا يكتبه، وما لا يُطبع له ملصق. وبعد print() تُسجَّل label.printed في الطابور
// (دفعات من 500)، فيعرف كل جهاز في المتجر ما طُبع، والملصق التجريبي لا يُسجَّل. والطباعة لمن يضيف القطع (المالك والبائع) والإعداد مفعّل،
// والتجريبي للمالك ولو كان الإعداد معطّلاً ليعاير قبل التفعيل. وبعد التسجيل يتعطّل الزر لهذه المهمة، فلا تضاعف ضغطة ثانية العدّ
// (مراجعة المنسّق على #243)؛ وإعادة الطباعة تُفتح من جديد من التفاصيل أو المخزون. وإلغاء نافذة الطباعة يُسجَّل طباعةً أيضاً، لأن
// المتصفح لا يقول هل طُبعت (حدّ معروف في CLAUDE.md).
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { enqueue } from '../client/index.ts';
import { getJob } from '../labels/job.ts';
import { bars, batches, fontMm, pageCss, place, plan, qrRuns, SAMPLE, textBox, type LabelItem, type Planned } from '../labels/sheet.ts';
import { QR_QUIET, QUIET, SIZES, sizeOf, WHY, type LabelSize } from '../labels/sizes.ts';
import { labelsOf, type Settings } from '../labels/state.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { AppShell } from './AppShell.tsx';
import { g, type Item } from './items.ts';
import { navigate } from './route.ts';
import { changed, useStored } from './store-hook.ts';
import { requestSync } from './useSync.ts';

// M4.1.3 (CSP بلا نصوص مضمّنة، القرار 6): أنماط الطباعة (@page بمقاس الملصق، وإخفاء الهيكل) ورقةَ أنماط مبنية تُضاف إلى المستند
// (adoptedStyleSheets)، لا عنصر <style>، لأن CSP التطبيق لا تسمح بأنماط مضمّنة. ومتصفح بلا هذه الأوراق (وjsdom في الاختبارات) يأخذ
// عنصر <style> كما كان، ومعه CSP تمنعه فيُطبع بلا مقاس الصفحة (حدّ معروف في الخطة).
function PrintCss({ css }: { css: string }) {
  const can = typeof CSSStyleSheet !== 'undefined' && 'replaceSync' in CSSStyleSheet.prototype && 'adoptedStyleSheets' in document;
  useEffect(() => {
    if (!can) return;
    const sheet = new CSSStyleSheet(); sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return () => { document.adoptedStyleSheets = document.adoptedStyleSheets.filter((x) => x !== sheet); };
  }, [css, can]);
  return can ? null : <style>{css}</style>;
}

function Sym({ p, box }: { p: Planned; box: { x: number; y: number; w: number; h: number } }) {
  const pos = { position: 'absolute' as const, left: box.x + 'mm', top: box.y + 'mm' };
  if (p.fit.kind === 'code128') {
    const total = p.fit.modules.length + 2 * QUIET;
    return (
      <svg data-sym="code128" data-modules={total} data-dots={p.fit.dots} style={pos} width={box.w + 'mm'} height={box.h + 'mm'} viewBox={`0 0 ${total} 1`} preserveAspectRatio="none" shapeRendering="crispEdges" role="img" aria-label={'Code128 ' + p.item.barcode}>
        {bars(p.fit.modules).map((b) => <rect key={b.x} x={b.x} y={0} width={b.w} height={1} fill="#000" />)}
      </svg>
    );
  }
  const total = p.fit.matrix.length + 2 * QR_QUIET;
  return (
    <svg data-sym="qr" data-modules={total} data-dots={p.fit.dots} style={pos} width={box.w + 'mm'} height={box.h + 'mm'} viewBox={`0 0 ${total} ${total}`} shapeRendering="crispEdges" role="img" aria-label={'QR ' + p.item.barcode}>
      {qrRuns(p.fit.matrix).map((r) => <rect key={r.y * 1000 + r.x} x={r.x} y={r.y} width={r.w} height={1} fill="#000" />)}
    </svg>
  );
}

/** ملصق واحد بأبعاده الحقيقية بالملم، والاتجاه من اليسار لأن المواضع مواضع على الورق. */
function Label({ p, size, x, store }: { p: Planned; size: LabelSize; x: Settings; store: string }) {
  const t = textBox(size, x.dpi, x.dx), fs = fontMm(size), line = { overflow: 'hidden', whiteSpace: 'nowrap' as const, textOverflow: 'ellipsis', textAlign: 'center' as const };
  return (
    <div className="lbl" data-id={p.item.id} dir="ltr" style={{ position: 'relative', width: size.w + 'mm', height: size.h + 'mm', overflow: 'hidden', background: '#fff', color: '#000' }}>
      <Sym p={p} box={place(p.fit, size, x.dpi, x.dx)} />
      <div style={{ position: 'absolute', left: t.x + 'mm', top: t.y + 'mm', width: t.w + 'mm', height: t.h + 'mm', fontSize: fs + 'mm', lineHeight: 1.15 }}>
        <div className="lbl-code" style={{ ...line, fontFamily: 'ui-monospace, monospace' }}>{p.item.barcode}</div>
        <div dir="rtl" style={line}>{g(p.item.w)} غ · عيار {p.item.k}</div>
        <div dir="rtl" style={{ ...line, fontWeight: 700 }}>{store}</div>
      </div>
    </div>
  );
}

const names = (l: readonly LabelItem[]) => l.slice(0, 5).map((i) => i.name + ' ' + i.barcode).join('، ') + (l.length > 5 ? ` و${l.length - 5} غيرها` : '');
export const printedText = (n: number): string => (n === 1 ? 'سُجّلت طباعة الملصق' : `سُجّلت طباعة ${n} من الملصقات`);

export function PrintLabels() {
  const s = useStored();
  const sid = s.auth?.store_id || '', role = s.auth?.user.role || '';
  const job = getJob(sid), x = labelsOf(localStorage).settings, size = sizeOf(x.size) ?? (SIZES[1] as LabelSize);
  const store = String(((s.st || {}) as { name?: unknown }).name || '');
  const [done, setDone] = useState('');
  const all = (Array.isArray(s.items) ? s.items : []) as Item[];
  const list: LabelItem[] = !job ? [] : job.test ? [SAMPLE] : job.ids.map((id) => all.find((i) => i.id === id)).filter((i): i is Item => !!i);
  const pl = plan(list, size, x);
  const why = (r: 'not_ascii' | 'too_wide') => pl.qr.filter((p) => p.fit.kind === 'qr' && p.fit.why === r).map((p) => p.item);
  const block = !job ? 'لا ملصقات للطباعة الآن: افتح الطباعة من تفاصيل القطعة أو من المخزون.'
    : job.test ? (role === 'owner' ? '' : 'الملصق التجريبي للمالك وحده.')
      : role !== 'owner' && role !== 'seller' && role !== 'manager' ? 'طباعة الملصقات للمالك ومدير الفرع والبائع.'
        : !x.on ? 'ملصقات الباركود معطّلة لهذا المتجر: يفعّلها المالك من إعدادات المتجر.' : '';

  function go() {
    print();
    if (!job || job.test) return;
    const ids = pl.print.map((p) => p.item.id);
    for (const b of batches(ids)) {
      const det = b.length === 1 ? (list.find((i) => i.id === b[0])?.name ?? '') + ' · ' + (list.find((i) => i.id === b[0])?.barcode ?? '') : `${b.length} ملصقاً`;
      enqueue(localStorage, 'label.printed', { item_ids: b }, undefined, det);
    }
    changed(); requestSync(); setDone(printedText(ids.length));
  }

  const back = job ? job.back : '/inventory';
  return (
    <AppShell section={back === '/store-settings' ? 'admin' : 'inv'}>
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex-1 text-screen font-extrabold">{job?.test ? 'ملصق تجريبي' : 'طباعة الملصقات'}</h1>
        <Button onClick={() => navigate(back)}>رجوع</Button>
      </div>
      {block ? <Alert tone="warn">{block}</Alert> : (
        <>
          <p className="text-[14px] text-muted">{size.name} · {x.dpi} نقطة في البوصة · اختر طابعة الملصقات في نافذة الطباعة، وبمقاس الورق نفسه وبلا هوامش.</p>
          {why('too_wide').length ? <Alert tone="warn">{WHY.too_wide}: {names(why('too_wide'))}</Alert> : null}
          {why('not_ascii').length ? <Alert tone="warn">{WHY.not_ascii}: {names(why('not_ascii'))}</Alert> : null}
          {pl.none.length ? <Alert tone="bad">{WHY.too_long}: {names(pl.none)}</Alert> : null}
          {done ? <Alert tone="ok">{done}</Alert> : null}
          {pl.print.length ? <Button write tone="primary" className="self-start" disabled={!!done} onClick={go}>{pl.print.length === 1 ? 'طباعة الملصق' : `طباعة ${pl.print.length} من الملصقات`}</Button> : null}
          <section aria-label="معاينة الملصقات" className="flex flex-wrap gap-3">
            {pl.print.map((p) => <div key={p.item.id} className="rounded-[6px] border border-line p-1"><Label p={p} size={size} x={x} store={store} /></div>)}
          </section>
          {createPortal(
            <div className="lbl-sheet">
              <PrintCss css={`${pageCss(size)}
@media screen { .lbl-sheet { display: none; } }
@media print {
  html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
  #root { display: none !important; }
  .lbl-sheet, .lbl-sheet * { visibility: visible !important; }
  .lbl-sheet .lbl:not(:last-child) { break-after: page; }
}`} />
              {pl.print.map((p) => <Label key={p.item.id} p={p} size={size} x={x} store={store} />)}
            </div>,
            document.body,
          )}
        </>
      )}
    </AppShell>
  );
}
