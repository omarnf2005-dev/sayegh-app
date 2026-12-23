// M3.0 (docs/migration-plan.md «المرحلة M3»): حالة العميل في localStorage، متوافقة مع public/core.js. الواجهتان تعملان معاً في M3،
// فالمفتاح نفسه (dhahab_client_v1) والكائن نفسه والقيم الافتراضية نفسها، وكل حقل لا تعرفه الواجهة الجديدة يبقى كما هو عند الحفظ.
// وكل تعديل يقرأ التخزين من جديد قبل أن يكتب (update)، فلا يمسح ما كتبته الواجهة القديمة منذ آخر قراءة.

export const KEY = 'dhahab_client_v1';

export type Op = { op_id: string; type: string; payload: unknown; t: number; sid: string };
export type Auth = { token: string; store_id: string; user: { id?: string; name: string; role: string } };
export type Entry = Record<string, unknown>;
/** كائن الحالة نفسه في core.js (D). الحقول المكتوبة هنا ما تستعمله طبقة العميل، والباقي يُحفظ كما هو. */
export type State = {
  auth: Auth | null;
  dev: string;
  sid: string;
  outbox: Op[];
  invL: Entry[];
  invS: Entry[];
  sl: Entry[];
  rej: Entry[];
  auL: Entry[];
  [k: string]: unknown;
};
export type Storage = { getItem(k: string): string | null; setItem(k: string, v: string): void };

export const uid = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Array.from({ length: 32 }, () => ((Math.random() * 16) | 0).toString(16)).join('');

/** القيم الافتراضية نفسها في public/core.js (السطر الذي يبدأ بـ D=Object.assign)، ويثبت ذلك اختبار. */
export function defaults(): State {
  return {
    auth: null, dev: uid(), items: [], wages: {}, prices: {}, pt: 0, ptk: {},
    st: { name: '', stamp_fee: 2000, aml_usd: 4000, usd_rate: 1310, scrap_pct: 93 },
    orgs: [], am: [], ph: [], sl: [], cu: [], br: [], brSel: '', wa: [], ops: null, an: null, cst: null, pinh: '',
    outbox: [], invS: [], invL: [], au: [], auL: [], rej: [], cf: [], sid: '', dig: 0, hc: 0,
  };
}

/** يقرأ الحالة كما يقرؤها core.js: النص المخزَّن فوق القيم الافتراضية، ونص تالف يعني القيم الافتراضية. */
export function load(storage: Storage): State {
  let saved: unknown = null;
  try { saved = JSON.parse(storage.getItem(KEY) ?? 'null'); } catch { saved = null; }
  return Object.assign(defaults(), saved && typeof saved === 'object' ? saved : {}) as State;
}

export function save(storage: Storage, state: State): void {
  try { storage.setItem(KEY, JSON.stringify(state)); } catch { /* التخزين ممتلئ أو ممنوع: كما في core.js */ }
}

/** يقرأ آخر ما في التخزين، ويطبّق fn، ويحفظ. ما يعيده fn يعود إلى المستدعي. */
export function update<T>(storage: Storage, fn: (s: State) => T): T {
  const s = load(storage);
  const out = fn(s);
  save(storage, s);
  return out;
}
