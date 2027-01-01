// M3.3.0 (خطة M3.3): أساس شاشات المخزون، بلا React. التصفية والعدّ كما ilist وIT() في public/core.js، والسعر المتوقع من priceItem في
// lib/domain/engine.ts نفسها التي يبيع بها الخادم (القرار 1، PERF-2)، لا من نسخة لـ calc. وغلاف صغير يبقي عرض القديمة في حالتين:
// عيار بلا سعر يعطي null («لا سعر») بدل رمي PRICE_NOT_SET، والوسم صفر لمنشأ «غير محدد» (الأمانات) كما calc. ويثبت تطابقه مع calc
// الحقيقي test-pg/client-compat.test.js. والمحرك وحده من lib/ يدخل الواجهة، ويحرس ذلك test-pg/web-imports.test.js.
import { priceItem } from '../../../lib/domain/engine.ts';
import type { State } from '../client/index.ts';

export type Item = {
  id: string; name: string; w: number; k: number; origin: string; status: string; stamped: boolean;
  stamp_no?: string | null; barcode: string; note?: string; branch?: string; added_at?: number;
};
/** الحالات كما ST وBLK وOWNED في core.js. */
export const STATUSES = ['جديد', 'كسر', 'أمانة', 'محجوزة', 'عند الورشة'];
/** The usual status of a piece in the store (`STATUSES[0]`): U5 shows no tag for it, only for the exceptions. */
export const FRESH = STATUSES[0];
export const BLOCKED = ['أمانة', 'محجوزة', 'عند الورشة', 'مُسلَّمة'];
export const OWNED = ['جديد', 'كسر', 'محجوزة', 'عند الورشة'];
export const SCRAP = 'كسر', UNKNOWN = 'غير محدد';

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v));
type Store = { mithqal_g?: unknown; stamp_fee?: unknown };
const st = (s: State): Store => (s.st && typeof s.st === 'object' ? (s.st as Store) : {});
/** وزن المثقال بالغرام كما MQ() في core.js. */
export const mithqal = (s: State): number => num(st(s).mithqal_g) || 5;
/** الوزن كما g() في core.js: منزلتان بلا أصفار زائدة. */
export const g = (n: number): string => (+n).toFixed(2).replace(/\.?0+$/, '');
export const mq = (s: State, w: number): string => g(w / mithqal(s));

type Org = { name: string; active?: unknown };
/** المناشئ المفعّلة كما actOrg في core.js: من قائمة المناشئ، أو من مفاتيح الأجور حين لا قائمة. */
export function activeOrigins(orgs: unknown, wages: unknown): string[] {
  const list = (Array.isArray(orgs) ? orgs : []) as Org[];
  return list.length ? list.filter((o) => o.active).map((o) => o.name) : Object.keys(wages && typeof wages === 'object' ? wages : {});
}

/** قطع الجهاز، وللفرع المختار وحده إن اختار المالك فرعاً (IT() في core.js). */
export function items(s: State): Item[] {
  const all = Array.isArray(s.items) ? (s.items as Item[]) : [];
  const br = typeof s.brSel === 'string' ? s.brSel : '';
  return br ? all.filter((i) => i.branch === br) : all;
}

export type Filter = { q: string; k: string; o: string; s: string; unstamped?: boolean };
/** تصفية ilist: النص في الاسم والباركود والوزن معاً، والعيار والمنشأ والحالة بالمساواة. وغير الموسومة شريحة التصميم. */
export function filterItems(list: readonly Item[], f: Filter): Item[] {
  return list.filter((i) => (!f.q || (String(i.name) + String(i.barcode) + String(i.w)).includes(f.q))
    && (!f.k || String(i.k) === f.k) && (!f.o || i.origin === f.o) && (!f.s || i.status === f.s) && (!f.unstamped || !i.stamped));
}

/** عدد كل حالة وغير الموسومة، لشرائح التصميم. */
export function counts(list: readonly Item[]): { status: Record<string, number>; unstamped: number } {
  const status: Record<string, number> = {};
  let unstamped = 0;
  for (const i of list) { status[i.status] = (status[i.status] || 0) + 1; if (!i.stamped) unstamped++; }
  return { status, unstamped };
}

/** ما يملكه المتجر (بلا الأمانات)، كما الخزينة في core.js: العدد والغرامات. */
export function totals(list: readonly Item[]): { n: number; w: number } {
  const own = list.filter((i) => OWNED.includes(i.status));
  return { n: own.length, w: own.reduce((a, i) => a + num(i.w), 0) };
}

export type Expected = { metal: number; wage: number; stamp: number; total: number };
/** السعر المتوقع كما calc في core.js، من priceItem. null حين لا سعر لعيار القطعة. وفي البيع (M3.4.0) أجرة مثقال معدّلة لهذه
 *  القطعة وحدها تحلّ محل أجرة المنشأ، كما calc(i, o): null أو غيابها يعني أجرة المنشأ. */
/** أجرة المثقال للقطعة: المعدّلة إن وُجدت، وإلا أجرة منشئها وعيارها، وإلا صفر (H2: يرسلها البيع مع ما حسب به). */
export function feeOf(s: State, i: Pick<Item, 'k' | 'origin'>, override?: number | null): number {
  const wages = (s.wages && typeof s.wages === 'object' ? s.wages : {}) as Record<string, Record<string, unknown> | undefined>;
  return num(override ?? (wages[i.origin] || {})[String(i.k)] ?? 0);
}
export function expected(s: State, i: Pick<Item, 'w' | 'k' | 'origin'>, override?: number | null): Expected | null {
  const prices = (s.prices && typeof s.prices === 'object' ? s.prices : {}) as Record<string, unknown>;
  const gp = num(prices[String(i.k)]) || 0;
  if (!(gp > 0)) return null;
  const fee = feeOf(s, i, override);
  const p = priceItem({ w: num(i.w), origin: i.origin }, gp, fee, num(st(s).stamp_fee), mithqal(s));
  return p; // «غير محدد» بلا وسم في المحرك نفسه، للجهاز والخادم معاً (قرار المالك 2027-01-01 «أ»)
}
