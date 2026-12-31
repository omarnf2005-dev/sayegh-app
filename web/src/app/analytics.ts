// M3.7b.0 (خطة M3.7b): أساس شاشة «التحليلات» بلا React، بتعريف anLoad وV.an وsendWeekly وV.fc وsugPO وsgGo وrecFb وV.wi وV.vz وV.ao
// وV.ai في public/mods3.js.
// - القراءة (القرار 3): /analytics للفرع المختار إلى an المشترك كما ensure('an') في mods1.js، مع _t_an و_e_an و_n_an، وan_b فرع القراءة.
//   والفرق المقصود: القديمة تكتب an_b قبل القراءة (anLoad)، والجديدة تكتبه مع an عند نجاحها وحده، فلا تُنسب قراءة إلى فرع لم تُقرأ له.
// - الأرقام من الخادم كما هي (القرار 4): لا يُعاد هنا حساب ما حسبه analytics.compute، إلا «ماذا لو» (القرار 6)، لأنها في القديمة تُحسب
//   في المتصفح أصلاً، وهي تقدير لا يُحفظ.
// - الكتابة للمالك وحده (القرار 5): rec.feedback كما recFb، وأمر الشراء المقترح بافتراضيات sugPO ورفض poProblem وحمولة poPayload من
//   suppliers.ts، والتقرير الأسبوعي wa.queue ثم wa.mark كما sendWeekly، وما يرفضه wa.queue في الخادم يُرفض قبل الطابور برسالته.
import { ApiError, type Api } from '../client/api.ts';
import { enqueue, load, type State, type Storage, uid, update } from '../client/index.ts';
import { emptyOps, type Ops } from '../client/ops.ts';
import { ymd } from './format.ts';
import { waLink } from './customers.ts';
import { poPayload, poProblem, type PoForm, type PoPayload } from './suppliers.ts';
import { t } from '../i18n/ar-analytics.ts';
import { lang } from '../i18n/lang.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const arr = <T = Obj>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const sidOf = (s: State): string => (s.auth ? s.auth.store_id : '');
const roleOf = (s: State): string => (s.auth ? s.auth.user.role : '');

export const AN_TTL = 60000, AN_RETRY = 8000;
export type Cat = { cat: string; origin: string; k: number };
export type Turnover = Cat & { sold_g: number; stock_g: number; stock_value: number; turnover: number | null; cover_days: number | null; level: 'red' | 'yellow' | 'normal' | string };
export type Reorder = Cat & { stock_g: number; pending_g: number; daily_g: number; lead_days: number; safety_g: number; rop_g: number; days_left: number | null; suggest_qty_g: number; trigger: boolean; critical: boolean };
export type Forecast = Cat & { f: number; lo: number; hi: number; acc: number | null; method: string; n: number };
export type Baseline = Cat & { daily_g: number; avg_price_g: number; avg_cost_g: number; avg_wage_g: number; stock_g: number; cover_days: number | null };
export type Month = { m: string; total: number; grams: number; occ: string[]; cats: Record<string, number> };
export type Anomaly = { type: 'error' | 'fraud' | 'opportunity' | string; title: string; detail: string; t: number };
export type Rec = Cat & { score: number; reason: string; forecast_g: number };
export type Share = { name: string; pct: number; value?: number };
export type An = {
  generated: number; currency?: string; turnover: Turnover[]; aging: { label: string; count: number; grams: number; value: number }[];
  dead: { id: string; name: string; w: number; k: number; origin: string; age: number; value: number }[]; dead_value: number;
  margins: { origin: string; grams: number; avg_price_g: number; avg_cost_g: number; net_g: number; margin_pct: number; est: boolean; prev_net_g: number | null }[];
  monthly: Month[]; yoy: { m: string; total: number; prev_total: number }[]; season_tip: string;
  exchange: { share_pct: number; scrap_stock_g: number; tip?: string; rows: { t: number; brought: { w: number; k: number }[]; bought: { w: number; k: number; origin: string }[] }[] };
  forecast: Forecast[]; reorder: Reorder[]; recs: Rec[]; anomalies: Anomaly[]; baseline: Baseline[]; scrap_base: { grams_30: number; avg_price_g: number };
  concentration: { threshold: number; alerts: string[]; stock: Share[]; sales: Share[]; suppliers: Share[]; customers: Share[] };
  weekly: { text: string };
};

