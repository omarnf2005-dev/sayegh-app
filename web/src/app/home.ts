// M3.4b.0 (خطة M3.4b، القرار 1): أرقام الرئيسية والخزينة بلا React، بتعريف V.home وV.tr وhomeExtra في public/core.js وmods1.js: مبيعات اليوم
// (فواتير البيع اليوم من invL وinvS)، والخزينة (القطع المملوكة OWNED: الغرامات، والمعدن والمصنعية من expected بلا رسم الوسم) وتجميعها حسب
// العيار والمنشأ، والأمانات المستحقة اليوم أو قبله بأيام تأخّرها، وغير الموسومة، وبنود «يحتاجك الآن» (القرار 4). وفرق واحد مقصود عن القديمة:
// القطعة التي لا سعر لعيارها لا تدخل قيمة الخزينة أصلاً، والقديمة تضيف مصنعيتها وحدها رغم أنها تنبّه أنها «لا تُحتسب» (القرار 1). ويثبت
// التطابق test-pg/client-compat.test.js بدوال القديمة الحقيقية.
import { othersHere, type State } from '../client/index.ts';
import { isT, REQ, ymd } from './format.ts';
import { allInvoices } from './invoices.ts';
import { expected, g, items, OWNED, type Item } from './items.ts';
import { t } from '../i18n/t.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]) : []);

/** مبيعات اليوم كما td في V.home، ومعها عدد ما بالبطاقة (من التصميم). */
export function salesToday(s: State, now = Date.now()): { n: number; total: number; card: number } {
  const day = ymd(now), td = allInvoices(s).filter((x) => x.type === 'sale' && ymd(x.t) === day);
  return { n: td.length, total: td.reduce((a, x) => a + x.total, 0), card: td.filter((x) => x.pay === 'card').length };
}

export type Worth = { n: number; w: number; metal: number; wage: number; total: number; missing: number };
/** القطع التي يملكها المتجر كما OWNED في core.js (الأمانات والمسلَّمة والمباعة ليست منها). */
export const owned = (s: State): Item[] => items(s).filter((i) => OWNED.includes(i.status));
function add(a: Worth, s: State, i: Item): void {
  const e = expected(s, i);
  a.n++; a.w += i.w;
  if (e) { a.metal += e.metal; a.wage += e.wage; a.total += e.metal + e.wage; } else a.missing++;
}
const zero = (): Worth => ({ n: 0, w: 0, metal: 0, wage: 0, total: 0, missing: 0 });
/** قيمة الخزينة بسعر اليوم كما gr وmv وwv في V.home وV.tr: المعدن والمصنعية، بلا رسم الوسم. */
export function treasury(s: State): Worth { const a = zero(); for (const i of owned(s)) add(a, s, i); return a; }
/** الجدولان في V.tr: حسب العيار أو المنشأ، الأثقل أولاً (وبترتيب مفاتيح الكائن نفسه عند التساوي، كما grp). */
export function treasuryBy(s: State, key: 'k' | 'origin'): (Worth & { key: string })[] {
  const m: Record<string, Worth> = {};
  for (const i of owned(s)) add((m[String(i[key])] ??= zero()), s, i);
  return Object.entries(m).sort((a, b) => b[1].w - a[1].w).map(([k, a]) => ({ key: k, ...a }));
}

/** عدد القطع غير الموسومة كما un في V.home. */
export const unstamped = (s: State): number => items(s).filter((i) => !i.stamped).length;

const day0 = (d: string) => new Date(d + 'T00:00:00').getTime();
export type Due = { item_id: string; customer: string; name: string; w: number; late: number };
/** الأمانات المستحقة اليوم أو قبله كما due في V.home، بأيام التأخّر كما amStage (صفر: اليوم). */
export function dueAmanat(s: State, now = Date.now()): Due[] {
  const tv = ymd(now), all = Array.isArray(s.items) ? (s.items as Item[]) : [];
  return arr(s.am).filter((a) => String(a.due) <= tv).map((a) => {
    const it = all.find((i) => i.id === a.item_id);
    return { item_id: String(a.item_id), customer: String(a.customer ?? ''), name: it ? it.name : '', w: it ? it.w : 0, late: Math.round((day0(tv) - day0(String(a.due))) / 864e5) };
  });
}

