// M3.4.0 (خطة M3.4): أساس البيع والاستبدال، بلا React. السلة كما P_ في public/core.js (في الذاكرة لا في التخزين، القرار 7)، والسعر
// من expected (priceItem في lib/domain/engine.ts، M3.3.0)، وقواعد البيع من المحرك نفسه الذي يرفض به الخادم (checkSaleItems
// وcheckPayment وcheckAml وMSG، القرار 1)، فما يرفضه الخادم يُرفض قبل الطابور بالرسالة نفسها. والحمولة والوصف والفاتورة المحلية
// كما sell وexBuy في core.js، ويثبت تطابقها مع الدالتين الحقيقيتين test-pg/client-compat.test.js. والفرق المقصود عن القديمة:
// لا تقريب لما يكتبه المستخدم (القرار 4: أجرة المثقال المعدّلة وسعر غرام الكسر عددان صحيحان، والكسر يُرفض بدل Math.round)، والهوية
// فوق الحد تُرسل وإن كان aml_enforce معطّلاً حين يكتبها البائع (القرار 5)، وما لا يقبله الخادم يُرفض قبل الطابور.
import { checkAml, checkPayment, checkSaleItems, MSG, mulRound } from '../../../lib/domain/engine.ts';
import { enqueue, type Op, type State, type Storage, update, withQueued } from '../client/index.ts';
import { f, CAR } from './format.ts';
import { BLOCKED, expected, type Expected, feeOf, g, type Item, SCRAP } from './items.ts';
import { IQD } from './currency.ts';
import { t } from '../i18n/t.ts';
import { newVerifyToken } from '../invoice/verify.ts';

export type Pay = 'cash' | 'card';
/** السلة كما P0() في core.js: القطع، والدفع، ورقم عملية الجهاز، والأجور المعدّلة، والتأكيد، وعملية شراء الكسر في الاستبدال،
 *  واسم الزبون وهويته، والزبون المحفوظ. */
export type Cart = {
  ids: string[]; pay: Pay; card: string; wg: Record<string, number | null>; ok: boolean;
  exOp: string | null; exNo: string; cn: string; ci: string; cu: string;
  /** تأكيد بيع القطع غير الموسومة (موافقة المالك الصريحة 2026-12-24)، ويُرفع حين تتغيّر قطع السلة كما P_.us في core.js. */
  us: boolean;
  /** INV.6 (أجوبة المالك 7 و16 و«تنبيه لا منع» 2026-12-29): طريقة عرض الأسعار في الفاتورة، والمصرف أو الجهاز وآخر 4 أرقام من البطاقة
   *  (اختياريان، للبطاقة وحدها)، وتأكيد الإتمام فوق حد الإبلاغ بلا هوية. اختيارية في النوع لأن سلة محفوظة قبل INV.6 بلا هذه الحقول. */
  pm?: PrintMode; cb?: string; l4?: string; aw?: boolean;
};
export type PrintMode = 'detailed' | 'combined';
export const emptyCart = (): Cart => ({ ids: [], pay: 'cash', card: '', wg: {}, ok: false, exOp: null, exNo: '', cn: '', ci: '', cu: '', us: false, pm: 'detailed', cb: '', l4: '', aw: false });
/** قطع السلة غير الموسومة: تُباع بعد التنبيه وتأكيد البائع، ويُسجَّل البيع attempt.log من نوع unstamped. */
export const unstampedIn = (s: State, c: Cart): Item[] => cartItems(s, c).filter((i) => !i.stamped);
export const UNSTAMPED_CONFIRM = t('sale_m.1');
/** INV.6: فوق حد الإبلاغ بلا هوية والقاعدة معطّلة، تنبيه وتأكيد ولا منع (قرار المالك 2026-12-29: «لا توقف عملية البيع والشراء اذا اراد اتمامها»). */
export const AML_CONFIRM = t('sale_m.2');
const MARKUP = /<\s*[a-zA-Z!/?]/, CONTROL = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex
/** ما يرفضه sale في بيانات البطاقة، برسائل الخادم (INV.3 في lib/domain/ops.ts)، وإلا null. */
export function cardProblem(c: Pick<Cart, 'pay' | 'cb' | 'l4'>): string | null {
  const cb = (c.cb || '').trim(), l4 = (c.l4 || '').trim();
  if ((cb || l4) && c.pay !== 'card') return t('sale_m.3');
  if (cb && (cb.length > 40 || MARKUP.test(cb) || CONTROL.test(cb))) return t('sale_m.4');
  if (l4 && !/^[0-9]{4}$/.test(l4)) return t('sale_m.5');
  return null;
}
/** هل يظهر تنبيه الهوية فوق الحد: فوق الحد، والقاعدة معطّلة (مفعّلةً يرفض checkAml بلا هوية)، ولا اسم وهوية معاً. */
export const amlWarn = (s: State, x: Pick<Cart, 'cn' | 'ci'>, tv: number): boolean => aboveLimit(s, tv) && !obj(s.st).aml_enforce && !customerOf(s, x, tv);

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v));
const all = (s: State): Item[] => (Array.isArray(s.items) ? (s.items as Item[]) : []);
const me = (s: State): string => (s.auth ? s.auth.user.name : '');

