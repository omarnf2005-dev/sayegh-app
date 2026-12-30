// M3.9.2 (خطة M3.9، القرار 4): الفروع بلا React، كما V.br وbrSave وbrTog وbrMove في public/mods1.js. والفرق المقصود: قيمة الفرع بقاعدة
// الخزينة الجديدة (treasury في home.ts): القطعة التي لا سعر لعيارها لا تُضاف قيمتها ولا مصنعيتها، وتُعدّ لتُذكر تحت الجدول، و V.br يضيف
// مصنعيتها. والرفض قبل الطابور برسائل الخادم (branch.set وitem.transfer في lib/domain/ext.ts).
import { enqueue, update, type State, type Storage } from '../client/index.ts';
import { expected, g, OWNED, type Item } from './items.ts';

export type Branch = { id: string; name: string; active: boolean };
/** كل قطع الجهاز كـ D.items، لا قطع الفرع المختار (items() تصفّي بـ brSel). */
const items = (s: State): Item[] => (Array.isArray(s.items) ? (s.items as Item[]) : []);
export const canSee = (s: State): boolean => s.auth?.user.role === 'owner';
export const branches = (s: State): Branch[] => (Array.isArray(s.br) ? (s.br as Branch[]) : []);
export const brOf = (i: Item): string => i.branch || 'main';
export const brName = (s: State, id: string): string => branches(s).find((b) => b.id === id)?.name || id;
/** BM.7: «تعرض بيانات فرع {الفرع} وحده.» لفرع المستخدم (myBr من /state)، والاسم الذي يبدأ بـ «فرع» أو «الفرع» بلا تكرار الكلمة،
 *  والرئيسي باسمه قبل أن تُقرأ الفروع. */
export function branchOnly(s: State): string {
  const id = String(s.myBr || 'main'), n = branches(s).find((b) => b.id === id)?.name || (id === 'main' ? 'الفرع الرئيسي' : id);
  return 'تعرض بيانات ' + (/^(ال)?فرع/.test(n) ? n : 'فرع ' + n) + ' وحده.';
}

export type BrWorth = { n: number; w: number; v: number; missing: number };
/** لكل فرع: عدد القطع المملوكة ووزنها وقيمتها بسعر اليوم (المعدن والمصنعية)، وعدد ما لا سعر لعياره. */
export function worthBy(s: State): Record<string, BrWorth> {
  const by: Record<string, BrWorth> = {};
  for (const i of items(s).filter((x) => OWNED.includes(x.status))) {
    const b = (by[brOf(i)] ??= { n: 0, w: 0, v: 0, missing: 0 }), e = expected(s, i);
    b.n++; b.w += i.w;
    if (e) b.v += e.metal + e.wage; else b.missing++;
  }
  return by;
}
export const ID_RE = /^[A-Za-z0-9_-]{2,30}$/, NAME_MAX = 60;
/** ما يرفضه branch.set، برسالته. */
export function branchProblem(id: string, name: string): string | null {
  if (!ID_RE.test(id.trim())) return 'رمز الفرع حروف إنجليزية/أرقام (2–30)';
  const n = name.trim();
  if (!n || n.length > NAME_MAX) return 'اسم الفرع مطلوب';
  return null;
}
/** «حفظ» كما brSave: branch.set بالرمز والاسم، والفرع الموجود يُحدَّث اسمه ويُفعَّل، والجديد يُضاف آخر القائمة. */
export function saveBranch(storage: Storage, id: string, name: string): Branch {
  const bad = branchProblem(id, name);
  if (bad) throw new Error(bad);
  const b: Branch = { id: id.trim(), name: name.trim(), active: true };
  enqueue(storage, 'branch.set', { id: b.id, name: b.name }, undefined, b.name);
  update(storage, (x) => { const br = branches(x), o = br.find((y) => y.id === b.id); if (o) { o.name = b.name; o.active = true; } else br.push(b); x.br = br; });
  return b;
}
/** «تعطيل»/«تفعيل» كما brTog، إلا الرئيسي (يرفضه الخادم). */
export function toggleBranch(storage: Storage, s: State, id: string, active: boolean): void {
  if (id === 'main' && !active) throw new Error('لا يمكن تعطيل الفرع الرئيسي');
  const b = branches(s).find((y) => y.id === id);
  if (!b) throw new Error('الفرع غير موجود');
  enqueue(storage, 'branch.set', { id, name: b.name, active }, undefined, b.name);
  update(storage, (x) => { const o = branches(x).find((y) => y.id === id); if (o) o.active = active; });
}
/** القطع التي تُنقل (الجديدة والكسر) كما select#trit، بالبحث في الاسم والباركود. */
export const movable = (s: State, q = ''): Item[] => {
  const t = q.trim().toLowerCase();
  return items(s).filter((i) => (i.status === 'جديد' || i.status === 'كسر') && (!t || (i.name + ' ' + (i.barcode || '')).toLowerCase().includes(t)));
};
export const MOVE_SHOWN = 300;
export const moveLabel = (s: State, i: Item): string => i.name + ' ' + g(i.w) + 'غ ع' + i.k + ' — ' + brName(s, brOf(i));
/** «نقل» كما brMove: item.transfer بوصفه، والقطعة في الفرع الجديد فوراً. ويرمي برسالة الخادم. */
export function moveItem(storage: Storage, s: State, id: string, to: string): void {
  const i = items(s).find((x) => x.id === id);
  if (!i) throw new Error('القطعة غير موجودة');
  if (i.status !== 'جديد' && i.status !== 'كسر') throw new Error('تُنقل القطع الجديدة والكسر فقط');
  if (to === i.branch) throw new Error('القطعة في هذا الفرع أصلاً');
  if (!branches(s).some((b) => b.id === to && b.active)) throw new Error('الفرع غير موجود أو معطَّل');
  enqueue(storage, 'item.transfer', { item_id: id, to }, undefined, `${i.name}: ${i.branch} ← ${to}`);
  update(storage, (x) => { const y = (Array.isArray(x.items) ? x.items : []) as Item[], o = y.find((v) => v.id === id); if (o) o.branch = to; });
}
