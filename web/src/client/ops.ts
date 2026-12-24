// M3.5.2 (docs/migration-plan.md «M3.5: PR plan»، القرار 6): قراءة الورشة كما ensure('ops','/ops/overview') في public/core.js، إلى ops
// المشترك بشكل القديمة نفسه (الورش والأوامر والموردون وأوامر الشراء والإيصالات والدفعات والتقييم)، وآخر قراءة في _t_ops وخطؤها في
// _e_ops. والفرق المقصود: كل الصفحات (الورش والموردون بصفحات PERF-6) تُجمع، فلا «عرض المزيد» ولا _n_ops، وتعمل الشاشة دون اتصال بآخر
// ما قُرئ. والقراءة للمالك والمحاسب وحدهما (PRIV في الخادم)، فالبائع لا يقرأ (ولا يُطلب منه). ولا يُكتب شيء إن تغيّر المتجر أثناءها.
import { ApiError, type Api } from './api.ts';
import { load, update, type State, type Storage } from './store.ts';

export type Ops = {
  workshops: Record<string, unknown>[]; orders: Record<string, unknown>[]; suppliers: Record<string, unknown>[];
  pos: Record<string, unknown>[]; receipts: Record<string, unknown>[]; payments: Record<string, unknown>[];
  eval: { suppliers: Record<string, unknown>[]; workshops: Record<string, unknown>[] }; eval_error?: string | null; server_time?: number;
};
/** ops فارغ كما emptyOps في mods1.js. */
export const emptyOps = (): Ops => ({ workshops: [], orders: [], suppliers: [], pos: [], receipts: [], payments: [], eval: { suppliers: [], workshops: [] } });
const sidOf = (s: State) => (s.auth ? s.auth.store_id : '');
export const canReadOps = (s: State): boolean => !!s.auth && (s.auth.user.role === 'owner' || s.auth.user.role === 'accountant');
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v : []);

/** يقرأ /ops/overview بكل صفحاته ويحفظه في ops. يعيد null إن نجح، ورسالة الخطأ إن رفضه الخادم (وتُحفظ في _e_ops)، ويرمي عند انقطاع
 *  الشبكة فيبقى آخر ما قُرئ. وغير المالك والمحاسب لا يقرأ. */
export async function pullOps(storage: Storage, api: Api): Promise<string | null> {
  const s0 = load(storage), sid = sidOf(s0);
  if (!sid || !canReadOps(s0)) return null;
  let body: Ops | null = null, after = '';
  try {
    for (let n = 0; n < 1000; n++) {
      const r = await api('GET', '/ops/overview' + (after ? '?after=' + encodeURIComponent(after) : ''));
      const b = r.body as unknown as Ops;
      if (!body) body = { ...emptyOps(), ...b, workshops: arr(b.workshops), suppliers: arr(b.suppliers) };
      else { body.workshops = [...body.workshops, ...arr(b.workshops)]; body.suppliers = [...body.suppliers, ...arr(b.suppliers)]; }
      if (!r.next) break;
      after = r.next;
    }
  } catch (e) {
    if (e instanceof ApiError && !e.net) {
      if (sidOf(load(storage)) === sid) update(storage, (x) => { x._e_ops = e.message; x._t_ops = Date.now(); });
      return e.message;
    }
    throw e;
  }
  if (sidOf(load(storage)) !== sid) return null;
  update(storage, (x) => { x.ops = body; x._n_ops = null; x._t_ops = Date.now(); x._e_ops = ''; });
  return null;
}