/** قطع السلة من قطع الجهاز كلها، كما cart() في core.js (لا من الفرع المختار وحده). */
export const cartItems = (s: State, c: Pick<Cart, 'ids'>): Item[] =>
  c.ids.map((id) => all(s).find((i) => i.id === id)).filter((i): i is Item => !!i);

export type Line = { item: Item; gp: number; price: Expected | null };
/** سطر لكل قطعة في السلة: سعر الغرام وتفصيل السعر بالأجرة المعدّلة إن وُجدت، كما calc(i, P_.wg[i.id]). */
export function lines(s: State, c: Pick<Cart, 'ids' | 'wg'>): Line[] {
  const prices = obj(s.prices);
  return cartItems(s, c).map((item) => ({ item, gp: num(prices[String(item.k)]) || 0, price: expected(s, item, c.wg[item.id]) }));
}
/** الإجمالي وهل في السلة عيار بلا سعر، كما cartTot() في core.js. وقطعة بلا سعر لا تدخل الإجمالي، ولا يُباع ما دامت في السلة. */
export function cartTotal(s: State, c: Pick<Cart, 'ids' | 'wg'>): { t: number; miss: boolean } {
  let tv = 0, miss = false;
  for (const l of lines(s, c)) { if (l.price) tv += l.price.total; else miss = true; }
  return { t: tv, miss };
}

/** الحد القانوني بالدينار: حد الدولار × سعر الصرف من إعدادات المتجر. */
export function threshold(s: State): number { const st = obj(s.st); return num(st.aml_usd) * num(st.usd_rate); }
/** فوق الحد وقاعدة الهوية مفعّلة، فالاسم والهوية إلزاميان: over() في core.js. */
export const over = (s: State, tv: number): boolean => !!obj(s.st).aml_enforce && tv >= threshold(s);
/** فوق الحد، مفعّلة القاعدة أو معطّلة: يظهر حقلا الهوية (القرار 5)، إلزاميين مع over واختياريين بدونه. */
export const aboveLimit = (s: State, tv: number): boolean => tv >= threshold(s);

export type Attempt = { kind: 'blocked_item' | 'mixed'; detail: string; message: string };
/** لماذا لا تدخل القطعة فاتورة بيع، كما pick() في core.js: الممنوعة بحالتها أو ملاحظتها، والكسر برسالة المقايضة. وإلا null. */
export function pickProblem(i: Pick<Item, 'name' | 'status' | 'origin' | 'note'>): Attempt | null {
  if (BLOCKED.includes(i.status)) return { kind: 'blocked_item', detail: `${i.name}: ${i.note || i.status}`, message: t('sale_m.6') + ' ' + (i.note || i.status) };
  if (i.status === SCRAP || i.origin === SCRAP) {
    return { kind: 'mixed', detail: 'محاولة إضافة كسر إلى فاتورة بيع: ' + i.name, message: t('sale_m.8') };
  }
  return null;
}
/** يسجّل المحاولة الممنوعة في الطابور كما pick() وcancelSale() في core.js. */
export const logAttempt = (storage: Storage, kind: string, detail: string): Op => enqueue(storage, 'attempt.log', { kind, detail });

