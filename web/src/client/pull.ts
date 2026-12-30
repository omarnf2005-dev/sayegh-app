// M3.2.0 (خطة M3.2): القراءة من الخادم كما refresh() في public/core.js، والمزامنة كما sync(): إرسال الطابور ثم القراءة ثم مسح سجل
// الجهاز (auL)، لأن الخادم صار يحمل التدقيق. الحقول نفسها بالقيم نفسها، ويثبت التطابق test-pg/client-compat.test.js بتشغيل refresh()
// الحقيقي. وثلاثة فروق، لأن الواجهتين تعملان على تخزين واحد (مراجعة المنسّق على #207): (1) لا تكتب شيئاً حتى تنجح كل القراءات،
// و refresh() قد يحفظ ما قرأه قبل الطلب الذي فشل. (2) إن خرج المستخدم أو دخل متجراً آخر أثناء القراءة لا تكتب شيئاً، فلا تُكتب بيانات
// متجر في متجر آخر. (3) refresh() يفرغ invL كلها، وpullState تبقي كل فاتورة محلية ما زالت عمليتها في الطابور، فبيع أضافته القديمة
// أثناء القراءة لا يختفي من العرض قبل إرساله. ومنذ M3.3.0 القطع كذلك: ما زالت عمليات القطع المعلّقة تُعاد على قائمة الخادم (withQueued).
import type { Api } from './api.ts';
import { type Storage, load, update } from './store.ts';
import { pushAll, type PushSummary } from './sync.ts';
import { label } from './labels.ts';
import { withQueued, withQueuedAm } from './items.ts';
import { saveEntitlement } from './entitlement.ts';


type Obj = Record<string, unknown>;
const rows = (b: Obj): unknown[] => (Array.isArray(b.rows) ? b.rows : []);

export async function pullState(storage: Storage, api: Api): Promise<void> {
  const auth = load(storage).auth;
  if (!auth) return;
  const role = auth.user.role;
  const s = (await api('GET', '/state')).body;
  const inv = rows((await api('GET', '/invoices?op=1')).body);
  const ph = rows((await api('GET', '/prices/history?days=30')).body);
  const au = role !== 'seller' ? rows((await api('GET', '/audit?limit=300')).body) : null;
  const cf = role === 'owner' || role === 'manager' ? await api('GET', '/conflicts') : null; // BM.7: ومدير الفرع تعارضات فرعه
  update(storage, (st) => {
    if (!st.auth || st.auth.store_id !== auth.store_id) return; // خرج أو دخل متجراً آخر أثناء القراءة
    Object.assign(st, {
      items: withQueued(s.items, st.outbox), wages: s.wages, prices: s.prices, pt: s.prices_at, ptk: s.prices_t || {}, st: s.store, orgs: s.origins || [],
      am: withQueuedAm(s.amanat || [], st.outbox), cu: s.customers || [], br: s.branches || [], wa: s.wa || [], myBr: s.branch || 'main', totp: !!s.totp, me: s.me || null,
    });
    const queued = new Set(st.outbox.map((o) => o.op_id));
    st.invS = inv as Obj[]; st.invL = st.invL.filter((v) => queued.has(String(v.op_id))); st.ph = ph;
    if (au) st.au = au;
    if (cf) { st.cf = rows(cf.body); st._n_cf = cf.next || null; }
    st.readSid = auth.store_id; // M3.2.3: علامة القراءة الأولى لهذا المتجر على هذا الجهاز (hasRead)، كما refresh() في core.js
  });
  // P3-U.1: تصريح الاشتراك في مفتاحه الخاص (entitlement.ts)، للمتجر نفسه وحده، كما الحالة أعلاه.
  if (load(storage).auth?.store_id === auth.store_id) saveEntitlement(storage, s.entitlement);
}

/** sync() في core.js: الطابور ثم القراءة ثم مسح سجل الجهاز. بلا دخول لا شيء. */
export async function syncAll(storage: Storage, api: Api): Promise<PushSummary | null> {
  if (!load(storage).auth) return null;
  const sum = await pushAll(storage, api, label);
  await pullState(storage, api);
  update(storage, (st) => { st.auL = []; });
  return sum;
}

/** expire() في core.js: الجلسة انتهت، والطابور يبقى. */
export const expire = (storage: Storage): void => update(storage, (st) => { if (st.auth) { st.expired = 1; st.auth = null; } });
