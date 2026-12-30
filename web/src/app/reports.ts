// M3.7.0 (خطة M3.7): أساس شاشة «التقارير» بلا React، بتعريف V.rp وcsv وV.au في public/core.js وV.lg وlgCsv في public/mods4.js.
// - الفترة (القرار 2): «اليوم» و«هذا الشهر» و«فترة مخصّصة» بيوم الجهاز المحلي (ymd وdayStart كما القديمة)، والمدى rangeMs كما في mods4.js.
//   والفترة التي تبدأ داخل الأيام السبعة الأخيرة تُقرأ من الفواتير على الجهاز (inWin كما core.js، فتعمل دون اتصال وتشمل المعلّقة)، وغيرها
//   من /invoices?from&to.
// - حد القراءة (القرار 3): /invoices و/reports/large بحد 1000 صف، فـ capped يقول إن الأرقام من أول 1000 فقط.
// - المبيعات (القرار 4): الإجمالي والعدد والوزن، والمصنعية (wage في البنود) ونسبتها، والنقد والبطاقة كـ sum في V.rp، والكسر، وحسب العيار
//   والمنشأ كـ by في V.rp (الوزن والقيمة، ومعهما عدد البنود للجدول)، بالدينار كاملاً بلا تقريب.
// - «يحتاج انتباهك»: غير الموسومة، والقبض غير المؤكد بانتظار المراجعة (unc في V.rp، كله لا الفترة وحدها: هو ما ينتظر عملاً)، والمحاولات
//   الممنوعة في الفترة بنوعها (attLabel)، والبيع فوق حد الهوية في الفترة (بهوية الزبون أو بلاها).
// - مطابقة الصندوق (القرار 7): النقد والبطاقة من المبيعات، والمدفوع للكسر (نقداً دائماً، scrap.buy في ops.ts)، وصافي النقد.
// - التصدير (القرار 8): أسطر csv() وlgCsv حرفياً. والتدقيق (القرار 6): rows في V.au بالفترة. وشارة الامتثال (القرار 5).
import type { State } from '../client/index.ts';
import { mine } from '../client/index.ts';
import { tm, ymd } from './format.ts';
import { bdDate, bdTime } from '../invoice/print.ts';
import { allInvoices } from './invoices.ts';
import type { Invoice } from './Receipt.tsx';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const arr = <T = Obj>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export const DAY = 864e5, CAP = 1000, AUDIT_SHOWN = 200;
export type Kind = 'today' | 'month' | 'custom';
export type Period = { kind: Kind; from: string; to: string };