/** أجرة المثقال المعدّلة كما تُكتب: الفارغ يلغي التعديل، وغير ذلك عدد صحيح غير سالب بلا تقريب (القرار 4). */
export function parseWage(v: string): { value: number | null } | { error: string } {
  const tv = v.trim();
  if (!tv) return { value: null };
  const n = Number(tv);
  return /^\d+$/.test(tv) && Number.isSafeInteger(n) ? { value: n } : { error: t('sale_m.9') };
}

const reason = (fn: () => void): string | null => { try { fn(); return null; } catch (e) { return (e as Error).message; } };
/** الزبون الذي يُرسل مع البيع: فوق الحد وحده وبالاسم والهوية معاً، كما p.customer في sell() (القرار 5). */
function customerOf(s: State, c: Pick<Cart, 'cn' | 'ci'>, tv: number): { name: string; id_no: string } | null {
  const name = c.cn.trim(), id_no = c.ci.trim();
  return aboveLimit(s, tv) && name && id_no ? { name, id_no } : null;
}

/** ما يمنع إتمام البيع، بالترتيب الذي يرفض به sale في lib/domain/ops.ts وبرسائله، وإلا null. */
export function saleProblem(s: State, c: Cart): string | null {
  if (!c.ids.length || c.ids.length > 20 || new Set(c.ids).size !== c.ids.length) return c.ids.length ? t('sale_m.10') : t('sale_m.11');
  const its = cartItems(s, c);
  if (its.length !== c.ids.length) return t('sale_m.12');
  const bad = reason(() => checkSaleItems(its)) || reason(() => checkPayment({ pay: c.pay, received: c.ok, card: c.card }));
  if (bad) return bad;
  const card = c.pay === 'card' ? cardProblem(c) : null;
  if (card) return card;
  const mine = typeof s.myBr === 'string' && s.myBr ? s.myBr : 'main', br = (i: Item) => i.branch || mine;
  if (new Set(its.map(br)).size > 1) return t('sale_m.13');
  if (s.auth && s.auth.user.role !== 'owner' && br(its[0]!) !== mine) return t('sale_m.14');
  for (const i of its) { const o = c.wg[i.id]; if (o != null && !(Number.isSafeInteger(o) && o >= 0)) return t('sale_m.15'); }
  const { t: tv, miss } = cartTotal(s, c);
  if (miss) return MSG.PRICE;
  if (!Number.isSafeInteger(tv)) return t('sale_m.16');
  const st = obj(s.st);
  const aml = reason(() => checkAml(tv, { amlUsd: st.aml_usd as number, usdRate: st.usd_rate as number, enforce: !!st.aml_enforce }, customerOf(s, c, tv)));
  if (aml) return aml;
  // بعد كل ما يرفضه الخادم: الخادم لا يرفض غير الموسومة ولا ما فوق الحد بلا هوية والقاعدة معطّلة، والتأكيدان للواجهة وحدها
  if (amlWarn(s, c, tv) && !c.aw) return AML_CONFIRM;
  return unstampedIn(s, c).length && !c.us ? UNSTAMPED_CONFIRM : null;
}