/** مراحل تذكير الأمانة كما amStage في mods1.js. */
export function amStage(due: string, now = Date.now()): string | null {
  const diff = Math.round((day0(due) - day0(ymd(now))) / 864e5);
  return diff <= -7 ? 'amanat_late' : diff === 0 ? 'amanat_due' : diff > 0 && diff <= 3 ? 'amanat_before' : diff < 0 ? 'amanat_late' : null;
}
/** تذكيرات الأمانات المقترحة كما amSuggest: مرحلة لم تُجهَّز رسالتها بعد (أو أُهملت)، بترتيب am، ومنذ M3.9.1 بالأمانة ومرحلتها ومرجعها. */
export function amSuggest(s: State, now = Date.now()): { item_id: string; k: string; ref: string }[] {
  const wa = arr(s.wa), out: { item_id: string; k: string; ref: string }[] = [];
  for (const a of arr(s.am)) {
    const k = amStage(String(a.due), now), ref = 'am:' + String(a.item_id) + ':' + k;
    if (k && !wa.some((w) => w.ref === ref && w.status !== 'dismissed')) out.push({ item_id: String(a.item_id), k, ref });
  }
  return out;
}
export const amSuggestions = (s: State, now = Date.now()): number => amSuggest(s, now).length;
export const waPending = (s: State): number => arr(s.wa).filter((w) => w.status === 'pending').length;

/** تنبيه الأسعار كما SC0: عيار إلزامي بلا سعر، أو سعر اليوم غير محدَّث. */
export function priceAlert(s: State): 'missing' | 'stale' | null {
  const prices = obj(s.prices), ptk = obj(s.ptk);
  if (REQ.some((k) => !((prices[k] as number) > 0))) return 'missing';
  return REQ.some((k) => !ptk[k] || !isT(ptk[k] as number)) ? 'stale' : null;
}

export const days = (n: number) => (n === 1 ? t('home_m.1') : n === 2 ? t('home_m.2') : n <= 10 ? n + ' ' + t('home_m.3') : n + ' ' + t('home_m.1'));
const pieces = (n: number) => (n === 1 ? t('home_m.4') : n === 2 ? t('home_m.5') : n <= 10 ? n + ' ' + t('home_m.6') : n + ' ' + t('home_m.7'));
export type Need = { text: string; tag: string; tone: 'bad' | 'warn' | 'info'; to: string | null };
/** «يحتاجك الآن» (القرار 4): ما في التصميم، ومعه homeExtra للمالك، كل بند برابطه (القديمة حيث لا شاشة جديدة بعد). */
export function needs(s: State, now = Date.now()): Need[] {
  const role = s.auth?.user.role, owner = role === 'owner', acc = role === 'accountant', out: Need[] = [];
  const st = obj(s.st), si = obj(st.iqw_status);
  if (owner && si.pending && obj(si.pending).review) out.push({ text: t('home_m.24'), tag: t('home_m.9'), tone: 'warn', to: '/price-source' }); // 0028: «مراجعة قبل الاعتماد»
  else if (owner && si.pending) out.push({ text: t('home_m.8'), tag: t('home_m.9'), tone: 'bad', to: '/price-source' });
  else if (owner && st.price_source === 'iqwealth' && si.ok === false && si.msg) out.push({ text: t('home_m.10') + ' ' + String(si.msg) + ' ' + t('home_m.11'), tag: t('home_m.12'), tone: 'warn', to: '/price-source' });
  for (const a of dueAmanat(s, now)) {
    out.push({ text: t('home_m.13') + ' ' + a.customer + (a.name ? ' · ' + a.name + ' ' + g(a.w) + ' ' + t('home_m.14') : ''), tag: a.late ? t('home_m.15') + ' ' + days(a.late) : t('home_m.16'), tone: a.late ? 'bad' : 'warn', to: '/amanat' }); // M3.5.4: الشاشة الجديدة، والمحاسب يراها بلا كتابة
  }
  const oth = othersHere(s); // H4: عمليات مستخدم آخر على الجهاز، تُرسل حين يدخل
  if (oth) out.push({ text: t('home_m.25', { n: oth }), tag: '', tone: 'info', to: null });
  const rej = arr(s.rej).length;
  if (rej) out.push({ text: rej + ' ' + t('home_m.17'), tag: t('home_m.18'), tone: 'bad', to: acc ? null : '/review' }); // M3.9.7: الشاشة الجديدة
  const un = unstamped(s);
  if (un) out.push({ text: pieces(un) + ' ' + t('home_m.19'), tag: t('home_m.12'), tone: 'warn', to: '/inventory?f=unstamped' });
  if (owner) {
    const p = waPending(s), sg = amSuggestions(s, now);
    if (p || sg) out.push({ text: [p ? p + ' ' + t('home_m.20') : '', sg ? sg + ' ' + t('home_m.21') : ''].filter(Boolean).join(' · '), tag: t('home_m.22'), tone: 'warn', to: '/messages' }); // M3.9.7: الشاشة الجديدة
    if (new Date(now).getDay() === 0) out.push({ text: t('home_m.23'), tag: t('home_m.22'), tone: 'info', to: '/analytics' });
  }
  return out;
}

/** آخر الفواتير (القرار 7): الأحدث أولاً من الفواتير نفسها التي تعرضها «الفواتير». */
export const recentInvoices = (s: State, n = 5) => allInvoices(s).slice().sort((a, b) => b.t - a.t).slice(0, n);
