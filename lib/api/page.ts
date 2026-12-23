// M1.6.12 (docs/migration-plan.md «M1.6: PR plan»، PERF-6): حدود نقاط القوائم بمؤشّر. قرار المدير الفني بتفويض المالك 2026-12-23:
// - لا قطع صامت: كل قائمة محدودة تعيد المؤشّر في الترويسة x-next-cursor حين يبقى بعدها صف، ولا ترويسة في آخر صفحة. والجسم كما كان،
//   فلا يتغيّر شكل أي جواب (اختبارات العقود في test8.js وtest9.js بلا تعديل).
// - المؤشّر معتم: base64url لنص JSON يحمل قيم الترتيب والمعرّف لآخر صف في الصفحة، ويُرسل في ?after= للصفحة التالية.
// - ترتيب حتمي: كل حد معه ترتيب يكسر التعادل بالمعرّف، فلا يتكرر صف ولا يضيع بين صفحتين.
// - after غير صالح يُرفض بـ 400 (INVALID)، لا 500.
import { HttpErr } from './http.ts';

/** مفتاح لا يُكتب في JSON (رمز): المعالج يعلّق عليه المؤشّر، والموجّه يحوّله إلى الترويسة x-next-cursor. */
const NEXT = Symbol('x-next-cursor');
const HEADER = 'x-next-cursor';

const encode = (v?: any) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url');

/**
 * يفكّ ?after=: الغائب (undefined أو null أو '') يعني الصفحة الأولى فيعيد undefined. والحاضر يُفكّ ويُفحص بـ check، فإن لم يكن
 * base64url لنص JSON يقبله check يُرمى خطأ 400 (fail يبني الخطأ، والافتراضي HttpErr لمسارات المتجر).
 */
function decodeCursor(v?: any, check?: any, fail: any = (m?: any) => new HttpErr(400, m, 'INVALID')) {
  if (v === undefined || v === null || v === '') return undefined;
  const bad = () => fail('المؤشّر غير صالح');
  if (typeof v !== 'string' || v.length > 2000 || !/^[A-Za-z0-9_-]+$/.test(v)) throw bad();
  let x: any;
  try { x = JSON.parse(Buffer.from(v, 'base64url').toString('utf8')); } catch { throw bad(); }
  if (encode(x) !== v || !check(x)) throw bad();
  return x;
}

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

/** يعلّق المؤشّر على جواب المعالج (لا يظهر في JSON)، ويعيد الجواب نفسه. */
function withNext(obj?: any, next?: any) {
  if (next) Object.defineProperty(obj, NEXT, { value: next, enumerable: false });
  return obj;
}
/** ترويسات الجواب للموجّه: x-next-cursor حين علّق المعالج مؤشّراً. */
const nextHeaders = (out?: any) => (out && typeof out === 'object' && out[NEXT] ? { [HEADER]: out[NEXT] } : {});

export { NEXT, HEADER, encode, decodeCursor, tuple, pageOf, withNext, nextHeaders };