// ---------- القراءة ----------
/** الفرع المختار كما D.brSel. */
export const branchOf = (s: State): string => (typeof s.brSel === 'string' ? s.brSel : '');
/** L.12.21: والواجهة الكوردية تضيف lang=ckb فيبني الخادم جمل التحليلات بالكوردية، والعربية كما كانت. */
export const analyticsUrl = (br: string, l: string = lang()): string => { const q = [br ? 'branch=' + encodeURIComponent(br) : '', l === 'ckb' ? 'lang=ckb' : ''].filter(Boolean); return '/analytics' + (q.length ? '?' + q.join('&') : ''); };
/** للمالك والمحاسب وحدهما (PRIV في الخادم، وNAV في القديمة). */
export const canRead = (s: State): boolean => roleOf(s) === 'owner' || roleOf(s) === 'accountant';
/** التبويبات كـ NAV: للمالك الستة، وللمحاسب an وfc وvz، والبائع بلا أيّها. */
export const TABS = { an: t('analytics_m.1'), fc: t('analytics_m.2'), wi: t('analytics_m.3'), vz: t('analytics_m.4'), ao: t('analytics_m.5'), ai: t('analytics_m.6') } as const;
export type Tab = keyof typeof TABS;
export const tabsOf = (s: State): Tab[] => (roleOf(s) === 'owner' ? ['an', 'fc', 'wi', 'vz', 'ao', 'ai'] : roleOf(s) === 'accountant' ? ['an', 'fc', 'vz'] : []);

/** آخر قراءة للفرع المختار، أو null: قراءة فرع آخر لا تُعرض (القرار 3). */
export function readOf(s: State): { an: An; t: number } | null {
  const a = s.an as An | null | undefined;
  if (!a || typeof a !== 'object' || !Array.isArray(a.turnover)) return null;
  if ((typeof s.an_b === 'string' ? s.an_b : '') !== branchOf(s)) return null;
  return { an: a, t: num(s._t_an) };
}
/** هل حان وقت القراءة كما ensure: بلا قراءة للفرع، أو بعد 60 ثانية من آخرها. */
export const due = (s: State, now = Date.now()): boolean => !readOf(s) || now - num(s._t_an) >= AN_TTL;

/** يقرأ /analytics للفرع المختار ويكتبه في an كما ensure، وan_b مع القراءة. يعيد null إن نجح أو لم يحن وقته، ورسالة الخادم إن رفض
 *  (وتُحفظ في _e_an، ويُعاد المحاولة بعد 8 ثوانٍ كما القديمة)، ويرمي عند انقطاع الشبكة فتبقى آخر قراءة. ولا يكتب إن تغيّر المتجر
 *  أو الفرع أثناءها. */
export async function pullAnalytics(storage: Storage, api: Api, force = false, now = Date.now): Promise<string | null> {
  const s0 = load(storage), sid = sidOf(s0), br = branchOf(s0);
  if (!sid || !canRead(s0) || (!force && !due(s0, now()))) return null;
  const same = (s: State) => sidOf(s) === sid && branchOf(s) === br;
  try {
    const r = await api('GET', analyticsUrl(br));
    if (!same(load(storage))) return null;
    update(storage, (x) => { x.an = r.body; x._n_an = r.next || null; x._t_an = now(); x._e_an = ''; x.an_b = br; });
    return null;
  } catch (e) {
    if (same(load(storage))) update(storage, (x) => { x._t_an = now() - AN_TTL + AN_RETRY; if (e instanceof ApiError && !e.net) x._e_an = e.message; });
    if (e instanceof ApiError && !e.net) return e.message;
    throw e;
  }
}