/** بداية اليوم المحلي كما dayStart في core.js. */
export const dayStart = (d: string): number => new Date(d + 'T00:00:00').getTime();
/** تاريخ صالح بصيغة yyyy-mm-dd. */
export const validDay = (d: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isSafeInteger(dayStart(d));

export function periodOf(kind: Kind, now = Date.now(), from = '', to = ''): Period {
  const today = ymd(now);
  if (kind === 'today') return { kind, from: today, to: today };
  if (kind === 'month') return { kind, from: today.slice(0, 8) + '01', to: today };
  return { kind, from, to };
}

/** خطأ الفترة المخصّصة قبل أي طلب، أو null. */
export function periodProblem(p: Period, now = Date.now()): string | null {
  if (!validDay(p.from) || !validDay(p.to)) return 'أدخل تاريخَي البداية والنهاية';
  if (p.from > p.to) return 'تاريخ البداية بعد تاريخ النهاية';
  if (p.to > ymd(now)) return 'تاريخ النهاية في المستقبل';
  if (dayStart(p.to) + DAY - dayStart(p.from) > 366 * DAY) return 'الفترة أطول من سنة';
  return null;
}

/** المدى بالمللي ثانية كما rangeMs في mods4.js: من بداية اليوم الأول إلى بداية اليوم بعد الأخير. */
export const rangeMs = (p: Period) => ({ from: dayStart(p.from), to: dayStart(p.to) + DAY });
/** الفترة على الجهاز كما inWin في core.js: يومها الأول داخل الأيام السبعة الأخيرة. */
export const onDevice = (p: Period, now = Date.now()): boolean => now - dayStart(p.from) < 6.5 * DAY;
/** طلب الخادم للفترة كما lgUrl في mods4.js. */
export const invoicesUrl = (p: Period): string => { const r = rangeMs(p); return '/invoices?from=' + r.from + '&to=' + r.to; };
export const largeUrl = (p: Period): string => { const r = rangeMs(p); return '/reports/large?from=' + r.from + '&to=' + r.to; };
/** فواتير الفترة على الجهاز (المعلّقة ثم المؤكدة) كما dayInv لكل يوم فيها. */
export const localInvoices = (s: State, p: Period): Invoice[] => allInvoices(s).filter((x) => { const d = ymd(x.t); return d >= p.from && d <= p.to; });
/** القائمة بلغت حدّ الخادم. */
export const capped = (rows: readonly unknown[]): boolean => rows.length >= CAP;

type Lines = Invoice['lines'];
const lines = (x: Invoice): Lines => arr(x.lines) as Lines;
export type Group = { key: string; w: number; total: number; n: number };
export type Sales = {
  n: number; total: number; w: number; wage: number; cash: number; card: number;
  scrap: { n: number; paid: number; w: number }; byK: Group[]; byO: Group[];
};

const group = (sl: Invoice[], key: 'k' | 'origin'): Group[] => {
  const m = new Map<string, Group>();
  for (const x of sl) for (const l of lines(x)) {
    const k = String(l.item[key]), a = m.get(k) || { key: k, w: 0, total: 0, n: 0 };
    a.w += l.item.w; a.total += l.total; a.n++; m.set(k, a);
  }
  return [...m.values()].sort((a, b) => b.total - a.total || (a.key < b.key ? -1 : 1));
};

export function sales(inv: readonly Invoice[]): Sales {
  const sl = inv.filter((x) => x.type === 'sale'), sc = inv.filter((x) => x.type === 'scrap');
  const sum = (p: string) => sl.filter((x) => x.pay === p).reduce((a, x) => a + x.total, 0);
  return {
    n: sl.length, total: sl.reduce((a, x) => a + x.total, 0),
    w: sl.reduce((a, x) => a + lines(x).reduce((b, l) => b + l.item.w, 0), 0),
    wage: sl.reduce((a, x) => a + lines(x).reduce((b, l) => b + num(l.wage), 0), 0),
    cash: sum('cash'), card: sum('card'),
    scrap: { n: sc.length, paid: sc.reduce((a, x) => a + x.total, 0), w: sc.reduce((a, x) => a + lines(x).reduce((b, l) => b + l.item.w, 0), 0) },
    byK: group(sl, 'k'), byO: group(sl, 'origin'),
  };
}

/** نسبة المصنعية من المبيعات بمنزلة واحدة للعرض وحده، أو null بلا مبيعات. */
export const pct = (part: number, whole: number): string | null => (whole > 0 ? (Math.round((part / whole) * 1000) / 10).toFixed(1) : null);

/** مطابقة الصندوق: النقد المتوقع صافياً بعد ما دُفع للكسر (نقداً دائماً). */
/** INV.4b: النقد المتوقع يطرح المردود نقداً لمرتجعات البيع في الفترة (بوقت المرتجع، من GET /returns)، ومبيعات الفترة كما هي لأن الفاتورة لا تُمسّ. */
export const cashUp = (x: Sales, back = 0) => ({ cash: x.cash, card: x.card, scrap: x.scrap.paid, back, net: x.cash - x.scrap.paid - back });

// ----- مرتجعات البيع (INV.4b) -----
export type Ret = { no: string; t: number; by: string; total: number; branch_id: string; invoice_no: string; items: string[] };
/** مرتجعات الفترة من الخادم بوقت المرتجع، وحدود الفترة كـ invoicesUrl. */
export const returnsUrl = (p: Period): string => { const r = rangeMs(p); return '/returns?from=' + r.from + '&to=' + r.to; };
export const pickReturns = (b: Record<string, unknown>): Ret[] => (Array.isArray(b.rows) ? b.rows : []) as Ret[];
export const NO_RET = 'لم تُقرأ مرتجعات البيع من الخادم، فلم يُطرح المردود منها من النقد المتوقع.';
export const refunded = (r: readonly Ret[]): { n: number; total: number } => ({ n: r.length, total: r.reduce((a, x) => a + x.total, 0) });

// ----- «يحتاج انتباهك» -----
export type Audit = { seq?: number; t: number; type: string; user: string; det: string; reviewed?: boolean; pend?: boolean };
export const ATT: Record<string, string> = { RIBA_DEFERRED: 'بيع آجل/تقسيط', ITEM_UNAVAILABLE: 'قطعة غير متاحة', SCRAP_IN_SALE: 'كسر مع جديد', NETTING: 'حقل «فرق»', AML_ID_REQUIRED: 'هوية مطلوبة', EXCHANGE_REF: 'استبدال غير صالح', NOT_RECEIVED: 'قبض غير مؤكد', CARD_REF: 'قبض غير مؤكد' };
/** نوع المحاولة كما attLabel في core.js. */
export const attLabel = (a: Audit): string => { const m = /^\S+ · ([A-Z_]+):/.exec(a.det); return m && ATT[m[1]!] ? ATT[m[1]!]! : a.det.split(' · ')[0]!; };
const audit = (s: State): Audit[] => arr<Audit>(s.au);
const inP = (p: Period) => (a: { t: number }) => { const d = ymd(a.t); return d >= p.from && d <= p.to; };

/** مراجعات معلّقة في الطابور (review.mark) لمتجر الجلسة. */
export const queuedReviews = (s: State): Set<number> => new Set(mine(s).filter((o) => o.type === 'review.mark').map((o) => num(obj(o.payload).seq)));
export const reviewPayload = (seq: number) => ({ seq });
/** القبض غير المؤكد كـ unc في V.rp، وتمت مراجعته إن راجعه الخادم أو كانت مراجعته في الطابور. */
export function unconfirmed(s: State): (Audit & { done: boolean })[] {
  const q = queuedReviews(s);
  return audit(s).filter((a) => a.type === 'قبض غير مؤكد' || (a.type === 'محاولة منع' && /NOT_RECEIVED|CARD_REF/.test(a.det)))
    .map((a) => ({ ...a, done: !!a.reviewed || (a.seq !== undefined && q.has(a.seq)) }));
}
/** المحاولات الممنوعة في الفترة، والأنواع بترتيب ظهورها كـ labs في V.rp. */
export function attempts(s: State, p: Period, label = ''): { rows: Audit[]; labels: string[]; all: number } {
  const at = audit(s).filter((a) => a.type === 'محاولة منع').filter(inP(p));
  return { rows: at.filter((a) => !label || attLabel(a) === label), labels: [...new Set(at.map(attLabel))], all: at.length };
}
/** حد الهوية بالدينار كما /reports/large: aml_usd × usd_rate. */
export const amlLimit = (s: State): number => num(obj(s.st).aml_usd) * num(obj(s.st).usd_rate);
/** البيع فوق حد الهوية في الفترة، بهوية الزبون (مكتملة) أو بلاها (موسومة aml_flag في الخادم). */
export function overLimit(s: State, inv: readonly Invoice[]): { n: number; noId: number } {
  const lim = amlLimit(s), over = inv.filter((x) => x.type === 'sale' && lim > 0 && x.total >= lim);
  return { n: over.length, noId: over.filter((x) => !(x.customer && String(x.customer.id_no || '').trim())).length };
}
export type Attention = { text: string; tone: 'ok' | 'warn' | 'bad'; to: string | null; action: string | null };
export function attention(s: State, p: Period, inv: readonly Invoice[], unstampedN: number): Attention[] {
  const u = unconfirmed(s).filter((a) => !a.done).length, at = attempts(s, p).all, o = overLimit(s, inv);
  return [
    unstampedN ? { text: unstampedN + ' قطعة غير موسومة', tone: 'warn', to: '/inventory?f=unstamped', action: 'إدخال الوسمة' } : { text: 'كل القطع موسومة', tone: 'ok', to: null, action: null },
    at ? { text: at + ' محاولة ممنوعة في الفترة', tone: 'bad', to: 'audit', action: 'عرض' } : { text: 'لا محاولات ممنوعة في الفترة', tone: 'ok', to: null, action: null },
    u ? { text: u + ' قبض غير مؤكد بانتظار المراجعة', tone: 'bad', to: 'unconfirmed', action: 'مراجعة' } : { text: 'لا قبض غير مؤكد', tone: 'ok', to: null, action: null },
    !o.n ? { text: 'لا بيع فوق حد الهوية في الفترة', tone: 'ok', to: null, action: null }
      : o.noId ? { text: o.noId + ' بيع فوق حد الهوية بلا هوية (بحسب الحد الحالي)', tone: 'warn', to: 'compliance', action: 'الامتثال' }
        : { text: o.n + ' بيع فوق حد الهوية · مكتملة (بحسب الحد الحالي)', tone: 'ok', to: null, action: null },
  ];
}

// ----- التصدير -----
/** خلية CSV بين علامتي اقتباس. والخلية التي تبدأ بـ = أو + أو - أو @ أو جدولة أو رجوع تُسبق بفاصلة عليا، فلا يفسّرها Excel صيغة
 *  (حقن الصيغ، قائمة ما قبل الإطلاق؛ القاعدة نفسها في csvCell بـ lib/domain/admin.ts لتصديرات لوحة المنصة). */
export const cell = (v: unknown): string => { let s = String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
/** أسطر csv() في core.js حرفياً: كل البنود، بيعاً وكسراً. */
export const CSV_HEAD = 'رقم,النوع,الوقت,البائع,القطعة,الوزن,العيار,المنشأ,سعر الغرام,معدن,مصنعية,وسم,الإجمالي,الدفع';
export const csvLines = (inv: readonly Invoice[]): string[] =>
  inv.flatMap((x) => lines(x).map((l) => [x.no || '', x.type === 'sale' ? 'بيع' : 'شراء كسر', tm(x.t), x.by, l.item.name, l.item.w, l.item.k, l.item.origin, l.gp, l.metal, l.wage, l.stamp, l.total, x.pay].map(cell).join(',')));
/** أسطر lgCsv في mods4.js حرفياً: بنود البيع وحدها. */
export const LG_HEAD = 'رقم,الوقت,البائع,القطعة,الوزن,العيار,المنشأ,الإجمالي,الدفع';
export const lgLines = (inv: readonly Invoice[]): string[] =>
  inv.filter((x) => x.type === 'sale').flatMap((x) => lines(x).map((l) => [x.no, tm(x.t), x.by, l.item.name, l.item.w, l.item.k, l.item.origin, l.total, x.pay].map(cell).join(',')));
export const csvText = (head: string, rows: string[]): string => '\ufeff' + head + '\n' + rows.join('\n');
/** تنبيه حد الألف (القرار 3، وشرط المنسّق على #262): على الشاشة وفي الطباعة، وسطراً أخيراً في التصدير حين يُبلغ، فلا يُطابَق الصندوق على أرقام مقطوعة. */
export const CAP_NOTE = 'تعرض الأرقام أول 1000 فاتورة في الفترة فقط. اختر فترة أقصر.';
export const withCapNote = (text: string, cut: boolean): string => (cut ? text + '\n' + cell('تنبيه: ' + CAP_NOTE) : text);
export const csvName = (p: Period, lg = false): string => (lg ? 'sales-' + p.from + '_' + p.to : 'dhahab-' + (p.from === p.to ? p.from : p.from + '_' + p.to)) + '.csv';

// ----- التدقيق -----
export type AuditFilter = { t: string; u: string };
/** rows في V.au: المعلّقة على الجهاز (auL) ثم ما قرأه الخادم، بالنوع والمستخدم والفترة، وأحدث 200 للعرض. */
export function auditRows(s: State, p: Period, f: AuditFilter): { rows: Audit[]; n: number; types: string[]; users: string[] } {
  const all: Audit[] = [...arr<Audit>(s.auL).map((a) => ({ ...a, pend: true })), ...audit(s)];
  const rows = all.filter((a) => (!f.t || a.type === f.t) && (!f.u || a.user === f.u)).filter(inP(p));
  return { rows: rows.slice(0, AUDIT_SHOWN), n: rows.length, types: [...new Set(all.map((a) => a.type))], users: [...new Set(all.map((a) => a.user))] };
}

// ----- الامتثال -----
export type Large = { no: string; type: string; t: number; total: number; customer: { name?: string; id_no?: string } | null; over: boolean; goaml: { status: string; ref?: string | null } | null };
/** شارة الامتثال: العمليات فوق الحد بلا حالة GoAML في الفترة. */
export const complianceBadge = (rows: readonly Large[]): number => rows.filter((r) => r.over && !r.goaml).length;
/** حمولة goaml.mark كما gaMark وgaExport، والرفض قبل الطابور. */
export function goamlProblem(ref: string): string | null { return ref.trim() ? null : 'أدخل رقم المرجع من منصة GoAML'; }
export const goamlPayload = (no: string, ref?: string) => (ref === undefined ? { invoice_no: no, status: 'exported' } : { invoice_no: no, status: 'reported', ref: ref.trim() });

/** آخر شهر يؤرشفه الخادم الآن كـ archiveMonths: شهر UTC انتهى قبل 7 أيام أو أكثر (ARCHIVE_DELAY_DAYS)، لتأكيد «أرشفة الأشهر المغلقة الآن». */
export function lastArchivable(now = Date.now()): string {
  const d = new Date(now);
  let y = d.getUTCFullYear(), m = d.getUTCMonth(); // الشهر الجاري، 0 أولاً
  for (;;) { m--; if (m < 0) { m = 11; y--; } if (now >= Date.UTC(y, m + 1, 1) + 7 * DAY) return y + '-' + String(m + 1).padStart(2, '0'); }
}
export const archiveConfirm = (now = Date.now()): string =>
  'أرشفة الأشهر المغلقة حتى ' + lastArchivable(now) + '؟ يُنشئ الخادم نسخة محمية ببصمة لكل شهر فيه فواتير ولم يُؤرشف بعد، ولا تُحذف النسخة ولا تُعدَّل.';
export const goamlConfirm = (no: string, ref: string): string =>
  'تسجيل العملية ' + no + ' في سجل GoAML برقم المرجع ' + ref.trim() + '؟ تُحفظ حالتها «سُجِّل» مع هذا الرقم في سجل الامتثال.';

// ----- السجل الشهري والسنوي (INV.8b) -----
// GET /reports/register (INV.8a): شهر أو سنة بتوقيت بغداد، البيع والكسر والمرتجعات بوقت البيع ثم الرقم، ووقت تسجيل كل مستند في الخادم.
export type RegKind = 'month' | 'year';
export type RegLine = { name: string; w: number; k: number; origin: string; total: number };
export type RegRow = { kind: 'sale' | 'scrap' | 'return'; no: string; t: number; recorded_at: number | null; by: string; branch_id: string; total: number; pay: string; invoice_no: string | null; lines: RegLine[] };
export type RegSum = { n: number; total: number };
export type Register = { period: string; capped: boolean; rows: RegRow[]; totals: { sales: RegSum; scrap: RegSum; returns: RegSum; net: number } };
/** الشهر والسنة الحاليان بتوقيت بغداد (UTC+3)، افتراض الشاشة. */
export const bgMonth = (now = Date.now()): string => new Date(now + 3 * 3600e3).toISOString().slice(0, 7);
/** رسالة الخادم حرفياً قبل الطلب، أو ''. */
export function registerProblem(kind: RegKind, v: string): string {
  if (!v) return 'اختر شهراً أو سنة';
  return kind === 'month' ? (/^(20\d\d)-(0[1-9]|1[0-2])$/.test(v) ? '' : 'شهر غير صالح') : /^20\d\d$/.test(v) ? '' : 'سنة غير صالحة';
}
export const registerUrl = (kind: RegKind, v: string): string => '/reports/register?' + kind + '=' + encodeURIComponent(v);
export const pickRegister = (b: Record<string, unknown>): Register => ({
  period: String(b.period || ''), capped: !!b.capped, rows: (Array.isArray(b.rows) ? b.rows : []) as RegRow[],
  totals: (b.totals as Register['totals']) || { sales: { n: 0, total: 0 }, scrap: { n: 0, total: 0 }, returns: { n: 0, total: 0 }, net: 0 },
});
export const REG_KIND: Record<RegRow['kind'], string> = { sale: 'بيع', scrap: 'شراء كسر', return: 'مرتجع بيع' };
export const REG_CAP = 'يعرض السجل أول 10000 مستند من كل نوع في الفترة فقط. اختر شهراً بدل السنة.';
export const REG_HEAD = 'الرقم,النوع,عن الفاتورة,وقت البيع,وقت التسجيل,البائع,الفرع,القطعة,الوزن,العيار,المنشأ,مبلغ القطعة,الدفع,مبلغ المستند';
/** الوقت بتوقيت بغداد كما الفاتورة المطبوعة، و«—» لما سُجّل قبل INV.8. */
export const bgWhen = (t: number | null): string => (t == null ? '—' : bdDate(t) + ' ' + bdTime(t));
/** سطر لكل قطعة، ولكل مستند بلا قطع سطر واحد. */
export const regLines = (rows: readonly RegRow[], branch: (id: string) => string): string[] =>
  rows.flatMap((x) => (x.lines.length ? x.lines : [null]).map((l) =>
    [x.no, REG_KIND[x.kind], x.invoice_no || '', bgWhen(x.t), bgWhen(x.recorded_at), x.by, branch(x.branch_id), l ? l.name : '', l ? l.w : '', l ? l.k : '', l ? l.origin : '', l ? l.total : '',
      x.pay === 'card' ? 'POS' : 'نقد', x.total].map(cell).join(',')));
export const regName = (period: string): string => 'register-' + period + '.csv';
/** الملف كاملاً، وتنبيه الحد سطراً أخيراً حين يُبلغ. */
export const regCsv = (rows: readonly RegRow[], branch: (id: string) => string, cut: boolean): string =>
  csvText(REG_HEAD, regLines(rows, branch)) + (cut ? '\n' + cell('تنبيه: ' + REG_CAP) : '');
