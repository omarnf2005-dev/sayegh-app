// L.13.1 وL.13.2 (docs/migration-plan.md «17. L»): ضمّ النص الكوردي والعربي في سطر واحد، الكوردية أولاً، لما يُطبع أو يُعرض باللغتين معاً:
// الفاتورة المطبوعة (web/src/invoice/lang.ts) والصفحات العامة في الخادم (lib/i18n/pub.ts). بلا اعتماد على غيره، فيستورده الطرفان.
// الفواصل التي تبقى مرة واحدة بين الكلمات: · و : و ( و ) و - ، والخانات {…}
const SPLIT = /(\{\w+\}|\s*[·:()-]\s*)/;
const isSep = (x: string) => /^\{\w+\}$/.test(x) || /^\s*[·:()-]\s*$/.test(x);
const words = (x: string) => x.trim().split(/\s+/).filter(Boolean);

/** قطعتان من النص بين الفواصل: المشترك من أولهما وآخرهما مرة، والباقي «کوردی / عربي»، بمسافات القطعة العربية حولها. */
function pair(k: string, a: string): string {
  if (k.trim() === a.trim()) return a;
  const kw = words(k), aw = words(a);
  let pre = 0, suf = 0;
  while (pre < kw.length - 1 && pre < aw.length - 1 && kw[pre] === aw[pre]) pre++;
  while (suf < kw.length - pre - 1 && suf < aw.length - pre - 1 && kw[kw.length - 1 - suf] === aw[aw.length - 1 - suf]) suf++;
  const mid = kw.slice(pre, kw.length - suf).join(' ') + ' / ' + aw.slice(pre, aw.length - suf).join(' ');
  const lead = a.match(/^\s*/)![0], trail = a.match(/\s*$/)![0];
  return lead + [...aw.slice(0, pre), mid, ...aw.slice(aw.length - suf)].join(' ') + trail;
}

/** القالب باللغتين قبل ملء خاناته: الجملة الطويلة سطران (الكوردية ثم العربية)، والتسمية قطعة قطعة بين الفواصل نفسها، وإن اختلف
 *  ترتيب الفواصل أو الخانات بين اللغتين فالقالبان كاملين «کوردی / عربي». */
export function both(k: string, a: string): string {
  if (k === a) return a;
  const kt = k.split(SPLIT), at = a.split(SPLIT);
  if (at.length === 1 && words(a).length > 3) return k + '\n' + a;
  const shape = (t: string[]) => t.filter(isSep).map((x) => x.trim()).join('|');
  if (kt.length !== at.length || shape(kt) !== shape(at)) return k + ' / ' + a;
  if (kt.some((x, i) => !isSep(x) && (x.trim() === '') !== ((at[i] ?? '').trim() === ''))) return k + ' / ' + a;
  return at.map((x, i) => (isSep(x) || x.trim() === '' ? x : pair(kt[i] ?? '', x))).join('');
}