/** حمولة sale كما sell() في core.js. */
export function salePayload(s: State, c: Cart): Obj {
  const its = cartItems(s, c), { t: tv } = cartTotal(s, c), p: Obj = { item_ids: its.map((i) => i.id), pay: c.pay, received: true }, ov: Record<string, number> = {};
  for (const i of its) { const o = c.wg[i.id]; if (o != null) ov[i.id] = o; }
  if (Object.keys(ov).length) p.wage_overrides = ov;
  if (c.pay === 'card') p.card_no = c.card.trim();
  // INV.6: تُرسل حين تختلف عن الافتراضي أو تُكتب وحدها، فحمولة البيع العادي كما sell() في core.js
  if (c.pm === 'combined') p.print_mode = 'combined';
  if (c.pay === 'card' && (c.cb || '').trim()) p.card_bank = (c.cb || '').trim();
  if (c.pay === 'card' && (c.l4 || '').trim()) p.card_last4 = (c.l4 || '').trim();
  if (c.exOp) p.ex_op = c.exOp;
  const cu = customerOf(s, c, tv);
  if (cu) p.customer = cu;
  if (c.cu) p.cust_id = c.cu;
  return p;
}

/** يضع البيع في الطابور كما sell() في core.js: الوصف، والفاتورة المحلية بلا رقم في invL، وحذف القطع المباعة. ويرمي إن منعه شيء. */
export function sell(storage: Storage, s: State, c: Cart): { op: Op; inv: Obj } {
  const bad = saleProblem(s, c);
  if (bad) throw new Error(bad);
  const ls = lines(s, c), { t: tv } = cartTotal(s, c), p = salePayload(s, c), ptk = obj(s.ptk), un = unstampedIn(s, c);
  p.verify_token = newVerifyToken(); // L.13.3b: رمز التحقق على الورقة المطبوعة، دون اتصال أيضاً
  // H2: ما حسب به الجهاز، فيحفظ الخادم مبلغ الإيصال إن كان سعر الغرام سعراً مسجّلاً للمحل، ويُظهر أي فرق عن أسعاره اليوم في «المراجعة»
  p.quote = { total: tv, lines: Object.fromEntries(ls.map((l) => [l.item.id, { gp: l.gp, fee: feeOf(s, l.item, c.wg[l.item.id]), stamp: l.price!.stamp }])) };
  if (un.length) logAttempt(storage, 'unstamped', `${un.map((i) => i.name).join('، ')} · ${f(tv)} ${IQD} · بيعت رغم أنها غير موسومة`);
  const op = enqueue(storage, 'sale', p, undefined, t('sale_m.18', { v0: ls.map((l) => l.item.name).join('، '), v1: f(tv), IQD }));
  const inv: Obj = {
    op_id: op.op_id, no: null, type: 'sale', t: op.t, by: me(s),
    lines: ls.map((l) => ({ item: { ...l.item }, gp: l.gp, gp_t: ptk[String(l.item.k)], metal: l.price!.metal, wage: l.price!.wage, stamp: l.price!.stamp, total: l.price!.total })),
    total: tv, pay: c.pay, card_no: c.card, customer: (p.customer as Obj | undefined) || null, cust_id: c.cu || null,
    print_mode: c.pm || 'detailed', card_bank: (p.card_bank as string | undefined) || null, card_last4: (p.card_last4 as string | undefined) || null, verify_token: p.verify_token, branch_id: ls[0]!.item.branch || (typeof s.myBr === 'string' && s.myBr ? s.myBr : 'main'),
  };
  update(storage, (x) => { x.invL.unshift(inv as never); x.items = withQueued(x.items, [op]); });
  return { op, inv };
}

/** «إلغاء» كما cancelSale() في core.js: سلة فيها قطع لم يُؤكَّد قبضها تُسجَّل محاولةً من نوع abandoned. وإلا لا شيء. */
export function cancelSale(storage: Storage, s: State, c: Cart): Op | null {
  if (!c.ids.length || c.ok) return null;
  return logAttempt(storage, 'abandoned', `${c.ids.length} قطعة · ${f(cartTotal(s, c).t)} ${IQD} · أُلغيت قبل تأكيد القبض`);
}