// ---------- لوحة التحليلات (V.an) ----------
export const catName = (c: string): string => c.replace('|', ' ع');
export const LEVEL: Record<string, [string, 'bad' | 'warn' | '']> = { red: [t('analytics_m.7'), 'bad'], yellow: [t('analytics_m.8'), 'warn'] };
export const levelOf = (l: string): [string, 'bad' | 'warn' | ''] => LEVEL[l] || [t('analytics_m.9'), ''];
/** أصناف تحتاج شراءً الآن كما V.fc: وصلت نقطة الطلب وبكمية مقترحة. */
export const needs = (a: An): Reorder[] => arr<Reorder>(a.reorder).filter((r) => r.trigger && r.suggest_qty_g > 0);
/** البطاقات الأربع كـ V.an. */
export function cards(a: An) {
  const m = arr<Month>(a.monthly).slice(-1)[0] || null;
  return { last: m, dead: num(a.dead_value), deadN: arr(a.dead).length, trig: arr<Reorder>(a.reorder).filter((r) => r.trigger).length, red: arr<Turnover>(a.turnover).filter((tv) => tv.level === 'red').length, anomalies: arr(a.anomalies).length };
}
/** عرض شريط كـ barRow: النسبة من الأكبر، وأقله 2%. */
export const barPct = (v: number, max: number): number => (max ? Math.max(2, (v / max) * 100) : 2);
export const maxOf = (xs: number[]): number => Math.max(1, ...xs);
/** المبيعات الشهرية لآخر 14 شهراً، والمقارنة السنوية لآخر 8، كما V.an. والتغيّر نسبةٌ للعرض وحده. */
export const months = (a: An): Month[] => arr<Month>(a.monthly).slice(-14);
export const yoyRows = (a: An, n = 8) => arr<An['yoy'][number]>(a.yoy).slice(-n).map((x) => ({ ...x, change: x.prev_total ? ((x.total - x.prev_total) / x.prev_total) * 100 : 0, up: x.total >= x.prev_total }));
/** مخاطر التركّز بأقسامها الأربعة، أول خمسة لكلٍّ. */
export const concentration = (a: An): [string, Share[]][] => {
  const c = obj(a.concentration);
  return ([[t('analytics_m.10'), c.stock], [t('analytics_m.11'), c.sales], [t('analytics_m.12'), c.suppliers], [t('analytics_m.13'), c.customers]] as [string, unknown][]).map(([tv, x]) => [tv, arr<Share>(x).slice(0, 5)]);
};

// ---------- التقرير الأسبوعي (sendWeekly) ----------
const digits = (v: unknown) => String(v || '').replace(/\D/g, '');
/** ما يرفضه wa.queue قبل الطابور برسالة الخادم، وبلا رقم رسالة القديمة. null: مقبول. */
export function weeklyProblem(s: State, text: string): string | null {
  const ph = String(obj(s.st).manager_wa || '');
  if (!ph) return t('analytics_m.14');
  const d = digits(ph);
  if (d.length < 8 || d.length > 15) return t('analytics_m.15');
  const tv = String(text || '').trim();
  if (!tv || tv.length > 1500) return t('analytics_m.16');
  return null;
}
/** sendWeekly: wa.queue بنوع report ثم wa.mark «فُتح»، ويعيد رابط واتساب على رقم المدير. يرمي برسالة weeklyProblem. للمالك وحده. */
export function sendWeekly(storage: Storage, s: State, text: string, id = uid()): string {
  const bad = roleOf(s) !== 'owner' ? t('analytics_m.17') : weeklyProblem(s, text);
  if (bad) throw new Error(bad);
  const phone = String(obj(s.st).manager_wa);
  enqueue(storage, 'wa.queue', { id, phone, text, kind: 'report' }, undefined, t('analytics_m.18'));
  enqueue(storage, 'wa.mark', { id, status: 'opened' }, undefined, t('analytics_m.19'));
  return waLink(phone, text);
}

// ---------- التنبؤ والشراء (V.fc وsugPO وsgGo وrecFb) ----------
const opsOfState = (s: State): Ops => (s.ops && typeof s.ops === 'object' ? { ...emptyOps(), ...(s.ops as Ops) } : emptyOps());
type Sup = { id: string; name: string; active?: unknown };
type PoRow = { supplier_id: string; currency: string; fx_rate: number; lines: { origin: string; k: number; price: number }[] };
export const activeSups = (s: State): Sup[] => arr<Sup>(opsOfState(s).suppliers).filter((x) => x.active);
/** «المورد الأفضل تكلفة» كـ best في V.fc: أول مورد في التقييم له تكلفة فعلية ولديه أمر شراء بهذا الصنف. */
export function bestSupplier(s: State, cat: string): Obj | null {
  const o = opsOfState(s), pos = arr<PoRow>(o.pos);
  return arr(obj(o.eval).suppliers).filter((x) => x.eff_cost_g && pos.some((p) => p.supplier_id === x.id && arr<PoRow['lines'][number]>(p.lines).some((l) => l.origin + '|' + l.k === cat)))[0] || null;
}
export const METHOD: Record<string, string> = { 'holt-seasonal': t('analytics_m.20'), holt: t('analytics_m.21') };
export const methodOf = (m: string): string => METHOD[m] || t('analytics_m.22');
export const NO_SUPPLIER = t('analytics_m.23');
/** نموذج أمر الشراء المقترح بافتراضيات sugPO: آخر سعر للصنف ومورده وعملته وصرفه، أو سعر اليوم بالدينار، والكمية المقترحة، والتسليم
 *  بعد مدة التوريد (addDays). وبلا مورد مفعّل رسالة القديمة (null). */
