// M3.2.6 (ملاحظة المنسّق على M1.6.12، PERF-6): أدوات مؤشّر الصفحة التي لا تعرف HTTP، في موضع يستورده lib/domain/ وlib/api/ معاً
// (lib/api/ يستورد lib/domain/ ولا عكس). نُقلت من lib/api/page.ts بلا تغيير منطق: encode وtuple وpageOf. ويبقى في page.ts ما يعرف
// HTTP (decodeCursor برفضه 400، وwithNext وnextHeaders للترويسة x-next-cursor)، ويعيد تصدير هذه بأسمائها.

/** المؤشّر معتم: base64url لنص JSON يحمل قيم الترتيب والمعرّف لآخر صف في الصفحة. */
const encode = (v?: any) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url');

/** فاحص مؤشّر هو مصفوفة بأنواع محددة: 'string' أو 'number' (عدد صحيح آمن) أو 'number|null'. */
const tuple = (...types: string[]) => (x?: any) => Array.isArray(x) && x.length === types.length && x.every((v?: any, i?: any) => {
  const t = types[i];
  if (t === 'string') return typeof v === 'string';
  if (t === 'number') return Number.isSafeInteger(v);
  if (t === 'number|null') return v === null || Number.isSafeInteger(v);
  return false;
});

/**
 * الصفحة من صفوف جُلبت بـ LIMIT limit+1: أول limit صف، والمؤشّر لآخرها إن بقي صف بعدها (وإلا null).
 * keyOf يعيد قيم الترتيب والمعرّف للصف بترتيب الفاحص نفسه.
 */
function pageOf(rows?: any, limit?: any, keyOf?: any) {
  const more = rows.length > limit, page = more ? rows.slice(0, limit) : rows, key = more ? keyOf(page[page.length - 1]) : null;
  return { rows: page, key, next: key ? encode(key) : null }; // key قيم الترتيب نفسها، لمؤشّر يجمع أكثر من قائمة
}

export { encode, tuple, pageOf };
