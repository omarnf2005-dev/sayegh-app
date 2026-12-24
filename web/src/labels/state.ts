// M3.4c.2 (docs/migration-plan.md «M3.4c: PR plan»، القرار 4، موافقة المالك الصريحة 2026-12-24): إعداد الملصقات وما طُبع، على
// الجهاز في مفتاح تخزين مستقل dhahab_labels_v1، لا في dhahab_client_v1، فلا يمسّ توافق التخزين مع public/core.js. يكتبه pullLabels
// من GET /labels (كل الصفحات) لمتجر الجلسة، وتُضاف إليه عمليات الطابور التي لم تُرسل بعد (labels.set وlabel.printed) كما
// withQueued للقطع، فيظهر ما فعله الجهاز دون اتصال. والإعداد قبل أول قراءة لهذا المتجر على هذا الجهاز هو الافتراضي المعطّل.
import type { Api, Op, State, Storage } from '../client/index.ts';
import { load } from '../client/index.ts';
import { CODES, DPIS, SIZES, type CodeChoice } from './sizes.ts';

export const LKEY = 'dhahab_labels_v1';
export type Settings = { on: boolean; size: string; code: CodeChoice; dpi: number; dx: number };
export type Printed = Record<string, { t: number; n: number; by: string }>;
export type Labels = { sid: string; settings: Settings; printed: Printed };
export const DEFAULT: Settings = { on: false, size: '40x25', code: 'auto', dpi: 203, dx: 0 };

const sidOf = (s: State) => (s.auth ? s.auth.store_id : '');
function stored(storage: Storage, sid: string): Labels | null {
  try {
    const x = JSON.parse(storage.getItem(LKEY) || 'null') as Labels | null;
    return x && x.sid === sid && x.settings && x.printed ? x : null;
  } catch { return null; }
}

/** قيمة labels.set صالحة كما يقبلها الخادم (lib/domain/ops.ts)، لدمجها فوق ما قُرئ. */
function apply(set: Settings, p: Record<string, unknown>): Settings {
  const out = { ...set };
  const on = typeof p.on === 'boolean' ? +p.on : p.on;
  if (on === 0 || on === 1) out.on = !!on;
  if (typeof p.size === 'string' && SIZES.some((z) => z.id === p.size)) out.size = p.size;
  if (typeof p.code === 'string' && (CODES as readonly string[]).includes(p.code)) out.code = p.code as CodeChoice;
  if (typeof p.dpi === 'number' && (DPIS as readonly number[]).includes(p.dpi)) out.dpi = p.dpi;
  if (Number.isInteger(p.dx) && (p.dx as number) >= -30 && (p.dx as number) <= 30) out.dx = p.dx as number;
  return out;
}

/** هل قرأ هذا الجهاز إعداد الملصقات لمتجر الجلسة مرة على الأقل. */
export const labelsRead = (storage: Storage): boolean => { const s = load(storage); return !!s.auth && !!stored(storage, sidOf(s)); };

/** الإعداد وما طُبع لمتجر الجلسة: ما قُرئ من الخادم (أو الافتراضي)، وفوقه عمليات الطابور لهذا المتجر بترتيبها. */
export function labelsOf(storage: Storage): Labels {
  const s = load(storage), sid = sidOf(s), base = stored(storage, sid);
  let settings = base ? base.settings : DEFAULT;
  const printed: Printed = { ...(base ? base.printed : {}) };
  for (const op of s.outbox as Op[]) {
    if (op.sid && op.sid !== sid) continue;
    const p = (op.payload || {}) as Record<string, unknown>;
    if (op.type === 'labels.set') settings = apply(settings, p);
    if (op.type === 'label.printed' && Array.isArray(p.item_ids)) {
      for (const id of new Set(p.item_ids as string[])) printed[id] = { t: op.t, n: (printed[id]?.n || 0) + 1, by: s.auth ? s.auth.user.name : '' };
    }
  }
  return { sid, settings, printed };
}

/** يقرأ GET /labels لمتجر الجلسة ويحفظه، ولا يكتب شيئاً إن تغيّر المتجر أثناء القراءة. والملصقات مفعّلة تُقرأ كل الصفحات، ومعطّلة
 * الصفحة الأولى وحدها، فلا تثقل المزامنة على متجر لا يستعملها (مراجعة المنسّق على #242). */
export async function pullLabels(storage: Storage, api: Api): Promise<void> {
  const sid = sidOf(load(storage));
  if (!sid) return;
  let after = '', settings: Settings = DEFAULT;
  const printed: Printed = {};
  for (let n = 0; n < 1000; n++) {
    const r = await api('GET', '/labels' + (after ? '?after=' + encodeURIComponent(after) : ''));
    const b = r.body as { settings?: Settings; printed?: { item_id: string; t: number; n: number; by: string }[] };
    if (b.settings) settings = apply(DEFAULT, b.settings as unknown as Record<string, unknown>);
    for (const x of b.printed || []) printed[x.item_id] = { t: x.t, n: x.n, by: x.by };
    if (!r.next || !settings.on) break;
    after = r.next;
  }
  if (sidOf(load(storage)) !== sid) return;
  storage.setItem(LKEY, JSON.stringify({ sid, settings, printed }));
}