export function poDraft(s: State, r: Reorder, now = Date.now()): PoForm | null {
  const o = opsOfState(s), sp = activeSups(s);
  if (!sp.length) return null;
  let last: { price: number; cur: string; fx: number; sid: string } | null = null;
  for (const p of arr<PoRow>(o.pos)) { for (const l of arr<PoRow['lines'][number]>(p.lines)) if (l.origin === r.origin && l.k === r.k) { last = { price: l.price, cur: p.currency, fx: p.fx_rate, sid: p.supplier_id }; break; } if (last) break; }
  const price = last ? last.price : num(obj(s.prices)[r.k]);
  const sid = last && sp.some((x) => x.id === last!.sid) ? last.sid : sp[0]!.id;
  return {
    supplier_id: sid, currency: last ? last.cur : 'IQD', fx: String(last && last.cur !== 'IQD' ? last.fx : 1), shipping: '0', fees: '0',
    due: ymd(now + r.lead_days * 864e5), lines: [{ origin: r.origin, k: r.k, w: String(r.suggest_qty_g), price: String(price) }],
  };
}
/** rec.feedback كما recFb، ويصفّر _t_an فتُقرأ التحليلات من جديد. للمالك وحده (rec.feedback في الخادم). */
export function feedback(storage: Storage, s: State, cat: string, accepted: boolean): void {
  if (roleOf(s) !== 'owner') throw new Error(t('analytics_m.17'));
  enqueue(storage, 'rec.feedback', { cat, accepted }, undefined, t('analytics_m.24'));
  update(storage, (x) => { x._t_an = 0; });
}
/** «موافقة» على اقتراح الشراء كـ sgGo: po.create «أمر شراء مقترح» من نموذج poDraft برفض poProblem وحمولة poPayload (suppliers.ts)،
 *  ثم rec.feedback بالقبول. يرمي برسالة الرفض فلا يُكتب شيء. */
export function approvePo(storage: Storage, s: State, cat: string, fm: PoForm, id = uid()): PoPayload {
  if (roleOf(s) !== 'owner') throw new Error(t('analytics_m.17'));
  const bad = poProblem(s, fm);
  if (bad) throw new Error(bad);
  const p = poPayload(fm, id);
  enqueue(storage, 'po.create', p, undefined, t('analytics_m.25'));
  feedback(storage, load(storage), cat, true);
  return p;
}

// ---------- ماذا لو (V.wi) ----------
export type WiScenario = 'wage' | 'scrap' | 'stop';
export const SCENARIOS: [WiScenario, string][] = [['wage', t('analytics_m.26')], ['scrap', t('analytics_m.27')], ['stop', t('analytics_m.28')]];
export const WI_DEFAULT = { sc: 'wage' as WiScenario, pct: 10, el: -0.5 };
export const WI_NOTE = t('analytics_m.29');
export const originsOf = (a: An): string[] => [...new Set(arr<Baseline>(a.baseline).map((x) => x.origin))];
/** السيناريوهات الثلاثة بمعادلات V.wi حرفياً. والنسبة والمرونة تقبلان الكسور (افتراضان لا مبلغ)، والنتائج تقدير يُعرض بالدينار كاملاً. */
export function whatIf(a: An, sc: WiScenario, pct: number, el: number, org: string) {
  const b = arr<Baseline>(a.baseline).filter((x) => x.daily_g > 0), rev = (d: number, p: number) => d * 30 * p;
  if (sc === 'wage') {
    let r0 = 0, r1 = 0, p0 = 0, p1 = 0;
    for (const x of b) {
      const dp = (x.avg_wage_g * pct) / 100, pr1 = x.avg_price_g + dp, chg = x.avg_price_g ? dp / x.avg_price_g : 0, d1 = Math.max(0, x.daily_g * (1 + el * chg));
      r0 += rev(x.daily_g, x.avg_price_g); r1 += rev(d1, pr1); p0 += x.daily_g * 30 * (x.avg_price_g - x.avg_cost_g); p1 += d1 * 30 * (pr1 - x.avg_cost_g);
    }
    return { sc, rev: [r0, r1] as [number, number], profit: [p0, p1] as [number, number] };
  }
  if (sc === 'scrap') {
    const s = obj(a.scrap_base), g30 = num(s.grams_30), pg = num(s.avg_price_g), save = (g30 * pg * pct) / 100, lostG = ((g30 * pct) / 100) * 0.5;
    const avgNet = b.length ? b.reduce((q, x) => q + (x.avg_price_g - x.avg_cost_g), 0) / b.length : 0;
    return { sc, grams: g30, price: pg, save, lostG, lostProfit: lostG * avgNet, net: save - lostG * avgNet };
  }
  const xs = arr<Baseline>(a.baseline).filter((x) => x.origin === org);
  let lostRev = 0, lostProfit = 0, freed = 0;
  for (const x of xs) { const days = x.cover_days === null ? 30 : x.cover_days, lostD = Math.max(0, 30 - days); lostRev += x.daily_g * lostD * x.avg_price_g; lostProfit += x.daily_g * lostD * (x.avg_price_g - x.avg_cost_g); freed += x.stock_g * x.avg_cost_g; }
  return { sc, n: xs.length, lostRev, lostProfit, freed };
}
/** نسبة التغيّر كما cmp: (ب − أ) ÷ أ، وصفر بلا أ. للعرض وحده. */
export const change = (a: number, b: number): number => (a ? ((b - a) / a) * 100 : 0);
/** النسبة والمرونة كما كُتبتا: عدد منتهٍ، وإلا 0 للنسبة كـ (+v||0) والمرونة كما هي. */
export const wiNum = (v: string, fallback = 0): number => { const n = Number(v); return v.trim() !== '' && Number.isFinite(n) ? n : fallback; };

