// M3.9.1 (خطة M3.9، القرار 3): رسائل واتساب بلا React، كما V.wa وwaOpen وwaMark وamSuggest في public/mods1.js، تُنقل كما هي حتى P4
// (موافقة المالك الصريحة 2026-12-24: فتح واتساب على جهاز المالك بالنص جاهزاً). الطابور wa المشترك كما تقرؤه /state للمالك وحده.
import { enqueue, update, type State, type Storage } from '../client/index.ts';
import { customerOf, waLink } from './customers.ts';
import { amSuggest } from './home.ts';
import { groups, remind, type Amanah } from './amanat.ts';
import type { Sent } from './customers.ts';
import { t } from '../i18n/t.ts';

export type Wa = { id: string; t: number; cust_id?: string | null; supplier_id?: string | null; workshop_id?: string | null; phone: string; text: string; kind: string; ref?: string; status: string; by?: string };
const arr = (s: State): Wa[] => (Array.isArray(s.wa) ? (s.wa as Wa[]) : []);
export const SENT_SHOWN = 15;
export const canSee = (s: State): boolean => s.auth?.user.role === 'owner';

/** المجموعات الثلاث كما V.wa: جاهزة للإرسال، وفُتحت وتنتظر التأكيد، وآخر 15 مرسلة، بترتيب الطابور (الأحدث أولاً من الخادم). */
export function waGroups(s: State) {
  const all = arr(s);
  return { pending: all.filter((w) => w.status === 'pending'), opened: all.filter((w) => w.status === 'opened'), sent: all.filter((w) => w.status === 'sent').slice(0, SENT_SHOWN) };
}
const named = (list: unknown, id: string): string => (Array.isArray(list) ? (list as { id: string; name: string }[]).find((x) => x.id === id)?.name || '' : '');
/** اسم الزبون المحفوظ كما cn، ومنذ P4-U.4 اسم المورد أو الورشة (من ops المشترك إن قُرئ)، وإلا الرقم. */
export function nameOf(s: State, w: Wa): string {
  const ops = (s.ops && typeof s.ops === 'object' ? s.ops : {}) as Record<string, unknown>;
  return (w.cust_id && customerOf(s, w.cust_id)?.name) || (w.supplier_id && named(ops.suppliers, w.supplier_id)) || (w.workshop_id && named(ops.workshops, w.workshop_id)) || w.phone;
}

/** تذكيرات الأمانات المقترحة كما amSuggest، بالأمانة نفسها التي تعرضها شاشة الأمانات. */
export function suggestions(s: State, now = Date.now()): { a: Amanah; k: string; ref: string }[] {
  const g = groups(s, now), all = [...g.late, ...g.today, ...g.later];
  return amSuggest(s, now).flatMap((x) => { const a = all.find((y) => y.item_id === x.item_id); return a ? [{ a, k: x.k, ref: x.ref }] : []; });
}
/** «تجهيز وفتح واتساب» كما amWa، بالمسار نفسه لـ «تذكير واتساب» في الأمانات. */
export const prepare = (storage: Storage, s: State, a: Amanah, now = Date.now()): Sent => remind(storage, s, a, now);

/** «فتح واتساب» كما waOpen: الرابط، والرسالة الجاهزة تصير «فُتحت» (wa.mark). null إن لم توجد. */
export function openWa(storage: Storage, s: State, id: string): string | null {
  const w = arr(s).find((x) => x.id === id);
  if (!w) return null;
  if (w.status === 'pending') {
    enqueue(storage, 'wa.mark', { id, status: 'opened' }, undefined, t('msgs_m.1'));
    update(storage, (x) => { const y = arr(x).find((v) => v.id === id); if (y) y.status = 'opened'; });
  }
  return waLink(w.phone, w.text);
}
/** «تم الإرسال ✓» و«إهمال» كما waMark. */
export function markWa(storage: Storage, id: string, status: 'sent' | 'dismissed'): void {
  enqueue(storage, 'wa.mark', { id, status }, undefined, status === 'sent' ? t('msgs_m.2') : t('msgs_m.3'));
  update(storage, (x) => { const y = arr(x).find((v) => v.id === id); if (y) y.status = status; });
}