/** سعر غرام الكسر المقترح كما scrapDef() في core.js: نسبة شراء الكسر من سعر اليوم، مقرّباً لأنه اقتراح لا ما يكتبه المستخدم. */
export function scrapDefault(s: State, k: number): number {
  const st = obj(s.st);
  return Math.round((num(obj(s.prices)[String(k)]) || 0) * (num(st.scrap_pct) || 93) / 100);
}
/** ثمن الكسر كما يحسبه scrap.buy في الخادم وexBuy في القديمة. */
export const scrapTotal = (w: number, price: number): number => mulRound(w, price); // L9: the server's exact rounding

export type Scrap = { w: number; k: number; price: number; cn: string; ci: string; /** INV.6: تأكيد الإتمام فوق حد الإبلاغ بلا هوية */ aw?: boolean; /** L8: تأكيد الشراء فوق سعر المحل */ pw?: boolean };
/** L8 (قرار المالك «2أ» 2027-01-01): سعر المحل للكسر (ما يقترحه scrapDefault) حين يكتب البائع سعر غرام أعلى منه، وإلا 0. تنبيه وتأكيد لا منع. */
export function scrapAbove(s: State, x: Pick<Scrap, 'k' | 'price'>): number {
  const d = scrapDefault(s, x.k);
  return d > 0 && x.price > d ? d : 0;
}
export const SCRAP_PRICE_CONFIRM = t('sale_m.26');
/** ما يمنع شراء الكسر، كما scrap.buy في الخادم (needPos وneedCarat وcheckAml) وexBuy في القديمة، بلا تقريب للسعر (القرار 4). */
export function scrapProblem(s: State, x: Scrap): string | null {
  if (!(x.w > 0) || !(x.price > 0)) return t('sale_m.20');
  if (x.w > 100000) return t('sale_m.21');
  if (!CAR.includes(x.k)) return t('sale_m.22');
  if (!Number.isSafeInteger(x.price)) return t('sale_m.23');
  if (x.price > 1e9) return t('sale_m.24');
  const tv = scrapTotal(x.w, x.price), st = obj(s.st);
  const aml = reason(() => checkAml(tv, { amlUsd: st.aml_usd as number, usdRate: st.usd_rate as number, enforce: !!st.aml_enforce }, customerOf(s, x, tv)));
  if (aml) return aml;
  if (amlWarn(s, x, tv) && !x.aw) return AML_CONFIRM;
  return scrapAbove(s, x) && !x.pw ? SCRAP_PRICE_CONFIRM : null; // L8
}

/** يضع شراء الكسر في الطابور كما exBuy() في core.js: الحمولة والوصف، وقطعة الكسر المحلية، والفاتورة المحلية. ويرمي إن منعه شيء. */
export function buyScrap(storage: Storage, s: State, x: Scrap): { op: Op; inv: Obj } {
  const bad = scrapProblem(s, x);
  if (bad) throw new Error(bad);
  const total = scrapTotal(x.w, x.price), p: Obj = { w: x.w, k: x.k, price: x.price, received: true }, cu = customerOf(s, x, total);
  if (cu) p.customer = cu;
  p.verify_token = newVerifyToken(); // L.13.3b
  const op = enqueue(storage, 'scrap.buy', p, undefined, t('sale_m.25', { v0: g(x.w), k: x.k, v2: f(total), IQD }));
  const it = withQueued([], [op])[0]!;
  const inv: Obj = {
    op_id: op.op_id, no: null, type: 'scrap', t: op.t, by: me(s),
    lines: [{ item: it, gp: x.price, gp_t: op.t, metal: total, wage: 0, stamp: 0, total }], total, pay: 'cash', customer: cu,
    print_mode: 'detailed', branch_id: typeof s.myBr === 'string' && s.myBr ? s.myBr : 'main', verify_token: p.verify_token,
  };
  update(storage, (y) => { y.invL.unshift(inv as never); y.items = withQueued(y.items, [op]); });
  return { op, inv };
}