// ---------- الرسوم (V.vz) ----------
/** الخريطة الحرارية كـ V.vz: أصناف آخر 12 شهراً بتصفية المنشأ والعيار، والقيمة غرامات، والكثافة 0.12 + 0.88 × القيمة ÷ الأكبر. */
export function heat(a: An, o = '', k = '') {
  const ms = arr<Month>(a.monthly).slice(-12);
  const cats = [...new Set(arr<Month>(a.monthly).flatMap((m) => Object.keys(obj(m.cats))))].filter((c) => (!o || c.split('|')[0] === o) && (!k || c.split('|')[1] === String(k)));
  const max = maxOf(ms.flatMap((m) => cats.map((c) => num(obj(m.cats)[c]))));
  const value = (m: Month, c: string) => num(obj(m.cats)[c]);
  return { cats, months: ms, max, value, opacity: (v: number) => (v ? 0.12 + (0.88 * v) / max : 0.05) };
}
/** مخطط الشلال كـ tot في V.vz: إيراد 30 يوماً وتكلفته ومصنعيته من baseline، والربح الفرق. تقدير للعرض. */
export function flow(a: An) {
  const tv = arr<Baseline>(a.baseline).reduce((s, x) => ({ r: s.r + x.daily_g * 30 * x.avg_price_g, c: s.c + x.daily_g * 30 * x.avg_cost_g, w: s.w + x.daily_g * 30 * x.avg_wage_g }), { r: 0, c: 0, w: 0 });
  return { revenue: tv.r, cost: tv.c, wage: tv.w, profit: tv.r - tv.c };
}
/** مناشئ التصفية كـ orgs في V.vz (من دوران المخزون). */
export const vzOrigins = (a: An): string[] => [...new Set(arr<Turnover>(a.turnover).map((tv) => tv.origin))];

// ---------- الشذوذ والتوصيات والمساعد (V.ao وV.ai) ----------
export const ANOMALY: Record<string, [string, 'warn' | 'bad' | '']> = { error: [t('analytics_m.30'), 'warn'], fraud: [t('analytics_m.31'), 'bad'], opportunity: [t('analytics_m.32'), ''] };
export const anomalyOf = (tv: string): [string, 'warn' | 'bad' | ''] => ANOMALY[tv] || [tv, ''];
export const anomalies = (a: An): Anomaly[] => arr<Anomaly>(a.anomalies).slice(0, 30);
export const AI_HELLO = t('analytics_m.33');
/** ما يرفضه /assistant قبل الطلب برسالة الخادم: فارغ، أو 300 حرف فأكثر. يعيد السؤال مقصوص الأطراف، كما aiAsk يرسله. */
export function askProblem(q: string): string | null { const tv = String(q || '').trim(); return tv && tv.length < 300 ? null : t('analytics_m.34'); }
/** يسأل المساعد ويعيد نصه (L.12.20: والواجهة الكوردية ترسل lang 'ckb'، فيجيب بالكوردية عن سؤال بلا لغة ظاهرة)، أو «يتطلب اتصالاً بالإنترنت» دون اتصال، أو رسالة الخادم، كما aiAsk. */
export async function ask(api: Api, q: string): Promise<string> {
  const bad = askProblem(q);
  if (bad) return bad;
  try { return String(obj((await api('POST', '/assistant', { q: q.trim(), ...(lang() === 'ckb' ? { lang: 'ckb' } : {}) })).body).text || ''); } catch (e) { return e instanceof ApiError && e.net ? t('analytics_m.35') : e instanceof Error ? e.message : String(e); }
}
