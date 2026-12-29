// P4-U.4 (docs/migration-plan.md «P4-U: PR plan»، د3 بموافقة المالك الصريحة 2026-12-25): رسائل واتساب إلى المورد والورشة من واتساب صاحب
// المحل، بلا React. أمر الشراء وأمر الشغل، وتذكير بتأخّر الاستلام لكلٍّ منهما. للمالك وحده كـ wa.queue في الخادم (P4-S.4)، والرقم رقم
// المورد أو الورشة المحفوظ كما يأخذه الخادم، والمرجع معرّف الأمر. وما يرفضه الخادم يُرفض قبل الطابور برسالته. ورسالة حية واحدة لكل أمر
// ونوع: إن وُجدت تُفتح هي ولا تُجهَّز ثانية. وبنود أمر الشراء بلا سعر (قرار P4-S.4، وللمالك أن يضيفه).
import { enqueue, update, uid, type State, type Storage } from '../client/index.ts';
import { fillT, tpl, waLink, type Sent } from './customers.ts';
import { g } from './items.ts';
import type { Po, Supplier } from './suppliers.ts';
import { late, type Order, type Workshop } from './workshop.ts';

export type PartnerKind = 'po_order' | 'po_late' | 'wo_order' | 'wo_late';
type Wa = { id: string; kind: string; ref?: string; status: string; phone: string; text: string };
const TEXT_MAX = 1500;
const digits = (v: unknown): string => String(v || '').replace(/\D/g, '');
const stName = (s: State): string => String((s.st && typeof s.st === 'object' ? (s.st as Record<string, unknown>).name : '') || '');
export const canSend = (s: State): boolean => s.auth?.user.role === 'owner';

/** بنود أمر الشراء: سطر لكل بند بوزنه وعياره ومنشئه، بلا سعر. */
export const poLines = (po: Pick<Po, 'lines'>): string => po.lines.map((l) => '\n- ' + g(l.w) + ' غ عيار ' + l.k + (l.origin ? ' ' + l.origin : '')).join('');
/** نص أمر الشراء أو تذكيره بقالب المتجر (أو الافتراضي). */
export function poText(s: State, kind: 'po_order' | 'po_late', po: Po, sp: Pick<Supplier, 'name'>): string {
  return fillT(tpl(s, kind), { 'المورد': sp.name, 'المتجر': stName(s), 'الرقم': po.no, 'البنود': poLines(po), 'التاريخ': po.due });
}
/** نص أمر الشغل أو تذكيره. والوصف وصف الأمر، وإلا أسماء قطعه، وإلا «قطع ذهب». */
export function woText(s: State, kind: 'wo_order' | 'wo_late', o: Order, ws: Pick<Workshop, 'name'>, pieces: string[] = []): string {
  const descr = (o.descr || '').trim() || pieces.join('، ') || 'قطع ذهب';
  return fillT(tpl(s, kind), { 'الورشة': ws.name, 'المتجر': stName(s), 'الرقم': o.no, 'الوصف': descr, 'الوزن': g(o.w_in), 'العيار': String(o.k), 'التاريخ': o.due });
}

/** هل يُعرض الزر: للمالك، ولأمر مرقّم (بعد المزامنة) غير مستلَم، والتذكير للمتأخر وحده. */
export function offered(s: State, kind: PartnerKind, o: Pick<Po | Order, 'no' | 'status' | 'due' | 'pending'>, now = Date.now()): boolean {
  if (!canSend(s) || !o.no || o.pending || o.status === 'received') return false;
  return kind.endsWith('_late') ? late(o, now) : true;
}

/** ما يرفضه wa.queue في الخادم لهذه الرسالة، برسالته، وإلا null. */
export function partnerProblem(s: State, kind: PartnerKind, o: Pick<Po | Order, 'status'>, phone: string, text: string): string | null {
  const supplier = kind.startsWith('po_');
  if (!canSend(s)) return 'رسائل الموردين والورش للمالك وحده';
  if (kind.endsWith('_late') && o.status === 'received') return (supplier ? 'أمر الشراء' : 'أمر الشغل') + ' مستلَم، فلا تذكير بتأخّره';
  const ph = digits(phone);
  if (ph.length < 8 || ph.length > 15) return supplier ? 'لا رقم واتساب صالح للمورد' : 'لا رقم واتساب صالح للورشة';
  if (!text.trim() || text.trim().length > TEXT_MAX) return 'نص الرسالة مطلوب (حتى 1500 حرف)';
  return null;
}

/** «واتساب»: إن وُجدت رسالة حية لهذا الأمر والنوع فُتحت هي، وإلا wa.queue ثم wa.mark «فُتح» ورسالة محلية ورابط واتساب. */
export function sendPartner(storage: Storage, s: State, kind: PartnerKind, o: Po | Order, party: { id: string; phone: string }, text: string): Sent {
  const bad = partnerProblem(s, kind, o, party.phone, text);
  if (bad) return { ok: false, message: bad };
  const live = (Array.isArray(s.wa) ? (s.wa as Wa[]) : []).find((w) => w.ref === o.id && w.kind === kind && (w.status === 'pending' || w.status === 'opened'));
  if (live) {
    if (live.status === 'pending') {
      enqueue(storage, 'wa.mark', { id: live.id, status: 'opened' }, undefined, 'فُتح واتساب');
      update(storage, (x) => { const y = (x.wa as Wa[]).find((v) => v.id === live.id); if (y) y.status = 'opened'; });
    }
    return { ok: true, message: 'فُتحت الرسالة المجهّزة من قبل — اضغط «إرسال» في واتساب، ثم «تم الإرسال» في رسائل واتساب', link: waLink(live.phone, live.text) };
  }
  const id = uid(), phone = digits(party.phone), key = kind.startsWith('po_') ? 'supplier_id' : 'workshop_id';
  enqueue(storage, 'wa.queue', { id, phone, text: text.trim(), kind, ref: o.id }, undefined, 'واتساب → ' + (o.no || ''));
  enqueue(storage, 'wa.mark', { id, status: 'opened' }, undefined, 'فُتح واتساب');
  update(storage, (x) => { x.wa = [{ id, t: Date.now(), [key]: party.id, phone, text: text.trim(), kind, ref: o.id, status: 'opened', by: s.auth?.user.name || '' }, ...(Array.isArray(x.wa) ? x.wa : [])]; });
  return { ok: true, message: 'فُتح واتساب والرسالة جاهزة — اضغط «إرسال» هناك، ثم «تم الإرسال» في رسائل واتساب', link: waLink(phone, text.trim()) };
}
